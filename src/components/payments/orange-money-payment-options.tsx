"use client"

import { Button } from "@/ui/button"
import { ExternalLink, RefreshCw, ShieldCheck, X } from "lucide-react"

interface OrangeMoneyCheckoutNoticeProps {
  compact?: boolean
}

/**
 * Informative badge/box shown when the user selects Orange Money WebPay before clicking Pay.
 */
export function OrangeMoneyCheckoutNotice({ compact = false }: OrangeMoneyCheckoutNoticeProps) {
  return (
    <div
      className={`rounded-xl border border-orange-200 bg-orange-50/70 dark:bg-orange-950/20 dark:border-orange-900/50 text-orange-900 dark:text-orange-200 ${
        compact ? "p-2.5 text-xs" : "p-3.5 text-xs sm:text-sm"
      }`}
    >
      <div className="flex items-start gap-2.5">
        <div className="w-7 h-7 rounded-lg bg-orange-500 text-white flex items-center justify-center shrink-0 font-black text-xs">
          OM
        </div>
        <div className="space-y-1">
          <p className="font-bold text-orange-950 dark:text-orange-100">
            Pay securely with Orange Money WebPay
          </p>
          <p className="text-[11px] leading-relaxed text-orange-800/90 dark:text-orange-200/80">
            You will be redirected to Orange Money&apos;s secure payment page to enter your Orange number and confirm with an OTP code. Payment status updates automatically.
          </p>
        </div>
      </div>
    </div>
  )
}

interface OrangeMoneyWaitingPanelProps {
  title?: string
  subtitle?: string
  paymentUrl: string
  orderRef?: string | null
  checking?: boolean
  onOpenPaymentPage?: () => void
  onCheckStatus: () => void
  onCancel: () => void
  cancelLabel?: string
}

/**
 * Reusable waiting/polling panel after creating an Orange Money WebPay session.
 */
export function OrangeMoneyWaitingPanel({
  title = "Complete Orange Money Payment",
  subtitle = "Finish authorizing your payment in the Orange Money WebPay tab, then return here.",
  paymentUrl,
  orderRef,
  checking = false,
  onOpenPaymentPage,
  onCheckStatus,
  onCancel,
  cancelLabel = "Cancel Payment",
}: OrangeMoneyWaitingPanelProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-500 text-white flex items-center justify-center font-black text-sm shrink-0">
            OM
          </div>
          <div>
            <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white leading-tight">
              {title}
            </h3>
            {orderRef ? (
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Ref: {orderRef}
              </p>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
          aria-label={cancelLabel}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        {subtitle}
      </p>

      <div className="rounded-xl border border-orange-200 bg-orange-50/70 dark:bg-orange-950/20 p-3 space-y-2">
        <div className="flex items-center gap-2 text-xs font-bold text-orange-800 dark:text-orange-200">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>Orange Money WebPay Link Ready (valid ~10 mins)</span>
        </div>
        <a
          href={paymentUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onOpenPaymentPage?.()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-sm py-2.5 px-4 transition-colors"
        >
          <span>Open Orange Money Payment Page</span>
          <ExternalLink className="w-4 h-4" />
        </a>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <Button
          type="button"
          onClick={onCheckStatus}
          disabled={checking}
          className="flex-1 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl"
        >
          <RefreshCw className={`w-4 h-4 mr-2 ${checking ? "animate-spin" : ""}`} />
          {checking ? "Checking..." : "I Have Paid • Check Status"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={checking}
          className="rounded-xl"
        >
          {cancelLabel}
        </Button>
      </div>
    </div>
  )
}
