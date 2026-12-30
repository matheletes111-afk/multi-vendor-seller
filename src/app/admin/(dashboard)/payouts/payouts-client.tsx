"use client"

import { useState, useEffect, useCallback } from "react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { PageLoader } from "@/components/ui/page-loader"
import { formatCurrency, formatDate } from "@/lib/utils"
import { AdminDisburseModal } from "@/components/admin/admin-disburse-modal"
import { AdminPlatformSplitsPanel } from "@/components/admin/admin-platform-splits-panel"
import { AdminSellerTransactionsModal } from "@/components/admin/admin-seller-transactions-modal"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/ui/dialog"
import { PaymentLogsTimeline } from "@/components/admin/payments/payment-logs-timeline"
import {
  Banknote,
  Clock,
  CheckCircle2,
  Search,
  RefreshCw,
  Store,
  Building2,
  Utensils,
  Briefcase,
  Truck,
  FileText,
  Send,
} from "lucide-react"

type GatewayBreakdown = {
  afrimoney: number
  orangeMoney: number
  floatAmount: number
  other: number
}

type PayoutRequestItem = {
  id: string
  sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT"
  sellerId: string
  requestedAmount: number
  status: string
  sellerNote: string | null
  payoutMethod: string | null
  payoutAccountSnapshot: string | null
  payoutChannel?: string | null
  sourceBucket?: string | null
  sourceWallet?: string | null
  payoutReference: string | null
  adminNote: string | null
  requestedAt: string
  disbursedAt: string | null
  disbursedByAdminId: string | null
  sellerStoreName: string
  sellerOwnerName: string
  sellerEmail: string
  sellerPhone?: string
  payoutMobileNumber?: string
  currentNetBalance?: number
  alreadyPaidTotal?: number
  preferredType?: "AFRIMONEY" | "ORANGE_MONEY" | "BANK"
  gatewayBreakdown?: GatewayBreakdown
}

type YetToPaySellerItem = {
  sellerId: string
  sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
  storeName: string
  ownerName: string
  email: string
  phone: string | null
  payoutMobileNumber?: string
  netBalance: number
  alreadyPaidTotal?: number
  payoutMethod: string
  preferredType?: "AFRIMONEY" | "ORANGE_MONEY" | "BANK"
  gatewayBreakdown?: GatewayBreakdown
  payoutAccountSnapshot: string
  hasPendingRequest: boolean
  cashInPendingRequest?: {
    id: string
    requestedAmount: number
    payoutMethod: string | null
    payoutChannel: string | null
    payoutReference: string | null
  } | null
}

type SectorMetric = {
  totalYetToPay: number
  sellerCount: number
  pendingCount: number
  pendingAmount: number
  totalDisbursed: number
  disbursedCount: number
}

type PayoutSummary = {
  totalYetToPay: number
  totalPendingRequested: number
  pendingCount: number
  totalDisbursed: number
  disbursedCount: number
  totalYetToPaySellersCount: number
  sectorSummary?: Record<string, SectorMetric>
}

export function AdminPayoutsClient() {
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<"YET_TO_PAY" | "PENDING" | "HISTORY" | "SPLITS">("YET_TO_PAY")
  const [summary, setSummary] = useState<PayoutSummary>({
    totalYetToPay: 0,
    totalPendingRequested: 0,
    pendingCount: 0,
    totalDisbursed: 0,
    disbursedCount: 0,
    totalYetToPaySellersCount: 0,
  })
  const [pendingRequests, setPendingRequests] = useState<PayoutRequestItem[]>([])
  const [yetToPaySellers, setYetToPaySellers] = useState<YetToPaySellerItem[]>([])
  const [disbursedHistory, setDisbursedHistory] = useState<PayoutRequestItem[]>([])
  const [searchQuery, setSearchQuery] = useState("")
  const [sectorFilter, setSectorFilter] = useState<string>("ALL")

  // Modal State
  const [disburseModal, setDisburseModal] = useState<{
    isOpen: boolean
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
    sellerName: string
    suggestedAmount: number
    maxRemainingBalance?: number
    alreadyPaidTotal?: number
    gatewayBreakdown?: GatewayBreakdown
    payoutRequestId?: string
    requestStatus?: string
    pendingReference?: string | null
    defaultPayoutMethod?: string
    initialExecutionMode?: "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P" | "MANUAL"
    defaultAccountSnapshot?: string
    defaultRecipientMsisdn?: string
  } | null>(null)
  const [transactionsModal, setTransactionsModal] = useState<{
    isOpen: boolean
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
    sellerName: string
  } | null>(null)
  const [logPayoutItem, setLogPayoutItem] = useState<PayoutRequestItem | null>(null)

  const fetchData = useCallback(async () => {
    try {
      setLoading(true)
      const res = await fetch("/api/admin/payouts")
      const json = await res.json()
      if (json.success && json.data) {
        setSummary(json.data.summary)
        setPendingRequests(json.data.pendingRequests)
        setYetToPaySellers(json.data.yetToPaySellers)
        setDisbursedHistory(json.data.disbursedHistory)
      }
    } catch (err) {
      console.error("Failed to load admin payouts:", err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const renderSectorBadge = (sector: string) => {
    switch (sector) {
      case "PRODUCT":
        return (
          <Badge className="bg-sky-50 text-sky-700 border-sky-200 font-bold text-[10px] gap-1">
            <Store className="w-3 h-3" /> Product
          </Badge>
        )
      case "SERVICE":
        return (
          <Badge className="bg-purple-50 text-purple-700 border-purple-200 font-bold text-[10px] gap-1">
            <Briefcase className="w-3 h-3" /> Service
          </Badge>
        )
      case "HOTEL":
        return (
          <Badge className="bg-amber-50 text-amber-700 border-amber-200 font-bold text-[10px] gap-1">
            <Building2 className="w-3 h-3" /> Hotel
          </Badge>
        )
      case "RESTAURANT":
        return (
          <Badge className="bg-rose-50 text-rose-700 border-rose-200 font-bold text-[10px] gap-1">
            <Utensils className="w-3 h-3" /> Restaurant
          </Badge>
        )
      case "RIDER":
        return (
          <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 font-bold text-[10px] gap-1">
            <Truck className="w-3 h-3" /> Rider
          </Badge>
        )
      default:
        return <Badge variant="outline">{sector}</Badge>
    }
  }

  // Filter helper
  const filterBySearchAndSector = <T extends { sellerSector?: string; storeName?: string; sellerStoreName?: string; ownerName?: string; sellerOwnerName?: string }>(items: T[]) => {
    return items.filter((item) => {
      const sectorMatch = sectorFilter === "ALL" || (item.sellerSector || "") === sectorFilter
      if (!sectorMatch) return false
      if (!searchQuery.trim()) return true
      const q = searchQuery.toLowerCase()
      const name = (item.storeName || item.sellerStoreName || "").toLowerCase()
      const owner = (item.ownerName || item.sellerOwnerName || "").toLowerCase()
      return name.includes(q) || owner.includes(q)
    })
  }

  const renderGatewayBreakdown = (
    gb?: GatewayBreakdown,
    preferredType?: "AFRIMONEY" | "ORANGE_MONEY" | "BANK"
  ) => {
    if (!gb) return null
    const crossNotice =
      preferredType === "AFRIMONEY" && gb.orangeMoney > 0
        ? `${formatCurrency(gb.orangeMoney)} came from Orange Money (use Bank / Manual)`
        : preferredType === "ORANGE_MONEY" && gb.afrimoney > 0
        ? `${formatCurrency(gb.afrimoney)} came from AfriMoney (use Bank / Manual)`
        : null

    return (
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1 text-[10px] font-semibold">
          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
            Afri: {formatCurrency(gb.afrimoney)}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-orange-50 text-orange-800 border border-orange-200">
            Orange: {formatCurrency(gb.orangeMoney)}
          </span>
          {gb.floatAmount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200">
              Float: {formatCurrency(gb.floatAmount)}
            </span>
          )}
          {gb.other > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              Other: {formatCurrency(gb.other)}
            </span>
          )}
        </div>
        {crossNotice && (
          <p className="text-[10px] font-semibold text-amber-700">
            Note: {crossNotice}
          </p>
        )}
      </div>
    )
  }

  const renderTransferActionButtons = (opts: {
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
    sellerName: string
    remainingBalance: number
    suggestedPayAmount: number
    alreadyPaidTotal?: number
    preferredType?: "AFRIMONEY" | "ORANGE_MONEY" | "BANK"
    gatewayBreakdown?: GatewayBreakdown
    payoutMethod: string
    payoutChannel?: string | null
    payoutAccountSnapshot?: string
    recipientMsisdn?: string
    payoutRequestId?: string
    requestStatus?: string
    pendingReference?: string | null
  }) => {
    const gb = opts.gatewayBreakdown
    const afriCap = gb ? Math.min(opts.suggestedPayAmount, gb.afrimoney) : opts.suggestedPayAmount
    const orangeCap = gb ? Math.min(opts.suggestedPayAmount, gb.orangeMoney) : opts.suggestedPayAmount
    const isOrangePendingRequest =
      opts.requestStatus === "CASHIN_PENDING" &&
      ((opts.payoutChannel || "").startsWith("ORANGE_MONEY") ||
        (opts.payoutMethod || "").toLowerCase().includes("orange"))
    const showAfriButton =
      opts.requestStatus === "CASHIN_PENDING"
        ? !isOrangePendingRequest
        : opts.preferredType === "AFRIMONEY" && afriCap > 0
    const showOrangeButton =
      opts.requestStatus === "CASHIN_PENDING"
        ? isOrangePendingRequest
        : opts.preferredType === "ORANGE_MONEY" && orangeCap > 0
    const hasCrossGateway =
      Boolean(gb) &&
      ((opts.preferredType === "AFRIMONEY" && gb!.orangeMoney > 0) ||
        (opts.preferredType === "ORANGE_MONEY" && gb!.afrimoney > 0) ||
        gb!.floatAmount > 0)

    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {showAfriButton && (
          <Button
            size="sm"
            onClick={() =>
              setDisburseModal({
                isOpen: true,
                sellerSector: opts.sellerSector,
                sellerId: opts.sellerId,
                sellerName: opts.sellerName,
                suggestedAmount:
                  opts.requestStatus === "CASHIN_PENDING"
                    ? opts.suggestedPayAmount
                    : afriCap > 0
                    ? afriCap
                    : opts.suggestedPayAmount,
                maxRemainingBalance:
                  opts.requestStatus === "CASHIN_PENDING"
                    ? opts.suggestedPayAmount
                    : opts.remainingBalance,
                alreadyPaidTotal: opts.alreadyPaidTotal,
                gatewayBreakdown: opts.gatewayBreakdown,
                payoutRequestId: opts.payoutRequestId,
                requestStatus: opts.requestStatus,
                pendingReference: opts.pendingReference,
                defaultPayoutMethod: "AfriMoney",
                initialExecutionMode: "AFRIMONEY_CASHIN",
                defaultAccountSnapshot: opts.payoutAccountSnapshot,
                defaultRecipientMsisdn: opts.recipientMsisdn,
              })
            }
            className="rounded-xl text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs gap-1 h-8 px-2.5"
          >
            <Send className="w-3 h-3" />
            {opts.requestStatus === "CASHIN_PENDING" ? "Verify Afri" : "Afri Transfer"}
          </Button>
        )}

        {showOrangeButton && (
          <Button
            size="sm"
            onClick={() =>
              setDisburseModal({
                isOpen: true,
                sellerSector: opts.sellerSector,
                sellerId: opts.sellerId,
                sellerName: opts.sellerName,
                suggestedAmount:
                  opts.requestStatus === "CASHIN_PENDING"
                    ? opts.suggestedPayAmount
                    : orangeCap > 0
                    ? orangeCap
                    : opts.suggestedPayAmount,
                maxRemainingBalance:
                  opts.requestStatus === "CASHIN_PENDING"
                    ? opts.suggestedPayAmount
                    : opts.remainingBalance,
                alreadyPaidTotal: opts.alreadyPaidTotal,
                gatewayBreakdown: opts.gatewayBreakdown,
                payoutRequestId: opts.payoutRequestId,
                requestStatus: opts.requestStatus,
                pendingReference: opts.pendingReference,
                defaultPayoutMethod: "Orange Money",
                initialExecutionMode: "ORANGE_MONEY_P2P",
                defaultAccountSnapshot: opts.payoutAccountSnapshot,
                defaultRecipientMsisdn: opts.recipientMsisdn,
              })
            }
            className="rounded-xl text-[11px] font-bold bg-orange-500 hover:bg-orange-600 text-white shadow-xs gap-1 h-8 px-2.5"
          >
            <Send className="w-3 h-3" />
            {opts.requestStatus === "CASHIN_PENDING" ? "Verify Orange" : "Orange Transfer"}
          </Button>
        )}

        {opts.remainingBalance > 0 && opts.requestStatus !== "CASHIN_PENDING" && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setDisburseModal({
                isOpen: true,
                sellerSector: opts.sellerSector,
                sellerId: opts.sellerId,
                sellerName: opts.sellerName,
                suggestedAmount: opts.suggestedPayAmount,
                maxRemainingBalance: opts.remainingBalance,
                alreadyPaidTotal: opts.alreadyPaidTotal,
                gatewayBreakdown: opts.gatewayBreakdown,
                payoutRequestId: opts.payoutRequestId,
                requestStatus: opts.requestStatus,
                pendingReference: opts.pendingReference,
                defaultPayoutMethod: hasCrossGateway ? "Bank Transfer" : opts.payoutMethod,
                initialExecutionMode: "MANUAL",
                defaultAccountSnapshot: opts.payoutAccountSnapshot,
                defaultRecipientMsisdn: opts.recipientMsisdn,
              })
            }
            className="rounded-xl text-[11px] font-bold gap-1 h-8 px-2.5"
          >
            <Banknote className="w-3 h-3" />
            Bank / Manual
          </Button>
        )}

        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            setTransactionsModal({
              isOpen: true,
              sellerSector: opts.sellerSector,
              sellerId: opts.sellerId,
              sellerName: opts.sellerName,
            })
          }
          className="rounded-xl text-[11px] font-semibold gap-1 h-8 px-2.5 text-indigo-700 hover:bg-indigo-50"
        >
          <FileText className="w-3 h-3" />
          View Transactions
        </Button>
      </div>
    )
  }

  if (loading && !summary.totalYetToPay && pendingRequests.length === 0) {
    return <PageLoader message="Loading seller payouts and liabilities..." />
  }

  const sectorTabs = [
    { key: "ALL", label: "All Sellers", icon: <Banknote className="w-4 h-4" />, color: "border-slate-300" },
    { key: "PRODUCT", label: "Product", icon: <Store className="w-4 h-4 text-sky-600" />, color: "border-sky-300" },
    { key: "SERVICE", label: "Service", icon: <Briefcase className="w-4 h-4 text-purple-600" />, color: "border-purple-300" },
    { key: "HOTEL", label: "Hotel", icon: <Building2 className="w-4 h-4 text-amber-600" />, color: "border-amber-300" },
    { key: "RESTAURANT", label: "Restaurant", icon: <Utensils className="w-4 h-4 text-rose-600" />, color: "border-rose-300" },
  ] as const

  return (
    <div className="container mx-auto p-4 sm:p-6 space-y-5 max-w-7xl animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-white">
            Seller Payouts
          </h1>
          <p className="text-xs sm:text-sm font-medium text-muted-foreground mt-0.5">
            Pay sellers directly via AfriMoney, Orange Money (P2P), or Bank Transfer — even before they send a request.
          </p>
        </div>
        <Button
          onClick={fetchData}
          variant="outline"
          size="sm"
          className="rounded-xl font-bold gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </Button>
      </div>

      {/* Top 3 Overall KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="rounded-2xl border shadow-sm bg-gradient-to-br from-amber-500/10 via-background to-background border-l-4 border-l-amber-500 p-4 sm:p-5">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                Total Remaining to Pay
              </p>
              <p className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tabular-nums">
                {formatCurrency(summary.totalYetToPay)}
              </p>
              <p className="text-xs text-muted-foreground font-medium">
                Across {summary.totalYetToPaySellersCount} seller(s) with unpaid balance
              </p>
            </div>
            <div className="p-2.5 bg-amber-500/15 text-amber-700 rounded-2xl shrink-0">
              <Banknote className="w-5 h-5" />
            </div>
          </div>
        </Card>

        <Card className="rounded-2xl border shadow-sm bg-gradient-to-br from-blue-500/10 via-background to-background border-l-4 border-l-blue-500 p-4 sm:p-5">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                Seller Payout Requests
              </p>
              <p className="text-2xl sm:text-3xl font-black text-blue-600 tabular-nums">
                {summary.pendingCount}
              </p>
              <p className="text-xs text-muted-foreground font-medium">
                Requested amount: {formatCurrency(summary.totalPendingRequested)}
              </p>
            </div>
            <div className="p-2.5 bg-blue-500/15 text-blue-600 rounded-2xl shrink-0">
              <Clock className="w-5 h-5" />
            </div>
          </div>
        </Card>

        <Card className="rounded-2xl border shadow-sm bg-gradient-to-br from-emerald-500/10 via-background to-background border-l-4 border-l-emerald-500 p-4 sm:p-5">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Total Paid to Sellers
              </p>
              <p className="text-2xl sm:text-3xl font-black text-emerald-600 tabular-nums">
                {formatCurrency(summary.totalDisbursed)}
              </p>
              <p className="text-xs text-muted-foreground font-medium">
                {summary.disbursedCount} payout(s) completed
              </p>
            </div>
            <div className="p-2.5 bg-emerald-500/15 text-emerald-600 rounded-2xl shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
        </Card>
      </div>

      {/* Top Per-Section Balance Tabs (Click any section to filter sellers) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {sectorTabs.map((sec) => {
          const stat = summary.sectorSummary?.[sec.key]
          const isSelected = sectorFilter === sec.key
          const unpaidAmt = stat?.totalYetToPay ?? (sec.key === "ALL" ? summary.totalYetToPay : 0)
          const sellerCnt = stat?.sellerCount ?? (sec.key === "ALL" ? summary.totalYetToPaySellersCount : 0)
          const pendingCnt = stat?.pendingCount ?? (sec.key === "ALL" ? summary.pendingCount : 0)

          return (
            <button
              key={sec.key}
              type="button"
              onClick={() => {
                setSectorFilter(sec.key)
                if (activeTab === "SPLITS") setActiveTab("YET_TO_PAY")
              }}
              className={`text-left rounded-2xl border p-3.5 transition-all ${
                isSelected
                  ? "bg-slate-900 text-white border-slate-900 shadow-md dark:bg-white dark:text-slate-900"
                  : "bg-background hover:bg-muted/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold flex items-center gap-1.5">
                  {sec.icon}
                  {sec.label}
                </span>
                {pendingCnt > 0 && (
                  <Badge className="bg-blue-600 text-white text-[9px] px-1.5 py-0 h-4 border-none">
                    {pendingCnt} req
                  </Badge>
                )}
              </div>
              <p className="text-lg font-black tabular-nums mt-1.5">
                {formatCurrency(unpaidAmt)}
              </p>
              <p className={`text-[10px] mt-0.5 ${isSelected ? "opacity-80" : "text-muted-foreground"}`}>
                {sellerCnt} seller(s) unpaid
              </p>
            </button>
          )
        })}
      </div>

      {/* View Mode Tabs & Search */}
      <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-muted/60 rounded-2xl w-fit">
          <button
            type="button"
            onClick={() => setActiveTab("YET_TO_PAY")}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "YET_TO_PAY"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-muted-foreground hover:text-slate-800"
            }`}
          >
            All Sellers to Pay ({filterBySearchAndSector(yetToPaySellers).length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("PENDING")}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "PENDING"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-muted-foreground hover:text-slate-800"
            }`}
          >
            Pending Requests ({filterBySearchAndSector(pendingRequests).length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("HISTORY")}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "HISTORY"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-muted-foreground hover:text-slate-800"
            }`}
          >
            Paid History ({disbursedHistory.length}
            {summary.disbursedCount > disbursedHistory.length ? ` of ${summary.disbursedCount}` : ""})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("SPLITS")}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "SPLITS"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-muted-foreground hover:text-slate-800"
            }`}
          >
            4-Wallet Splits
          </button>
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search store or owner..."
            className="pl-8 h-9 rounded-xl text-xs"
          />
        </div>
      </div>

      {/* Tab 1: Pending Payout Requests */}
      {activeTab === "PENDING" && (
        <Card className="rounded-3xl border shadow-sm overflow-hidden bg-background">
          <CardHeader className="bg-muted/20 border-b py-4 px-5 sm:px-6">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Clock className="w-4 h-4 text-blue-600" /> Seller Payout Requests
            </CardTitle>
            <CardDescription className="text-xs">
              Sellers who clicked Request Payout. Use Afri Transfer, Orange Transfer, or Bank / Manual (supports partial amounts).
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {filterBySearchAndSector(pendingRequests).length === 0 ? (
              <div className="p-10 text-center text-muted-foreground text-sm font-semibold space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                <p>No pending payout requests in this section.</p>
              </div>
            ) : (
              <div className="divide-y">
                {filterBySearchAndSector(pendingRequests).map((req) => {
                  const remaining = req.currentNetBalance ?? req.requestedAmount
                  return (
                    <div
                      key={req.id}
                      className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-muted/10 transition-colors"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold text-slate-900 dark:text-white text-sm sm:text-base">
                            {req.sellerStoreName}
                          </p>
                          {renderSectorBadge(req.sellerSector)}
                          <Badge variant="outline" className="text-[10px] font-bold">
                            Prefers: {req.payoutMethod || "AfriMoney"}
                          </Badge>
                          {req.status === "CASHIN_PENDING" && (
                            <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] font-bold">
                              Pending Verification
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {req.sellerOwnerName} {req.sellerPhone ? `• ${req.sellerPhone}` : ""} • Requested{" "}
                          {formatDate(req.requestedAt)}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {req.payoutAccountSnapshot || "No account snapshot"}
                        </p>
                        {renderGatewayBreakdown(req.gatewayBreakdown, req.preferredType)}
                        {req.sellerNote && (
                          <p className="text-[11px] text-slate-600 italic bg-muted/40 px-2 py-1 rounded w-fit">
                            Seller note: {req.sellerNote}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-end gap-2.5 shrink-0">
                        <div className="text-left lg:text-right">
                          <p className="text-xs text-muted-foreground">
                            Already Paid:{" "}
                            <strong className="text-slate-700 dark:text-slate-300">
                              {formatCurrency(req.alreadyPaidTotal ?? 0)}
                            </strong>{" "}
                            • Remaining:{" "}
                            <strong className="text-emerald-700">
                              {formatCurrency(remaining)}
                            </strong>
                          </p>
                          <p className="text-base font-black text-blue-600 tabular-nums">
                            Requested: {formatCurrency(req.requestedAmount)}
                          </p>
                        </div>

                        {renderTransferActionButtons({
                          sellerSector: req.sellerSector,
                          sellerId: req.sellerId,
                          sellerName: req.sellerStoreName,
                          remainingBalance: remaining,
                          suggestedPayAmount:
                            req.status === "CASHIN_PENDING"
                              ? req.requestedAmount
                              : Math.min(req.requestedAmount, remaining),
                          alreadyPaidTotal: req.alreadyPaidTotal,
                          preferredType: req.preferredType,
                          gatewayBreakdown: req.gatewayBreakdown,
                          payoutMethod: req.payoutMethod || "AfriMoney",
                          payoutChannel: req.payoutChannel,
                          payoutAccountSnapshot: req.payoutAccountSnapshot || undefined,
                          recipientMsisdn: req.payoutMobileNumber || req.sellerPhone || undefined,
                          payoutRequestId: req.id,
                          requestStatus: req.status,
                          pendingReference: req.payoutReference,
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tab 2: All Sellers with Yet to Pay Balance (Direct Pay without Request) */}
      {activeTab === "YET_TO_PAY" && (
        <Card className="rounded-3xl border shadow-sm overflow-hidden bg-background">
          <CardHeader className="bg-muted/20 border-b py-4 px-5 sm:px-6">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Banknote className="w-4 h-4 text-amber-600" /> All Sellers with Unpaid Balance
            </CardTitle>
            <CardDescription className="text-xs">
              Even if a seller has not requested payout yet, you can pay full or partial amounts directly using Afri Transfer, Orange Transfer, or Bank / Manual.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {filterBySearchAndSector(yetToPaySellers).length === 0 ? (
              <div className="p-10 text-center text-muted-foreground text-sm font-semibold space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                <p>No sellers with remaining unpaid balance in this section.</p>
              </div>
            ) : (
              <div className="divide-y">
                {filterBySearchAndSector(yetToPaySellers).map((seller) => (
                  <div
                    key={seller.sellerId}
                    className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-muted/10 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-bold text-slate-900 dark:text-white text-sm sm:text-base">
                          {seller.storeName}
                        </p>
                        {renderSectorBadge(seller.sellerSector)}
                        <Badge variant="outline" className="text-[10px] font-bold">
                          Prefers: {seller.payoutMethod}
                        </Badge>
                        {seller.hasPendingRequest && !seller.cashInPendingRequest && (
                          <Badge className="bg-blue-50 text-blue-700 border-blue-200 text-[10px] font-bold">
                            Has Pending Request
                          </Badge>
                        )}
                        {seller.cashInPendingRequest && (
                          <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] font-bold">
                            Pending Verification ({formatCurrency(seller.cashInPendingRequest.requestedAmount)})
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {seller.ownerName} • {seller.email} {seller.phone ? `• ${seller.phone}` : ""}
                      </p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {seller.payoutAccountSnapshot}
                      </p>
                      {renderGatewayBreakdown(seller.gatewayBreakdown, seller.preferredType)}
                    </div>

                    <div className="flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-end gap-2.5 shrink-0">
                      <div className="text-left lg:text-right">
                        <p className="text-xs text-muted-foreground">
                          Already Paid:{" "}
                          <strong className="text-slate-700 dark:text-slate-300">
                            {formatCurrency(seller.alreadyPaidTotal ?? 0)}
                          </strong>
                        </p>
                        <p className="text-lg font-black text-emerald-600 tabular-nums">
                          Remaining: {formatCurrency(seller.netBalance)}
                        </p>
                      </div>

                      {renderTransferActionButtons({
                        sellerSector: seller.sellerSector,
                        sellerId: seller.sellerId,
                        sellerName: seller.storeName,
                        remainingBalance: seller.netBalance,
                        suggestedPayAmount: seller.cashInPendingRequest
                          ? seller.cashInPendingRequest.requestedAmount
                          : seller.netBalance,
                        alreadyPaidTotal: seller.alreadyPaidTotal,
                        preferredType: seller.preferredType,
                        gatewayBreakdown: seller.gatewayBreakdown,
                        payoutMethod: seller.cashInPendingRequest?.payoutMethod || seller.payoutMethod,
                        payoutChannel: seller.cashInPendingRequest?.payoutChannel,
                        payoutAccountSnapshot: seller.payoutAccountSnapshot,
                        recipientMsisdn: seller.payoutMobileNumber || seller.phone || undefined,
                        payoutRequestId: seller.cashInPendingRequest?.id,
                        requestStatus: seller.cashInPendingRequest ? "CASHIN_PENDING" : undefined,
                        pendingReference: seller.cashInPendingRequest?.payoutReference,
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tab 3: Disbursement History */}
      {activeTab === "HISTORY" && (
        <Card className="rounded-3xl border-none shadow-md overflow-hidden bg-background">
          <CardHeader className="bg-muted/20 border-b border-muted/30 py-4 px-6">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Completed Disbursements Audit Trail
            </CardTitle>
            <CardDescription className="text-xs">
              Complete historical record of all payouts disbursed with bank reference numbers.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {filterBySearchAndSector(disbursedHistory).length === 0 ? (
              <div className="p-12 text-center text-muted-foreground text-sm font-semibold">
                <p>No historical disbursements found matching your filters.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 text-muted-foreground font-bold uppercase tracking-wider text-[10px] border-b border-muted/30">
                    <tr>
                      <th className="py-3 px-5">Reference ID</th>
                      <th className="py-3 px-4">Vendor & Sector</th>
                      <th className="py-3 px-4">Amount Disbursed</th>
                      <th className="py-3 px-4">Payout Method & Account</th>
                      <th className="py-3 px-4">Admin Note</th>
                      <th className="py-3 px-5 text-right">Disbursed Date</th>
                      <th className="py-3 px-4 text-right">Logs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-muted/30 font-semibold text-slate-700 dark:text-slate-200">
                    {filterBySearchAndSector(disbursedHistory).map((item) => (
                      <tr key={item.id} className="hover:bg-muted/10 transition-colors">
                        <td className="py-3.5 px-5">
                          <span className="font-mono font-bold text-emerald-600 text-xs bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 rounded-md border border-emerald-200 dark:border-emerald-800">
                            {item.payoutReference || "N/A"}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="space-y-1">
                            <p className="font-bold text-slate-900 dark:text-white text-sm">
                              {item.sellerStoreName}
                            </p>
                            <div>{renderSectorBadge(item.sellerSector)}</div>
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-black text-slate-900 dark:text-white text-sm tabular-nums">
                            {formatCurrency(item.requestedAmount)}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 space-y-1 max-w-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="outline" className="font-bold text-[10px]">
                              {item.payoutMethod || "Bank"}
                            </Badge>
                            {item.payoutChannel && (
                              <Badge variant="outline" className="text-[9px] text-indigo-700 border-indigo-200 bg-indigo-50">
                                {item.payoutChannel}
                              </Badge>
                            )}
                            {item.sourceBucket && (
                              <Badge variant="outline" className="text-[9px] font-mono">
                                {item.sourceBucket}
                              </Badge>
                            )}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate" title={item.payoutAccountSnapshot || ""}>
                            {item.payoutAccountSnapshot || "N/A"}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 text-muted-foreground text-[11px] max-w-xs">
                          {item.adminNote || "—"}
                        </td>
                        <td className="py-3.5 px-5 text-right text-muted-foreground text-[11px]">
                          {item.disbursedAt ? formatDate(item.disbursedAt) : "—"}
                        </td>
                        <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setTransactionsModal({
                                isOpen: true,
                                sellerSector: item.sellerSector,
                                sellerId: item.sellerId,
                                sellerName: item.sellerStoreName,
                              })
                            }
                            className="h-7 px-2.5 rounded-lg text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
                          >
                            All Txns
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setLogPayoutItem(item)}
                            className="h-7 px-2.5 rounded-lg text-xs font-semibold"
                          >
                            Logs
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tab 4: 4-Wallet Splits & Sweeps */}
      {activeTab === "SPLITS" && <AdminPlatformSplitsPanel onDataChanged={fetchData} />}

      {/* Disburse Modal */}
      {disburseModal && (
        <AdminDisburseModal
          isOpen={disburseModal.isOpen}
          onClose={() => setDisburseModal(null)}
          onSuccess={() => {
            fetchData()
            setDisburseModal(null)
          }}
          sellerSector={disburseModal.sellerSector}
          sellerId={disburseModal.sellerId}
          sellerName={disburseModal.sellerName}
          suggestedAmount={disburseModal.suggestedAmount}
          maxRemainingBalance={disburseModal.maxRemainingBalance}
          alreadyPaidTotal={disburseModal.alreadyPaidTotal}
          gatewayBreakdown={disburseModal.gatewayBreakdown}
          payoutRequestId={disburseModal.payoutRequestId}
          requestStatus={disburseModal.requestStatus}
          pendingReference={disburseModal.pendingReference}
          defaultPayoutMethod={disburseModal.defaultPayoutMethod}
          initialExecutionMode={disburseModal.initialExecutionMode}
          defaultAccountSnapshot={disburseModal.defaultAccountSnapshot}
          defaultRecipientMsisdn={disburseModal.defaultRecipientMsisdn}
        />
      )}

      {/* View All Seller Transactions Modal */}
      {transactionsModal && (
        <AdminSellerTransactionsModal
          isOpen={transactionsModal.isOpen}
          onClose={() => setTransactionsModal(null)}
          sellerSector={transactionsModal.sellerSector}
          sellerId={transactionsModal.sellerId}
          sellerName={transactionsModal.sellerName}
        />
      )}

      {/* Payout Payment Logs Modal */}
      <Dialog
        open={Boolean(logPayoutItem)}
        onOpenChange={(open) => {
          if (!open) setLogPayoutItem(null)
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Payout Lifecycle Logs · {logPayoutItem?.sellerStoreName || logPayoutItem?.id}
            </DialogTitle>
            <DialogDescription>
              Request initiation and admin disbursement events for this payout record.
            </DialogDescription>
          </DialogHeader>
          {logPayoutItem && (
            <PaymentLogsTimeline
              paymentSection="PAYOUT"
              entityId={logPayoutItem.id}
              searchFallback={logPayoutItem.payoutReference || logPayoutItem.id}
              title="Payout Audit Timeline"
              compact
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

