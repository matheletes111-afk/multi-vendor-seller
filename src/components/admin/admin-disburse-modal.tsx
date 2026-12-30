"use client"

import { useState, useEffect } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { formatCurrency } from "@/lib/utils"
import {
  Banknote,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Send,
  ShieldCheck,
} from "lucide-react"

export interface AdminDisburseModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
  sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
  sellerId: string
  sellerName: string
  suggestedAmount: number
  maxRemainingBalance?: number
  alreadyPaidTotal?: number
  gatewayBreakdown?: {
    afrimoney: number
    orangeMoney: number
    floatAmount: number
    other?: number
  }
  payoutRequestId?: string
  requestStatus?: string
  pendingReference?: string | null
  defaultPayoutMethod?: string
  initialExecutionMode?: "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P" | "MANUAL"
  defaultAccountSnapshot?: string
  defaultRecipientMsisdn?: string
  orderId?: string
  orderItemId?: string
  bookingId?: string
  foodOrderId?: string
}

function extractPhoneCandidate(raw?: string | null): string {
  if (!raw) return ""
  const labeled = raw.match(/(?:Mobile|Phone|Tel)\s*:\s*(\+?\d[\d\s-]{6,16})/i)
  if (labeled?.[1]) return labeled[1].replace(/[^\d+]/g, "")
  const sl = raw.match(/(?:\+?232|0)\d{8}/)
  return sl?.[0] || ""
}

function resolveInitialMethod(raw?: string): string {
  if (raw && ["AfriMoney", "Orange Money", "Bank Transfer"].includes(raw)) return raw
  const lower = (raw || "").toLowerCase()
  if (lower.includes("africell") || lower.includes("afri")) return "AfriMoney"
  if (lower.includes("orange")) return "Orange Money"
  return "Bank Transfer"
}

export function AdminDisburseModal({
  isOpen,
  onClose,
  onSuccess,
  sellerSector,
  sellerId,
  sellerName,
  suggestedAmount,
  maxRemainingBalance,
  alreadyPaidTotal,
  gatewayBreakdown,
  payoutRequestId,
  requestStatus,
  pendingReference,
  defaultPayoutMethod,
  initialExecutionMode,
  defaultAccountSnapshot,
  defaultRecipientMsisdn,
  orderId,
  orderItemId,
  bookingId,
  foodOrderId,
}: AdminDisburseModalProps) {
  const initialMethod = resolveInitialMethod(defaultPayoutMethod)
  const isCashInPending = requestStatus === "CASHIN_PENDING"

  const resolveDefaultExecMode = (
    method: string
  ): "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P" | "MANUAL" => {
    if (initialExecutionMode) return initialExecutionMode
    if (method === "AfriMoney" || isCashInPending) return "AFRIMONEY_CASHIN"
    if (method === "Orange Money") return "ORANGE_MONEY_P2P"
    return "MANUAL"
  }

  const [payoutReference, setPayoutReference] = useState("")
  const [payoutMethod, setPayoutMethod] = useState(initialMethod)
  const [executionMode, setExecutionMode] = useState<
    "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P" | "MANUAL"
  >(resolveDefaultExecMode(initialMethod))
  const [recipientMsisdn, setRecipientMsisdn] = useState(
    defaultRecipientMsisdn || extractPhoneCandidate(defaultAccountSnapshot)
  )
  const [payoutAccountSnapshot, setPayoutAccountSnapshot] = useState(defaultAccountSnapshot || "")
  const [amount, setAmount] = useState(String(suggestedAmount > 0 ? suggestedAmount : ""))
  const [adminNote, setAdminNote] = useState("")
  const [loading, setLoading] = useState(false)
  const [verifyingSubscriber, setVerifyingSubscriber] = useState(false)
  const [subscriberCheck, setSubscriberCheck] = useState<{
    ok: boolean
    fullName?: string | null
    message: string
  } | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [pendingResolution, setPendingResolution] = useState<
    "AUTO_CHECK" | "FORCE_CONFIRM_COMPLETED" | "FORCE_MARK_FAILED"
  >("AUTO_CHECK")

  useEffect(() => {
    if (isOpen) {
      const nextMethod = resolveInitialMethod(defaultPayoutMethod)
      const nextCashInPending = requestStatus === "CASHIN_PENDING"
      const nextMode: "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P" | "MANUAL" =
        initialExecutionMode ||
        (nextCashInPending
          ? nextMethod === "Orange Money"
            ? "ORANGE_MONEY_P2P"
            : "AFRIMONEY_CASHIN"
          : nextMethod === "AfriMoney"
          ? "AFRIMONEY_CASHIN"
          : nextMethod === "Orange Money"
          ? "ORANGE_MONEY_P2P"
          : "MANUAL")
      setPayoutReference("")
      setPayoutMethod(nextMethod)
      setExecutionMode(nextMode)
      setRecipientMsisdn(
        defaultRecipientMsisdn || extractPhoneCandidate(defaultAccountSnapshot)
      )
      setPayoutAccountSnapshot(defaultAccountSnapshot || "")
      setAmount(String(suggestedAmount > 0 ? suggestedAmount : ""))
      setAdminNote("")
      setSubscriberCheck(null)
      setErrorMessage(null)
      setSuccessMessage(null)
      setPendingResolution("AUTO_CHECK")
    }
  }, [
    isOpen,
    defaultPayoutMethod,
    initialExecutionMode,
    defaultAccountSnapshot,
    defaultRecipientMsisdn,
    suggestedAmount,
    requestStatus,
  ])

  const sourceWalletLabel =
    payoutMethod === "Orange Money"
      ? sellerSector === "RIDER"
        ? "Orange DELIVERY"
        : "Orange MAIN"
      : sellerSector === "RIDER"
      ? "Afri DELIVERY (123000261)"
      : "Afri MAIN (123000258)"

  const effectiveRemaining =
    typeof maxRemainingBalance === "number" ? maxRemainingBalance : suggestedAmount
  const numericAmountPreview = parseFloat(amount)
  const remainingAfterPreview =
    !isNaN(numericAmountPreview) && numericAmountPreview > 0
      ? Math.max(0, Math.round((effectiveRemaining - numericAmountPreview) * 100) / 100)
      : effectiveRemaining

  const handleVerifySubscriber = async () => {
    setErrorMessage(null)
    setSubscriberCheck(null)
    if (!recipientMsisdn.trim()) {
      setErrorMessage(
        payoutMethod === "Orange Money"
          ? "Enter a recipient Orange Money phone number to verify KYC."
          : "Enter a recipient AfriMoney phone number to verify."
      )
      return
    }
    try {
      setVerifyingSubscriber(true)
      const isOrange = payoutMethod === "Orange Money"
      const params = new URLSearchParams({
        action: isOrange ? "verify_orange_kyc" : "verify_subscriber",
        msisdn: recipientMsisdn.trim(),
        sector: sellerSector,
      })
      const res = await fetch(`/api/admin/payouts/disburse?${params.toString()}`)
      const json = await res.json()
      if (!res.ok) {
        setSubscriberCheck({
          ok: false,
          message: json.error || "Subscriber verification failed.",
        })
        return
      }
      setSubscriberCheck({
        ok: Boolean(json.success),
        fullName: json.data?.fullName || null,
        message: json.data?.message || (json.success ? "Verified" : "Verification failed"),
      })
    } catch (err: any) {
      setSubscriberCheck({
        ok: false,
        message: err?.message || "Failed to verify recipient account.",
      })
    } finally {
      setVerifyingSubscriber(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setSuccessMessage(null)

    const isAutoAfri = payoutMethod === "AfriMoney" && executionMode === "AFRIMONEY_CASHIN"
    const isAutoOrange = payoutMethod === "Orange Money" && executionMode === "ORANGE_MONEY_P2P"
    const isAutomatedTransfer = isAutoAfri || isAutoOrange

    if (
      isCashInPending &&
      pendingResolution === "FORCE_CONFIRM_COMPLETED" &&
      !payoutReference.trim()
    ) {
      setErrorMessage("Enter the actual transaction reference from the gateway portal.")
      return
    }

    if (isAutoAfri && !isCashInPending && !recipientMsisdn.trim()) {
      setErrorMessage("Recipient AfriMoney phone number is required for auto CashIn.")
      return
    }

    if (isAutoOrange && !isCashInPending && !recipientMsisdn.trim()) {
      setErrorMessage("Recipient Orange Money phone number is required for auto P2P transfer.")
      return
    }

    if (!isAutomatedTransfer && !isCashInPending && !payoutReference.trim()) {
      setErrorMessage("Transaction ID / Bank Reference Number is required for manual payout.")
      return
    }

    if (!payoutMethod.trim()) {
      setErrorMessage("Payout Method is required.")
      return
    }

    if (!payoutAccountSnapshot.trim()) {
      setErrorMessage("Recipient Account Snapshot is required.")
      return
    }

    const numericAmount = parseFloat(amount)
    if (isNaN(numericAmount) || numericAmount <= 0) {
      setErrorMessage("Please enter a valid amount greater than NLe 0.00.")
      return
    }

    if (numericAmount > effectiveRemaining + 0.01) {
      setErrorMessage(
        `Amount cannot exceed remaining balance (${formatCurrency(effectiveRemaining)}).`
      )
      return
    }

    try {
      setLoading(true)
      const res = await fetch("/api/admin/payouts/disburse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payoutRequestId,
          sellerSector,
          sellerId,
          amount: numericAmount,
          payoutMethod: payoutMethod.trim(),
          executionMode: isAutoAfri
            ? "AFRIMONEY_CASHIN"
            : isAutoOrange
            ? "ORANGE_MONEY_P2P"
            : "MANUAL",
          recipientMsisdn: isAutomatedTransfer ? recipientMsisdn.trim() : undefined,
          payoutAccountSnapshot: payoutAccountSnapshot.trim(),
          payoutReference:
            !isAutomatedTransfer || pendingResolution === "FORCE_CONFIRM_COMPLETED"
              ? payoutReference.trim()
              : undefined,
          pendingResolution:
            isCashInPending && pendingResolution !== "AUTO_CHECK"
              ? pendingResolution
              : undefined,
          adminNote: adminNote.trim() || undefined,
          orderId,
          orderItemId,
          bookingId,
          foodOrderId,
        }),
      })

      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to disburse payout")
      }

      setSuccessMessage(json.message || "Payout successfully disbursed!")
      setTimeout(() => {
        onSuccess()
        onClose()
      }, 1200)
    } catch (err: any) {
      setErrorMessage(err.message || "An unexpected error occurred while processing disbursement.")
    } finally {
      setLoading(false)
    }
  }

  const isAutoCashInSelected =
    payoutMethod === "AfriMoney" && executionMode === "AFRIMONEY_CASHIN"
  const isAutoOrangeSelected =
    payoutMethod === "Orange Money" && executionMode === "ORANGE_MONEY_P2P"
  const isAutomatedSelected = isAutoCashInSelected || isAutoOrangeSelected

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !loading && onClose()}>
      <DialogContent className="sm:max-w-lg rounded-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 bg-emerald-500/10 text-emerald-600 rounded-2xl">
              <Banknote className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-xl font-black text-slate-900 dark:text-white">
                {isCashInPending ? "Verify Pending Transfer" : "Pay Seller / Disburse Payout"}
              </DialogTitle>
              <DialogDescription className="text-xs font-semibold text-muted-foreground mt-0.5">
                Send via AfriMoney CashIn, Orange Money P2P (x-flag=1), or record a Bank / Manual transfer. You can pay full or partial amount.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          {/* Target Seller Summary Banner */}
          <div className="rounded-2xl bg-muted/40 p-3.5 border border-muted/60 space-y-1.5 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground font-semibold">Vendor:</span>
              <span className="font-bold text-slate-900 dark:text-white">{sellerName}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground font-semibold">Sector &amp; Wallet:</span>
              <span className="font-extrabold uppercase text-[10px] bg-slate-200 dark:bg-slate-800 px-2 py-0.5 rounded-full">
                {sellerSector} · {sourceWalletLabel}
              </span>
            </div>
            {typeof alreadyPaidTotal === "number" && (
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground font-semibold">Already Paid to Date:</span>
                <span className="font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                  {formatCurrency(alreadyPaidTotal)}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center pt-1 border-t border-muted">
              <span className="text-muted-foreground font-semibold">Remaining Balance:</span>
              <span className="font-black text-emerald-600 tabular-nums text-sm">
                {formatCurrency(effectiveRemaining)}
              </span>
            </div>
            {gatewayBreakdown && (
              <div className="flex flex-wrap gap-1.5 pt-1 text-[10px] font-semibold">
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                  Afri: {formatCurrency(gatewayBreakdown.afrimoney)}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800">
                  Orange: {formatCurrency(gatewayBreakdown.orangeMoney)}
                </span>
                {gatewayBreakdown.floatAmount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">
                    Float: {formatCurrency(gatewayBreakdown.floatAmount)}
                  </span>
                )}
              </div>
            )}
          </div>

          {isCashInPending && (() => {
            const isOrangePending =
              payoutMethod === "Orange Money" || executionMode === "ORANGE_MONEY_P2P"
            return (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl text-xs space-y-2">
                <p className="font-semibold">
                  {isOrangePending ? "Orange Money P2P" : "AfriMoney CashIn"} transfer{" "}
                  <span className="font-mono">{pendingReference || ""}</span> is awaiting{" "}
                  {isOrangePending ? "Orange Money" : "AfriMoney"} confirmation. Verify automatically
                  first, or resolve manually after checking the{" "}
                  {isOrangePending ? "Orange Money" : "AfriMoney"} merchant portal.
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingResolution("AUTO_CHECK")}
                    className={`py-1 px-2 rounded-lg text-[11px] font-bold border ${
                      pendingResolution === "AUTO_CHECK"
                        ? "bg-amber-600 text-white border-amber-600"
                        : "bg-white text-amber-900 border-amber-200"
                    }`}
                  >
                    Auto Verify
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingResolution("FORCE_CONFIRM_COMPLETED")}
                    className={`py-1 px-2 rounded-lg text-[11px] font-bold border ${
                      pendingResolution === "FORCE_CONFIRM_COMPLETED"
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-emerald-800 border-amber-200"
                    }`}
                  >
                    Portal Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingResolution("FORCE_MARK_FAILED")}
                    className={`py-1 px-2 rounded-lg text-[11px] font-bold border ${
                      pendingResolution === "FORCE_MARK_FAILED"
                        ? "bg-rose-600 text-white border-rose-600"
                        : "bg-white text-rose-800 border-amber-200"
                    }`}
                  >
                    Mark Failed
                  </button>
                </div>
                {pendingResolution === "FORCE_CONFIRM_COMPLETED" && (
                  <Input
                    value={payoutReference}
                    onChange={(e) => setPayoutReference(e.target.value)}
                    placeholder={
                      isOrangePending
                        ? "Enter Orange Money Transaction ID (e.g. MP... / CO...)"
                        : "Enter AfriMoney CashIn CI... receipt ID"
                    }
                    className="rounded-xl font-mono text-xs bg-white"
                    disabled={loading}
                  />
                )}
              </div>
            )
          })()}

          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl flex items-start gap-2 text-xs font-semibold animate-in fade-in">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {successMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-2xl flex items-center gap-2 text-xs font-semibold animate-in fade-in">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{successMessage}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Payout Method */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                Payout Method <span className="text-rose-500">*</span>
              </label>
              <Select
                value={payoutMethod}
                onValueChange={(val) => {
                  setPayoutMethod(val)
                  setSubscriberCheck(null)
                  if (val === "AfriMoney") setExecutionMode("AFRIMONEY_CASHIN")
                  else if (val === "Orange Money") setExecutionMode("ORANGE_MONEY_P2P")
                  else setExecutionMode("MANUAL")
                }}
                disabled={loading || isCashInPending}
              >
                <SelectTrigger className="rounded-xl text-xs font-semibold">
                  <SelectValue placeholder="Select Method" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="AfriMoney">AfriMoney</SelectItem>
                  <SelectItem value="Orange Money">Orange Money</SelectItem>
                  <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Disbursed Amount (Supports Partial Payment) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                  Pay Amount Now (SLE) <span className="text-rose-500">*</span>
                </label>
                {!isCashInPending && effectiveRemaining > 0 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setAmount(String(Math.round((effectiveRemaining / 2) * 100) / 100))}
                      className="text-[10px] font-bold text-indigo-600 hover:underline"
                    >
                      Half
                    </button>
                    <span className="text-[10px] text-muted-foreground">·</span>
                    <button
                      type="button"
                      onClick={() => setAmount(String(effectiveRemaining))}
                      className="text-[10px] font-bold text-emerald-600 hover:underline"
                    >
                      Full
                    </button>
                  </div>
                )}
              </div>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                disabled={loading || isCashInPending}
                className="rounded-xl font-black text-emerald-600 text-xs"
                required
              />
              {!isCashInPending && (
                <p className="text-[10px] text-muted-foreground font-semibold">
                  Remaining after this payment:{" "}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {formatCurrency(remainingAfterPreview)}
                  </span>
                </p>
              )}
            </div>
          </div>

          {/* AfriMoney Mode Selector */}
          {payoutMethod === "AfriMoney" && !isCashInPending && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-muted/60 border">
              <button
                type="button"
                onClick={() => setExecutionMode("AFRIMONEY_CASHIN")}
                disabled={loading}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  executionMode === "AFRIMONEY_CASHIN"
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Auto AfriMoney CashIn
              </button>
              <button
                type="button"
                onClick={() => setExecutionMode("MANUAL")}
                disabled={loading}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  executionMode === "MANUAL"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Manual Reference
              </button>
            </div>
          )}

          {/* Orange Money Mode Selector */}
          {payoutMethod === "Orange Money" && !isCashInPending && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-muted/60 border">
              <button
                type="button"
                onClick={() => setExecutionMode("ORANGE_MONEY_P2P")}
                disabled={loading}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  executionMode === "ORANGE_MONEY_P2P"
                    ? "bg-orange-500 text-white shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Auto Orange P2P (x-flag=1)
              </button>
              <button
                type="button"
                onClick={() => setExecutionMode("MANUAL")}
                disabled={loading}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  executionMode === "MANUAL"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Manual Reference
              </button>
            </div>
          )}

          {/* Automated AfriMoney CashIn / Orange Money P2P Recipient Verification */}
          {isAutomatedSelected ? (
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                {isAutoOrangeSelected ? "Recipient Orange Money Number" : "Recipient AfriMoney Number"}{" "}
                <span className="text-rose-500">*</span>
              </label>
              <div className="flex gap-2">
                <Input
                  value={recipientMsisdn}
                  onChange={(e) => {
                    setRecipientMsisdn(e.target.value)
                    setSubscriberCheck(null)
                  }}
                  placeholder={
                    isAutoOrangeSelected
                      ? "e.g. 076123456 or +23276123456"
                      : "e.g. 077123456 or +23277123456"
                  }
                  disabled={loading || isCashInPending}
                  className="rounded-xl font-mono text-xs"
                  required={!isCashInPending}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleVerifySubscriber}
                  disabled={loading || verifyingSubscriber || !recipientMsisdn.trim()}
                  className="rounded-xl text-xs font-bold shrink-0 gap-1"
                >
                  {verifyingSubscriber ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck
                      className={`w-3.5 h-3.5 ${
                        isAutoOrangeSelected ? "text-orange-600" : "text-emerald-600"
                      }`}
                    />
                  )}
                  {isAutoOrangeSelected ? "Verify KYC" : "Verify Name"}
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                {isAutoOrangeSelected
                  ? `Calls Orange Money Cellcube P2P (x-flag=1) from ${sourceWalletLabel}. (Requires ORANGEMONEY_B2C_ENABLED=true in production; otherwise use Manual Reference.)`
                  : `Calls AfriMoney CashIn/1.0 from ${sourceWalletLabel} and auto-saves the CI... receipt ID.`}
              </p>
              {subscriberCheck && (
                <div
                  className={`p-2 rounded-xl text-[11px] font-semibold border ${
                    subscriberCheck.ok
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-rose-50 border-rose-200 text-rose-700"
                  }`}
                >
                  {subscriberCheck.message}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {payoutMethod === "Orange Money" && (
                <div className="space-y-1.5 rounded-xl border border-orange-200 bg-orange-50/50 p-2.5">
                  <label className="text-[11px] font-bold text-orange-900 flex items-center gap-1">
                    Optional: Check Orange Money Recipient KYC
                  </label>
                  <div className="flex gap-2">
                    <Input
                      value={recipientMsisdn}
                      onChange={(e) => {
                        setRecipientMsisdn(e.target.value)
                        setSubscriberCheck(null)
                      }}
                      placeholder="e.g. 076123456 or +23276123456"
                      disabled={loading}
                      className="rounded-xl font-mono text-xs bg-white"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleVerifySubscriber}
                      disabled={loading || verifyingSubscriber || !recipientMsisdn.trim()}
                      className="rounded-xl text-xs font-bold shrink-0 gap-1 border-orange-300 text-orange-800 hover:bg-orange-100"
                    >
                      {verifyingSubscriber ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5 text-orange-600" />
                      )}
                      Verify KYC
                    </Button>
                  </div>
                  <p className="text-[10px] text-orange-800/80">
                    B2C transfers are manual under Orange SL terms. Verify name before sending via Orange Portal, then enter Txn ID below.
                  </p>
                  {subscriberCheck && (
                    <div
                      className={`p-2 rounded-xl text-[11px] font-semibold border ${
                        subscriberCheck.ok
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                          : "bg-rose-50 border-rose-200 text-rose-700"
                      }`}
                    >
                      {subscriberCheck.message}
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                  Transaction ID / Reference No <span className="text-rose-500">*</span>
                </label>
                <Input
                  value={payoutReference}
                  onChange={(e) => setPayoutReference(e.target.value)}
                  placeholder="e.g. OM-98472918 or Bank Ref #8273"
                  disabled={loading}
                  className="rounded-xl font-mono text-xs"
                  required
                />
                <p className="text-[10px] text-muted-foreground">
                  Enter the bank transfer slip code, Orange Money ID, or manual portal reference.
                </p>
              </div>
            </div>
          )}

          {/* Recipient Account Snapshot */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
              Recipient Account Snapshot <span className="text-rose-500">*</span>
            </label>
            <Input
              value={payoutAccountSnapshot}
              onChange={(e) => setPayoutAccountSnapshot(e.target.value)}
              placeholder="e.g. AfriMoney • +23276123456 • John Doe"
              disabled={loading}
              className="rounded-xl text-xs"
              required
            />
          </div>

          {/* Admin Note (Optional) */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Admin Note <span className="text-muted-foreground font-normal">(Optional)</span>
            </label>
            <Textarea
              value={adminNote}
              onChange={(e) => setAdminNote(e.target.value)}
              placeholder="Internal administrative note for reconciliation audit..."
              disabled={loading}
              rows={2}
              className="rounded-xl text-xs resize-none"
            />
          </div>

          <DialogFooter className="pt-2 gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={loading}
              className="rounded-xl text-xs font-bold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={loading}
              className={`rounded-xl text-xs font-bold text-white ${
                isAutoOrangeSelected
                  ? "bg-orange-500 hover:bg-orange-600"
                  : "bg-emerald-600 hover:bg-emerald-700"
              }`}
            >
              {loading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  {isAutomatedSelected ? "Sending Transfer..." : "Saving..."}
                </>
              ) : isCashInPending ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                  Verify Pending Transfer
                </>
              ) : isAutoCashInSelected ? (
                <>
                  <Send className="w-3.5 h-3.5 mr-1.5" />
                  Send AfriMoney CashIn
                </>
              ) : isAutoOrangeSelected ? (
                <>
                  <Send className="w-3.5 h-3.5 mr-1.5" />
                  Send Orange P2P (x-flag=1)
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  Confirm &amp; Record Payout
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
