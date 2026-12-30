"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { CustomerSubnav } from "./customer-subnav"
import {
  Megaphone,
  Send,
  Users,
  CheckCircle2,
  AlertCircle,
  Tag,
  ClipboardList,
  MessageSquare,
  Sparkles,
  Bell,
  StopCircle,
} from "lucide-react"

type CampaignType = "MESSAGE" | "OFFER" | "SURVEY" | "ANNOUNCEMENT"
type AudienceType = "ALL" | "VERIFIED_ONLY" | "ACTIVE_BUYERS" | "NO_ORDERS_YET"

const STARTER_TEMPLATES: Record<
  CampaignType,
  { label: string; subject: string; message: string; ctaText: string; ctaUrl: string }
> = {
  MESSAGE: {
    label: "Friendly Message",
    subject: "Thank you for shopping with MEEEM!",
    message:
      "We hope you are having a great week!\n\nNew products, fresh restaurant meals, and reliable local services are ready for you on MEEEM.\n\nIf you ever need help with an order, just reply to this email or open Support in the app.",
    ctaText: "Browse MEEEM Now",
    ctaUrl: "https://meeemsl.com/browse",
  },
  OFFER: {
    label: "Special Offer / Promo",
    subject: "Special Offer Just For You on MEEEM!",
    message:
      "Good news! We have new discounts and great deals waiting for you across electronics, fashion, food, and hotels.\n\nOpen MEEEM today to grab these limited-time savings before they run out.",
    ctaText: "See Today's Deals",
    ctaUrl: "https://meeemsl.com/browse",
  },
  SURVEY: {
    label: "Quick Customer Survey",
    subject: "Got 1 minute? Tell us how we can serve you better",
    message:
      "Your opinion matters to us at MEEEM.\n\nWe want to make shopping, food delivery, and hotel booking even easier for you. Please take 1 minute to answer a few short questions and share your feedback.",
    ctaText: "Start Quick Survey",
    ctaUrl: "https://meeemsl.com/support",
  },
  ANNOUNCEMENT: {
    label: "Blank / Custom Update",
    subject: "",
    message: "",
    ctaText: "",
    ctaUrl: "",
  },
}

const AUDIENCE_OPTIONS: Array<{ id: AudienceType; title: string; simpleExplain: string }> = [
  {
    id: "ALL",
    title: "All Registered Customers",
    simpleExplain: "Sends to every customer who has an email address.",
  },
  {
    id: "VERIFIED_ONLY",
    title: "Verified Email Customers",
    simpleExplain: "Sends only to customers who already confirmed their email.",
  },
  {
    id: "ACTIVE_BUYERS",
    title: "Customers Who Have Ordered Before",
    simpleExplain: "Great for thank-you messages, repeat offers, and feedback surveys.",
  },
  {
    id: "NO_ORDERS_YET",
    title: "Customers Who Haven't Ordered Yet",
    simpleExplain: "Great for sending a welcome offer to help them place their first order.",
  },
]

export function EmailBoostClient() {
  const [campaignType, setCampaignType] = useState<CampaignType>("MESSAGE")
  const [audience, setAudience] = useState<AudienceType>("ALL")
  const [subject, setSubject] = useState(STARTER_TEMPLATES.MESSAGE.subject)
  const [message, setMessage] = useState(STARTER_TEMPLATES.MESSAGE.message)
  const [ctaText, setCtaText] = useState(STARTER_TEMPLATES.MESSAGE.ctaText)
  const [ctaUrl, setCtaUrl] = useState(STARTER_TEMPLATES.MESSAGE.ctaUrl)
  const [sendInAppNotification, setSendInAppNotification] = useState(true)

  const [previewLoading, setPreviewLoading] = useState(false)
  const [reachableCount, setReachableCount] = useState(0)
  const [totalCustomers, setTotalCustomers] = useState(0)
  const [sampleRecipients, setSampleRecipients] = useState<
    Array<{ id: string; name: string | null; email: string | null }>
  >([])

  const [sending, setSending] = useState(false)
  const [progress, setProgress] = useState({ sent: 0, failed: 0, inApp: 0, total: 0 })
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null)
  const stopRequestedRef = useRef(false)
  const abortControllerRef = useRef<AbortController | null>(null)

  const loadAudiencePreview = useCallback(async () => {
    setPreviewLoading(true)
    try {
      const res = await fetch(`/api/admin/customers/email-boost?audience=${audience}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setReachableCount(data.total || 0)
        setTotalCustomers(data.totalCustomers || 0)
        setSampleRecipients(data.recipients || [])
      }
    } finally {
      setPreviewLoading(false)
    }
  }, [audience])

  useEffect(() => {
    loadAudiencePreview()
  }, [loadAudiencePreview])

  const applyTemplate = (type: CampaignType) => {
    setCampaignType(type)
    const tpl = STARTER_TEMPLATES[type]
    setSubject(tpl.subject)
    setMessage(tpl.message)
    setCtaText(tpl.ctaText)
    setCtaUrl(tpl.ctaUrl)
    setBanner(null)
  }

  const handleStopSending = () => {
    stopRequestedRef.current = true
    abortControllerRef.current?.abort()
  }

  const handleSendBoost = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!subject.trim() || !message.trim()) {
      setBanner({ type: "error", text: "Please fill in both the Email Subject and Message." })
      return
    }
    if (reachableCount === 0) {
      setBanner({ type: "error", text: "There are no customers with an email in this group." })
      return
    }

    stopRequestedRef.current = false
    setSending(true)
    setBanner(null)
    setProgress({ sent: 0, failed: 0, inApp: 0, total: reachableCount })

    let offset = 0
    let totalSent = 0
    let totalFailed = 0
    let totalInApp = 0
    const batchSize = 15

    try {
      while (!stopRequestedRef.current) {
        const controller = new AbortController()
        abortControllerRef.current = controller

        const res = await fetch("/api/admin/customers/email-boost", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audience,
            campaignType,
            subject: subject.trim(),
            message: message.trim(),
            ctaText: ctaText.trim(),
            ctaUrl: ctaUrl.trim(),
            sendInAppNotification,
            offset,
            limit: batchSize,
          }),
        })
        const data = await res.json()
        if (!res.ok) {
          setBanner({ type: "error", text: data?.error || "Could not finish sending emails." })
          break
        }

        totalSent += data.sent || 0
        totalFailed += data.failed || 0
        totalInApp += data.inAppNotified || 0
        setProgress({
          sent: totalSent,
          failed: totalFailed,
          inApp: totalInApp,
          total: data.totalEligible || reachableCount,
        })

        if (stopRequestedRef.current) {
          setBanner({
            type: "error",
            text: `Stopped early. Sent ${totalSent} email(s)${
              totalInApp > 0 ? ` & ${totalInApp} in-app notification(s)` : ""
            } before stopping.`,
          })
          break
        }

        if (!data.hasMore || data.nextOffset == null) {
          setBanner({
            type: "success",
            text: `Done! Sent ${totalSent} email(s)${
              totalInApp > 0 ? ` and ${totalInApp} in-app notification(s)` : ""
            }${totalFailed > 0 ? ` (${totalFailed} failed)` : ""}.`,
          })
          break
        }
        offset = data.nextOffset
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setBanner({
          type: "error",
          text: `Sending stopped. Completed ${totalSent} email(s) so far.`,
        })
      } else {
        setBanner({ type: "error", text: err?.message || "Network error while sending emails." })
      }
    } finally {
      abortControllerRef.current = null
      setSending(false)
    }
  }

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight flex items-center gap-2">
          <Megaphone className="h-7 w-7 text-blue-600" />
          General Customer Email Boost
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Send a friendly message, special offer, or quick survey to your customers by email and in-app alert in a few simple steps.
        </p>
      </div>

      <CustomerSubnav />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Main Simple Composer */}
        <form onSubmit={handleSendBoost} className="lg:col-span-8 space-y-5">
          {/* Step 1: Pick Email Type */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Step 1: Choose What You Want to Send</CardTitle>
              <CardDescription className="text-xs">
                Pick a ready-made starter below, or start with a blank message. You can edit every word.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {(
                [
                  { id: "MESSAGE", title: "Message", icon: MessageSquare },
                  { id: "OFFER", title: "Special Offer", icon: Tag },
                  { id: "SURVEY", title: "Survey", icon: ClipboardList },
                  { id: "ANNOUNCEMENT", title: "Blank Custom", icon: Sparkles },
                ] as const
              ).map((item) => {
                const Icon = item.icon
                const active = campaignType === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={sending}
                    onClick={() => applyTemplate(item.id)}
                    className={`rounded-xl border p-3 text-left transition-all flex flex-col gap-1.5 ${
                      active
                        ? "border-blue-600 bg-blue-50 text-blue-900 dark:bg-blue-950/40 dark:text-blue-200 ring-1 ring-blue-600"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <Icon className="h-4 w-4 text-blue-600" />
                    <span className="text-xs font-bold">{item.title}</span>
                  </button>
                )
              })}
            </CardContent>
          </Card>

          {/* Step 2: Choose Audience */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Step 2: Choose Who Should Receive This Email</CardTitle>
              <CardDescription className="text-xs">
                Select which group of registered customers should get this message.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {AUDIENCE_OPTIONS.map((opt) => {
                const active = audience === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={sending}
                    onClick={() => setAudience(opt.id)}
                    className={`rounded-xl border p-3 text-left transition-all space-y-1 ${
                      active
                        ? "border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 ring-1 ring-blue-600"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <div className="text-xs font-bold text-foreground">{opt.title}</div>
                    <div className="text-[11px] text-muted-foreground leading-relaxed">
                      {opt.simpleExplain}
                    </div>
                  </button>
                )
              })}
            </CardContent>
          </Card>

          {/* Step 3: Write Simple Message */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Step 3: Write Your Subject &amp; Message</CardTitle>
              <CardDescription className="text-xs">
                Use clear, everyday words so every customer understands easily.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="boost-subject">Email Subject Line</Label>
                <Input
                  id="boost-subject"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Write a short, clear subject..."
                  disabled={sending}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="boost-message">Message Body</Label>
                <Textarea
                  id="boost-message"
                  rows={6}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Write your message, offer details, or survey invitation here..."
                  disabled={sending}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border bg-muted/20 p-3">
                <div className="space-y-1.5">
                  <Label htmlFor="boost-cta-text" className="text-xs">
                    Button Text (Optional — for Offers or Surveys)
                  </Label>
                  <Input
                    id="boost-cta-text"
                    value={ctaText}
                    onChange={(e) => setCtaText(e.target.value)}
                    placeholder="Example: Shop Now or Open Survey"
                    disabled={sending}
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="boost-cta-url" className="text-xs">
                    Button Link URL (Optional)
                  </Label>
                  <Input
                    id="boost-cta-url"
                    value={ctaUrl}
                    onChange={(e) => setCtaUrl(e.target.value)}
                    placeholder="https://meeemsl.com/browse"
                    disabled={sending}
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border bg-blue-50/50 dark:bg-blue-950/20 border-blue-200 dark:border-blue-900 p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendInAppNotification}
                  onChange={(e) => setSendInAppNotification(e.target.checked)}
                  disabled={sending}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <span className="space-y-0.5">
                  <span className="font-bold text-foreground flex items-center gap-1.5">
                    <Bell className="h-3.5 w-3.5 text-blue-600" />
                    Also send In-App Notification &amp; Phone Push Alert along with Email
                  </span>
                  <span className="block text-muted-foreground">
                    Customers will receive this message in their email inbox AND see it inside the MEEEM website &amp; mobile app notification bell.
                  </span>
                </span>
              </label>

              {sending && (
                <div className="rounded-lg border bg-blue-50 p-3 space-y-2">
                  <div className="flex justify-between text-xs font-semibold text-blue-900">
                    <span>
                      Sending emails{sendInAppNotification ? " + in-app alerts" : ""} safely in batches...
                    </span>
                    <span>
                      {progress.sent + progress.failed} / {progress.total || reachableCount}
                      {progress.inApp > 0 ? ` (${progress.inApp} in-app)` : ""}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-blue-200 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((progress.sent + progress.failed) /
                              Math.max(1, progress.total || reachableCount)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {banner && (
                <div
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium ${
                    banner.type === "success"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-rose-200 bg-rose-50 text-rose-800"
                  }`}
                >
                  {banner.type === "success" ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{banner.text}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="submit"
                  disabled={sending || previewLoading || reachableCount === 0}
                  className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white font-bold px-6"
                >
                  <Send className="h-4 w-4 mr-2" />
                  {sending
                    ? "Sending Boost..."
                    : `Send Boost to ${reachableCount.toLocaleString()} Customer(s)`}
                </Button>

                {sending && (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={handleStopSending}
                    className="w-full sm:w-auto font-bold"
                  >
                    <StopCircle className="h-4 w-4 mr-2" />
                    Stop Sending
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </form>

        {/* Right Side: Live Summary & Preview */}
        <aside className="lg:col-span-4 space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="h-4 w-4 text-blue-600" />
                Who Will Receive This
              </CardTitle>
              <CardDescription className="text-xs">
                Live count from your registered customers.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 p-4 text-center">
                <div className="text-3xl font-black text-blue-700 dark:text-blue-300">
                  {previewLoading ? "..." : reachableCount.toLocaleString()}
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  Customers with email in this group (out of {totalCustomers.toLocaleString()} total registered)
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-foreground">Sample Recipients:</div>
                {sampleRecipients.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No recipients in this group yet.</p>
                ) : (
                  <div className="max-h-60 overflow-y-auto divide-y rounded-lg border text-xs">
                    {sampleRecipients.slice(0, 12).map((r) => (
                      <div key={r.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <span className="font-medium truncate">{r.name || "Customer"}</span>
                        <span className="text-muted-foreground truncate">{r.email}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Email Preview</CardTitle>
            </CardHeader>
            <CardContent className="text-xs space-y-2">
              <div className="rounded-lg border p-3 space-y-2 bg-white dark:bg-slate-950">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-blue-700">MEEEM Marketplace</span>
                  <Badge variant="outline" className="text-[10px]">
                    {STARTER_TEMPLATES[campaignType].label}
                  </Badge>
                </div>
                <div className="font-bold text-sm text-foreground">
                  {subject || "(Your subject line will appear here)"}
                </div>
                <p className="text-muted-foreground whitespace-pre-line leading-relaxed">
                  {message || "(Your message will appear here)"}
                </p>
                {ctaText && ctaUrl && (
                  <div className="pt-1">
                    <span className="inline-block rounded-lg bg-blue-600 text-white px-3 py-1.5 font-semibold text-[11px]">
                      {ctaText}
                    </span>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  )
}
