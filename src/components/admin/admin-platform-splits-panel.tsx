"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
  WalletBucketReconciliation,
  WalletStatementResponse,
  WalletStatementRow,
} from "@/lib/afrimoney-wallet-statement"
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
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover"
import { PaymentLogsTimeline } from "@/components/admin/payments/payment-logs-timeline"
import { formatCurrency, formatDate } from "@/lib/utils"
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Banknote,
  CalendarDays,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileText,
  FlaskConical,
  Info,
  Loader2,
  RefreshCw,
  Search,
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
  initiatedByAdminId?: string | null
  triggerType?: "CRON" | "ADMIN_MANUAL" | "TEST"
  initiatedByLabel?: string
  initiatedByEmail?: string | null
  createdAt: string
}

type PeriodStats = {
  totalCount: number
  completedCount: number
  failedCount: number
  pendingCount: number
  completedAmount: number
  cronCount: number
  cronAmount: number
  adminManualCount: number
  adminManualAmount: number
  testCount: number
  testAmount: number
  privateAmount: number
  deliveryAmount: number
  generalAmount: number
}

type RollupRow = PeriodStats & {
  key: string
  label: string
}

type SweepAnalytics = {
  periodSummary: {
    today: PeriodStats
    week: PeriodStats
    month: PeriodStats
    allTime: PeriodStats
  }
  rollups: RollupRow[]
  sweeps: SweepBatch[]
  sweepPagination: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
  gatewayOverview?: Array<{
    gateway: string
    totalAmount: number
    entryCount: number
  }>
  payoutChannelSummary?: Array<{
    payoutChannel: string
    sourceBucket: string | null
    totalDisbursed: number
    payoutCount: number
  }>
  cashInSummary?: {
    today: { amount: number; count: number; mainAmount: number; deliveryAmount: number }
    week: { amount: number; count: number; mainAmount: number; deliveryAmount: number }
    month: { amount: number; count: number; mainAmount: number; deliveryAmount: number }
    allTime: { amount: number; count: number; mainAmount: number; deliveryAmount: number; pendingCount: number }
  }
  cashInLogs?: CashInLogItem[]
  cashInPagination?: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
  escrowSummary?: {
    pendingDeliveryAmount: number
    pendingDeliveryCount: number
  }
}

type CashInLogItem = {
  id: string
  sellerSector: string
  sellerId: string
  requestedAmount: number
  status: string
  payoutMethod: string | null
  payoutChannel: string | null
  sourceBucket: string | null
  sourceWallet: string | null
  payoutAccountSnapshot: string | null
  payoutReference: string | null
  adminNote: string | null
  disbursedByLabel: string | null
  requestedAt: string
  disbursedAt: string | null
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
    title: "MAIN · Checkouts & Sellers",
    subtitle: "Receives customer payments & pays sellers",
    colorClass: "border-l-blue-500 from-blue-500/10",
  },
  PRIVATE: {
    title: "PRIVATE · Platform Commission",
    subtitle: "Platform % commission minus coupons absorbed",
    colorClass: "border-l-indigo-500 from-indigo-500/10",
  },
  GENERAL: {
    title: "GENERAL · Subscriptions & Ads",
    subtitle: "100% direct revenue from seller plans & ads",
    colorClass: "border-l-amber-500 from-amber-500/10",
  },
  DELIVERY: {
    title: "DELIVERY · Rider Pool",
    subtitle: "Delivery fees reserved for rider payouts",
    colorClass: "border-l-emerald-500 from-emerald-500/10",
  },
}

function InfoHint({ title, text }: { title: string; text: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={text}
          aria-label={`Info: ${title}`}
          className="inline-flex items-center justify-center w-5 h-5 rounded-full text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors shrink-0"
        >
          <Info className="w-3.5 h-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3 text-xs space-y-1">
        <p className="font-bold text-slate-900">{title}</p>
        <p className="text-muted-foreground leading-relaxed">{text}</p>
      </PopoverContent>
    </Popover>
  )
}

function csvEscape(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

export function AdminPlatformSplitsPanel({
  onDataChanged,
  defaultGateway = "ALL",
  lockedGateway,
}: {
  onDataChanged?: () => void
  defaultGateway?: "ALL" | "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT" | "COD"
  lockedGateway?: "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT" | "COD"
}) {
  const effectiveGatewayDefault = lockedGateway || defaultGateway
  const [loading, setLoading] = useState(true)
  const [gatewayFilter, setGatewayFilter] = useState<string>(effectiveGatewayDefault)
  const [bucketFilter, setBucketFilter] = useState<string>("ALL")
  const [stateFilter, setStateFilter] = useState<string>("ALL")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)

  // C2C Transfer Analytics & Log filters (Day / Week / Month, Cron vs Admin Manual)
  const [periodFilter, setPeriodFilter] = useState<"ALL" | "TODAY" | "WEEK" | "MONTH" | "CUSTOM">("ALL")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  const [groupBy, setGroupBy] = useState<"DAY" | "WEEK" | "MONTH">("DAY")
  const [sweepTriggerFilter, setSweepTriggerFilter] = useState<"ALL" | "CRON" | "ADMIN_MANUAL" | "TEST">("ALL")
  const [sweepBucketFilter, setSweepBucketFilter] = useState<"ALL" | "PRIVATE" | "DELIVERY" | "GENERAL">("ALL")
  const [sweepStatusFilter, setSweepStatusFilter] = useState<"ALL" | "COMPLETED" | "PENDING" | "FAILED">("ALL")
  const [sweepPage, setSweepPage] = useState(1)
  const [cashInPage, setCashInPage] = useState(1)

  // Unified Wallet Passbook / Statement filters (Checkouts + Ads + Subscriptions + C2C + CashIn)
  const [stmtBucketFilter, setStmtBucketFilter] = useState<"ALL" | "MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY">("ALL")
  const [stmtCategoryFilter, setStmtCategoryFilter] = useState<"ALL" | "CHECKOUT" | "AD" | "SUBSCRIPTION" | "C2C" | "CASHIN" | "DIRECT_RECEIPT">("ALL")
  const [stmtDirectionFilter, setStmtDirectionFilter] = useState<"ALL" | "IN" | "OUT">("ALL")
  const [stmtSearch, setStmtSearch] = useState("")
  const [stmtSearchApplied, setStmtSearchApplied] = useState("")
  const [stmtPage, setStmtPage] = useState(1)
  const [walletStatement, setWalletStatement] = useState<WalletStatementResponse | null>(null)
  const [inspectStatementRow, setInspectStatementRow] = useState<WalletStatementRow | null>(null)

  const [buckets, setBuckets] = useState<BucketSummary[]>([])
  const [entries, setEntries] = useState<SplitEntry[]>([])
  const [recentSweeps, setRecentSweeps] = useState<SweepBatch[]>([])
  const [sweepAnalytics, setSweepAnalytics] = useState<SweepAnalytics | null>(null)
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

  // Small-Amount Live C2C Test Modal
  const [testC2CModalOpen, setTestC2CModalOpen] = useState(false)
  const [testToBucket, setTestToBucket] = useState<"PRIVATE" | "DELIVERY" | "GENERAL">("PRIVATE")
  const [testAmount, setTestAmount] = useState("0.50")
  const [testNote, setTestNote] = useState("Live small-amount C2C verification")
  const [runningTestC2C, setRunningTestC2C] = useState(false)
  const [testModalError, setTestModalError] = useState<string | null>(null)
  const [sweepModalError, setSweepModalError] = useState<string | null>(null)

  // C2C & CashIn PaymentLog Inspector Modals
  const [inspectBatch, setInspectBatch] = useState<SweepBatch | null>(null)
  const [inspectCashIn, setInspectCashIn] = useState<CashInLogItem | null>(null)

  const activeGateway = lockedGateway || gatewayFilter
  const isOrangeView = activeGateway === "ORANGE_MONEY"
  const autoLoadedBalancesRef = useRef<string | null>(null)

  useEffect(() => {
    if (lockedGateway) {
      setGatewayFilter(lockedGateway)
      setPage(1)
      setSweepPage(1)
    }
  }, [lockedGateway])

  const loadSplits = useCallback(
    async (withBalances = false, showBalanceBanner = false) => {
      try {
        if (withBalances) setCheckingBalances(true)
        else setLoading(true)

        const params = new URLSearchParams({
          gateway: activeGateway,
          bucket: bucketFilter,
          state: stateFilter,
          page: String(page),
          limit: "25",
          period: periodFilter,
          groupBy,
          sweepTrigger: sweepTriggerFilter,
          sweepBucket: sweepBucketFilter,
          sweepStatus: sweepStatusFilter,
          sweepPage: String(sweepPage),
          sweepLimit: "20",
          cashInPage: String(cashInPage),
          cashInLimit: "20",
          stmtBucket: stmtBucketFilter,
          stmtCategory: stmtCategoryFilter,
          stmtDirection: stmtDirectionFilter,
          stmtSearch: stmtSearchApplied,
          stmtPage: String(stmtPage),
          stmtLimit: "25",
        })
        if (periodFilter === "CUSTOM") {
          if (dateFrom) params.set("dateFrom", dateFrom)
          if (dateTo) params.set("dateTo", dateTo)
        }
        if (withBalances) params.set("includeBalances", "true")

        const res = await fetch(`/api/admin/payouts/splits?${params.toString()}`, {
          cache: "no-store",
        })
        const json = await res.json().catch(() => null)
        if (!res.ok || !json?.success || !json?.data) {
          setStatusMessage({
            text: json?.error || `Failed to load wallet data (HTTP ${res.status}).`,
            isError: true,
          })
          return
        }
        setBuckets(json.data.buckets || [])
        setEntries(json.data.entries || [])
        setRecentSweeps(json.data.recentSweeps || [])
        setSweepAnalytics(json.data.sweepAnalytics || null)
        setWalletStatement(json.data.walletStatement || null)
        setTotalPages(json.data.pagination?.totalPages || 1)
        if (json.data.walletBalances) {
          setWalletBalances(json.data.walletBalances)
          if (showBalanceBanner) {
            const roles = ["MAIN", "PRIVATE", "GENERAL", "DELIVERY"] as const
            const summary = roles
              .map((r) => {
                const info = json.data.walletBalances[r]
                if (!info) return `${r}: —`
                if (info.ok && info.balance != null) return `${r}: ${formatCurrency(info.balance)}`
                if (!info.configured) return `${r}: PIN unset`
                return `${r}: Error`
              })
              .join(" • ")
            setStatusMessage({
              text: `Live AfriMoney Wallet Balances Refreshed — ${summary}`,
              isError: false,
            })
          }
        }
      } catch (err: any) {
        console.error("Failed to fetch split ledger:", err)
        setStatusMessage({
          text: err?.message || "Network error while checking wallet balances.",
          isError: true,
        })
      } finally {
        setLoading(false)
        setCheckingBalances(false)
      }
    },
    [
      activeGateway,
      bucketFilter,
      stateFilter,
      page,
      periodFilter,
      dateFrom,
      dateTo,
      groupBy,
      sweepTriggerFilter,
      sweepBucketFilter,
      sweepStatusFilter,
      sweepPage,
      cashInPage,
      stmtBucketFilter,
      stmtCategoryFilter,
      stmtDirectionFilter,
      stmtSearchApplied,
      stmtPage,
    ]
  )

  useEffect(() => {
    const shouldFetchLiveBalances =
      (activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") &&
      autoLoadedBalancesRef.current !== activeGateway
    if (shouldFetchLiveBalances) {
      autoLoadedBalancesRef.current = activeGateway
      loadSplits(true)
    } else {
      loadSplits(false)
    }
  }, [loadSplits, activeGateway])

  const handleOpenTestC2C = async () => {
    setTestModalError(null)
    setTestC2CModalOpen(true)
    if (!walletBalances) {
      await loadSplits(true, false)
    }
  }

  const handleExecuteTestC2C = async () => {
    const numAmt = Number(testAmount)
    if (!Number.isFinite(numAmt) || numAmt <= 0 || numAmt > 500) {
      const msg = "Enter a small test amount between 0.01 and 500.00 SLE."
      setTestModalError(msg)
      setStatusMessage({ text: msg, isError: true })
      return
    }
    setRunningTestC2C(true)
    setTestModalError(null)
    setStatusMessage(null)
    try {
      const res = await fetch("/api/admin/payouts/sweep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gateway: activeGateway === "ORANGE_MONEY" ? "ORANGE_MONEY" : "AFRIMONEY",
          mode: "C2C_TEST",
          toBucket: testToBucket,
          amount: numAmt,
          note: testNote.trim() || null,
        }),
      })
      const json = await res.json().catch(() => null)
      const first = json?.results?.[0]
      if (!res.ok || !json?.success || first?.failed) {
        const errMsg = first?.message || json?.error || "Live C2C test transfer failed."
        setTestModalError(errMsg)
        setStatusMessage({ text: errMsg, isError: true })
      } else {
        const refId = first?.batch?.externalTransferId || first?.batch?.sweepRef || ""
        const fromWalletDisplay = first?.batch?.fromWallet || (isOrangeView ? "MAIN" : "123000258")
        setStatusMessage({
          text: first?.swept
            ? `${isOrangeView ? "Orange P2P" : "C2C"} Test Succeeded: Transferred ${formatCurrency(first.totalAmount)} from MAIN (${fromWalletDisplay}) to ${first.toBucket} (${first.batch?.toWallet}) — Ref: ${refId}`
            : first?.message || "C2C test batch created.",
          isError: Boolean(first?.failed),
        })
        if (first?.swept) {
          setTestModalError(null)
          setTestC2CModalOpen(false)
        } else {
          setTestModalError(first?.message || "Transfer is pending verification.")
        }
      }
      await loadSplits(true, false)
      onDataChanged?.()
    } catch (err: any) {
      const errMsg = err?.message || "Failed to execute C2C test transfer."
      setTestModalError(errMsg)
      setStatusMessage({ text: errMsg, isError: true })
    } finally {
      setRunningTestC2C(false)
    }
  }

  const handleExportSweepCsv = () => {
    const rows = sweepAnalytics?.sweeps || recentSweeps
    if (rows.length === 0) return
    const headers = [
      "Sweep Ref",
      "Gateway",
      "Trigger",
      "Initiated By",
      "Mode",
      "From Bucket",
      "From Wallet",
      "To Bucket",
      "To Wallet",
      "Amount (SLE)",
      "Split Entries",
      "External Ref (PP...)",
      "Status",
      "Note",
      "Created At (UTC)",
    ]
    const csvLines = [
      headers.map(csvEscape).join(","),
      ...rows.map((r) =>
        [
          r.sweepRef,
          r.gateway,
          r.triggerType || (r.initiatedByAdminId === "SYSTEM_DAILY_BATCH" ? "CRON" : "ADMIN_MANUAL"),
          r.initiatedByLabel || r.initiatedByAdminId || "Admin",
          r.mode,
          r.fromBucket,
          r.fromWallet,
          r.toBucket,
          r.toWallet,
          r.totalAmount.toFixed(2),
          r.entryCount,
          r.externalTransferId || "",
          r.status,
          r.note || "",
          r.createdAt,
        ]
          .map(csvEscape)
          .join(",")
      ),
    ]
    const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `c2c-wallet-transfers-${activeGateway.toLowerCase()}-${periodFilter.toLowerCase()}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const reconMap = useMemo(() => {
    const map: Partial<Record<BucketSummary["bucket"], WalletBucketReconciliation>> = {}
    for (const r of walletStatement?.reconciliation || []) {
      map[r.bucket] = r
    }
    return map
  }, [walletStatement])

  const handleExportStatementCsv = async () => {
    if (!walletStatement) return
    let rows = walletStatement.entries
    if (walletStatement.pagination.total > rows.length) {
      try {
        const params = new URLSearchParams({
          gateway: activeGateway,
          bucket: bucketFilter,
          state: stateFilter,
          period: periodFilter,
          stmtBucket: stmtBucketFilter,
          stmtCategory: stmtCategoryFilter,
          stmtDirection: stmtDirectionFilter,
          stmtSearch: stmtSearchApplied,
          stmtPage: "1",
          stmtLimit: "2000",
        })
        if (periodFilter === "CUSTOM") {
          if (dateFrom) params.set("dateFrom", dateFrom)
          if (dateTo) params.set("dateTo", dateTo)
        }
        const res = await fetch(`/api/admin/payouts/splits?${params.toString()}`, { cache: "no-store" })
        const json = await res.json().catch(() => null)
        if (json?.success && json?.data?.walletStatement?.entries) {
          rows = json.data.walletStatement.entries
        }
      } catch {
        /* fallback to current page rows */
      }
    }
    if (!rows.length) return
    const headers = [
      "Date (UTC)",
      "Wallet",
      "Target Wallet",
      "Type",
      "Direction",
      "Signed Impact (SLE)",
      "Amount (SLE)",
      "Ref",
      isOrangeView ? "Orange Txn ID" : "AfriMoney Txn ID",
      isOrangeView ? "Orange Order Ref" : "FTXN Ref",
      "Party",
      "Phone",
      "Details",
      "Status",
      "Trigger",
    ]
    const csvLines = [
      headers.map(csvEscape).join(","),
      ...rows.map((r) =>
        [
          r.timestamp,
          `${r.bucket} (${r.walletMsisdn})`,
          r.targetBucket ? `${r.targetBucket} (${r.targetWalletMsisdn || ""})` : "",
          r.categoryLabel,
          r.direction,
          r.signedAmount.toFixed(2),
          r.amount.toFixed(2),
          r.ref,
          r.afriTxnId || "",
          r.afriFtxnId || "",
          r.partyLabel,
          r.phone || "",
          r.subLabel || "",
          r.orderOrPayoutStatus || "",
          r.triggerLabel || "",
        ]
          .map(csvEscape)
          .join(",")
      ),
    ]
    const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `${isOrangeView ? "orangemoney" : "afrimoney"}-wallet-statement-${stmtBucketFilter.toLowerCase()}-${periodFilter.toLowerCase()}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const handleExecuteSweep = async () => {
    setSweepModalError(null)
    if (sweepMode === "MANUAL") {
      if (sweepModal.toBucket === "ALL" && !sweepPrivateRef.trim() && !sweepDeliveryRef.trim()) {
        const msg = isOrangeView
          ? "Enter at least one Orange Money P2P receipt reference."
          : "Enter at least one real AfriMoney C2C receipt reference (e.g. PP...)."
        setSweepModalError(msg)
        setStatusMessage({ text: msg, isError: true })
        return
      }
      if (sweepModal.toBucket !== "ALL" && !sweepTransferRef.trim()) {
        const msg = isOrangeView
          ? `Enter the Orange Money P2P receipt reference for ${sweepModal.toBucket}.`
          : `Enter the AfriMoney C2C receipt reference (e.g. PP...) for ${sweepModal.toBucket}.`
        setSweepModalError(msg)
        setStatusMessage({ text: msg, isError: true })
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
          gateway: activeGateway === "ORANGE_MONEY" ? "ORANGE_MONEY" : "AFRIMONEY",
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
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.success) {
        const errMsg = json?.error || "Transfer failed."
        setSweepModalError(errMsg)
        setStatusMessage({ text: errMsg, isError: true })
        return
      }
      const resultsList: any[] = json.results || []
      const hasFailure = resultsList.some((r: any) => Boolean(r.failed))
      const summaryText = resultsList
        .map((r: any) =>
          r.swept
            ? `${r.toBucket}: Transferred ${formatCurrency(r.totalAmount)} (${r.entryCount} orders)`
            : `${r.toBucket}: ${r.message}`
        )
        .join(" • ")
      setStatusMessage({
        text: summaryText || "Transfer completed.",
        isError: hasFailure,
      })
      if (!hasFailure) {
        setSweepModalError(null)
        setSweepModal({ open: false, toBucket: "ALL" })
        setSweepTransferRef("")
        setSweepPrivateRef("")
        setSweepDeliveryRef("")
        setSweepNote("")
      } else {
        setSweepModalError(summaryText || "One or more transfers failed.")
      }
      await loadSplits(true, false)
      onDataChanged?.()
    } catch (err: any) {
      const errMsg = err?.message || "Failed to execute wallet transfer."
      setSweepModalError(errMsg)
      setStatusMessage({ text: errMsg, isError: true })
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
        isOrangeView
          ? `Enter actual Orange Money P2P transaction ID / reference for pending ${toBucket} batch:`
          : `Enter actual AfriMoney C2C PP... reference for pending ${toBucket} batch:`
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
          gateway: activeGateway === "ORANGE_MONEY" ? "ORANGE_MONEY" : "AFRIMONEY",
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
      await loadSplits(true, false)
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

      {/* 4-Bucket Summary Cards (Top of Page) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {buckets.map((b) => {
          const meta = BUCKET_META[b.bucket]
          const live = walletBalances?.[b.bucket]
          const recon = reconMap[b.bucket]
          const liveMatchesRecon =
            live?.ok &&
            live.balance != null &&
            recon &&
            Math.abs(live.balance - recon.netCalculatedBalance) <= 0.01
          const reconDiff =
            live?.ok && live.balance != null && recon
              ? Number((live.balance - recon.netCalculatedBalance).toFixed(2))
              : null
          const isAfriView =
            activeGateway === "ALL" || activeGateway === "AFRIMONEY" || isOrangeView
          return (
            <Card
              key={b.bucket}
              className={`rounded-2xl border-none shadow-sm bg-gradient-to-br ${meta.colorClass} via-background to-background border-l-4 p-4`}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-black tracking-tight text-slate-900">{meta.title}</p>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {b.walletMsisdn}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">{meta.subtitle}</p>

                {/* Primary Hero Balance */}
                {isAfriView ? (
                  <div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {isOrangeView ? "Orange Ledger Balance" : "Real AfriMoney Balance"}
                      </span>
                      <InfoHint
                        title={`${isOrangeView ? "Ledger Balance" : "Real Balance"} (${b.walletMsisdn})`}
                        text={
                          isOrangeView
                            ? `Calculated Orange Money WebPay + Cellcube P2P balance for ${b.bucket} (${b.walletMsisdn}). Orange SL Cellcube v2.0 has no live merchant balance API.`
                            : `Actual money currently sitting inside AfriMoney account ${b.walletMsisdn} (live RBEREQ). Note: Paid orders waiting for delivery and diagnostic test funds also sit inside MAIN until delivered or moved.`
                        }
                      />
                    </div>
                    {live ? (
                      live.ok && live.balance != null ? (
                        <p className="text-2xl font-black text-slate-900 tabular-nums">
                          {formatCurrency(live.balance)}
                        </p>
                      ) : live.configured ? (
                        <p className="text-sm font-bold text-rose-600 mt-1">
                          {live.message || "Balance unavailable"}
                        </p>
                      ) : (
                        <div className="mt-1">
                          <span className="inline-block text-xs font-bold text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-md">
                            PIN Not Set in Amplify (AFRIMONEY_{b.bucket}_PIN)
                          </span>
                        </div>
                      )
                    ) : (
                      <p className="text-lg font-bold text-slate-400 tabular-nums">
                        {checkingBalances ? "Checking..." : "—"}
                      </p>
                    )}
                    {recon && (
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                        <button
                          type="button"
                          onClick={() => {
                            setStmtBucketFilter(b.bucket)
                            setStmtPage(1)
                          }}
                          className="text-slate-600 hover:text-indigo-700 font-semibold underline decoration-dotted"
                          title="Filter statement below to this wallet"
                        >
                          Tracked Net: {formatCurrency(recon.netCalculatedBalance)}
                        </button>
                        {liveMatchesRecon ? (
                          <span className="inline-flex items-center gap-0.5 font-bold text-emerald-700 bg-emerald-100 border border-emerald-200 px-1.5 py-0.5 rounded">
                            ✓ Matches Live
                          </span>
                        ) : reconDiff !== null ? (
                          <span className="inline-flex items-center font-bold text-amber-800 bg-amber-100 border border-amber-200 px-1.5 py-0.5 rounded">
                            Diff {reconDiff > 0 ? "+" : ""}{formatCurrency(reconDiff)}
                          </span>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Platform Ledger Balance
                    </span>
                    <p className="text-2xl font-black text-slate-900 tabular-nums">
                      {formatCurrency(b.netLiveTotal)}
                    </p>
                  </div>
                )}

                {/* Clear Business Accounting Breakdown */}
                <div className="grid grid-cols-2 gap-1 text-[11px] pt-2 border-t border-muted/50">
                  {isAfriView && recon && (
                    <>
                      <span className="text-muted-foreground">Total Money IN (+):</span>
                      <span className="font-bold text-emerald-700 text-right tabular-nums">
                        +{formatCurrency(recon.inflowTotal)}
                      </span>
                      <span className="text-muted-foreground">Total Money OUT (−):</span>
                      <span className="font-bold text-rose-600 text-right tabular-nums">
                        −{formatCurrency(recon.outflowTotal)}
                      </span>
                    </>
                  )}
                  {b.bucket === "MAIN" && (
                    <>
                      <span className="text-muted-foreground flex items-center gap-1">
                        Pending Delivery:
                        <InfoHint
                          title="Paid Orders Waiting Delivery"
                          text={
                            isOrangeView
                              ? "Customer Orange Money WebPay payments already received in MAIN for orders not yet marked Delivered. Once delivered, these automatically split into Seller Payable, Commission (PRIVATE), and Rider Pool (DELIVERY)."
                              : "Customer AfriMoney payments already received in MAIN for orders not yet marked Delivered. Once delivered, these automatically split into Seller Payable, Commission (PRIVATE), and Rider Pool (DELIVERY)."
                          }
                        />
                      </span>
                      <span className="font-bold text-sky-700 text-right tabular-nums">
                        {formatCurrency(sweepAnalytics?.escrowSummary?.pendingDeliveryAmount || 0)}
                      </span>
                      <span className="text-muted-foreground">Owed to Sellers:</span>
                      <span className="font-bold text-right tabular-nums">{formatCurrency(b.allocated)}</span>
                      <span className="text-muted-foreground">Paid to Sellers:</span>
                      <span className="font-bold text-emerald-600 text-right tabular-nums">
                        {formatCurrency(b.disbursed)}
                      </span>
                    </>
                  )}
                  {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && (
                    <>
                      <span className="text-muted-foreground flex items-center gap-1">
                        Pending from MAIN:
                        <InfoHint
                          title="Pending Transfer from MAIN"
                          text={`Delivered ${b.bucket === "PRIVATE" ? "platform commissions" : "rider delivery fees"} ready to transfer from MAIN (${walletBalances?.MAIN?.msisdn || (isOrangeView ? "OM MAIN" : "123000258")}) to ${b.walletMsisdn}.`}
                        />
                      </span>
                      <span className="font-bold text-amber-600 text-right tabular-nums">
                        {formatCurrency(b.readyForSweep)}
                      </span>
                      <span className="text-muted-foreground">Received via C2C:</span>
                      <span className="font-bold text-indigo-600 text-right tabular-nums">
                        {formatCurrency(b.swept)}
                      </span>
                      {b.bucket === "DELIVERY" && (
                        <>
                          <span className="text-muted-foreground">Paid to Riders:</span>
                          <span className="font-bold text-emerald-600 text-right tabular-nums">
                            {formatCurrency(b.disbursed)}
                          </span>
                        </>
                      )}
                    </>
                  )}
                  {b.bucket === "GENERAL" && (
                    <>
                      <span className="text-muted-foreground">Tracked Ads &amp; Plans:</span>
                      <span className="font-bold text-amber-700 text-right tabular-nums">
                        {formatCurrency(b.directRevenue)}
                      </span>
                    </>
                  )}
                  {b.codTestOnly !== 0 && (
                    <>
                      <span className="text-muted-foreground">COD (Test Only):</span>
                      <span className="font-semibold text-slate-500 text-right tabular-nums">
                        {formatCurrency(b.codTestOnly)}
                      </span>
                    </>
                  )}
                </div>

                {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && b.readyForSweep > 0 && (
                  <div className="flex items-center gap-1 mt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSweepModalError(null)
                        setSweepModal({ open: true, toBucket: b.bucket as "PRIVATE" | "DELIVERY" })
                      }}
                      className="w-full h-7 text-[11px] font-bold rounded-lg"
                    >
                      Transfer {formatCurrency(b.readyForSweep)} → {b.bucket === "PRIVATE" ? "Commission" : "Rider Pool"}
                    </Button>
                    <InfoHint
                      title={b.bucket === "PRIVATE" ? "Transfer Commission" : "Transfer Rider Pool"}
                      text={`Moves pending delivered ${b.bucket === "PRIVATE" ? "platform commissions" : "rider delivery fees"} from MAIN to ${b.bucket}. Daily Cron will skip these once transferred.`}
                    />
                  </div>
                )}
              </div>
            </Card>
          )
        })}
      </div>

      {/* Controls Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-muted/30 p-4 rounded-2xl border">
        <div className="flex flex-wrap items-center gap-2">
          {lockedGateway ? (
            <div className="flex items-center gap-2">
              <Badge className="bg-slate-900 text-white text-xs font-bold px-2.5 py-1">
                {lockedGateway === "AFRIMONEY"
                  ? "AfriMoney Gateway"
                  : lockedGateway === "ORANGE_MONEY"
                  ? "Orange Money Gateway"
                  : lockedGateway === "FLOAT"
                  ? "Float Gateway"
                  : "COD (Test Only)"}
              </Badge>
              <span className="text-xs text-muted-foreground">
                Isolated ledger &amp; transfers for {lockedGateway}
              </span>
            </div>
          ) : (
            <>
              <span className="text-xs font-bold text-muted-foreground mr-1">Gateway:</span>
              {["ALL", "AFRIMONEY", "ORANGE_MONEY", "FLOAT", "COD"].map((gw) => (
                <Button
                  key={gw}
                  size="sm"
                  variant={gatewayFilter === gw ? "default" : "outline"}
                  className="h-8 rounded-xl text-xs font-bold"
                  onClick={() => {
                    setGatewayFilter(gw)
                    setPage(1)
                    setSweepPage(1)
                  }}
                >
                  {gw === "COD" ? "COD (Test Only)" : gw === "ORANGE_MONEY" ? "ORANGE MONEY" : gw}
                </Button>
              ))}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && (
            <div className="inline-flex items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => loadSplits(true, true)}
                disabled={checkingBalances}
                className="h-8 rounded-xl text-xs font-semibold gap-1.5"
              >
                {checkingBalances ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wallet className="w-3.5 h-3.5 text-amber-600" />
                )}
                Check Wallet Balances
              </Button>
              <InfoHint
                title="Check Wallet Balances"
                text="Refreshes wallet balances for all 4 logical buckets (MAIN, PRIVATE, GENERAL, DELIVERY)."
              />
            </div>
          )}
          <div className="inline-flex items-center gap-1">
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
              Sync Past Orders
            </Button>
            <InfoHint
              title="Sync Past Orders"
              text="Imports any older delivered orders, bookings, ads, or subscriptions missing from this ledger. Safe to run anytime — never duplicates entries."
            />
          </div>
          {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && (
            <>
              <div className="inline-flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleOpenTestC2C}
                  className="h-8 rounded-xl text-xs font-bold border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 gap-1.5"
                >
                  <FlaskConical className="w-3.5 h-3.5 text-amber-600" />
                  Test Transfer (Small Amount)
                </Button>
                <InfoHint
                  title="Test Transfer (Small Amount)"
                  text={
                    isOrangeView
                      ? "Sends a tiny Orange Money Cellcube P2P test transfer (e.g. 0.50 or 1.00 SLE) from MAIN to check connectivity. Does not affect order accounting."
                      : "Sends a tiny live AfriMoney C2C test transfer (e.g. 0.50 or 1.00 SLE) from MAIN to another wallet to check connectivity. Does not affect order accounting."
                  }
                />
              </div>
              <div className="inline-flex items-center gap-1">
                <Button
                  size="sm"
                  onClick={() => {
                    setSweepModalError(null)
                    setSweepModal({ open: true, toBucket: "ALL" })
                  }}
                  className="h-8 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Transfer Commission &amp; Rider Funds
                </Button>
                <InfoHint
                  title="Transfer Commission & Rider Funds"
                  text={
                    isOrangeView
                      ? "Moves all pending delivered order Commissions (to PRIVATE) and Rider Delivery Fees (to DELIVERY) out of MAIN via Orange Money Cellcube P2P. Once transferred, Daily Cron skips them automatically."
                      : "Moves all pending delivered order Commissions (to PRIVATE) and Rider Delivery Fees (to DELIVERY) out of MAIN via AfriMoney C2C. Once transferred, Daily Cron skips them automatically — never repeats!"
                  }
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* Unified Wallet Passbook / Activity Statement */}
      {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && walletStatement && (
        <Card className="rounded-2xl border shadow-sm overflow-hidden">
          <CardHeader className="py-4 px-5 bg-muted/20 border-b space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-emerald-600" /> {isOrangeView ? "All Orange Money Wallet Payments & Transfers (Statement)" : "All AfriMoney Wallet Payments & Transfers (Statement)"}
                  <InfoHint
                    title={isOrangeView ? "Complete Orange Money Wallet Addition" : "Complete AfriMoney Wallet Addition"}
                    text={
                      isOrangeView
                        ? "Lists every Orange Money WebPay inflow (Customer Orders, Food, Hotels, Seller/Customer Ads, Subscriptions) plus internal Cellcube P2P Transfers and Seller/Rider Payouts so each wallet's (+IN − OUT) stays reconciled."
                        : "Lists every real AfriMoney inflow (Customer Orders, Food, Hotels, Seller/Customer Ads, Subscriptions, Direct/Test Receipts) plus internal C2C Transfers and Seller/Rider CashIn Payouts so each wallet's (+IN − OUT) matches its Live AfriMoney Balance."
                    }
                  />
                </CardTitle>
                <CardDescription className="text-xs">
                  {isOrangeView
                    ? "Customer checkouts, seller ads & subscriptions, Cellcube P2P transfers, and Orange payouts in one passbook."
                    : "Customer checkouts, seller ads & subscriptions, C2C transfers, and CashIn payouts in one passbook matching each live wallet balance."}
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleExportStatementCsv}
                disabled={walletStatement.entries.length === 0}
                className="h-8 rounded-xl text-xs font-semibold gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Export Statement CSV
              </Button>
            </div>

            {/* Wallet Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(["ALL", "MAIN", "PRIVATE", "GENERAL", "DELIVERY"] as const).map((wb) => {
                const rec = wb === "ALL" ? null : reconMap[wb]
                return (
                  <Button
                    key={wb}
                    size="sm"
                    variant={stmtBucketFilter === wb ? "default" : "outline"}
                    className="h-7 rounded-lg text-[11px] font-bold gap-1.5"
                    onClick={() => {
                      setStmtBucketFilter(wb)
                      setStmtPage(1)
                    }}
                  >
                    <span>
                      {wb === "ALL"
                        ? "All 4 Wallets"
                        : `${wb} (${rec?.walletMsisdn || walletBalances?.[wb]?.msisdn || (isOrangeView ? "Not set" : wb === "MAIN" ? "123000258" : wb === "PRIVATE" ? "123000259" : wb === "GENERAL" ? "123000260" : "123000261")})`}
                    </span>
                    {rec && (
                      <span className="opacity-80 font-mono">
                        · {formatCurrency(rec.netCalculatedBalance)}
                      </span>
                    )}
                  </Button>
                )
              })}
            </div>

            {/* Period, Category, Direction & Search Filters */}
            <div className="flex flex-wrap items-center gap-2">
              {(["ALL", "TODAY", "WEEK", "MONTH", "CUSTOM"] as const).map((p) => (
                <Button
                  key={`stmt-period-${p}`}
                  size="sm"
                  variant={periodFilter === p ? "default" : "outline"}
                  className="h-7 rounded-lg text-[11px] font-bold"
                  onClick={() => {
                    setPeriodFilter(p)
                    setStmtPage(1)
                    setSweepPage(1)
                  }}
                >
                  {p === "ALL" ? "All Time" : p === "TODAY" ? "Today" : p === "WEEK" ? "This Week" : p === "MONTH" ? "This Month" : "Custom Range"}
                </Button>
              ))}
              {periodFilter === "CUSTOM" && (
                <div className="flex items-center gap-1.5">
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => {
                      setDateFrom(e.target.value)
                      setStmtPage(1)
                      setSweepPage(1)
                    }}
                    className="h-7 w-36 text-xs"
                  />
                  <span className="text-xs text-muted-foreground">to</span>
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => {
                      setDateTo(e.target.value)
                      setStmtPage(1)
                      setSweepPage(1)
                    }}
                    className="h-7 w-36 text-xs"
                  />
                </div>
              )}

              <select
                value={stmtCategoryFilter}
                onChange={(e) => {
                  setStmtCategoryFilter(e.target.value as any)
                  setStmtPage(1)
                }}
                className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
              >
                <option value="ALL">
                  {isOrangeView ? "All Types (Checkout, Ad, Sub, P2P, Payout)" : "All Types (Checkout, Ad, Sub, C2C, CashIn)"}
                </option>
                <option value="CHECKOUT">Customer Checkouts (Order / Food / Hotel)</option>
                <option value="AD">Seller &amp; Customer Ads</option>
                <option value="SUBSCRIPTION">Seller Subscriptions</option>
                <option value="C2C">
                  {isOrangeView ? "P2P Transfers (x-flag=0 · Cron / Manual / Test)" : "C2C Transfers (Cron / Manual / Test)"}
                </option>
                <option value="CASHIN">
                  {isOrangeView ? "Orange Payouts (x-flag=1 / Manual · Sellers & Riders)" : "CashIn Payouts (Sellers & Riders)"}
                </option>
                <option value="DIRECT_RECEIPT">
                  {isOrangeView ? "Direct / Test WebPay Receipts" : "Direct / Test Push USSD Receipts"}
                </option>
              </select>

              <select
                value={stmtDirectionFilter}
                onChange={(e) => {
                  setStmtDirectionFilter(e.target.value as any)
                  setStmtPage(1)
                }}
                className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
              >
                <option value="ALL">All Directions (IN &amp; OUT)</option>
                <option value="IN">Money IN (+)</option>
                <option value="OUT">Money OUT (−)</option>
              </select>

              <div className="flex items-center gap-1">
                <Input
                  value={stmtSearch}
                  onChange={(e) => setStmtSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      setStmtSearchApplied(stmtSearch.trim())
                      setStmtPage(1)
                    }
                  }}
                  placeholder={isOrangeView ? "Search Order ID, OM Txn, P2P Ref, Phone" : "Search Ref, MP..., PP..., Phone"}
                  className="h-7 w-48 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStmtSearchApplied(stmtSearch.trim())
                    setStmtPage(1)
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  <Search className="w-3.5 h-3.5" />
                </Button>
                {stmtSearchApplied && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setStmtSearch("")
                      setStmtSearchApplied("")
                      setStmtPage(1)
                    }}
                    className="h-7 px-2 text-[11px]"
                  >
                    Clear
                  </Button>
                )}
              </div>
            </div>

            {/* Live Addition & Balance Matching Strip */}
            {(() => {
              const selectedAllTimeNet =
                stmtBucketFilter === "ALL"
                  ? walletStatement.combinedReconciliation.netCombinedBalance
                  : reconMap[stmtBucketFilter]?.netCalculatedBalance ?? 0

              let selectedLiveBalance: number | null = null
              if (walletBalances) {
                if (stmtBucketFilter === "ALL") {
                  const vals = (["MAIN", "PRIVATE", "GENERAL", "DELIVERY"] as const).map(
                    (r) => walletBalances[r]
                  )
                  if (vals.every((v) => v?.ok && v.balance != null)) {
                    selectedLiveBalance = vals.reduce((s, v) => s + Number(v!.balance || 0), 0)
                  }
                } else {
                  const info = walletBalances[stmtBucketFilter]
                  if (info?.ok && info.balance != null) {
                    selectedLiveBalance = Number(info.balance)
                  }
                }
              }

              const diff =
                selectedLiveBalance !== null
                  ? Number((selectedLiveBalance - selectedAllTimeNet).toFixed(2))
                  : null

              return (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 pt-2">
                  <div className="rounded-xl border bg-emerald-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-emerald-700">
                      Filtered Money IN (+)
                    </p>
                    <p className="text-sm font-black text-emerald-800 tabular-nums">
                      +{formatCurrency(walletStatement.filteredSummary.inflowTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-rose-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-rose-700">Filtered Money OUT (−)</p>
                    <p className="text-sm font-black text-rose-800 tabular-nums">
                      −{formatCurrency(walletStatement.filteredSummary.outflowTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-indigo-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-indigo-700">
                      {stmtBucketFilter === "ALL"
                        ? isOrangeView
                          ? "Internal P2P Moves"
                          : "Internal C2C Moves"
                        : "Filtered Net (+IN − OUT)"}
                    </p>
                    <p className="text-sm font-black text-indigo-800 tabular-nums">
                      {stmtBucketFilter === "ALL"
                        ? formatCurrency(walletStatement.filteredSummary.internalTotal)
                        : formatCurrency(walletStatement.filteredSummary.netTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-600">
                      {stmtBucketFilter === "ALL" ? "All-Wallet Addition Net" : `${stmtBucketFilter} Addition Net`}
                    </p>
                    <p className="text-sm font-black text-slate-900 tabular-nums">
                      {formatCurrency(selectedAllTimeNet)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-white px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-600">
                      {isOrangeView ? "Orange Ledger Balance" : "Live AfriMoney Balance"}
                    </p>
                    <div className="flex items-center justify-between gap-1">
                      <p className="text-sm font-black text-slate-900 tabular-nums">
                        {selectedLiveBalance !== null ? formatCurrency(selectedLiveBalance) : "—"}
                      </p>
                      {diff !== null && (
                        <Badge
                          variant="outline"
                          className={`text-[10px] font-bold ${
                            Math.abs(diff) <= 0.01
                              ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                              : "border-amber-300 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {Math.abs(diff) <= 0.01
                            ? "✓ Exact Match"
                            : `Diff ${diff > 0 ? "+" : ""}${formatCurrency(diff)}`}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              )
            })()}
          </CardHeader>

          <CardContent className="p-0 overflow-x-auto">
            {walletStatement.entries.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted-foreground">
                No completed {isOrangeView ? "Orange Money" : "AfriMoney"} transactions match the selected wallet/type/period filters.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                  <tr>
                    <th className="py-2.5 px-4">Date &amp; Time</th>
                    <th className="py-2.5 px-4">Wallet / Route</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Payer / Beneficiary</th>
                    <th className="py-2.5 px-4">{isOrangeView ? "Ref & Orange ID" : "Ref & AfriMoney ID"}</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Amount (+/−)</th>
                    <th className="py-2.5 px-4 text-right">Log</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {walletStatement.entries.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/10">
                      <td className="py-2.5 px-4 text-[11px] text-muted-foreground whitespace-nowrap">
                        {formatDate(row.timestamp)}
                      </td>
                      <td className="py-2.5 px-4">
                        {row.direction === "INTERNAL" || row.targetBucket ? (
                          <div>
                            <span className="font-bold text-[11px] text-slate-900">
                              {row.direction === "IN" && row.targetBucket
                                ? `${row.targetBucket} → ${row.bucket}`
                                : `${row.bucket} → ${row.targetBucket}`}
                            </span>
                            <div className="font-mono text-[10px] text-muted-foreground">
                              {row.direction === "IN" && row.targetWalletMsisdn
                                ? `${row.targetWalletMsisdn} → ${row.walletMsisdn}`
                                : `${row.walletMsisdn} → ${row.targetWalletMsisdn || ""}`}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <Badge variant="outline" className="text-[10px] font-bold">
                              {row.bucket}
                            </Badge>
                            <div className="font-mono text-[10px] text-muted-foreground mt-0.5">
                              {row.walletMsisdn}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <Badge
                          variant="outline"
                          className={`text-[10px] font-bold ${
                            row.category === "CASHIN_PAYOUT"
                              ? "border-rose-300 bg-rose-50 text-rose-800"
                              : row.category === "C2C_SWEEP" || row.category === "C2C_TEST"
                              ? "border-indigo-300 bg-indigo-50 text-indigo-800"
                              : row.category === "AD_PAYMENT" || row.category === "SUBSCRIPTION"
                              ? "border-amber-300 bg-amber-50 text-amber-800"
                              : "border-emerald-300 bg-emerald-50 text-emerald-800"
                          }`}
                        >
                          {row.categoryLabel}
                        </Badge>
                        {row.triggerLabel && (
                          <div className="text-[10px] text-muted-foreground mt-0.5">
                            {row.triggerLabel}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[11px] text-slate-900">
                          {row.partyLabel}
                        </div>
                        <div className="text-[10px] text-muted-foreground truncate max-w-[200px]" title={row.subLabel || ""}>
                          {row.phone ? `${row.phone} • ` : ""}
                          {row.subLabel || "—"}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-bold text-[11px] text-slate-900">
                          {row.ref}
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {row.afriTxnId || row.afriFtxnId || "—"}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <Badge variant="outline" className="text-[10px]">
                          {row.orderOrPayoutStatus || "COMPLETED"}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {row.direction === "IN" ? (
                          <span className="inline-flex items-center gap-1 font-black text-emerald-700 tabular-nums">
                            <ArrowDownLeft className="w-3.5 h-3.5" />
                            +{formatCurrency(row.amount)}
                          </span>
                        ) : row.direction === "OUT" ? (
                          <span className="inline-flex items-center gap-1 font-black text-rose-600 tabular-nums">
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            −{formatCurrency(row.amount)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-black text-indigo-700 tabular-nums">
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                            {formatCurrency(row.amount)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setInspectStatementRow(row)}
                          className="h-6 px-2 text-[10px] gap-1"
                        >
                          <FileText className="w-3 h-3" />
                          Log
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>

          {walletStatement.pagination.totalPages > 1 && (
            <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10 text-xs">
              <span className="text-muted-foreground">
                Page {walletStatement.pagination.page} of {walletStatement.pagination.totalPages} ({walletStatement.pagination.total} transactions)
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={stmtPage <= 1}
                  onClick={() => setStmtPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={stmtPage >= walletStatement.pagination.totalPages}
                  onClick={() => setStmtPage((p) => Math.min(walletStatement.pagination.totalPages, p + 1))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* C2C / P2P Wallet Transfer Analytics (Day / Week / Month + Cron vs Admin Manual) */}
      {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && sweepAnalytics && (
        <div className="space-y-4">
          {/* Period KPI Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(
              [
                {
                  key: "today",
                  title: "Today (Daily C2C)",
                  subtitle: "UTC / Sierra Leone GMT+0",
                  stats: sweepAnalytics.periodSummary.today,
                },
                {
                  key: "week",
                  title: "This Week (Mon–Now)",
                  subtitle: "Current calendar week",
                  stats: sweepAnalytics.periodSummary.week,
                },
                {
                  key: "month",
                  title: "This Month",
                  subtitle: "Current calendar month",
                  stats: sweepAnalytics.periodSummary.month,
                },
              ] as const
            ).map((card) => (
              <Card key={card.key} className="rounded-2xl border shadow-sm p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-black text-slate-900">{card.title}</p>
                    <p className="text-[11px] text-muted-foreground">{card.subtitle}</p>
                  </div>
                  <CalendarDays className="w-4 h-4 text-indigo-600" />
                </div>
                <p className="text-2xl font-black text-slate-900 tabular-nums">
                  {formatCurrency(card.stats.completedAmount)}
                </p>
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] pt-2 border-t">
                  <span className="text-muted-foreground">Daily Cron:</span>
                  <span className="font-bold text-right text-sky-700">
                    {card.stats.cronCount}x • {formatCurrency(card.stats.cronAmount)}
                  </span>
                  <span className="text-muted-foreground">Admin Manual:</span>
                  <span className="font-bold text-right text-indigo-700">
                    {card.stats.adminManualCount}x • {formatCurrency(card.stats.adminManualAmount)}
                  </span>
                  <span className="text-muted-foreground">C2C Tests:</span>
                  <span className="font-bold text-right text-amber-700">
                    {card.stats.testCount}x • {formatCurrency(card.stats.testAmount)}
                  </span>
                  <span className="text-muted-foreground">To PRIVATE / DELIV:</span>
                  <span className="font-semibold text-right tabular-nums">
                    {formatCurrency(card.stats.privateAmount)} / {formatCurrency(card.stats.deliveryAmount)}
                  </span>
                </div>
              </Card>
            ))}
          </div>

          {/* Daily / Weekly / Monthly Grouped Rollup */}
          <Card className="rounded-2xl border shadow-sm overflow-hidden">
            <CardHeader className="py-3 px-5 bg-muted/20 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600" /> C2C Transfer Summary ({groupBy === "DAY" ? "Day Basis" : groupBy === "WEEK" ? "Week Basis" : "Month Basis"})
                </CardTitle>
                <CardDescription className="text-xs">
                  Aggregated MAIN → PRIVATE / DELIVERY / GENERAL C2C wallet movement split by Automated Cron vs Admin Manual vs Test.
                </CardDescription>
              </div>
              <div className="flex items-center gap-1.5">
                {(["DAY", "WEEK", "MONTH"] as const).map((g) => (
                  <Button
                    key={g}
                    size="sm"
                    variant={groupBy === g ? "default" : "outline"}
                    className="h-7 rounded-lg text-[11px] font-bold px-2.5"
                    onClick={() => setGroupBy(g)}
                  >
                    {g === "DAY" ? "By Day" : g === "WEEK" ? "By Week" : "By Month"}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {sweepAnalytics.rollups.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  No {isOrangeView ? "Orange Money P2P" : "AfriMoney C2C"} wallet transfers recorded yet.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Period</th>
                      <th className="py-2.5 px-4">Transfers</th>
                      <th className="py-2.5 px-4">Cron (Auto)</th>
                      <th className="py-2.5 px-4">Admin Manual</th>
                      <th className="py-2.5 px-4">C2C Test</th>
                      <th className="py-2.5 px-4 text-right">→ PRIVATE</th>
                      <th className="py-2.5 px-4 text-right">→ DELIVERY</th>
                      <th className="py-2.5 px-4 text-right">Total Completed</th>
                      <th className="py-2.5 px-4 text-right">Pending / Failed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sweepAnalytics.rollups.map((r) => (
                      <tr key={r.key} className="hover:bg-muted/10">
                        <td className="py-2.5 px-4 font-mono font-bold text-[11px]">{r.label}</td>
                        <td className="py-2.5 px-4">{r.completedCount} / {r.totalCount}</td>
                        <td className="py-2.5 px-4 text-sky-700 font-semibold">
                          {r.cronCount}x ({formatCurrency(r.cronAmount)})
                        </td>
                        <td className="py-2.5 px-4 text-indigo-700 font-semibold">
                          {r.adminManualCount}x ({formatCurrency(r.adminManualAmount)})
                        </td>
                        <td className="py-2.5 px-4 text-amber-700 font-semibold">
                          {r.testCount}x ({formatCurrency(r.testAmount)})
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums">{formatCurrency(r.privateAmount)}</td>
                        <td className="py-2.5 px-4 text-right tabular-nums">{formatCurrency(r.deliveryAmount)}</td>
                        <td className="py-2.5 px-4 text-right font-black text-emerald-700 tabular-nums">
                          {formatCurrency(r.completedAmount)}
                        </td>
                        <td className="py-2.5 px-4 text-right text-[11px] text-muted-foreground">
                          {r.pendingCount}P / {r.failedCount}F
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          {/* Detailed C2C Wallet Transfers & Audit Logs */}
          <Card className="rounded-2xl border shadow-sm overflow-hidden">
            <CardHeader className="py-3.5 px-5 bg-muted/20 border-b space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-bold flex items-center gap-2">
                    <ArrowRightLeft className="w-4 h-4 text-indigo-600" /> {isOrangeView ? "Orange Money P2P Wallet Transfer Logs" : "AfriMoney C2C Wallet Transfer Logs"}
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Detailed audit log of every Cron sweep, Admin Manual sweep, and Small-Amount C2C Test with gateway payloads.
                  </CardDescription>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleExportSweepCsv}
                  disabled={sweepAnalytics.sweeps.length === 0}
                  className="h-8 rounded-xl text-xs font-semibold gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(["ALL", "TODAY", "WEEK", "MONTH", "CUSTOM"] as const).map((p) => (
                  <Button
                    key={p}
                    size="sm"
                    variant={periodFilter === p ? "default" : "outline"}
                    className="h-7 rounded-lg text-[11px] font-bold"
                    onClick={() => {
                      setPeriodFilter(p)
                      setSweepPage(1)
                    }}
                  >
                    {p === "ALL" ? "All Time" : p === "TODAY" ? "Today" : p === "WEEK" ? "This Week" : p === "MONTH" ? "This Month" : "Custom Range"}
                  </Button>
                ))}
                {periodFilter === "CUSTOM" && (
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => {
                        setDateFrom(e.target.value)
                        setSweepPage(1)
                      }}
                      className="h-7 w-36 text-xs"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input
                      type="date"
                      value={dateTo}
                      onChange={(e) => {
                        setDateTo(e.target.value)
                        setSweepPage(1)
                      }}
                      className="h-7 w-36 text-xs"
                    />
                  </div>
                )}

                <select
                  value={sweepTriggerFilter}
                  onChange={(e) => {
                    setSweepTriggerFilter(e.target.value as any)
                    setSweepPage(1)
                  }}
                  className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
                >
                  <option value="ALL">All Triggers</option>
                  <option value="CRON">Daily Cron Only</option>
                  <option value="ADMIN_MANUAL">Admin Manual Only</option>
                  <option value="TEST">C2C Tests Only</option>
                </select>
                <select
                  value={sweepBucketFilter}
                  onChange={(e) => {
                    setSweepBucketFilter(e.target.value as any)
                    setSweepPage(1)
                  }}
                  className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
                >
                  <option value="ALL">All Destinations</option>
                  <option value="PRIVATE">
                    PRIVATE ({walletBalances?.PRIVATE?.msisdn || (isOrangeView ? "Configured PRIVATE" : "123000259")})
                  </option>
                  <option value="DELIVERY">
                    DELIVERY ({walletBalances?.DELIVERY?.msisdn || (isOrangeView ? "Configured DELIVERY" : "123000261")})
                  </option>
                  <option value="GENERAL">
                    GENERAL ({walletBalances?.GENERAL?.msisdn || (isOrangeView ? "Configured GENERAL" : "123000260")})
                  </option>
                </select>
                <select
                  value={sweepStatusFilter}
                  onChange={(e) => {
                    setSweepStatusFilter(e.target.value as any)
                    setSweepPage(1)
                  }}
                  className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="COMPLETED">COMPLETED</option>
                  <option value="PENDING">PENDING</option>
                  <option value="FAILED">FAILED</option>
                </select>
              </div>
            </CardHeader>

            <CardContent className="p-0 overflow-x-auto">
              {sweepAnalytics.sweeps.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  No C2C wallet transfers match the selected period/trigger filters.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Sweep Ref</th>
                      <th className="py-2.5 px-4">Trigger &amp; Actor</th>
                      <th className="py-2.5 px-4">Route</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">Entries</th>
                      <th className="py-2.5 px-4">Mode / Status</th>
                      <th className="py-2.5 px-4">External Ref (PP...)</th>
                      <th className="py-2.5 px-4 text-right">Date &amp; Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sweepAnalytics.sweeps.map((s) => (
                      <tr key={s.id} className="hover:bg-muted/10">
                        <td className="py-2.5 px-4 font-mono font-bold text-[11px]">{s.sweepRef}</td>
                        <td className="py-2.5 px-4">
                          <Badge
                            variant="outline"
                            className={`text-[10px] font-bold ${
                              s.triggerType === "CRON"
                                ? "border-sky-300 bg-sky-50 text-sky-800"
                                : s.triggerType === "TEST"
                                ? "border-amber-300 bg-amber-50 text-amber-800"
                                : "border-indigo-300 bg-indigo-50 text-indigo-800"
                            }`}
                          >
                            {s.triggerType === "CRON"
                              ? "Daily Cron"
                              : s.triggerType === "TEST"
                              ? "C2C Test"
                              : "Admin Manual"}
                          </Badge>
                          <div className="text-[10px] text-muted-foreground mt-0.5 truncate max-w-[160px]" title={s.initiatedByEmail || s.initiatedByLabel || ""}>
                            {s.initiatedByLabel || "Admin"}
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          {s.fromBucket} ({s.fromWallet}) → {s.toBucket} ({s.toWallet})
                        </td>
                        <td className="py-2.5 px-4 text-right font-black tabular-nums">{formatCurrency(s.totalAmount)}</td>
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
                          <span className="mr-1">{formatDate(s.createdAt)}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setInspectBatch(s)}
                            className="h-6 px-2 text-[10px] gap-1"
                          >
                            <FileText className="w-3 h-3" />
                            Log
                          </Button>
                          {s.status === "PENDING" && (
                            <span className="inline-flex gap-1 ml-1">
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
              )}
            </CardContent>

            {sweepAnalytics.sweepPagination.totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10 text-xs">
                <span className="text-muted-foreground">
                  Page {sweepAnalytics.sweepPagination.page} of {sweepAnalytics.sweepPagination.totalPages} ({sweepAnalytics.sweepPagination.total} transfers)
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={sweepPage <= 1}
                    onClick={() => setSweepPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={sweepPage >= sweepAnalytics.sweepPagination.totalPages}
                    onClick={() => setSweepPage((p) => Math.min(sweepAnalytics.sweepPagination.totalPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {/* AfriMoney CashIn Payout Logs (Seller & Rider Disbursements) */}
          <Card className="rounded-2xl border shadow-sm overflow-hidden">
            <CardHeader className="py-3.5 px-5 bg-muted/20 border-b space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-bold flex items-center gap-2">
                    <Banknote className="w-4 h-4 text-emerald-600" /> {isOrangeView ? "Orange Money Payout Logs (Sellers & Riders)" : "AfriMoney CashIn Payout Logs (Sellers & Riders)"}
                    <InfoHint
                      title={isOrangeView ? "Seller & Rider Orange Payouts" : "Seller & Rider CashIn Payouts"}
                      text={
                        isOrangeView
                          ? "Shows every Orange Money payout sent to Sellers (MAIN) and Riders (DELIVERY) for the selected period filter above."
                          : "Shows every AfriMoney CashIn transfer sent to Sellers (from MAIN 123000258) and Riders (from DELIVERY 123000261) for the selected period filter above."
                      }
                    />
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Tracks all Seller payouts (MAIN) &amp; Rider payouts (DELIVERY) with gateway request/response logs.
                  </CardDescription>
                </div>
                {sweepAnalytics.cashInSummary && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <Badge variant="outline" className="font-semibold">
                      Today: {sweepAnalytics.cashInSummary.today.count}x • {formatCurrency(sweepAnalytics.cashInSummary.today.amount)}
                    </Badge>
                    <Badge variant="outline" className="font-semibold">
                      Week: {sweepAnalytics.cashInSummary.week.count}x • {formatCurrency(sweepAnalytics.cashInSummary.week.amount)}
                    </Badge>
                    <Badge variant="outline" className="font-semibold">
                      Month: {sweepAnalytics.cashInSummary.month.count}x • {formatCurrency(sweepAnalytics.cashInSummary.month.amount)}
                    </Badge>
                  </div>
                )}
              </div>
            </CardHeader>

            <CardContent className="p-0 overflow-x-auto">
              {!sweepAnalytics.cashInLogs || sweepAnalytics.cashInLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  {isOrangeView
                    ? "No Orange Money seller/rider payouts found for the selected time range."
                    : "No AfriMoney CashIn seller/rider payouts found for the selected time range."}
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Type &amp; Beneficiary</th>
                      <th className="py-2.5 px-4">Source Wallet</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">{isOrangeView ? "Orange Ref" : "AfriMoney Ref"}</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Admin</th>
                      <th className="py-2.5 px-4 text-right">Date &amp; Audit Log</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sweepAnalytics.cashInLogs.map((c) => (
                      <tr key={c.id} className="hover:bg-muted/10">
                        <td className="py-2.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="text-[10px] font-bold">
                              {c.sellerSector}
                            </Badge>
                            <span className="font-mono text-[10px] text-muted-foreground">{c.sellerId.slice(-8)}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-0.5 max-w-xs truncate" title={c.payoutAccountSnapshot || ""}>
                            {c.payoutAccountSnapshot || "—"}
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          <span className="font-bold text-[11px]">
                            {c.sourceBucket || (c.sellerSector === "RIDER" ? "DELIVERY" : "MAIN")}
                          </span>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            {c.sourceWallet || "—"}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right font-black tabular-nums">
                          {formatCurrency(c.requestedAmount)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px]">
                          {c.payoutReference || "—"}
                        </td>
                        <td className="py-2.5 px-4">
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              c.status === "CASHIN_PENDING" || c.status === "PENDING"
                                ? "border-amber-300 bg-amber-50 text-amber-800"
                                : c.status === "REJECTED"
                                ? "border-rose-300 bg-rose-50 text-rose-700"
                                : "border-emerald-300 bg-emerald-50 text-emerald-700"
                            }`}
                          >
                            {c.status}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-4 text-[11px] text-muted-foreground">
                          {c.disbursedByLabel || "Admin"}
                        </td>
                        <td className="py-2.5 px-4 text-right text-muted-foreground space-x-2">
                          <span>{formatDate(c.disbursedAt || c.requestedAt)}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setInspectCashIn(c)}
                            className="h-6 px-2 text-[10px] gap-1"
                          >
                            <FileText className="w-3 h-3" />
                            View Log
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>

            {sweepAnalytics.cashInPagination && sweepAnalytics.cashInPagination.totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10 text-xs">
                <span className="text-muted-foreground">
                  Page {sweepAnalytics.cashInPagination.page} of {sweepAnalytics.cashInPagination.totalPages} ({sweepAnalytics.cashInPagination.total} payouts)
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cashInPage <= 1}
                    onClick={() => setCashInPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cashInPage >= sweepAnalytics.cashInPagination.totalPages}
                    onClick={() => setCashInPage((p) => Math.min(sweepAnalytics.cashInPagination!.totalPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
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
              No split ledger rows match the current filter. Click &quot;Sync Past Orders&quot; to import fulfilled historical records.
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
              <Truck className="w-4 h-4 text-indigo-600" /> Transfer Commission &amp; Rider Funds ({sweepModal.toBucket})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Moves pending delivered order funds from MAIN ({walletBalances?.MAIN?.msisdn || (isOrangeView ? "OM MAIN" : "123000258")}) to{" "}
              {sweepModal.toBucket === "ALL" ? "Commission (PRIVATE) & Rider Pool (DELIVERY)" : sweepModal.toBucket}. Once sent, orders are marked SWEPT so the Daily Cron never repeats them.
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
                {isOrangeView ? "Auto Transfer via Orange P2P" : "Auto Transfer via AfriMoney"}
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
                Enter Receipt Manually
              </button>
            </div>
            {sweepMode === "MANUAL" && (sweepModal.toBucket === "ALL" ? (
              <>
                <div>
                  <label className="text-xs font-semibold block mb-1">
                    PRIVATE (Commission {walletBalances?.PRIVATE?.msisdn || "123000259"}) {isOrangeView ? "P2P" : "C2C"} Reference <span className="text-rose-500">*</span>
                  </label>
                  <Input
                    value={sweepPrivateRef}
                    onChange={(e) => setSweepPrivateRef(e.target.value)}
                    placeholder={isOrangeView ? "e.g. OMP... or TransactionID" : "e.g. PP261209.1659.45261"}
                    className="text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold block mb-1">
                    DELIVERY (Rider Pool {walletBalances?.DELIVERY?.msisdn || "123000261"}) {isOrangeView ? "P2P" : "C2C"} Reference <span className="text-rose-500">*</span>
                  </label>
                  <Input
                    value={sweepDeliveryRef}
                    onChange={(e) => setSweepDeliveryRef(e.target.value)}
                    placeholder={isOrangeView ? "e.g. OMP... or TransactionID" : "e.g. PP261209.1659.45262"}
                    className="text-xs"
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="text-xs font-semibold block mb-1">
                  {isOrangeView ? "Orange Money Portal / P2P Reference" : "AfriMoney Portal C2C Reference"} <span className="text-rose-500">*</span>
                </label>
                <Input
                  value={sweepTransferRef}
                  onChange={(e) => setSweepTransferRef(e.target.value)}
                  placeholder={isOrangeView ? "e.g. OMP... or TransactionID" : "e.g. PP261209.1659.45261"}
                  className="text-xs"
                />
              </div>
            ))}
            {sweepMode === "C2C_API" && (
              <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-[11px] font-medium">
                {isOrangeView ? (
                  <>
                    Executes live <span className="font-mono">Cellcube P2P v2.0</span> transfer from MAIN (
                    {walletBalances?.MAIN?.msisdn || "76830817"}) via VPN bridge (60s gap per MSISDN).
                  </>
                ) : (
                  <>
                    Executes live <span className="font-mono">/c2c/1.0</span> transfer from MAIN
                    (123000258) using configured MPIN and saves the returned <span className="font-mono">PP...</span> transaction ID.
                  </>
                )}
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
            {sweepModalError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                {sweepModalError}
              </div>
            )}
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
              Confirm &amp; Transfer Funds
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Small-Amount Live C2C Test Modal */}
      <Dialog open={testC2CModalOpen} onOpenChange={setTestC2CModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-amber-600" /> Test Transfer (Small Amount)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Sends a real small test transfer via {isOrangeView ? "Orange Money Cellcube P2P" : "AfriMoney C2C"} from{" "}
              <span className="font-mono font-bold">
                MAIN ({isOrangeView ? walletBalances?.MAIN?.msisdn || "76830817" : "123000258"})
              </span>{" "}
              without affecting order split accounting.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border text-xs">
              <span className="text-muted-foreground font-semibold">
                {isOrangeView ? "MAIN" : "Live MAIN"} ({isOrangeView ? walletBalances?.MAIN?.msisdn || "76830817" : "123000258"}) Available:
              </span>
              <div className="flex items-center gap-2">
                <span className="font-black text-slate-900">
                  {walletBalances?.MAIN?.ok && typeof walletBalances.MAIN.balance === "number"
                    ? formatCurrency(walletBalances.MAIN.balance)
                    : checkingBalances
                    ? "Checking..."
                    : "Click Refresh"}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => loadSplits(true, false)}
                  disabled={checkingBalances}
                  className="h-6 px-1.5"
                >
                  <RefreshCw className={`w-3 h-3 ${checkingBalances ? "animate-spin" : ""}`} />
                </Button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1">Destination Wallet</label>
              <select
                value={testToBucket}
                onChange={(e) => setTestToBucket(e.target.value as any)}
                className="w-full rounded-xl border bg-background px-3 py-2 text-xs font-semibold"
              >
                <option value="PRIVATE">
                  PRIVATE — Commission Pool ({walletBalances?.PRIVATE?.msisdn || (isOrangeView ? "Configured PRIVATE" : "123000259")})
                </option>
                <option value="DELIVERY">
                  DELIVERY — Rider Pool ({walletBalances?.DELIVERY?.msisdn || (isOrangeView ? "Configured DELIVERY" : "123000261")})
                </option>
                <option value="GENERAL">
                  GENERAL — Subscriptions &amp; Ads ({walletBalances?.GENERAL?.msisdn || (isOrangeView ? "Configured GENERAL" : "123000260")})
                </option>
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1">Small Test Amount (SLE)</label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="500"
                  value={testAmount}
                  onChange={(e) => setTestAmount(e.target.value)}
                  className="text-xs font-bold"
                />
                {["0.50", "1.00", "2.00"].map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setTestAmount(preset)}
                    className="h-8 px-2 text-xs font-bold"
                  >
                    {preset}
                  </Button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1">Remarks / Note</label>
              <Input
                value={testNote}
                onChange={(e) => setTestNote(e.target.value)}
                placeholder="Live small-amount C2C verification"
                className="text-xs"
              />
            </div>

            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px]">
              Validated against live MAIN balance before dispatch. Logged as <span className="font-mono">C2C_TEST</span> with <span className="font-mono">entryCount: 0</span> and full gateway audit trail in Payment Logs.
            </div>
            {testModalError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                {testModalError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTestC2CModalOpen(false)} disabled={runningTestC2C}>
              Cancel
            </Button>
            <Button onClick={handleExecuteTestC2C} disabled={runningTestC2C} className="bg-amber-600 hover:bg-amber-700 text-white">
              {runningTestC2C ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
              Send Test Transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* C2C Batch PaymentLog Inspector Modal */}
      <Dialog
        open={Boolean(inspectBatch)}
        onOpenChange={(open) => {
          if (!open) setInspectBatch(null)
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileText className="w-4 h-4 text-indigo-600" /> C2C Transfer Audit Log · {inspectBatch?.sweepRef}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {inspectBatch?.fromBucket} ({inspectBatch?.fromWallet}) → {inspectBatch?.toBucket} ({inspectBatch?.toWallet}) • {inspectBatch ? formatCurrency(inspectBatch.totalAmount) : ""} • Ref: {inspectBatch?.externalTransferId || "Pending"}
            </DialogDescription>
          </DialogHeader>
          {inspectBatch && (
            <PaymentLogsTimeline
              paymentSection="PAYOUT"
              correlationKey={`SWEEP:${inspectBatch.sweepRef}`}
              entityId={inspectBatch.id}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* CashIn Payout PaymentLog Inspector Modal */}
      <Dialog
        open={Boolean(inspectCashIn)}
        onOpenChange={(open) => {
          if (!open) setInspectCashIn(null)
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Banknote className="w-4 h-4 text-emerald-600" /> {isOrangeView || inspectCashIn?.payoutChannel?.startsWith("ORANGE_MONEY") ? "Orange Money Payout Log" : "AfriMoney CashIn Log"} · {inspectCashIn?.sellerSector} ({inspectCashIn?.payoutReference || inspectCashIn?.id})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Source: {inspectCashIn?.sourceBucket || "MAIN"} ({inspectCashIn?.sourceWallet || (isOrangeView ? "OM MAIN" : "123000258")}) • {inspectCashIn ? formatCurrency(inspectCashIn.requestedAmount) : ""} • {inspectCashIn?.payoutAccountSnapshot || ""}
            </DialogDescription>
          </DialogHeader>
          {inspectCashIn && (
            <PaymentLogsTimeline
              paymentSection="PAYOUT"
              entityId={inspectCashIn.id}
              searchFallback={inspectCashIn.payoutReference || inspectCashIn.id}
              title={isOrangeView || inspectCashIn?.payoutChannel?.startsWith("ORANGE_MONEY") ? "Orange Money Payout Audit Timeline" : "AfriMoney CashIn Audit Timeline"}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Unified Statement Row PaymentLog Inspector Modal */}
      <Dialog
        open={Boolean(inspectStatementRow)}
        onOpenChange={(open) => {
          if (!open) setInspectStatementRow(null)
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileText className="w-4 h-4 text-emerald-600" /> {inspectStatementRow?.categoryLabel} · {inspectStatementRow?.ref}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Wallet: {inspectStatementRow?.bucket} ({inspectStatementRow?.walletMsisdn}) •{" "}
              {inspectStatementRow ? formatCurrency(inspectStatementRow.amount) : ""} •{" "}
              {inspectStatementRow?.afriTxnId || inspectStatementRow?.afriFtxnId || (isOrangeView ? "No Orange Ref" : "No Afri Ref")}
            </DialogDescription>
          </DialogHeader>
          {inspectStatementRow && (
            <PaymentLogsTimeline
              paymentSection={inspectStatementRow.entitySection}
              entityId={
                inspectStatementRow.category === "DIRECT_TEST_RECEIPT"
                  ? undefined
                  : inspectStatementRow.entityId
              }
              correlationKey={inspectStatementRow.correlationKey}
              gatewayTxnId={isOrangeView ? undefined : inspectStatementRow.afriTxnId}
              gatewayFtxnId={isOrangeView ? undefined : inspectStatementRow.afriFtxnId}
              omOrderId={isOrangeView ? inspectStatementRow.afriFtxnId : undefined}
              omTxnId={isOrangeView ? inspectStatementRow.afriTxnId : undefined}
              searchFallback={
                inspectStatementRow.afriTxnId ||
                inspectStatementRow.afriFtxnId ||
                inspectStatementRow.ref
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
