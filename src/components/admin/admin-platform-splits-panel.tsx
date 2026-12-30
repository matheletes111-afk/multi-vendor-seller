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
import { AdminAccordionSection } from "@/components/admin/orders/admin-accordion-section"
import { formatCurrency, formatDate } from "@/lib/utils"
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Banknote,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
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
  { shortName: string; title: string; subtitle: string; colorClass: string }
> = {
  MAIN: {
    shortName: "Main Wallet",
    title: "Main · Customer Payments",
    subtitle: "Receives customer payments and pays sellers after delivery.",
    colorClass: "border-l-blue-500 from-blue-500/10",
  },
  PRIVATE: {
    shortName: "Commission Wallet",
    title: "Commission · Platform Earnings",
    subtitle: "Holds the platform's commission from delivered orders.",
    colorClass: "border-l-indigo-500 from-indigo-500/10",
  },
  GENERAL: {
    shortName: "Ads & Plans Wallet",
    title: "Ads & Plans · Direct Revenue",
    subtitle: "Collects seller ad payments and subscription plans.",
    colorClass: "border-l-amber-500 from-amber-500/10",
  },
  DELIVERY: {
    shortName: "Rider Delivery Wallet",
    title: "Delivery · Rider Pool",
    subtitle: "Holds customer delivery fees used to pay riders.",
    colorClass: "border-l-emerald-500 from-emerald-500/10",
  },
}

function InfoHint({
  title,
  text,
  example,
}: {
  title: string
  text: string
  example?: string
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={text}
          aria-label={`Info: ${title}`}
          className="inline-flex items-center justify-center w-4 h-4 rounded-full text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors shrink-0"
        >
          <Info className="w-3.5 h-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3.5 text-xs space-y-2 shadow-xl rounded-2xl">
        <p className="font-bold text-slate-900 dark:text-slate-100">{title}</p>
        <p className="text-muted-foreground leading-relaxed">{text}</p>
        {example && (
          <div className="rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-900/50 p-2.5 text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
            <span className="font-bold text-blue-800 dark:text-blue-300">Example: </span>
            {example}
          </div>
        )}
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
  const [expandedWalletCards, setExpandedWalletCards] = useState<Record<string, boolean>>({})
  const [walletGuideOpen, setWalletGuideOpen] = useState(false)
  const [stmtSectionOpen, setStmtSectionOpen] = useState(true)
  const stmtSectionRef = useRef<HTMLDivElement | null>(null)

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
              text: `${isOrangeView ? "Orange Money" : "Live AfriMoney"} Wallet Balances Refreshed — ${summary}`,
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

  const handleExportSweepCsv = async () => {
    let rows = sweepAnalytics?.sweeps || recentSweeps
    const totalSweeps = sweepAnalytics?.sweepPagination?.total ?? rows.length
    if (totalSweeps > rows.length) {
      try {
        const params = new URLSearchParams({
          gateway: activeGateway,
          period: periodFilter,
          sweepTrigger: sweepTriggerFilter,
          sweepBucket: sweepBucketFilter,
          sweepStatus: sweepStatusFilter,
          sweepPage: "1",
          sweepLimit: "2000",
        })
        if (periodFilter === "CUSTOM") {
          if (dateFrom) params.set("dateFrom", dateFrom)
          if (dateTo) params.set("dateTo", dateTo)
        }
        const res = await fetch(`/api/admin/payouts/splits?${params.toString()}`, { cache: "no-store" })
        const json = await res.json().catch(() => null)
        if (json?.success && json?.data?.sweepAnalytics?.sweeps) {
          rows = json.data.sweepAnalytics.sweeps
        }
      } catch {
        /* fallback to current page rows */
      }
    }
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

      {/* Simple 1-Line Guide + Full Example Button */}
      <div className="rounded-2xl border border-blue-200/70 bg-blue-50/60 dark:bg-blue-950/20 px-4 py-3 text-xs text-slate-700 dark:text-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5">
          <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span>
            <strong>How wallets work:</strong> Customer payments first arrive in the <strong>Main Wallet</strong>. Once an order is delivered, the platform&apos;s commission moves to the <strong>Commission Wallet</strong> and the rider&apos;s fee moves to the <strong>Rider Delivery Wallet</strong>.
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setWalletGuideOpen(true)}
          className="h-7 rounded-xl text-[11px] font-bold border-blue-300 bg-white hover:bg-blue-50 text-blue-800 gap-1 shrink-0 self-start sm:self-auto"
        >
          <Info className="w-3.5 h-3.5 text-blue-600" />
          What means what? (Examples)
        </Button>
      </div>

      {/* 4 Simple Wallet Cards */}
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
          const isCardExpanded = Boolean(expandedWalletCards[b.bucket])
          const gwLabel = isOrangeView ? "Orange Money" : "AfriMoney"

          const cardInfoMap: Record<
            BucketSummary["bucket"],
            { text: string; example: string }
          > = {
            MAIN: {
              text: `All customer ${gwLabel} checkouts (Products, Services, Food, Hotels) land here first. When orders are delivered, you pay Sellers from this wallet and move Commission & Rider fees out.`,
              example: `Customer pays NLe 102.00 (NLe 50 item + NLe 52 delivery). Before delivery: NLe 102 sits in Main. After delivery: NLe 5 moves to Commission, NLe 52 moves to Delivery, and NLe 45 stays in Main to pay the Seller.`,
            },
            PRIVATE: {
              text: `Holds the platform's commission earnings from delivered ${gwLabel} orders (minus any platform coupon discount absorbed).`,
              example: `An item is NLe 50.00 with 10% commission. Once delivered, NLe 5.00 becomes ready to move from Main into Commission Wallet.`,
            },
            GENERAL: {
              text: `Receives 100% of direct ${gwLabel} payments from Seller Ads and Subscription Plans. These never go through Main.`,
              example: `A seller buys an ad for NLe 25.00 or a plan for NLe 50.00 -> that money goes straight into Ads & Plans Wallet.`,
            },
            DELIVERY: {
              text: `Holds customer delivery fees from delivered ${gwLabel} orders so you can pay Delivery Riders separately from seller money.`,
              example: `Customer paid NLe 52.00 for delivery. After delivery, NLe 52.00 moves from Main to Delivery Wallet to pay the rider.`,
            },
          }

          const balanceInfoMap: Record<
            BucketSummary["bucket"],
            { text: string; example: string }
          > = {
            MAIN: {
              text: isOrangeView
                ? `Calculated ${gwLabel} balance for Main (${b.walletMsisdn}) based on all recorded WebPay collections, P2P transfers, and payouts.`
                : `Real live money currently sitting inside AfriMoney SIM/account ${b.walletMsisdn}. Includes waiting-delivery orders, seller payables, and any manual/test funds.`,
              example: isOrangeView
                ? `Received NLe 102.00 from WebPay − NLe 0.00 moved out = NLe 102.00.`
                : `If Tracked Net is NLe 102.00 and Live Balance shows NLe 112.30, the extra NLe 10.30 was already in the AfriMoney wallet before or came from an outside transfer.`,
            },
            PRIVATE: {
              text: isOrangeView
                ? `Calculated ${gwLabel} Commission Wallet balance (${b.walletMsisdn}).`
                : `Real live balance currently sitting inside AfriMoney Commission account ${b.walletMsisdn}.`,
              example: `Once you move NLe 5.00 commission from Main, this balance increases by NLe 5.00.`,
            },
            GENERAL: {
              text: isOrangeView
                ? `Calculated ${gwLabel} Ads & Plans Wallet balance (${b.walletMsisdn}).`
                : `Real live balance inside AfriMoney Ads & Plans account ${b.walletMsisdn}.`,
              example: `Seller pays NLe 30.00 for an ad -> balance increases by NLe 30.00.`,
            },
            DELIVERY: {
              text: isOrangeView
                ? `Calculated ${gwLabel} Rider Delivery Wallet balance (${b.walletMsisdn}).`
                : `Real live balance inside AfriMoney Rider Delivery account ${b.walletMsisdn}.`,
              example: `NLe 52.00 moved from Main − NLe 52.00 paid to rider = NLe 0.00 left.`,
            },
          }

          return (
            <Card
              key={b.bucket}
              className={`rounded-2xl border shadow-sm bg-gradient-to-br ${meta.colorClass} via-background to-background border-l-4 p-4`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-black tracking-tight text-slate-900 dark:text-slate-100">
                        {meta.title}
                      </p>
                      <InfoHint
                        title={`What is ${meta.shortName}?`}
                        text={cardInfoMap[b.bucket].text}
                        example={cardInfoMap[b.bucket].example}
                      />
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                      {meta.subtitle}
                    </p>
                  </div>
                  <Badge variant="outline" className="font-mono text-[10px] shrink-0">
                    {b.walletMsisdn}
                  </Badge>
                </div>

                {/* Primary Hero Balance */}
                {isAfriView ? (
                  <div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {isOrangeView ? "Wallet Balance" : "Live Wallet Balance"}
                      </span>
                      <InfoHint
                        title={`${meta.shortName} Balance (${b.walletMsisdn})`}
                        text={balanceInfoMap[b.bucket].text}
                        example={balanceInfoMap[b.bucket].example}
                      />
                    </div>
                    {live ? (
                      live.ok && live.balance != null ? (
                        <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                          {formatCurrency(live.balance)}
                        </p>
                      ) : live.configured ? (
                        <p className="text-xs font-bold text-rose-600 mt-1">
                          {live.message || "Balance unavailable"}
                        </p>
                      ) : (
                        <span className="inline-block mt-1 text-[11px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-md">
                          Wallet PIN not configured
                        </span>
                      )
                    ) : (
                      <p className="text-lg font-bold text-slate-400 tabular-nums mt-0.5">
                        {checkingBalances ? "Checking..." : "—"}
                      </p>
                    )}

                    {/* Single clear status line */}
                    {b.bucket === "MAIN" && (sweepAnalytics?.escrowSummary?.pendingDeliveryAmount || 0) > 0 && (
                      <p className="text-[11px] text-sky-700 font-semibold mt-1.5 flex items-center gap-1">
                        <span>
                          {formatCurrency(sweepAnalytics?.escrowSummary?.pendingDeliveryAmount || 0)} waiting for order delivery
                        </span>
                        <InfoHint
                          title="Waiting for Order Delivery"
                          text="Paid orders that are not marked Delivered yet. Until delivered, the full amount stays inside Main Wallet."
                          example="Order #150 (NLe 102.00) is Processing. Once Delivered, it automatically splits into Seller Payable (NLe 45), Commission (NLe 5), and Delivery (NLe 52)."
                        />
                      </p>
                    )}
                    {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && (
                      <p className="text-[11px] font-semibold mt-1.5 text-muted-foreground flex items-center gap-1">
                        {b.readyForSweep > 0 ? (
                          <span className="text-amber-700">
                            {formatCurrency(b.readyForSweep)} ready to move from Main
                          </span>
                        ) : (
                          <span>Nothing pending to transfer from Main</span>
                        )}
                        <InfoHint
                          title="Ready to Move from Main"
                          text={`Delivered ${b.bucket === "PRIVATE" ? "platform commissions" : "rider delivery fees"} currently sitting in Main that are ready to transfer into ${meta.shortName}.`}
                          example={`If an order with ${b.bucket === "PRIVATE" ? "NLe 5.00 commission" : "NLe 52.00 delivery"} is delivered, it shows here until moved via button or Daily Cron.`}
                        />
                      </p>
                    )}
                    {b.bucket === "GENERAL" && (
                      <p className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center gap-1">
                        <span>Ads &amp; plans collected: {formatCurrency(b.directRevenue)}</span>
                        <InfoHint
                          title="Ads & Plans Collected"
                          text="Direct revenue collected from seller ads and subscription plans."
                          example="Seller pays NLe 25.00 for an ad -> shows NLe 25.00 here."
                        />
                      </p>
                    )}
                  </div>
                ) : (
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Wallet Balance
                    </span>
                    <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                      {formatCurrency(b.netLiveTotal)}
                    </p>
                  </div>
                )}

                {/* Quick Transfer Button when funds are ready */}
                {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && b.readyForSweep > 0 && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setSweepModalError(null)
                      setSweepModal({ open: true, toBucket: b.bucket as "PRIVATE" | "DELIVERY" })
                    }}
                    className="w-full h-8 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white"
                  >
                    Move {formatCurrency(b.readyForSweep)} to {b.bucket === "PRIVATE" ? "Commission" : "Rider Pool"}
                  </Button>
                )}

                {/* Optional Collapsible Breakdown (Each row has its own ⓘ + example) */}
                <div className="pt-2 border-t border-muted/40">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedWalletCards((prev) => ({ ...prev, [b.bucket]: !prev[b.bucket] }))
                    }
                    className="w-full flex items-center justify-between text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <span>{isCardExpanded ? "Hide breakdown" : "Show breakdown"}</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${isCardExpanded ? "rotate-180" : ""}`}
                    />
                  </button>

                  {isCardExpanded && (
                    <div className="grid grid-cols-2 gap-y-1.5 gap-x-1 text-[11px] pt-2 mt-2 border-t border-muted/30">
                      {isAfriView && recon && (
                        <>
                          <span className="text-muted-foreground flex items-center gap-1">
                            Money In (+):
                            <InfoHint
                              title="Money In (+)"
                              text={`Total completed ${gwLabel} payments and incoming transfers received into ${meta.shortName}.`}
                              example={
                                b.bucket === "MAIN"
                                  ? "Customer paid NLe 102.00 for an order -> Money In increases by +NLe 102.00."
                                  : `NLe 5.00 transferred into ${meta.shortName} -> Money In shows +NLe 5.00.`
                              }
                            />
                          </span>
                          <span className="font-bold text-emerald-700 text-right tabular-nums">
                            +{formatCurrency(recon.inflowTotal)}
                          </span>

                          <span className="text-muted-foreground flex items-center gap-1">
                            Money Out (−):
                            <InfoHint
                              title="Money Out (−)"
                              text={`Total money sent out from ${meta.shortName} (seller/rider payouts or wallet-to-wallet transfers).`}
                              example={
                                b.bucket === "MAIN"
                                  ? "Paid NLe 45.00 to seller + moved NLe 5.00 to Commission -> Money Out shows −NLe 50.00."
                                  : "Paid NLe 52.00 to a rider -> Money Out shows −NLe 52.00."
                              }
                            />
                          </span>
                          <span className="font-bold text-rose-600 text-right tabular-nums">
                            −{formatCurrency(recon.outflowTotal)}
                          </span>

                          <span className="text-muted-foreground flex items-center gap-1">
                            Tracked Net:
                            <InfoHint
                              title="Tracked Net (Platform Calculation)"
                              text="Money In (+) minus Money Out (−) tracked by our system database. Click the number to filter the transaction list below to this wallet."
                              example="Money In NLe 102.00 − Money Out NLe 0.00 = Tracked Net NLe 102.00."
                            />
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setStmtBucketFilter(b.bucket)
                              setStmtPage(1)
                              setStmtSectionOpen(true)
                              stmtSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
                            }}
                            className="font-bold text-indigo-700 text-right tabular-nums underline decoration-dotted"
                          >
                            {formatCurrency(recon.netCalculatedBalance)}
                          </button>

                          {reconDiff !== null && (
                            <>
                              <span className="text-muted-foreground flex items-center gap-1">
                                Match Check:
                                <InfoHint
                                  title="Match Check (Live vs Tracked)"
                                  text="Compares the real wallet balance with the system's Tracked Net. 'Exact Match' means NLe 0.00 difference. A positive diff means extra pre-existing or outside balance sits in that SIM."
                                  example="Live NLe 112.30 − Tracked NLe 102.00 = +NLe 10.30 (meaning NLe 10.30 was already in the wallet from before or from an unrecorded transfer)."
                                />
                              </span>
                              <span className={`font-bold text-right ${liveMatchesRecon ? "text-emerald-700" : "text-amber-700"}`}>
                                {liveMatchesRecon ? "✓ Exact Match" : `${reconDiff > 0 ? "+" : ""}${formatCurrency(reconDiff)}`}
                              </span>
                            </>
                          )}
                        </>
                      )}

                      {b.bucket === "MAIN" && (
                        <>
                          <span className="text-muted-foreground flex items-center gap-1">
                            Waiting Delivery:
                            <InfoHint
                              title="Waiting Delivery (Escrow)"
                              text={`Customer ${gwLabel} payments already received for orders that are NOT delivered yet. Once delivered, these split into Seller Owed, Commission, and Rider Pool.`}
                              example="Order #150 (NLe 102.00) is still Processing -> shows NLe 102.00 here until Delivered."
                            />
                          </span>
                          <span className="font-bold text-sky-700 text-right tabular-nums">
                            {formatCurrency(sweepAnalytics?.escrowSummary?.pendingDeliveryAmount || 0)}
                          </span>

                          <span className="text-muted-foreground flex items-center gap-1">
                            Owed to Sellers:
                            <InfoHint
                              title="Owed to Sellers (Unpaid)"
                              text="Money from DELIVERED orders that belongs to sellers and is still waiting for you to pay them."
                              example="NLe 50.00 item delivered − NLe 5.00 (10% commission) = NLe 45.00 owed to the seller."
                            />
                          </span>
                          <span className="font-bold text-right tabular-nums">{formatCurrency(b.allocated)}</span>

                          <span className="text-muted-foreground flex items-center gap-1">
                            Paid to Sellers:
                            <InfoHint
                              title="Paid to Sellers"
                              text="Total amount already disbursed/sent to sellers from Main Wallet."
                              example="You paid NLe 45.00 to Seller A -> Paid to Sellers becomes NLe 45.00 and Owed becomes NLe 0.00."
                            />
                          </span>
                          <span className="font-bold text-emerald-600 text-right tabular-nums">
                            {formatCurrency(b.disbursed)}
                          </span>
                        </>
                      )}

                      {(b.bucket === "PRIVATE" || b.bucket === "DELIVERY") && (
                        <>
                          <span className="text-muted-foreground flex items-center gap-1">
                            Pending from Main:
                            <InfoHint
                              title="Pending from Main"
                              text={`Delivered ${b.bucket === "PRIVATE" ? "platform commission" : "rider delivery fees"} still sitting in Main Wallet waiting to be moved here.`}
                              example={
                                b.bucket === "PRIVATE"
                                  ? "Order delivered with NLe 5.00 commission -> shows NLe 5.00 here until transferred."
                                  : "Order delivered with NLe 52.00 delivery fee -> shows NLe 52.00 here until transferred."
                              }
                            />
                          </span>
                          <span className="font-bold text-amber-600 text-right tabular-nums">
                            {formatCurrency(b.readyForSweep)}
                          </span>

                          <span className="text-muted-foreground flex items-center gap-1">
                            Already Moved:
                            <InfoHint
                              title="Already Moved to This Wallet"
                              text={`Total funds already moved from Main into ${meta.shortName} via Auto Daily Cron or Manual Transfer.`}
                              example={`Cron moved NLe ${b.bucket === "PRIVATE" ? "5.00" : "52.00"} from Main -> shows here.`}
                            />
                          </span>
                          <span className="font-bold text-indigo-600 text-right tabular-nums">
                            {formatCurrency(b.swept)}
                          </span>

                          {b.bucket === "DELIVERY" && (
                            <>
                              <span className="text-muted-foreground flex items-center gap-1">
                                Paid to Riders:
                                <InfoHint
                                  title="Paid to Riders"
                                  text="Total delivery fees already paid out to delivery riders from Rider Delivery Wallet."
                                  example="Paid NLe 52.00 to Rider -> shows NLe 52.00 here."
                                />
                              </span>
                              <span className="font-bold text-emerald-600 text-right tabular-nums">
                                {formatCurrency(b.disbursed)}
                              </span>
                            </>
                          )}
                        </>
                      )}

                      {b.bucket === "GENERAL" && (
                        <>
                          <span className="text-muted-foreground flex items-center gap-1">
                            Ads &amp; Plans:
                            <InfoHint
                              title="Ads & Plans Revenue"
                              text="100% direct revenue from seller ads and subscription plans received into this wallet."
                              example="Seller bought a NLe 25.00 ad -> shows NLe 25.00."
                            />
                          </span>
                          <span className="font-bold text-amber-700 text-right tabular-nums">
                            {formatCurrency(b.directRevenue)}
                          </span>
                        </>
                      )}

                      {b.codTestOnly !== 0 && (
                        <>
                          <span className="text-muted-foreground flex items-center gap-1">
                            COD (Test Only):
                            <InfoHint
                              title="Cash on Delivery (Reference Only)"
                              text="Orders paid in cash (COD). No online wallet transfer happens for these."
                              example="Customer paid NLe 50 cash to rider directly."
                            />
                          </span>
                          <span className="font-semibold text-slate-500 text-right tabular-nums">
                            {formatCurrency(b.codTestOnly)}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </Card>
          )
        })}
      </div>

      {/* Simple Action Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-muted/30 p-3.5 sm:p-4 rounded-2xl border">
        <div className="flex flex-wrap items-center gap-2">
          {lockedGateway ? (
            <div className="flex items-center gap-2">
              <Badge className="bg-slate-900 text-white text-xs font-bold px-2.5 py-1">
                {lockedGateway === "AFRIMONEY"
                  ? "AfriMoney"
                  : lockedGateway === "ORANGE_MONEY"
                  ? "Orange Money"
                  : lockedGateway === "FLOAT"
                  ? "Float"
                  : "COD"}
              </Badge>
              <span className="text-xs text-muted-foreground">
                Showing wallets and transfers for{" "}
                {lockedGateway === "AFRIMONEY"
                  ? "AfriMoney"
                  : lockedGateway === "ORANGE_MONEY"
                  ? "Orange Money"
                  : lockedGateway}
              </span>
            </div>
          ) : (
            <>
              <span className="text-xs font-bold text-muted-foreground mr-1">Payment Method:</span>
              {["ALL", "AFRIMONEY", "ORANGE_MONEY", "FLOAT", "COD"].map((gw) => (
                <Button
                  key={gw}
                  size="sm"
                  variant={gatewayFilter === gw ? "default" : "outline"}
                  className="h-8 rounded-xl text-xs font-bold"
                  onClick={() => {
                    setGatewayFilter(gw)
                    setPage(1)
                    setStmtPage(1)
                    setSweepPage(1)
                    setCashInPage(1)
                  }}
                >
                  {gw === "COD" ? "COD (Test)" : gw === "ORANGE_MONEY" ? "Orange Money" : gw === "AFRIMONEY" ? "AfriMoney" : gw}
                </Button>
              ))}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && (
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
              Refresh Balances
            </Button>
          )}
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
          {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={handleOpenTestC2C}
                className="h-8 rounded-xl text-xs font-bold border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 gap-1.5"
              >
                <FlaskConical className="w-3.5 h-3.5 text-amber-600" />
                Test Transfer
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setSweepModalError(null)
                  setSweepModal({ open: true, toBucket: "ALL" })
                }}
                className="h-8 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                Move Commission &amp; Rider Funds
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 1. All Wallet Transactions (Simple Passbook & Filters) */}
      {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && walletStatement && (
        <div ref={stmtSectionRef}>
        <AdminAccordionSection
          title={isOrangeView ? "All Orange Money Transactions" : "All AfriMoney Transactions"}
          subtitle="Customer payments, ads, subscriptions, wallet transfers &amp; payouts in one simple list"
          icon={<Wallet className="w-4 h-4 text-emerald-600" />}
          badge={
            <Badge variant="outline" className="text-[10px] font-bold">
              {walletStatement.pagination.total} total
            </Badge>
          }
          open={stmtSectionOpen}
          onOpenChange={setStmtSectionOpen}
          className="rounded-2xl border shadow-sm bg-background"
          contentClassName="p-0"
        >
          <div className="p-4 sm:p-5 bg-muted/10 border-b space-y-3">
            {/* Wallet Filter Pills */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(["ALL", "MAIN", "PRIVATE", "GENERAL", "DELIVERY"] as const).map((wb) => {
                  const rec = wb === "ALL" ? null : reconMap[wb]
                  const label =
                    wb === "ALL"
                      ? "All Wallets"
                      : BUCKET_META[wb].shortName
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
                      <span>{label}</span>
                      {rec && (
                        <span className="opacity-80 font-mono">
                          · {formatCurrency(rec.netCalculatedBalance)}
                        </span>
                      )}
                    </Button>
                  )
                })}
              </div>

              <Button
                size="sm"
                variant="outline"
                onClick={handleExportStatementCsv}
                disabled={walletStatement.entries.length === 0}
                className="h-8 rounded-xl text-xs font-semibold gap-1.5 self-start sm:self-auto"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </Button>
            </div>

            {/* Simple Time, Type, Direction & Search Filters */}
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
                    setCashInPage(1)
                  }}
                >
                  {p === "ALL" ? "All Time" : p === "TODAY" ? "Today" : p === "WEEK" ? "This Week" : p === "MONTH" ? "This Month" : "Custom Dates"}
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
                      setCashInPage(1)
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
                      setCashInPage(1)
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
                <option value="ALL">All Types</option>
                <option value="CHECKOUT">Customer Orders (Product / Food / Hotel)</option>
                <option value="AD">Ads Payments</option>
                <option value="SUBSCRIPTION">Seller Subscriptions</option>
                <option value="C2C">Wallet-to-Wallet Transfers</option>
                <option value="CASHIN">Seller &amp; Rider Payouts</option>
                <option value="DIRECT_RECEIPT">Direct / Test Payments</option>
              </select>

              <select
                value={stmtDirectionFilter}
                onChange={(e) => {
                  setStmtDirectionFilter(e.target.value as any)
                  setStmtPage(1)
                }}
                className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
              >
                <option value="ALL">Money In &amp; Out</option>
                <option value="IN">Money In (+)</option>
                <option value="OUT">Money Out (−)</option>
              </select>

              <div className="flex items-center gap-1 flex-1 min-w-[200px] sm:flex-initial">
                <Input
                  value={stmtSearch}
                  onChange={(e) => setStmtSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      setStmtSearchApplied(stmtSearch.trim())
                      setStmtPage(1)
                    }
                  }}
                  placeholder="Search order ID, reference or phone"
                  className="h-7 w-full sm:w-52 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStmtSearchApplied(stmtSearch.trim())
                    setStmtPage(1)
                  }}
                  className="h-7 px-2.5 text-xs"
                  aria-label="Search transactions"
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

            {/* Clean 4-Tile Summary */}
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
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                  <div className="rounded-xl border bg-emerald-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-emerald-700">
                      Money In (+)
                    </p>
                    <p className="text-sm font-black text-emerald-800 tabular-nums">
                      +{formatCurrency(walletStatement.filteredSummary.inflowTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-rose-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-rose-700">
                      Money Out (−)
                    </p>
                    <p className="text-sm font-black text-rose-800 tabular-nums">
                      −{formatCurrency(walletStatement.filteredSummary.outflowTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-indigo-50/60 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-indigo-700">
                      {stmtBucketFilter === "ALL" ? "Moved Between Wallets" : "Net Change"}
                    </p>
                    <p className="text-sm font-black text-indigo-800 tabular-nums">
                      {stmtBucketFilter === "ALL"
                        ? formatCurrency(walletStatement.filteredSummary.internalTotal)
                        : formatCurrency(walletStatement.filteredSummary.netTotal)}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-white dark:bg-slate-900 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-600 dark:text-slate-300">
                      {isOrangeView ? "Wallet Total" : "Live Wallet Total"}
                    </p>
                    <div className="flex items-center justify-between gap-1">
                      <p className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                        {selectedLiveBalance !== null ? formatCurrency(selectedLiveBalance) : formatCurrency(selectedAllTimeNet)}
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
                            ? "✓ Match"
                            : `Diff ${diff > 0 ? "+" : ""}${formatCurrency(diff)}`}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              )
            })()}
          </div>

          {walletStatement.entries.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No transactions match your selected filters.
            </div>
          ) : (
            <>
              {/* Mobile Card View */}
              <div className="divide-y md:hidden">
                {walletStatement.entries.map((row) => (
                  <div key={`m-${row.id}`} className="p-4 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 dark:text-slate-100 truncate">
                          {row.partyLabel}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {row.categoryLabel} • {formatDate(row.timestamp)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        {row.direction === "IN" ? (
                          <span className="font-black text-emerald-700 tabular-nums">
                            +{formatCurrency(row.amount)}
                          </span>
                        ) : row.direction === "OUT" ? (
                          <span className="font-black text-rose-600 tabular-nums">
                            −{formatCurrency(row.amount)}
                          </span>
                        ) : (
                          <span className="font-black text-indigo-700 tabular-nums">
                            {formatCurrency(row.amount)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span>
                        {row.direction === "INTERNAL" || row.targetBucket
                          ? row.direction === "IN" && row.targetBucket
                            ? `${row.targetBucket} → ${row.bucket}`
                            : `${row.bucket} → ${row.targetBucket}`
                          : row.bucket}{" "}
                        • <span className="font-mono">{row.ref}</span>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setInspectStatementRow(row)}
                        className="h-6 px-2 text-[10px] gap-1"
                      >
                        <FileText className="w-3 h-3" />
                        Log
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Wallet</th>
                      <th className="py-2.5 px-4">Type</th>
                      <th className="py-2.5 px-4">Person / Details</th>
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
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
                              <span className="font-bold text-[11px] text-slate-900 dark:text-slate-100">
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
                          <div className="font-semibold text-[11px] text-slate-900 dark:text-slate-100">
                            {row.partyLabel}
                          </div>
                          <div className="text-[10px] text-muted-foreground truncate max-w-[200px]" title={row.subLabel || ""}>
                            {row.phone ? `${row.phone} • ` : ""}
                            {row.subLabel || "—"}
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-bold text-[11px] text-slate-900 dark:text-slate-100">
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
              </div>
            </>
          )}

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
        </AdminAccordionSection>
        </div>
      )}

      {/* 2. Wallet-to-Wallet Transfer Logs (Accordion) */}
      {(activeGateway === "ALL" || activeGateway === "AFRIMONEY" || activeGateway === "ORANGE_MONEY") && sweepAnalytics && (
        <div className="space-y-4">
          <AdminAccordionSection
            title="Wallet-to-Wallet Transfer Logs"
            subtitle="History of money moved from Main to Commission, Rider Pool &amp; Ads wallets"
            icon={<ArrowRightLeft className="w-4 h-4 text-indigo-600" />}
            badge={
              <Badge variant="outline" className="text-[10px] font-bold">
                {sweepAnalytics.sweepPagination.total} transfers
              </Badge>
            }
            defaultOpen={false}
            className="rounded-2xl border shadow-sm bg-background"
            contentClassName="p-0"
          >
            <div className="p-4 bg-muted/10 border-b space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {(["ALL", "TODAY", "WEEK", "MONTH", "CUSTOM"] as const).map((p) => (
                    <Button
                      key={p}
                      size="sm"
                      variant={periodFilter === p ? "default" : "outline"}
                      className="h-7 rounded-lg text-[11px] font-bold"
                      onClick={() => {
                        setPeriodFilter(p)
                        setStmtPage(1)
                        setSweepPage(1)
                        setCashInPage(1)
                      }}
                    >
                      {p === "ALL" ? "All Time" : p === "TODAY" ? "Today" : p === "WEEK" ? "This Week" : p === "MONTH" ? "This Month" : "Custom Dates"}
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
                          setCashInPage(1)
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
                          setCashInPage(1)
                        }}
                        className="h-7 w-36 text-xs"
                      />
                    </div>
                  )}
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
                <select
                  value={sweepTriggerFilter}
                  onChange={(e) => {
                    setSweepTriggerFilter(e.target.value as any)
                    setSweepPage(1)
                  }}
                  className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
                >
                  <option value="ALL">All Triggers</option>
                  <option value="CRON">Automatic Daily Transfer</option>
                  <option value="ADMIN_MANUAL">Manual Admin Transfer</option>
                  <option value="TEST">Test Transfers Only</option>
                </select>
                <select
                  value={sweepBucketFilter}
                  onChange={(e) => {
                    setSweepBucketFilter(e.target.value as any)
                    setSweepPage(1)
                  }}
                  className="rounded-lg border bg-background px-2.5 py-1 text-xs font-semibold h-7"
                >
                  <option value="ALL">All Destination Wallets</option>
                  <option value="PRIVATE">Commission Wallet</option>
                  <option value="DELIVERY">Rider Delivery Wallet</option>
                  <option value="GENERAL">Ads &amp; Plans Wallet</option>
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
                  <option value="COMPLETED">Completed</option>
                  <option value="PENDING">Pending</option>
                  <option value="FAILED">Failed</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              {sweepAnalytics.sweeps.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  No wallet-to-wallet transfers match your filters.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Transfer Ref</th>
                      <th className="py-2.5 px-4">How Triggered</th>
                      <th className="py-2.5 px-4">From → To</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">Orders</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Receipt Ref</th>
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
                              ? "Auto Daily"
                              : s.triggerType === "TEST"
                              ? "Test Transfer"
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
                        <td className="py-2.5 px-4 text-right text-muted-foreground space-x-1 whitespace-nowrap">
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
            </div>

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
          </AdminAccordionSection>

          {/* 3. Seller & Rider Payout Logs (Accordion) */}
          <AdminAccordionSection
            title="Seller &amp; Rider Payout Logs"
            subtitle="Money paid out to sellers from Main Wallet and riders from Delivery Wallet"
            icon={<Banknote className="w-4 h-4 text-emerald-600" />}
            badge={
              sweepAnalytics.cashInSummary ? (
                <Badge variant="outline" className="text-[10px] font-bold">
                  {sweepAnalytics.cashInSummary.allTime.count} payouts
                </Badge>
              ) : null
            }
            defaultOpen={false}
            className="rounded-2xl border shadow-sm bg-background"
            contentClassName="p-0"
          >
            {sweepAnalytics.cashInSummary && (
              <div className="flex flex-wrap items-center gap-2 p-4 bg-muted/10 border-b text-[11px]">
                <Badge variant="outline" className="font-semibold">
                  Today: {sweepAnalytics.cashInSummary.today.count}x • {formatCurrency(sweepAnalytics.cashInSummary.today.amount)}
                </Badge>
                <Badge variant="outline" className="font-semibold">
                  This Week: {sweepAnalytics.cashInSummary.week.count}x • {formatCurrency(sweepAnalytics.cashInSummary.week.amount)}
                </Badge>
                <Badge variant="outline" className="font-semibold">
                  This Month: {sweepAnalytics.cashInSummary.month.count}x • {formatCurrency(sweepAnalytics.cashInSummary.month.amount)}
                </Badge>
              </div>
            )}

            <div className="overflow-x-auto">
              {!sweepAnalytics.cashInLogs || sweepAnalytics.cashInLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  No seller or rider payouts found for the selected time range.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Paid To</th>
                      <th className="py-2.5 px-4">Paid From Wallet</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Approved By</th>
                      <th className="py-2.5 px-4 text-right">Date &amp; Log</th>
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
                        <td className="py-2.5 px-4 text-right text-muted-foreground space-x-2 whitespace-nowrap">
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
            </div>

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
          </AdminAccordionSection>

          {/* 4. Period Transfer Totals (Today / Week / Month + Rollup Table in Accordion) */}
          <AdminAccordionSection
            title="Transfer Summary by Day, Week &amp; Month"
            subtitle={`Today: ${formatCurrency(sweepAnalytics.periodSummary.today.completedAmount)} • This Month: ${formatCurrency(sweepAnalytics.periodSummary.month.completedAmount)}`}
            icon={<CalendarDays className="w-4 h-4 text-indigo-600" />}
            defaultOpen={false}
            className="rounded-2xl border shadow-sm bg-background"
            contentClassName="space-y-4 pt-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(
                [
                  {
                    key: "today",
                    title: "Today",
                    subtitle: "Today's completed transfers",
                    stats: sweepAnalytics.periodSummary.today,
                  },
                  {
                    key: "week",
                    title: "This Week",
                    subtitle: "Monday to now",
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
                <Card key={card.key} className="rounded-2xl border shadow-2xs p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs font-black text-slate-900 dark:text-slate-100">{card.title}</p>
                      <p className="text-[11px] text-muted-foreground">{card.subtitle}</p>
                    </div>
                    <CalendarDays className="w-4 h-4 text-indigo-600" />
                  </div>
                  <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
                    {formatCurrency(card.stats.completedAmount)}
                  </p>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] pt-2 border-t">
                    <span className="text-muted-foreground">Auto Daily:</span>
                    <span className="font-bold text-right text-sky-700">
                      {card.stats.cronCount}x • {formatCurrency(card.stats.cronAmount)}
                    </span>
                    <span className="text-muted-foreground">Admin Manual:</span>
                    <span className="font-bold text-right text-indigo-700">
                      {card.stats.adminManualCount}x • {formatCurrency(card.stats.adminManualAmount)}
                    </span>
                    <span className="text-muted-foreground">Test Transfers:</span>
                    <span className="font-bold text-right text-amber-700">
                      {card.stats.testCount}x • {formatCurrency(card.stats.testAmount)}
                    </span>
                    <span className="text-muted-foreground">Commission / Delivery:</span>
                    <span className="font-semibold text-right tabular-nums">
                      {formatCurrency(card.stats.privateAmount)} / {formatCurrency(card.stats.deliveryAmount)}
                    </span>
                  </div>
                </Card>
              ))}
            </div>

            <div className="rounded-xl border overflow-hidden">
              <div className="py-3 px-4 bg-muted/20 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <p className="text-xs font-bold flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600" /> Breakdown ({groupBy === "DAY" ? "By Day" : groupBy === "WEEK" ? "By Week" : "By Month"})
                </p>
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
              </div>
              <div className="overflow-x-auto">
                {sweepAnalytics.rollups.length === 0 ? (
                  <div className="p-6 text-center text-xs text-muted-foreground">
                    No transfers recorded yet.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                      <tr>
                        <th className="py-2.5 px-4">Period</th>
                        <th className="py-2.5 px-4">Completed</th>
                        <th className="py-2.5 px-4">Auto Daily</th>
                        <th className="py-2.5 px-4">Admin Manual</th>
                        <th className="py-2.5 px-4">Test</th>
                        <th className="py-2.5 px-4 text-right">To Commission</th>
                        <th className="py-2.5 px-4 text-right">To Rider Pool</th>
                        <th className="py-2.5 px-4 text-right">Total Moved</th>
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
              </div>
            </div>
          </AdminAccordionSection>
        </div>
      )}

      {/* 5. Detailed Order Split Ledger (Accordion, collapsed by default) */}
      <AdminAccordionSection
        title="Order Split Ledger (Detailed)"
        subtitle="Line-by-line record of how each order was split across wallets"
        icon={<ShieldCheck className="w-4 h-4 text-emerald-600" />}
        defaultOpen={false}
        className="rounded-2xl border shadow-sm bg-background"
        contentClassName="p-0"
      >
        <div className="p-4 bg-muted/10 border-b flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Filter individual split entries by wallet or settlement state.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={bucketFilter}
              onChange={(e) => {
                setBucketFilter(e.target.value)
                setPage(1)
              }}
              className="rounded-xl border bg-background px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="ALL">All Wallets</option>
              <option value="MAIN">Main Wallet</option>
              <option value="PRIVATE">Commission Wallet</option>
              <option value="GENERAL">Ads &amp; Plans Wallet</option>
              <option value="DELIVERY">Rider Delivery Wallet</option>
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
              <option value="ALLOCATED">Waiting Payout (ALLOCATED)</option>
              <option value="READY_FOR_SWEEP">Ready to Move (READY_FOR_SWEEP)</option>
              <option value="SWEPT">Moved (SWEPT)</option>
              <option value="DISBURSED">Paid Out (DISBURSED)</option>
              <option value="DIRECT_REVENUE">Direct Revenue</option>
              <option value="COD_TEST_ONLY">COD (Test Only)</option>
            </select>
            <Button size="sm" variant="ghost" onClick={() => loadSplits(false)} className="h-8 px-2" aria-label="Refresh split ledger">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-10 text-center text-xs text-muted-foreground">Loading split ledger...</div>
          ) : entries.length === 0 ? (
            <div className="p-10 text-center text-xs text-muted-foreground">
              No split rows match your filter. Click &quot;Sync Past Orders&quot; above to import older orders.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/30 text-[11px] text-muted-foreground uppercase">
                <tr>
                  <th className="py-2.5 px-4">Wallet</th>
                  <th className="py-2.5 px-4">Gateway</th>
                  <th className="py-2.5 px-4">Order / Source</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                  <th className="py-2.5 px-4">Status</th>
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
                        row.splitAmount < 0 ? "text-rose-600" : "text-slate-900 dark:text-slate-100"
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
        </div>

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
      </AdminAccordionSection>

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

      {/* Wallet Guide & Examples Dialog */}
      <Dialog open={walletGuideOpen} onOpenChange={setWalletGuideOpen}>
        <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto rounded-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-black">
              <Info className="w-5 h-5 text-blue-600" />
              {isOrangeView ? "Orange Money 4 Wallets — Simple Guide & Example" : "AfriMoney 4 Wallets — Simple Guide & Example"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Step-by-step example showing how a customer order splits across all 4 {isOrangeView ? "Orange Money" : "AfriMoney"} wallets.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs">
            <div className="rounded-2xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 p-3.5 space-y-1.5">
              <p className="font-bold text-blue-900 dark:text-blue-200">
                Real Example: Customer pays NLe 102.00 via {isOrangeView ? "Orange Money" : "AfriMoney"}
              </p>
              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                Suppose a customer buys a <strong>NLe 50.00</strong> product (10% platform commission = <strong>NLe 5.00</strong>) with <strong>NLe 52.00</strong> delivery charge.
              </p>
              <ul className="list-disc pl-5 space-y-1 text-slate-700 dark:text-slate-300">
                <li><strong>Step 1 (Order Placed / Processing):</strong> Full <strong>NLe 102.00</strong> lands in <strong>Main Wallet</strong> and shows under <em>Waiting Delivery</em>.</li>
                <li><strong>Step 2 (Order Delivered):</strong> System splits it automatically: <strong>NLe 45.00</strong> stays in Main as <em>Owed to Sellers</em>, <strong>NLe 5.00</strong> becomes <em>Pending from Main</em> for Commission Wallet, and <strong>NLe 52.00</strong> becomes <em>Pending from Main</em> for Rider Delivery Wallet.</li>
                <li><strong>Step 3 (Wallet Transfers &amp; Payouts):</strong> Daily Auto Cron (or you clicking Move) sends <strong>NLe 5.00</strong> to Commission Wallet and <strong>NLe 52.00</strong> to Rider Delivery Wallet. You pay <strong>NLe 45.00</strong> to the Seller from Main.</li>
              </ul>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-2xl border p-3.5 space-y-1">
                <p className="font-bold text-blue-700">1. Main · Customer Payments</p>
                <p className="text-muted-foreground">Collects all customer orders and pays sellers.</p>
                <p className="text-[11px] bg-muted/40 rounded-lg p-2">
                  <strong>Terms:</strong> <em>Waiting Delivery</em> = paid orders not delivered yet. <em>Owed to Sellers</em> = delivered seller share not paid yet. <em>Match Check</em> = difference between live SIM balance and tracked platform total.
                </p>
              </div>
              <div className="rounded-2xl border p-3.5 space-y-1">
                <p className="font-bold text-indigo-700">2. Commission · Platform Earnings</p>
                <p className="text-muted-foreground">Stores platform % commission from delivered orders.</p>
                <p className="text-[11px] bg-muted/40 rounded-lg p-2">
                  <strong>Terms:</strong> <em>Pending from Main</em> = delivered commission waiting to move. <em>Already Moved</em> = commission already transferred in.
                </p>
              </div>
              <div className="rounded-2xl border p-3.5 space-y-1">
                <p className="font-bold text-amber-700">3. Ads &amp; Plans · Direct Revenue</p>
                <p className="text-muted-foreground">Collects 100% of Seller Ads &amp; Subscription Plan payments.</p>
                <p className="text-[11px] bg-muted/40 rounded-lg p-2">
                  <strong>Example:</strong> Seller pays NLe 25.00 for an ad → goes straight here without passing through Main.
                </p>
              </div>
              <div className="rounded-2xl border p-3.5 space-y-1">
                <p className="font-bold text-emerald-700">4. Delivery · Rider Pool</p>
                <p className="text-muted-foreground">Holds customer delivery fees to pay riders.</p>
                <p className="text-[11px] bg-muted/40 rounded-lg p-2">
                  <strong>Terms:</strong> <em>Pending from Main</em> = delivery fees waiting to move. <em>Paid to Riders</em> = fees already disbursed to riders.
                </p>
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" onClick={() => setWalletGuideOpen(false)} className="rounded-xl text-xs font-bold">
              Got it
            </Button>
          </DialogFooter>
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
