"use client"

import { useEffect, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { formatCurrency, formatDate } from "@/lib/utils"
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Clock,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react"

interface SellerTransactionsData {
  sellerId: string
  sellerSector: string
  sellerName: string
  totalEarned: number
  alreadyPaidTotal: number
  inFlightReservedTotal?: number
  remainingBalance: number
  gatewayBreakdown: {
    afrimoney: number
    orangeMoney: number
    floatAmount: number
    codAmount: number
    otherAmount?: number
    total: number
  }
  payouts: Array<{
    id: string
    amount: number
    status: string
    payoutMethod: string
    payoutChannel: string | null
    transferMode: "AUTO_AFRI" | "AUTO_ORANGE" | "MANUAL"
    transferModeLabel: string
    sourceBucket: string | null
    sourceWallet: string | null
    payoutReference: string | null
    payoutAccountSnapshot: string | null
    sellerNote: string | null
    adminNote: string | null
    initiatedByLabel: string
    requestedAt: string
    disbursedAt: string | null
  }>
  balanceTxns: Array<{
    id: string
    amount: number
    kind: string
    reason: string
    note: string | null
    refId: string | null
    createdAt: string
  }>
  walletSplits: Array<{
    id: string
    bucket: string
    gateway: string
    sourceType: string
    entityRef: string
    grossAmount: number
    splitAmount: number
    settlementState: string
    payoutChannel: string | null
    transferRef: string | null
    sweepRef: string | null
    triggerMode: "AUTO_CRON" | "MANUAL_SWEEP" | "AUTO_P2P" | "MANUAL_PAYOUT" | "PENDING"
    triggerLabel: string
    note: string | null
    createdAt: string
    disbursedAt: string | null
  }>
}

export interface AdminSellerTransactionsModalProps {
  isOpen: boolean
  onClose: () => void
  sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
  sellerId: string
  sellerName: string
}

export function AdminSellerTransactionsModal({
  isOpen,
  onClose,
  sellerSector,
  sellerId,
  sellerName,
}: AdminSellerTransactionsModalProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<SellerTransactionsData | null>(null)
  const [tab, setTab] = useState<"PAYOUTS" | "LEDGER" | "WALLET_SPLITS">("PAYOUTS")

  const load = async () => {
    try {
      setLoading(true)
      setError(null)
      const params = new URLSearchParams({ sellerSector, sellerId })
      const res = await fetch(`/api/admin/payouts/seller-transactions?${params.toString()}`, {
        cache: "no-store",
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Failed to load seller transactions.")
      }
      setData(json.data)
    } catch (err: any) {
      setError(err?.message || "Could not load transactions.")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (isOpen && sellerId) {
      setTab("PAYOUTS")
      load()
    }
  }, [isOpen, sellerSector, sellerId])

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div>
              <DialogTitle className="text-lg sm:text-xl font-black flex items-center gap-2">
                <Wallet className="w-5 h-5 text-indigo-600" />
                {sellerName} — All Transactions
              </DialogTitle>
              <DialogDescription className="text-xs mt-0.5">
                Shows all payouts, manual vs automatic transfers, order credits, and cron wallet splits.
              </DialogDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={load}
              disabled={loading}
              className="h-8 rounded-xl text-xs font-semibold gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </DialogHeader>

        {loading && !data ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            <span>Loading transactions...</span>
          </div>
        ) : error ? (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
            {error}
          </div>
        ) : data ? (
          <div className="space-y-4">
            {/* Simple Top Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-2xl border bg-slate-50 dark:bg-slate-900/50 p-3">
                <p className="text-[10px] font-bold uppercase text-muted-foreground">Total Earned</p>
                <p className="text-lg font-black text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(data.totalEarned)}
                </p>
              </div>
              <div className="rounded-2xl border bg-emerald-50/70 dark:bg-emerald-950/20 p-3">
                <p className="text-[10px] font-bold uppercase text-emerald-700">Already Paid</p>
                <p className="text-lg font-black text-emerald-700 tabular-nums">
                  {formatCurrency(data.alreadyPaidTotal)}
                </p>
              </div>
              <div className="rounded-2xl border bg-amber-50/70 dark:bg-amber-950/20 p-3">
                <p className="text-[10px] font-bold uppercase text-amber-800">Remaining to Pay</p>
                <p className="text-lg font-black text-amber-700 tabular-nums">
                  {formatCurrency(data.remainingBalance)}
                </p>
                <p className="text-[10px] text-amber-900/80 mt-0.5">
                  Afri: {formatCurrency(data.gatewayBreakdown.afrimoney)} • Orange:{" "}
                  {formatCurrency(data.gatewayBreakdown.orangeMoney)} • Float:{" "}
                  {formatCurrency(data.gatewayBreakdown.floatAmount)}
                  {(data.gatewayBreakdown.otherAmount ?? 0) > 0.01
                    ? ` • Other: ${formatCurrency(data.gatewayBreakdown.otherAmount!)}`
                    : ""}
                </p>
                {(data.inFlightReservedTotal ?? 0) > 0.01 && (
                  <p className="text-[10px] font-semibold text-amber-800 mt-0.5">
                    Pending verification: {formatCurrency(data.inFlightReservedTotal!)}
                  </p>
                )}
              </div>
            </div>

            {/* Inner Tabs */}
            <div className="flex flex-wrap gap-1.5 p-1 bg-muted/60 rounded-2xl w-fit">
              <button
                type="button"
                onClick={() => setTab("PAYOUTS")}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  tab === "PAYOUTS"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Payouts Paid ({data.payouts.length})
              </button>
              <button
                type="button"
                onClick={() => setTab("LEDGER")}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  tab === "LEDGER"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Balance History ({data.balanceTxns.length})
              </button>
              <button
                type="button"
                onClick={() => setTab("WALLET_SPLITS")}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  tab === "WALLET_SPLITS"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Cron &amp; Wallet Splits ({data.walletSplits.length})
              </button>
            </div>

            {/* Tab 1: Payouts (Manual vs Auto CashIn vs Auto Orange P2P) */}
            {tab === "PAYOUTS" && (
              <div className="rounded-2xl border overflow-hidden">
                {data.payouts.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground">
                    No payouts recorded for this seller yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/30 text-[10px] font-bold uppercase text-muted-foreground">
                        <tr>
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-4">How Paid (Manual / Auto)</th>
                          <th className="py-2.5 px-4">Reference</th>
                          <th className="py-2.5 px-4">By</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {data.payouts.map((p) => (
                          <tr key={p.id} className="hover:bg-muted/10">
                            <td className="py-2.5 px-4 text-[11px] text-muted-foreground whitespace-nowrap">
                              {formatDate(p.disbursedAt || p.requestedAt)}
                            </td>
                            <td className="py-2.5 px-4 space-y-1">
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-bold ${
                                  p.transferMode === "AUTO_AFRI"
                                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                    : p.transferMode === "AUTO_ORANGE"
                                    ? "border-orange-300 bg-orange-50 text-orange-800"
                                    : "border-slate-300 bg-slate-50 text-slate-800"
                                }`}
                              >
                                {p.transferModeLabel}
                              </Badge>
                              {p.adminNote && (
                                <p className="text-[10px] text-muted-foreground max-w-xs truncate" title={p.adminNote}>
                                  {p.adminNote}
                                </p>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-[11px]">
                              {p.payoutReference || "—"}
                            </td>
                            <td className="py-2.5 px-4 text-[11px] text-muted-foreground">
                              {p.initiatedByLabel}
                            </td>
                            <td className="py-2.5 px-4">
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-bold ${
                                  p.status === "DISBURSED"
                                    ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                    : p.status === "PENDING" || p.status === "CASHIN_PENDING"
                                    ? "border-amber-300 bg-amber-50 text-amber-800"
                                    : "border-rose-300 bg-rose-50 text-rose-700"
                                }`}
                              >
                                {p.status}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-4 text-right font-black tabular-nums">
                              {formatCurrency(p.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Balance History (Order Earnings & Payout Debits) */}
            {tab === "LEDGER" && (
              <div className="rounded-2xl border overflow-hidden">
                {data.balanceTxns.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground">
                    No balance transactions recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/30 text-[10px] font-bold uppercase text-muted-foreground">
                        <tr>
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-4">Type</th>
                          <th className="py-2.5 px-4">Details</th>
                          <th className="py-2.5 px-4 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {data.balanceTxns.map((t) => {
                          const isCredit = t.kind === "CREDIT"
                          return (
                            <tr key={t.id} className="hover:bg-muted/10">
                              <td className="py-2.5 px-4 text-[11px] text-muted-foreground whitespace-nowrap">
                                {formatDate(t.createdAt)}
                              </td>
                              <td className="py-2.5 px-4">
                                <Badge
                                  variant="outline"
                                  className={`text-[10px] font-bold ${
                                    isCredit
                                      ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                      : "border-rose-300 bg-rose-50 text-rose-700"
                                  }`}
                                >
                                  {t.reason.replace(/_/g, " ")}
                                </Badge>
                              </td>
                              <td className="py-2.5 px-4 text-[11px] text-muted-foreground">
                                {t.note || t.refId || "—"}
                              </td>
                              <td className="py-2.5 px-4 text-right font-black tabular-nums whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1 ${
                                    isCredit ? "text-emerald-700" : "text-rose-600"
                                  }`}
                                >
                                  {isCredit ? (
                                    <ArrowDownLeft className="w-3.5 h-3.5" />
                                  ) : (
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                  )}
                                  {isCredit ? "+" : "−"}
                                  {formatCurrency(t.amount)}
                                </span>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Tab 3: Cron & Wallet Splits (Auto Cron vs Manual Sweep vs Payout) */}
            {tab === "WALLET_SPLITS" && (
              <div className="rounded-2xl border overflow-hidden">
                {data.walletSplits.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground">
                    No wallet split entries found for this seller.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/30 text-[10px] font-bold uppercase text-muted-foreground">
                        <tr>
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-4">Wallet &amp; Gateway</th>
                          <th className="py-2.5 px-4">Transfer Mode (Cron / Manual)</th>
                          <th className="py-2.5 px-4">Order / Ref</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {data.walletSplits.map((s) => (
                          <tr key={s.id} className="hover:bg-muted/10">
                            <td className="py-2.5 px-4 text-[11px] text-muted-foreground whitespace-nowrap">
                              {formatDate(s.disbursedAt || s.createdAt)}
                            </td>
                            <td className="py-2.5 px-4">
                              <span className="font-bold text-[11px]">{s.bucket}</span>{" "}
                              <span className="text-[10px] text-muted-foreground">({s.gateway})</span>
                            </td>
                            <td className="py-2.5 px-4">
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-bold ${
                                  s.triggerMode === "AUTO_CRON"
                                    ? "border-sky-300 bg-sky-50 text-sky-800"
                                    : s.triggerMode === "AUTO_P2P"
                                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                    : s.triggerMode === "MANUAL_SWEEP" || s.triggerMode === "MANUAL_PAYOUT"
                                    ? "border-indigo-300 bg-indigo-50 text-indigo-800"
                                    : "border-slate-300 bg-slate-50 text-slate-700"
                                }`}
                              >
                                {s.triggerMode === "AUTO_CRON" && <Clock className="w-3 h-3 mr-1" />}
                                {s.triggerMode === "MANUAL_PAYOUT" && <Banknote className="w-3 h-3 mr-1" />}
                                {s.triggerLabel}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-4 font-mono text-[10px] text-muted-foreground">
                              {s.transferRef || s.sweepRef || s.entityRef}
                            </td>
                            <td className="py-2.5 px-4">
                              <Badge variant="outline" className="text-[10px]">
                                {s.settlementState}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-4 text-right font-black tabular-nums">
                              {formatCurrency(s.splitAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
