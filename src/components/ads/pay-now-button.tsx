"use client"

import { useState, useEffect, useRef } from "react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Badge } from "@/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/ui/dialog"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/ui/tabs"
import { formatCurrency } from "@/lib/utils"
import {
  CreditCard,
  RefreshCw,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  ShieldCheck,
  PhoneCall,
  Loader2,
} from "lucide-react"
import {
  FloatMethodSelector,
  FloatPaymentInstructions,
  type FloatSubType,
} from "@/components/payments/float-payment-options"
import {
  AFRIMONEY_POLL_INTERVAL_MS,
  AFRIMONEY_POLL_TIMEOUT_SECONDS,
  formatPollingCountdown,
} from "@/components/payments/afrimoney-polling"
import {
  OrangeMoneyCheckoutNotice,
  OrangeMoneyWaitingPanel,
} from "@/components/payments/orange-money-payment-options"

export interface AdPaymentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  adId: string
  adTitle?: string
  amount?: number | null
  flotPaymentLink?: string | null
  omPaymentUrl?: string | null
  omOrderId?: string | null
  initialTab?: "afrimoney" | "orangemoney" | "flot"
  onSuccess?: () => void
}

/**
 * Reusable Ad Payment Dialog supporting AfriMoney Push USSD, Orange Money WebPay, and Float Checkout
 */
export function AdPaymentDialog({
  open,
  onOpenChange,
  adId,
  adTitle,
  amount,
  flotPaymentLink,
  omPaymentUrl,
  omOrderId,
  initialTab = "afrimoney",
  onSuccess,
}: AdPaymentDialogProps) {
  const [activeTab, setActiveTab] = useState<"afrimoney" | "orangemoney" | "flot">(initialTab)

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab)
  }, [initialTab, open])

  // Ad details state (fetched if not passed as props)
  const [displayTitle, setDisplayTitle] = useState(adTitle || "")
  const [displayAmount, setDisplayAmount] = useState<number | null>(
    amount !== undefined && amount !== null ? amount : null
  )

  // AfriMoney state
  const [phone, setPhone] = useState("")
  const [afriState, setAfriState] = useState<
    "idle" | "initiating" | "waiting" | "success" | "error"
  >("idle")
  const [afriMessage, setAfriMessage] = useState("")
  const [afriError, setAfriError] = useState("")
  const [isCheckingAfri, setIsCheckingAfri] = useState(false)
  const [afriPollingCountdown, setAfriPollingCountdown] = useState(
    AFRIMONEY_POLL_TIMEOUT_SECONDS
  )
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const pollTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  // Float state
  const [flotSubType, setFlotSubType] = useState<FloatSubType>("card")
  const [flotLoading, setFlotLoading] = useState(false)
  const [flotVerifying, setFlotVerifying] = useState(false)
  const [generatedFloat, setGeneratedFloat] = useState<{
    type: FloatSubType
    link: string | null
    code: string | null
  } | null>(null)
  const [flotError, setFlotError] = useState("")
  const flotPollIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const flotPollTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  // Orange Money state
  const [omState, setOmState] = useState<"idle" | "initiating" | "waiting" | "success" | "error">(
    omPaymentUrl ? "waiting" : "idle"
  )
  const [generatedOm, setGeneratedOm] = useState<{
    paymentUrl: string
    omOrderId: string | null
  } | null>(
    omPaymentUrl ? { paymentUrl: omPaymentUrl, omOrderId: omOrderId || null } : null
  )
  const [omError, setOmError] = useState("")
  const [isCheckingOm, setIsCheckingOm] = useState(false)
  const omPollIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const omPollTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  const stopOrangePolling = () => {
    if (omPollIntervalRef.current) {
      clearInterval(omPollIntervalRef.current)
      omPollIntervalRef.current = null
    }
    if (omPollTimeoutRef.current) {
      clearTimeout(omPollTimeoutRef.current)
      omPollTimeoutRef.current = null
    }
  }

  const stopFlotPolling = () => {
    if (flotPollIntervalRef.current) {
      clearInterval(flotPollIntervalRef.current)
      flotPollIntervalRef.current = null
    }
    if (flotPollTimeoutRef.current) {
      clearTimeout(flotPollTimeoutRef.current)
      flotPollTimeoutRef.current = null
    }
  }

  // Cleanup polling timers on unmount or dialog close
  const stopPolling = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current)
      pollIntervalRef.current = null
    }
    if (pollTimeoutRef.current) {
      clearTimeout(pollTimeoutRef.current)
      pollTimeoutRef.current = null
    }
    stopFlotPolling()
    stopOrangePolling()
  }

  const checkOrangePaymentStatus = async (silent = false): Promise<boolean> => {
    if (!silent) setIsCheckingOm(true)
    try {
      const url = `/api/seller/ads/${adId}/pay-orangemoney${silent ? "" : "?recheck=true"}`
      const res = await fetch(url)
      const data = await res.json().catch(() => ({}))
      if (data.paid || data.paymentStatus === "COMPLETED") {
        stopOrangePolling()
        setOmState("success")
        if (onSuccess) onSuccess()
        return true
      }
      if (data.paymentStatus === "FAILED") {
        stopOrangePolling()
        setOmState("error")
        setOmError("Orange Money payment failed or was cancelled. Please try again.")
        return true
      }
      return false
    } catch {
      if (!silent) setOmError("Could not check Orange Money status. Please try again.")
      return false
    } finally {
      if (!silent) setIsCheckingOm(false)
    }
  }

  const startOrangePolling = () => {
    stopOrangePolling()
    omPollIntervalRef.current = setInterval(async () => {
      await checkOrangePaymentStatus(true)
    }, AFRIMONEY_POLL_INTERVAL_MS)
    omPollTimeoutRef.current = setTimeout(() => {
      stopOrangePolling()
    }, AFRIMONEY_POLL_TIMEOUT_SECONDS * 1000)
  }

  const checkFloatPaymentStatus = async (silent = false): Promise<boolean> => {
    if (!silent) setFlotVerifying(true)
    try {
      const url = `/api/seller/ads/${adId}/verify-payment${silent ? "" : "?recheck=true"}`
      const res = await fetch(url)
      const data = await res.json().catch(() => ({}))
      if (data.paid || data.paymentStatus === "COMPLETED") {
        stopFlotPolling()
        setAfriState("success")
        if (onSuccess) onSuccess()
        if (!silent) {
          onOpenChange(false)
        }
        return true
      }
      if (data.paymentStatus === "FAILED") {
        stopFlotPolling()
        setFlotError("Float payment attempt was unsuccessful. You may retry or switch methods.")
        return true
      }
      return false
    } catch {
      if (!silent) {
        setFlotError("Could not verify Float status. Please try again.")
      }
      return false
    } finally {
      if (!silent) setFlotVerifying(false)
    }
  }

  const startFloatPolling = () => {
    stopFlotPolling()
    flotPollIntervalRef.current = setInterval(async () => {
      const done = await checkFloatPaymentStatus(true)
      if (done) {
        stopFlotPolling()
      }
    }, AFRIMONEY_POLL_INTERVAL_MS)

    flotPollTimeoutRef.current = setTimeout(() => {
      stopFlotPolling()
    }, AFRIMONEY_POLL_TIMEOUT_SECONDS * 1000)
  }

  useEffect(() => {
    return () => stopPolling()
  }, [])

  // When dialog opens, optionally load ad info if amount/title not supplied
  useEffect(() => {
    if (!open) {
      stopPolling()
      if (afriState !== "success") {
        setAfriState("idle")
        setAfriError("")
      }
      setGeneratedFloat(null)
      setFlotError("")
      if (omState !== "success") {
        setOmState(omPaymentUrl ? "waiting" : "idle")
        setOmError("")
      }
      return
    }

      if (omPaymentUrl) {
        setGeneratedOm({ paymentUrl: omPaymentUrl, omOrderId: omOrderId || null })
        if (initialTab === "orangemoney") {
          setOmState("waiting")
          startOrangePolling()
        }
      }
      // Re-sync dependency below so updated omPaymentUrl/omOrderId props are reflected

    if (adTitle) setDisplayTitle(adTitle)
    if (amount !== undefined && amount !== null) setDisplayAmount(amount)

    // Fetch ad info if missing
    if (!adTitle || amount === undefined || amount === null) {
      fetch(`/api/seller/ads/${adId}/pay-afrimoney`)
        .then((res) => res.json())
        .then((data) => {
          if (data.title && !adTitle) setDisplayTitle(data.title)
          if (data.payableAmount != null && (amount === undefined || amount === null)) {
            setDisplayAmount(Number(data.payableAmount))
          }
        })
        .catch(() => {})
    }
  }, [open, adId, adTitle, amount, omPaymentUrl, omOrderId, initialTab])

  // Poll AfriMoney payment status
  const checkAfriPaymentStatus = async (silent = false): Promise<boolean> => {
    if (!silent) setIsCheckingAfri(true)
    try {
      const url = silent
        ? `/api/seller/ads/${adId}/pay-afrimoney`
        : `/api/seller/ads/${adId}/pay-afrimoney?recheck=true`
      const res = await fetch(url)
      const data = await res.json().catch(() => ({}))

      if (data.paid || data.paymentStatus === "COMPLETED") {
        stopPolling()
        setAfriState("success")
        if (onSuccess) onSuccess()
        return true
      }
      if (data.paymentStatus === "FAILED") {
        stopPolling()
        setAfriState("error")
        setAfriError(
          data.message || "AfriMoney payment was declined or failed. Please try again."
        )
        return true
      }
      return false
    } catch {
      return false
    } finally {
      if (!silent) setIsCheckingAfri(false)
    }
  }

  // Start polling every 3 seconds for up to 5 minutes (300s)
  const startAfriPolling = () => {
    stopPolling()
    setAfriPollingCountdown(AFRIMONEY_POLL_TIMEOUT_SECONDS)
    pollIntervalRef.current = setInterval(async () => {
      setAfriPollingCountdown((prev) =>
        Math.max(0, prev - AFRIMONEY_POLL_INTERVAL_MS / 1000)
      )
      const isDone = await checkAfriPaymentStatus(true)
      if (isDone) {
        stopPolling()
      }
    }, AFRIMONEY_POLL_INTERVAL_MS)

    pollTimeoutRef.current = setTimeout(() => {
      stopPolling()
      setAfriError(
        "Automatic checking paused after 5 minutes. If you already completed payment on your phone, click 'Check Status'."
      )
    }, AFRIMONEY_POLL_TIMEOUT_SECONDS * 1000)
  }

  // Initiate AfriMoney Push USSD
  const handleInitiateAfriMoney = async () => {
    const cleanPhone = phone.trim()
    if (!cleanPhone) {
      setAfriError("Please enter your Africell mobile number (e.g. 033600171)")
      return
    }

    setAfriError("")
    setAfriState("initiating")

    try {
      const res = await fetch(`/api/seller/ads/${adId}/pay-afrimoney`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: cleanPhone }),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.success) {
        setAfriState("error")
        setAfriError(data.error || data.message || "Failed to initiate AfriMoney prompt")
        return
      }

      setAfriState("waiting")
      setAfriMessage(
        data.message ||
          "Payment prompt sent to your phone! Please enter your AfriMoney PIN to confirm."
      )
      startAfriPolling()
    } catch (err: any) {
      setAfriState("error")
      setAfriError(err?.message || "Could not connect to payment gateway. Please try again.")
    }
  }

  // Handle Float Checkout (card | in-app | momo)
  const handleFloatPay = async () => {
    setFlotError("")
    if (
      flotSubType === "card" &&
      generatedFloat?.type === "card" &&
      generatedFloat.link &&
      /^https?:\/\//i.test(generatedFloat.link)
    ) {
      window.open(generatedFloat.link, "_blank", "noopener,noreferrer")
      return
    }

    if (
      flotSubType === "card" &&
      !generatedFloat &&
      flotPaymentLink &&
      /^https?:\/\//i.test(flotPaymentLink)
    ) {
      setGeneratedFloat({ type: "card", link: flotPaymentLink, code: null })
      window.open(flotPaymentLink, "_blank", "noopener,noreferrer")
      return
    }

    setFlotLoading(true)
    try {
      const res = await fetch(
        `/api/seller/ads/${adId}/verify-payment?refresh=true&paymentType=${encodeURIComponent(flotSubType)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paymentType: flotSubType }),
        }
      )
      const data = await res.json().catch(() => ({}))
      if (data.paid && onSuccess) {
        onSuccess()
        onOpenChange(false)
        return
      }
      const nextLink = data.paymentUrl || null
      const nextCode = data.paymentCode || data.flotCode || data.ussdCode || null
      if (nextLink || nextCode) {
        setGeneratedFloat({
          type: flotSubType,
          link: nextLink,
          code: nextCode,
        })
        if (flotSubType === "card" && nextLink && /^https?:\/\//i.test(nextLink)) {
          window.open(nextLink, "_blank", "noopener,noreferrer")
        }
        startFloatPolling()
      } else {
        setFlotError(data.error || "Failed to generate Float payment option. Please try again.")
      }
    } catch (err: any) {
      setFlotError(err?.message || "Payment service unavailable")
    } finally {
      setFlotLoading(false)
    }
  }

  // Initiate Orange Money WebPay for ad
  const handleInitiateOrangeMoney = async (forceNewToken = false) => {
    setOmError("")
    if (!forceNewToken && generatedOm?.paymentUrl && omState === "waiting") {
      window.open(generatedOm.paymentUrl, "_blank", "noopener,noreferrer")
      return
    }

    setOmState("initiating")
    try {
      const res = await fetch(`/api/seller/ads/${adId}/pay-orangemoney`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceNewToken }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        setOmState("error")
        setOmError(data.error || data.message || "Failed to initialize Orange Money payment")
        return
      }
      if (data.paymentStatus === "COMPLETED" || data.paid || data.payableAmount === 0) {
        setOmState("success")
        if (onSuccess) onSuccess()
        return
      }
      if (data.omPaymentUrl) {
        setGeneratedOm({
          paymentUrl: data.omPaymentUrl,
          omOrderId: data.omOrderId || null,
        })
        setOmState("waiting")
        try {
          window.open(data.omPaymentUrl, "_blank", "noopener,noreferrer")
        } catch {
          // User can click the button in modal
        }
        startOrangePolling()
      } else {
        setOmState("error")
        setOmError("No Orange Money WebPay link received. Please try again.")
      }
    } catch (err: any) {
      setOmState("error")
      setOmError(err?.message || "Could not connect to Orange Money gateway")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px] p-6">
        <DialogHeader className="space-y-1">
          <DialogTitle className="text-xl font-bold flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            Pay for Ad Campaign
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {displayTitle ? `Ad: "${displayTitle}"` : "Choose a payment method to activate your ad."}
          </DialogDescription>
        </DialogHeader>

        {/* Amount Badge Banner */}
        {displayAmount !== null && (
          <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
            <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              Total Payable Amount
            </span>
            <span className="text-lg font-black text-emerald-600 dark:text-emerald-400">
              {formatCurrency(displayAmount)}
            </span>
          </div>
        )}

        <Tabs
          value={activeTab}
          onValueChange={(val) => setActiveTab(val as "afrimoney" | "orangemoney" | "flot")}
          className="w-full mt-2"
        >
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="afrimoney" className="flex items-center gap-1 font-semibold text-xs">
              <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
              AfriMoney
            </TabsTrigger>
            <TabsTrigger value="orangemoney" className="flex items-center gap-1 font-semibold text-xs">
              <Smartphone className="w-3.5 h-3.5 text-orange-500" />
              Orange Money
            </TabsTrigger>
            <TabsTrigger value="flot" className="flex items-center gap-1 font-semibold text-xs">
              <CreditCard className="w-3.5 h-3.5 text-blue-500" />
              Float
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: AfriMoney Push USSD */}
          <TabsContent value="afrimoney" className="space-y-4 pt-3">
            {afriState === "success" ? (
              <div className="p-5 text-center rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-3">
                <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-900 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <div>
                  <h4 className="font-bold text-base text-emerald-900 dark:text-emerald-100">
                    Payment Completed!
                  </h4>
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-1">
                    Your AfriMoney transaction was successful and your ad campaign is now active.
                  </p>
                </div>
                <Button
                  onClick={() => {
                    onOpenChange(false)
                    if (onSuccess) onSuccess()
                  }}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Done
                </Button>
              </div>
            ) : afriState === "waiting" ? (
              <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-full bg-amber-100 dark:bg-amber-900 flex items-center justify-center text-amber-600 shrink-0 mt-0.5">
                    <PhoneCall className="w-4 h-4 animate-pulse" />
                  </div>
                  <div className="flex-1 text-xs">
                    <p className="font-bold text-amber-900 dark:text-amber-100 text-sm">
                      USSD Prompt Sent!
                    </p>
                    <p className="text-amber-700 dark:text-amber-300 mt-1 leading-relaxed">
                      Please check your phone screen ({phone}) and enter your AfriMoney PIN to authorize payment.
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-amber-200 dark:border-amber-800/60">
                  <div className="flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-200">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                    <span>
                      Waiting for PIN ({formatPollingCountdown(afriPollingCountdown)})...
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => checkAfriPaymentStatus(false)}
                    disabled={isCheckingAfri}
                    className="text-xs h-7 px-2 border-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 mr-1 ${isCheckingAfri ? "animate-spin" : ""}`}
                    />
                    Check Status
                  </Button>
                </div>

                {afriError && (
                  <div className="flex items-center gap-2 p-2.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-xs">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{afriError}</span>
                  </div>
                )}

                <div className="pt-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      stopPolling()
                      setAfriState("idle")
                    }}
                    className="text-xs text-muted-foreground w-full h-7"
                  >
                    Change phone number / Send again
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="text-xs text-muted-foreground leading-relaxed">
                  Enter your Africell number. A secure Push USSD prompt will pop up on your mobile handset immediately.
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground flex items-center justify-between">
                    <span>Africell Phone Number</span>
                    <span className="text-[11px] text-muted-foreground font-normal">Sierra Leone (+232)</span>
                  </label>
                  <div className="relative">
                    <Input
                      type="tel"
                      placeholder="e.g. 033xxxxxx or 077xxxxxx"
                      value={phone}
                      onChange={(e) => {
                        setPhone(e.target.value)
                        if (afriError) setAfriError("")
                      }}
                      disabled={afriState === "initiating"}
                      className="text-sm font-medium"
                    />
                  </div>
                </div>

                {afriError && (
                  <div className="flex items-center gap-2 p-2.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-xs">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{afriError}</span>
                  </div>
                )}

                <Button
                  onClick={handleInitiateAfriMoney}
                  disabled={afriState === "initiating" || !phone.trim()}
                  className="w-full bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm h-10 shadow-sm"
                >
                  {afriState === "initiating" ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Sending Push USSD to Phone...
                    </>
                  ) : (
                    <>
                      <Smartphone className="w-4 h-4 mr-2" />
                      Send USSD Payment Prompt
                    </>
                  )}
                </Button>
              </div>
            )}
          </TabsContent>

          {/* TAB 2: Orange Money WebPay */}
          <TabsContent value="orangemoney" className="space-y-4 pt-3">
            {omState === "success" ? (
              <div className="p-5 text-center rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-3">
                <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-900 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <div>
                  <h4 className="font-bold text-base text-emerald-900 dark:text-emerald-100">
                    Payment Completed!
                  </h4>
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-1">
                    Your Orange Money transaction was verified and your ad campaign is now active.
                  </p>
                </div>
                <Button
                  onClick={() => {
                    onOpenChange(false)
                    if (onSuccess) onSuccess()
                  }}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Done
                </Button>
              </div>
            ) : omState === "waiting" && generatedOm?.paymentUrl ? (
              <OrangeMoneyWaitingPanel
                title="Complete Orange Money Ad Payment"
                subtitle="Authorize the payment on Orange Money WebPay, then return here."
                paymentUrl={generatedOm.paymentUrl}
                orderRef={generatedOm.omOrderId}
                checking={isCheckingOm}
                onCheckStatus={() => checkOrangePaymentStatus(false)}
                onCancel={() => {
                  stopOrangePolling()
                  setOmState("idle")
                }}
                cancelLabel="Reset / Choose Method"
              />
            ) : (
              <div className="space-y-3">
                <OrangeMoneyCheckoutNotice compact />
                {omError && (
                  <div className="flex items-center gap-2 p-2.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-xs">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{omError}</span>
                  </div>
                )}
                <Button
                  onClick={() => handleInitiateOrangeMoney(omState === "error")}
                  disabled={omState === "initiating"}
                  className="w-full bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm h-10 shadow-sm"
                >
                  {omState === "initiating" ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Generating WebPay Link...
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-4 h-4 mr-2" />
                      Pay with Orange Money WebPay
                    </>
                  )}
                </Button>
              </div>
            )}
          </TabsContent>

          {/* TAB 3: Float Checkout */}
          <TabsContent value="flot" className="space-y-3 pt-3">
            <FloatMethodSelector
              value={flotSubType}
              onChange={(next) => {
                setFlotSubType(next)
                setGeneratedFloat(null)
                setFlotError("")
              }}
              disabled={flotLoading}
              compact
            />

            {generatedFloat && generatedFloat.type === flotSubType && (
              <FloatPaymentInstructions
                flotType={generatedFloat.type}
                paymentLink={generatedFloat.link}
                ussdCode={generatedFloat.code}
              />
            )}

            {flotError && (
              <div className="flex items-center gap-2 p-2.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-xs">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{flotError}</span>
              </div>
            )}

            <div className="space-y-2">
              {(!generatedFloat || generatedFloat.type !== flotSubType || flotSubType === "card") && (
                <Button
                  onClick={handleFloatPay}
                  disabled={flotLoading}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm h-10"
                >
                  {flotLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Generating Flot Payment...
                    </>
                  ) : flotSubType === "in-app" ? (
                    <>
                      <ExternalLink className="w-4 h-4 mr-2" />
                      Generate Flot App QR / Link
                    </>
                  ) : flotSubType === "momo" ? (
                    <>
                      <PhoneCall className="w-4 h-4 mr-2" />
                      Get Mobile Money USSD Code
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-4 h-4 mr-2" />
                      Open Flot Card Payment Portal
                    </>
                  )}
                </Button>
              )}

              <Button
                variant="outline"
                onClick={() => checkFloatPaymentStatus(false)}
                disabled={flotVerifying}
                className="w-full text-xs h-9"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1.5 ${flotVerifying ? "animate-spin" : ""}`}
                />
                Verify Float Payment Status
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

export interface PayNowButtonProps {
  adId: string
  paymentStatus?: string | null
  flotPaymentLink?: string | null
  omPaymentUrl?: string | null
  omOrderId?: string | null
  adTitle?: string
  amount?: number | null
  onStatusChanged?: () => void
  size?: "sm" | "default" | "lg"
  className?: string
}

export function PayNowButton({
  adId,
  paymentStatus,
  flotPaymentLink,
  omPaymentUrl,
  omOrderId,
  adTitle,
  amount,
  onStatusChanged,
  size = "sm",
  className = "",
}: PayNowButtonProps) {
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<"afrimoney" | "orangemoney" | "flot">("afrimoney")
  const [flotVerifying, setFlotVerifying] = useState(false)

  if (paymentStatus === "COMPLETED") {
    return null
  }

  // Quick verify outside modal
  const handleQuickVerify = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setFlotVerifying(true)
    try {
      // Check Orange Money status first
      const omRes = await fetch(`/api/seller/ads/${adId}/pay-orangemoney?recheck=true`)
      const omData = await omRes.json().catch(() => ({}))
      if (omData.paid || omData.paymentStatus === "COMPLETED") {
        if (onStatusChanged) onStatusChanged()
        alert("Payment verified successfully!")
        return
      }

      // Check AfriMoney status next (with recheck=true to recover stale/failed transactions if settled)
      const afriRes = await fetch(`/api/seller/ads/${adId}/pay-afrimoney?recheck=true`)
      const afriData = await afriRes.json().catch(() => ({}))
      if (afriData.paid) {
        if (onStatusChanged) onStatusChanged()
        alert("Payment verified successfully!")
        return
      }

      // Check Float status
      const res = await fetch(`/api/seller/ads/${adId}/verify-payment?recheck=true`)
      const data = await res.json().catch(() => ({}))
      if (data.paid) {
        if (onStatusChanged) onStatusChanged()
        alert("Payment verified successfully!")
      } else {
        alert(
          "Payment is still pending. If you just approved the transaction on your phone, please allow a few seconds and try again."
        )
      }
    } catch {
      alert("Could not verify status. Please check your internet connection.")
    } finally {
      setFlotVerifying(false)
    }
  }

  return (
    <>
      <div className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
        <Button
          size={size}
          variant="default"
          onClick={() => {
            setInitialTab("afrimoney")
            setOpen(true)
          }}
          className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs shadow-sm h-8 px-2.5 rounded-lg flex items-center gap-1"
        >
          <Smartphone className="w-3.5 h-3.5" />
          Pay with AfriMoney
        </Button>

        <Button
          size={size}
          variant="default"
          onClick={() => {
            setInitialTab("orangemoney")
            setOpen(true)
          }}
          className="bg-orange-500 hover:bg-orange-600 text-white font-medium text-xs shadow-sm h-8 px-2.5 rounded-lg flex items-center gap-1"
        >
          <Smartphone className="w-3.5 h-3.5" />
          Orange Money
        </Button>

        <Button
          size={size}
          variant="default"
          onClick={() => {
            setInitialTab("flot")
            setOpen(true)
          }}
          className="bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs shadow-sm h-8 px-2.5 rounded-lg flex items-center gap-1"
        >
          <CreditCard className="w-3.5 h-3.5" />
          Pay with Float
        </Button>

        <Button
          size="icon"
          variant="outline"
          onClick={handleQuickVerify}
          disabled={flotVerifying}
          title="Refresh / Verify payment status"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${flotVerifying ? "animate-spin text-primary" : ""}`}
          />
        </Button>
      </div>

      <AdPaymentDialog
        open={open}
        onOpenChange={setOpen}
        adId={adId}
        adTitle={adTitle}
        amount={amount}
        flotPaymentLink={flotPaymentLink}
        omPaymentUrl={omPaymentUrl}
        omOrderId={omOrderId}
        initialTab={initialTab}
        onSuccess={onStatusChanged}
      />
    </>
  )
}
