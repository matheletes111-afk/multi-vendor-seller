"use client"

import { useCallback, useEffect, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { formatCurrency, formatDate } from "@/lib/utils"
import {
  ArrowRightLeft,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Truck,
  Wallet,
} from "lucide-react"

type BucketSummary = {
  bucket: "MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY"
  walletMsisdn: string
  netLiveTotal: number
  allocated: number
  readyForSweep: number
  swept: number
  disbursed: number
  directRevenue: number
  codTestOnly: number
  entryCount: number
}

type SplitEntry = {
  id: string
  bucket: "MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY"
  gateway: string
  sourceType: string
  entityId: string
  entityRef: string | null
  grossAmount: number
  splitAmount: number
  isAdjustment: boolean
  walletAccountNumber: string | null
  settlementState: string
  payoutChannel: string | null
  transferRef: string | null
  note: string | null
  createdAt: string
  sweepBatch?: {
    sweepRef: string
    mode: string
    externalTransferId: string | null
  } | null
}

type SweepBatch = {
  id: string
  sweepRef: string
  fromBucket: string
  toBucket: string
  fromWallet: string
  toWallet: string
  gateway: string
  totalAmount: number
  entryCount: number
  mode: string
  externalTransferId: string | null
  status: string
  note: string | null
  createdAt: string
}

type WalletBalanceInfo = {
  walletRole: string
  msisdn: string
  configured: boolean
  ok: boolean
  balance: number | null
  frozenBalance?: number | null
  message?: string
}

const BUCKET_META: Record<
  BucketSummary["bucket"],
  { title: string; subtitle: string; colorClass: string }
> = {
  MAIN: {
    title: "MAIN (Checkout & Sellers)",
    subtitle: "Receives customer payments & pays sellers",
    colorClass: "border-l-blue-500 from-blue-500/10",
  },
  PRIVATE: {
    title: "PRIVATE (Commission)",
    subtitle: "Platform % commission minus coupons absorbed",
    colorClass: "border-l-indigo-500 from-indigo-500/10",
  },
  GENERAL: {
    title: "GENERAL (Subscriptions & Ads)",
    subtitle: "100% direct revenue from seller plans & ads",
    colorClass: "border-l-amber-500 from-amber-500/10",
  },
  DELIVERY: {
    title: "DELIVERY (Rider Pool)",
    subtitle: "Product & Food delivery fees for rider payouts",
    colorClass: "border-l-emerald-500 from-emerald-500/10",
  },
}

export function AdminPlatformSplitsPanel({ onDataChanged }: { onDataChanged?: () => void }) {
  const [loading, setLoading] = useState(true)
  const [gatewayFilter, setGatewayFilter] = useState<string>("ALL")
  const [bucketFilter, setBucketFilter] = useState<string>("ALL")
  const [stateFilter, setStateFilter] = useState<string>("ALL")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [buckets, setBuckets] = useState<BucketSummary[]>([])
  const [entries, setEntries] = useState<SplitEntry[]>([])
  const [recentSweeps, setRecentSweeps] = useState<SweepBatch[]>([])
  const [walletBalances, setWalletBalances] = useState<Record<string, WalletBalanceInfo> | null>(
    null
  )
  const [checkingBalances, setCheckingBalances] = useState(false)
  const [backfilling, setBackfilling] = useState(false)
  const [statusMessage, setStatusMessage] = useState<{
    text: string
    isError?: boolean
  } | null>(null)

  const [sweepModal, setSweepModal] = useState<{
    open: boolean
    toBucket: "PRIVATE" | "DELIVERY" | "ALL"
  }>({ open: false, toBucket: "ALL" })
  const [sweepMode, setSweepMode] = useState<"C2C_API" | "MANUAL">("C2C_API")
  const [sweepTransferRef, setSweepTransferRef] = useState("")
  const [sweepPrivateRef, setSweepPrivateRef] = useState("")
  const [sweepDeliveryRef, setSweepDeliveryRef] = useState("")
  const [sweepNote, setSweepNote] = useState("")
  const [sweeping, setSweeping] = useState(false)

  const loadSplits = useCallback(
    async (withBalances = false) => {
      try {
        if (withBalances) setCheckingBalances(true)
        else setLoading(true)

        const params = new URLSearchParams({
          gateway: gatewayFilter,
          bucket: bucketFilter,
          state: stateFilter,
          page: String(page),
          limit: "25",
        })
        if (withBalances) params.set("includeBalances", "true")

        const res = await fetch(`/api/admin/payouts/splits?${params.toString()}`)
        const json = await res.json()
        if (json.success && json.data) {
          setBuckets(json.data.buckets || [])
          setEntries(json.data.entries || [])
          setRecentSweeps(json.data.recentSweeps || [])
          setTotalPages(json.data.pagination?.totalPages || 1)
          if (json.data.walletBalances) {
            setWalletBalances(json.data.walletBalances)
          }
        }
      } catch (err) {
        console.error("Failed to fetch split ledger:", err)
      } finally {
        setLoading(false)
        setCheckingBalances(false)
      }
    },
    [gatewayFilter, bucketFilter, stateFilter, page]
  )

  useEffect(() => {
    loadSplits(false)
  }, [loadSplits])

  const handleExecuteSweep = async () => {
    if (sweepMode === "MANUAL") {
      if (sweepModal.toBucket === "ALL" && !sweepPrivateRef.trim() && !sweepDeliveryRef.trim()) {
        setStatusMessage({
          text: "Manual sweep requires at least one real AfriMoney C2C reference (e.g. PP...).",
          isError: true,
        })
        return
      }
      if (sweepModal.toBucket !== "ALL" && !sweepTransferRef.trim()) {
        setStatusMessage({
          text: `Manual sweep for ${sweepModal.toBucket} requires the AfriMoney C2C reference (e.g. PP...).`,
          isError: true,
        })
        return
      }
    }
    setSweeping(true)
    setStatusMessage(null)
    try {
      const res = await fetch("/api/admin/payouts/sweep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toBucket: sweepModal.toBucket,
          mode: sweepMode,
          externalTransferId:
            sweepMode === "MANUAL" && sweepModal.toBucket !== "ALL"
              ? sweepTransferRef.trim() || null
              : null,
          privateTransferRef:
            sweepMode === "MANUAL" && sweepModal.toBucket === "ALL"
              ? sweepPrivateRef.trim() || null
              : null,
          deliveryTransferRef:
            sweepMode === "MANUAL" && sweepModal.toBucket === "ALL"
              ? sweepDeliveryRef.trim() || null
              : null,
          note: sweepNote.trim() || null,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        setStatusMessage({ text: json.error || "Sweep failed.", isError: true })
        return
      }
      const resultsList: any[] = json.results || []
      const hasFailure = resultsList.some((r: any) => Boolean(r.failed))
      const summaryText = resultsList
        .map((r: any) =>
          r.swept
            ? `${r.toBucket}: Swept ${formatCurrency(r.totalAmount)} (${r.entryCount} entries)`
            : `${r.toBucket}: ${r.message}`
        )
        .join(" • ")
      setStatusMessage({
        text: summaryText || "Sweep batch completed.",
        isError: hasFailure,
      })
      if (!hasFailure) {
        setSweepModal({ open: false, toBucket: "ALL" })
        setSweepTransferRef("")
        setSweepPrivateRef("")
        setSweepDeliveryRef("")
        setSweepNote("")
      }
      await loadSplits(false)
      onDataChanged?.()
    } catch (err: any) {
      setStatusMessage({ text: err?.message || "Failed to execute sweep.", isError: true })
    } finally {
      setSweeping(false)
    }
  }

  const handleBackfill = async () => {
    setBackfilling(true)
    setStatusMessage(null)
    try {
      const res = await fetch("/api/admin/payouts/backfill-splits", { method: "POST" })
      const json = await res.json()
      if (!res.ok || !json.success) {
        setStatusMessage({ text: json.error || "Backfill failed.", isError: true })
        return
      }
      const d = json.data || {}
      setStatusMessage({
        text: `Backfill complete: ${d.orderItems || 0} order lines, ${d.foodOrders || 0} food orders, ${d.hotelBookings || 0} hotel bookings, ${d.ads || 0} ads, ${d.subscriptions || 0} subscriptions, ${d.returns || 0} returns/exchanges synced.`,
      })
      await loadSplits(false)
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "Failed to run historical backfill.",
        isError: true,
      })
    } finally {
      setBackfilling(false)
    }
  }

  const handleResolvePendingBatch = async (
    toBucket: string,
    pendingBatchAction: "CONFIRM_COMPLETED" | "MARK_FAILED_RELEASE"
  ) => {
    let externalTransferId: string | null = null
    if (pendingBatchAction === "CONFIRM_COMPLETED") {
      const entered = window.prompt(
        `Enter actual AfriMoney C2C PP... reference for pending ${toBucket} batch:`
      )
      if (!entered || !entered.trim()) return
      externalTransferId = entered.trim()
    }
    setSweeping(true)
    setStatusMessage(null)
    try {
      const res = await fetch("/api/admin/payouts/sweep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toBucket,
          mode: "C2C_API",
          pendingBatchAction,
          externalTransferId,
        }),
      })
      const json = await res.json()
      const first = json?.results?.[0]
      if (!res.ok || !json.success || first?.failed) {
        setStatusMessage({
          text: first?.message || json.error || "Failed to resolve pending batch.",
          isError: true,
        })
      } else {
        setStatusMessage({
          text: first?.message || "Pending sweep batch updated.",
        })
      }
      await loadSplits(false)
      onDataChanged?.()
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "Failed to resolve pending batch.",
        isError: true,
      })
    } finally {
      setSweeping(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Controls Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-muted/30 p-4 rounded-2xl border">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-muted-foreground mr-1">Gateway:</span>
          {["ALL", "AFRIMONEY", "FLOAT", "COD"].map((gw) => (
            <Button
              key={gw}
              size="sm"
              variant={gatewayFilter === gw ? "default" : "outline"}
              className="h-8 rounded-xl text-xs font-bold"
              onClick={() => {
                setGatewayFilter(gw)
                setPage(1)
              }}
            >
              {gw === "COD" ? "COD (Test Only)" : gw}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => loadSplits(true)}
            disabled={checkingBalances}
            className="h-8 rounded-xl text-xs font-semibold gap-1.5"
          >
            {checkingBalances ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wallet className="w-3.5 h-3.5 text-amber-600" />
            )}
            Live AfriMoney Balances
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleBackfill}
            disabled={backfilling}
            className="h-8 rounded-xl text-xs font-semibold gap-1.5"
          >
            {backfilling ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Database className="w-3.5 h-3.5 text-sky-600" />
            )}
            Backfill History
          </Button>
          <Button
            size="sm"
            onClick={() => setSweepModal({ open: true, toBucket: "ALL" })}
            className="h-8 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Sweep Ready Funds (MAIN → PRIVATE / DELIVERY)
          </Button>
        </div>
      </div>

      {statusMessage && (
        <div
          className={`flex items-center gap-2 p-3 rounded-xl border text-xs font-semibold ${
            statusMessage.isError
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* 4-Bucket Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {buckets.map((b) => {
          const meta = BUCKET_META[b.bucket]
          const live = walletBalances?.[b.bucket]
          return (
            <Card
              key={b.bucket}
              className={`rounded-2xl border-none shadow-sm bg-gradient-to-br ${meta.colorClass} via-background to-background border-l-4 p-4`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-black tracking-tight text-slate-900">{meta.title}</p>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {b.walletMsisdn}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">{meta.subtitle}</p>
                <p className="text-2xl font-black text-slate-900 tabular-nums">
                  {formatCurrency(b.netLiveTotal)}
                </p>

                <div className="grid grid-cols-2 gap-1 text-[11px] pt-1 border-t border-muted/50">
                  {b.bucket === "MAIN" && (
                    <>
                      <span className="text-muted-foreground">Payable:</span>
                      <span className="font-bold text-right">{formatCurrency(b.allocated)}</span>
                      <span className="text-muted-foreground">Disbursed:</span>
                      <span className="font-bold text-emerald-600 text-right">
                        {formatCurrency(b.disbursed)}
                      </span>
                    </>
                  )}
                  {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && (
                    <>
                      <span className="text-muted-foreground">Ready to Sweep:</span>
                      <span className="font-bold text-amber-600 text-right">
                        {formatCurrency(b.readyForSweep)}
                      </span>
                      <span className="text-muted-foreground">Swept:</span>
                      <span className="font-bold text-indigo-600 text-right">
                        {formatCurrency(b.swept)}
                      </span>
                      {b.bucket === "DELIVERY" && (
                        <>
                          <span className="text-muted-foreground">Disbursed Riders:</span>
                          <span className="font-bold text-emerald-600 text-right">
                            {formatCurrency(b.disbursed)}
                          </span>
                        </>
                      )}
                    </>
                  )}
                  {b.bucket === "GENERAL" && (
                    <>
                      <span className="text-muted-foreground">Direct Revenue:</span>
                      <span className="font-bold text-amber-700 text-right">
                        {formatCurrency(b.directRevenue)}
                      </span>
                    </>
                  )}
                  {b.codTestOnly !== 0 && (
                    <>
                      <span className="text-muted-foreground">COD (Test Only):</span>
                      <span className="font-semibold text-slate-500 text-right">
                        {formatCurrency(b.codTestOnly)}
                      </span>
                    </>
                  )}
                </div>

                {live && (
                  <div className="text-[11px] bg-white/80 rounded-lg px-2 py-1 border flex items-center justify-between">
                    <span className="text-muted-foreground">Live AfriMoney:</span>
                    <span className="font-bold">
                      {live.ok && live.balance != null
                        ? formatCurrency(live.balance)
                        : live.configured
                        ? live.message || "Unavailable"
                        : "MPIN unset"}
                    </span>
                  </div>
                )}

                {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && b.readyForSweep > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setSweepModal({ open: true, toBucket: b.bucket as "PRIVATE" | "DELIVERY" })}
                    className="w-full h-7 text-[11px] font-bold rounded-lg mt-1"
                  >
                    Sweep {formatCurrency(b.readyForSweep)} → {b.bucket}
                  </Button>
                )}
              </div>
            </Card>
          )
        })}
      </div>

      {/* Recent Sweep Batches */}
      {recentSweeps.length > 0 && (
        <Card className="rounded-2xl border shadow-sm overflow-hidden">
          <CardHeader className="py-3 px-5 bg-muted/20 border-b">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-indigo-600" /> Recent Wallet Sweep Batches (MAIN → PRIVATE / DELIVERY)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                <tr>
                  <th className="py-2.5 px-4">Sweep Ref</th>
                  <th className="py-2.5 px-4">Route</th>
                  <th className="py-2.5 px-4">Amount</th>
                  <th className="py-2.5 px-4">Entries</th>
                  <th className="py-2.5 px-4">Mode / Status</th>
                  <th className="py-2.5 px-4">External Ref</th>
                  <th className="py-2.5 px-4 text-right">Date / Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {recentSweeps.map((s) => (
                  <tr key={s.id} className="hover:bg-muted/10">
                    <td className="py-2.5 px-4 font-mono font-bold text-[11px]">{s.sweepRef}</td>
                    <td className="py-2.5 px-4">
                      {s.fromBucket} ({s.fromWallet}) → {s.toBucket} ({s.toWallet})
                    </td>
                    <td className="py-2.5 px-4 font-black tabular-nums">{formatCurrency(s.totalAmount)}</td>
                    <td className="py-2.5 px-4">{s.entryCount}</td>
                    <td className="py-2.5 px-4 space-x-1">
                      <Badge variant="outline" className="text-[10px]">
                        {s.mode}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={`text-[10px] ${
                          s.status === "PENDING"
                            ? "border-amber-300 bg-amber-50 text-amber-800"
                            : s.status === "FAILED"
                            ? "border-rose-300 bg-rose-50 text-rose-700"
                            : "border-emerald-300 bg-emerald-50 text-emerald-700"
                        }`}
                      >
                        {s.status}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px]">{s.externalTransferId || "—"}</td>
                    <td className="py-2.5 px-4 text-right text-muted-foreground space-x-1">
                      <span>{formatDate(s.createdAt)}</span>
                      {s.status === "PENDING" && (
                        <span className="inline-flex gap-1 ml-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={sweeping}
                            onClick={() => handleResolvePendingBatch(s.toBucket, "CONFIRM_COMPLETED")}
                            className="h-6 px-2 text-[10px]"
                          >
                            Confirm PP
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={sweeping}
                            onClick={() => handleResolvePendingBatch(s.toBucket, "MARK_FAILED_RELEASE")}
                            className="h-6 px-2 text-[10px] text-rose-600"
                          >
                            Release
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Split Ledger Entries Table */}
      <Card className="rounded-2xl border shadow-sm overflow-hidden">
        <CardHeader className="py-3.5 px-5 bg-muted/20 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" /> Unified Platform Split Ledger
            </CardTitle>
            <CardDescription className="text-xs">
              Line-item breakdown across AfriMoney 4-wallets, Float single settlement, and COD test logs.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={bucketFilter}
              onChange={(e) => {
                setBucketFilter(e.target.value)
                setPage(1)
              }}
              className="rounded-xl border bg-background px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="ALL">All Buckets</option>
              <option value="MAIN">MAIN</option>
              <option value="PRIVATE">PRIVATE</option>
              <option value="GENERAL">GENERAL</option>
              <option value="DELIVERY">DELIVERY</option>
            </select>
            <select
              value={stateFilter}
              onChange={(e) => {
                setStateFilter(e.target.value)
                setPage(1)
              }}
              className="rounded-xl border bg-background px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="ALL">All States</option>
              <option value="ALLOCATED">ALLOCATED</option>
              <option value="READY_FOR_SWEEP">READY_FOR_SWEEP</option>
              <option value="SWEPT">SWEPT</option>
              <option value="DISBURSED">DISBURSED</option>
              <option value="DIRECT_REVENUE">DIRECT_REVENUE</option>
              <option value="COD_TEST_ONLY">COD_TEST_ONLY</option>
            </select>
            <Button size="sm" variant="ghost" onClick={() => loadSplits(false)} className="h-8 px-2">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0 overflow-x-auto">
          {loading ? (
            <div className="p-10 text-center text-xs text-muted-foreground">Loading split ledger...</div>
          ) : entries.length === 0 ? (
            <div className="p-10 text-center text-xs text-muted-foreground">
              No split ledger rows match the current filter. Click &quot;Backfill History&quot; to import fulfilled historical records.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                <tr>
                  <th className="py-2.5 px-4">Bucket / Wallet</th>
                  <th className="py-2.5 px-4">Gateway</th>
                  <th className="py-2.5 px-4">Source / Ref</th>
                  <th className="py-2.5 px-4 text-right">Split Amount</th>
                  <th className="py-2.5 px-4">State & Channel</th>
                  <th className="py-2.5 px-4">Note</th>
                  <th className="py-2.5 px-4 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {entries.map((row) => (
                  <tr key={row.id} className="hover:bg-muted/10">
                    <td className="py-2.5 px-4">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px] font-bold">
                          {row.bucket}
                        </Badge>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {row.walletAccountNumber || "—"}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-semibold">{row.gateway}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[11px]">{row.sourceType}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">
                        {row.entityRef || row.entityId}
                      </div>
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-black tabular-nums ${
                        row.splitAmount < 0 ? "text-rose-600" : "text-slate-900"
                      }`}
                    >
                      {formatCurrency(row.splitAmount)}
                    </td>
                    <td className="py-2.5 px-4 space-y-1">
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-bold ${
                          row.settlementState === "COD_TEST_ONLY"
                            ? "text-slate-500 border-slate-300"
                            : row.settlementState === "READY_FOR_SWEEP"
                            ? "text-amber-700 border-amber-300 bg-amber-50"
                            : row.settlementState === "DISBURSED" || row.settlementState === "SWEPT"
                            ? "text-emerald-700 border-emerald-300 bg-emerald-50"
                            : ""
                        }`}
                      >
                        {row.settlementState}
                      </Badge>
                      {row.payoutChannel && (
                        <div className="text-[10px] text-muted-foreground">{row.payoutChannel}</div>
                      )}
                      {row.transferRef && (
                        <div className="font-mono text-[10px] text-indigo-600">{row.transferRef}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-[11px] text-muted-foreground max-w-xs truncate" title={row.note || ""}>
                      {row.note || "—"}
                    </td>
                    <td className="py-2.5 px-4 text-right text-muted-foreground text-[11px]">
                      {formatDate(row.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10 text-xs">
            <span className="text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Sweep Batch Modal */}
      <Dialog
        open={sweepModal.open}
        onOpenChange={(open) => setSweepModal((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-indigo-600" /> Execute Wallet Sweep ({sweepModal.toBucket})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Moves eligible AfriMoney READY_FOR_SWEEP splits from MAIN (123000258) into{" "}
              {sweepModal.toBucket === "ALL" ? "PRIVATE & DELIVERY" : sweepModal.toBucket} via live
              C2C_API transfer or manual portal reference.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-muted/60 border">
              <button
                type="button"
                onClick={() => setSweepMode("C2C_API")}
                disabled={sweeping}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  sweepMode === "C2C_API"
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Live C2C API Transfer
              </button>
              <button
                type="button"
                onClick={() => setSweepMode("MANUAL")}
                disabled={sweeping}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                  sweepMode === "MANUAL"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-muted-foreground hover:text-slate-900"
                }`}
              >
                Manual Reference
              </button>
            </div>
            {sweepMode === "MANUAL" && (sweepModal.toBucket === "ALL" ? (
              <>
                <div>
                  <label className="text-xs font-semibold block mb-1">
                    PRIVATE (Commission 123000259) C2C Reference <span className="text-rose-500">*</span>
                  </label>
                  <Input
                    value={sweepPrivateRef}
                    onChange={(e) => setSweepPrivateRef(e.target.value)}
                    placeholder="e.g. PP261209.1659.45261"
                    className="text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold block mb-1">
                    DELIVERY (Rider Pool 123000261) C2C Reference <span className="text-rose-500">*</span>
                  </label>
                  <Input
                    value={sweepDeliveryRef}
                    onChange={(e) => setSweepDeliveryRef(e.target.value)}
                    placeholder="e.g. PP261209.1659.45262"
                    className="text-xs"
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="text-xs font-semibold block mb-1">
                  AfriMoney Portal C2C Reference <span className="text-rose-500">*</span>
                </label>
                <Input
                  value={sweepTransferRef}
                  onChange={(e) => setSweepTransferRef(e.target.value)}
                  placeholder="e.g. PP261209.1659.45261"
                  className="text-xs"
                />
              </div>
            ))}
            {sweepMode === "C2C_API" && (
              <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-[11px] font-medium">
                Executes live <span className="font-mono">/c2cnew/1.0</span> transfer from MAIN
                (123000258) using configured MPIN and saves the returned <span className="font-mono">PP...</span> transaction ID.
              </div>
            )}
            <div>
              <label className="text-xs font-semibold block mb-1">Admin Note (Optional)</label>
              <Input
                value={sweepNote}
                onChange={(e) => setSweepNote(e.target.value)}
                placeholder="Daily settlement batch"
                className="text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setSweepModal({ open: false, toBucket: "ALL" })}
              disabled={sweeping}
            >
              Cancel
            </Button>
            <Button onClick={handleExecuteSweep} disabled={sweeping} className="bg-indigo-600 text-white">
              {sweeping ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
              Confirm Sweep
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
