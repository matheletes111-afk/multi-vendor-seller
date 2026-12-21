"use client"

import React, { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { format } from "date-fns"
import {
  Activity,
  AlertTriangle,
  Banknote,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  Layers,
  ListFilter,
  Megaphone,
  Package,
  ReceiptText,
  RefreshCw,
  Search,
  Trash2,
  Utensils,
  XCircle,
} from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { PageLoader } from "@/components/ui/page-loader"
import {
  formatEventLabel,
  getEventStyle,
  PaymentLogEntry,
  PaymentLogsTimeline,
} from "@/components/admin/payments/payment-logs-timeline"

interface PaymentLogGroup {
  correlationKey: string
  paymentSection: string
  entityId: string | null
  entityRef: string | null
  orderId: string | null
  foodOrderId: string | null
  hotelBookingId: string | null
  sellerAdId: string | null
  subscriptionPurchaseId: string | null
  payoutRequestId: string | null
  gateway: string
  subMethod: string | null
  currentStatus: string
  latestEventType: string
  latestMessage: string | null
  errorReason: string | null
  amount: number | null
  currency: string
  payerPhone: string | null
  payerEmail: string | null
  gatewayTxnId: string | null
  gatewayFtxnId: string | null
  flotOrderId: string | null
  omOrderId?: string | null
  omPayToken?: string | null
  omTxnId?: string | null
  channel: string | null
  user: {
    id: string
    name: string | null
    email: string | null
    phone: string | null
    role?: string | null
  } | null
  eventCount: number
  startedAt: string
  lastEventAt: string
  events: PaymentLogEntry[]
}

interface Kpis {
  totalEvents: number
  completedCount: number
  failedOrRejectedCount: number
  cancelledCount: number
  holdPendingCount: number
  unmatchedCount: number
  lateRecoveryCount: number
  sectionCounts: Record<string, number>
  statusCounts: Record<string, number>
  gatewayCounts: Record<string, number>
  eventTypeCounts: Record<string, number>
}

const SECTION_TABS = [
  { key: "ALL", label: "All Sections", icon: Layers },
  { key: "ORDER", label: "Products & Services", icon: Package },
  { key: "FOOD_ORDER", label: "Restaurant Orders", icon: Utensils },
  { key: "HOTEL_BOOKING", label: "Hotel Bookings", icon: Building2 },
  { key: "SELLER_AD", label: "Ads", icon: Megaphone },
  { key: "SUBSCRIPTION", label: "Subscriptions", icon: CreditCard },
  { key: "PAYOUT", label: "Seller Payouts", icon: Banknote },
]

function getEntityHref(item: {
  paymentSection: string
  orderId?: string | null
  foodOrderId?: string | null
  hotelBookingId?: string | null
  sellerAdId?: string | null
  subscriptionPurchaseId?: string | null
  payoutRequestId?: string | null
}): string | null {
  if (item.paymentSection === "ORDER" && item.orderId) {
    return `/admin/orders/${item.orderId}`
  }
  if (item.paymentSection === "FOOD_ORDER" && item.foodOrderId) {
    return `/admin/restaurant-orders/${item.foodOrderId}`
  }
  if (item.paymentSection === "HOTEL_BOOKING" && item.hotelBookingId) {
    return `/admin/bookings?search=${encodeURIComponent(item.hotelBookingId)}`
  }
  if (item.paymentSection === "SELLER_AD" && item.sellerAdId) {
    return `/admin/seller-ads/${item.sellerAdId}`
  }
  if (item.paymentSection === "SUBSCRIPTION") {
    return `/admin/subscriptions`
  }
  if (item.paymentSection === "PAYOUT") {
    return `/admin/payouts`
  }
  return null
}

function sectionBadge(section: string) {
  switch (section) {
    case "ORDER":
      return "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800"
    case "FOOD_ORDER":
      return "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800"
    case "HOTEL_BOOKING":
      return "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800"
    case "SELLER_AD":
      return "bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-950/40 dark:text-pink-300 dark:border-pink-800"
    case "SUBSCRIPTION":
      return "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800"
    case "PAYOUT":
      return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
    default:
      return "bg-slate-100 text-slate-700 border-slate-200"
  }
}

export function PaymentLogsClient({
  isSuperAdmin,
  initialSearch = "",
  initialSection = "ALL",
  initialGateway = "ALL",
}: {
  isSuperAdmin: boolean
  initialSearch?: string
  initialSection?: string
  initialGateway?: string
}) {
  const [view, setView] = useState<"grouped" | "events">("grouped")
  const [paymentSection, setPaymentSection] = useState(initialSection || "ALL")
  const [gateway, setGateway] = useState(initialGateway || "ALL")
  const [eventType, setEventType] = useState("ALL")
  const [status, setStatus] = useState("ALL")
  const [channel, setChannel] = useState("ALL")
  const [days, setDays] = useState("30")
  const [searchInput, setSearchInput] = useState(initialSearch || "")
  const [searchQuery, setSearchQuery] = useState(initialSearch || "")
  const [page, setPage] = useState(1)
  const [pageSize] = useState(25)

  const [loading, setLoading] = useState(true)
  const [kpis, setKpis] = useState<Kpis | null>(null)
  const [groups, setGroups] = useState<PaymentLogGroup[]>([])
  const [events, setEvents] = useState<PaymentLogEntry[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})
  const [cleaningUp, setCleaningUp] = useState(false)

  const [modalGroup, setModalGroup] = useState<{
    correlationKey: string
    title: string
    preloadedLogs?: PaymentLogEntry[]
    entityHref?: string | null
  } | null>(null)

  const buildQueryParams = useCallback(
    (forExport = false) => {
      const qs = new URLSearchParams()
      if (!forExport) {
        qs.set("view", view)
        qs.set("page", String(page))
        qs.set("pageSize", String(pageSize))
      } else {
        qs.set("format", "csv")
      }
      if (paymentSection !== "ALL") qs.set("paymentSection", paymentSection)
      if (gateway !== "ALL") qs.set("gateway", gateway)
      if (eventType !== "ALL") qs.set("eventType", eventType)
      if (status !== "ALL") qs.set("status", status)
      if (channel !== "ALL") qs.set("channel", channel)
      if (days) qs.set("days", days)
      if (searchQuery.trim()) qs.set("search", searchQuery.trim())
      return qs.toString()
    },
    [view, page, pageSize, paymentSection, gateway, eventType, status, channel, days, searchQuery]
  )

  const fetchLogs = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/payment-logs?${buildQueryParams(false)}`, {
        cache: "no-store",
      })
      const json = await res.json()
      if (res.ok && json.success) {
        setKpis(json.kpis || null)
        if (json.view === "events") {
          setEvents(json.logs || [])
          setGroups([])
        } else {
          setGroups(json.groups || [])
          setEvents([])
        }
        setTotalCount(json.pagination?.totalCount || 0)
        setTotalPages(json.pagination?.totalPages || 1)
      }
    } catch (err) {
      console.error("Failed to fetch payment logs:", err)
    } finally {
      setLoading(false)
    }
  }, [buildQueryParams])

  useEffect(() => {
    fetchLogs()
  }, [fetchLogs])

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
    setSearchQuery(searchInput)
  }

  const handleResetFilters = () => {
    setPaymentSection("ALL")
    setGateway("ALL")
    setEventType("ALL")
    setStatus("ALL")
    setChannel("ALL")
    setDays("30")
    setSearchInput("")
    setSearchQuery("")
    setPage(1)
  }

  const handleCleanup = async () => {
    if (
      !window.confirm(
        "Delete throttled PENDING poll-check noise older than 90 days? Important initiation, hold, failure, completion, callback, and webhook records will remain intact."
      )
    ) {
      return
    }
    setCleaningUp(true)
    try {
      const res = await fetch(`/api/admin/payment-logs?olderThanDays=90&onlyPolling=true`, {
        method: "DELETE",
      })
      const json = await res.json()
      if (res.ok && json.success) {
        alert(`Cleaned up ${json.deletedCount} old pending poll log(s).`)
        fetchLogs()
      } else {
        alert(json.error || "Cleanup failed")
      }
    } finally {
      setCleaningUp(false)
    }
  }

  const toggleGroupExpand = (key: string) => {
    setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
              <ReceiptText className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Payment Logs & Gateway Audit
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Full chronological lifecycle logs across AfriMoney, Orange Money, Float, Stripe,
                Apple IAP, COD, and Seller Payouts.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchLogs}
            disabled={loading}
            className="gap-1.5"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <a
            href={`/api/admin/payment-logs?${buildQueryParams(true)}`}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <Download className="h-4 w-4 text-slate-500" />
            Export CSV
          </a>
          {isSuperAdmin && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCleanup}
              disabled={cleaningUp}
              className="gap-1.5 text-rose-600 border-rose-200 hover:bg-rose-50 dark:border-rose-900 dark:hover:bg-rose-950/30"
            >
              <Trash2 className="h-4 w-4" />
              {cleaningUp ? "Cleaning..." : "Prune Poll Noise (>90d)"}
            </Button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className="border-slate-200 dark:border-slate-800">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">
                Total Logged Events
              </p>
              <p className="text-2xl font-bold mt-1 text-slate-900 dark:text-slate-100">
                {kpis?.totalEvents?.toLocaleString() ?? "0"}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {days === "ALL" ? "All time" : `Last ${days} day(s)`}
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
              <Activity className="h-5 w-5 text-slate-600 dark:text-slate-300" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-emerald-200/80 dark:border-emerald-900/50">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">
                Completed / Disbursed
              </p>
              <p className="text-2xl font-bold mt-1 text-emerald-700 dark:text-emerald-300">
                {kpis?.completedCount?.toLocaleString() ?? "0"}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {kpis?.lateRecoveryCount
                  ? `${kpis.lateRecoveryCount} late recovery win(s)`
                  : "Confirmed payments & payouts"}
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-amber-200/80 dark:border-amber-900/50">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-amber-700 dark:text-amber-400 uppercase tracking-wider">
                Holds & Pending Prompts
              </p>
              <p className="text-2xl font-bold mt-1 text-amber-700 dark:text-amber-300">
                {kpis?.holdPendingCount?.toLocaleString() ?? "0"}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {kpis?.cancelledCount ? `${kpis.cancelledCount} cancelled by user` : "USSD & card holds"}
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 flex items-center justify-center">
              <Clock className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-rose-200/80 dark:border-rose-900/50">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-rose-700 dark:text-rose-400 uppercase tracking-wider">
                Failed & Rejected
              </p>
              <p className="text-2xl font-bold mt-1 text-rose-700 dark:text-rose-300">
                {kpis?.failedOrRejectedCount?.toLocaleString() ?? "0"}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {kpis?.unmatchedCount
                  ? `${kpis.unmatchedCount} unmatched callback(s)`
                  : "Gateway rejections & failures"}
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 flex items-center justify-center">
              <XCircle className="h-5 w-5 text-rose-600 dark:text-rose-400" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-2">
        {SECTION_TABS.map((tab) => {
          const Icon = tab.icon
          const isActive = paymentSection === tab.key
          const count =
            tab.key === "ALL"
              ? kpis?.totalEvents || 0
              : kpis?.sectionCounts?.[tab.key] || 0
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setPaymentSection(tab.key)
                setPage(1)
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                isActive
                  ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                  : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                  isActive
                    ? "bg-white/20 text-white"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400"
                }`}
              >
                {count}
              </span>
            </button>
          )
        })}
      </div>

      {/* Filters & View Mode Card */}
      <Card className="border-slate-200 dark:border-slate-800">
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <CardTitle className="text-base">Filter Payment Traces</CardTitle>
              <CardDescription>
                Inspect connected payment timelines (Grouped) or raw gateway/webhook stream
                (Events).
              </CardDescription>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-50 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => {
                  setView("grouped")
                  setPage(1)
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  view === "grouped"
                    ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                Grouped by Payment (Timeline)
              </button>
              <button
                type="button"
                onClick={() => {
                  setView("events")
                  setPage(1)
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  view === "events"
                    ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                Raw Event Stream
              </button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by Order #, Entity ID, FTXN ID, Txn ID, OM Order/Txn, Float Order, Phone, Email, or Error..."
                className="pl-9"
              />
            </div>
            <Button type="submit" size="sm" className="h-10 px-4">
              Search
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetFilters}
              className="h-10 px-3"
            >
              Reset
            </Button>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <Select
              value={gateway}
              onValueChange={(v) => {
                setGateway(v)
                setPage(1)
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Gateway" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Gateways</SelectItem>
                <SelectItem value="AFRIMONEY">AfriMoney</SelectItem>
                <SelectItem value="ORANGE_MONEY">Orange Money</SelectItem>
                <SelectItem value="FLOAT">Float</SelectItem>
                <SelectItem value="STRIPE">Stripe</SelectItem>
                <SelectItem value="APPLE_IAP">Apple IAP</SelectItem>
                <SelectItem value="COD">COD / Pay at Hotel</SelectItem>
                <SelectItem value="COUPON">100% Coupon</SelectItem>
                <SelectItem value="WALLET">Wallet</SelectItem>
                <SelectItem value="ADMIN_GRANT">Admin Grant</SelectItem>
                <SelectItem value="BANK_PAYOUT">Payout / Bank Disbursement</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={status}
              onValueChange={(v) => {
                setStatus(v)
                setPage(1)
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses</SelectItem>
                <SelectItem value="COMPLETED">COMPLETED</SelectItem>
                <SelectItem value="PENDING">PENDING / HOLD</SelectItem>
                <SelectItem value="FAILED_OR_REJECTED">FAILED / REJECTED / ERROR</SelectItem>
                <SelectItem value="FAILED">FAILED Only</SelectItem>
                <SelectItem value="CANCELLED">CANCELLED</SelectItem>
                <SelectItem value="INITIATED">INITIATED</SelectItem>
                <SelectItem value="DISBURSED">DISBURSED</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={eventType}
              onValueChange={(v) => {
                setEventType(v)
                setPage(1)
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Event Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Event Types</SelectItem>
                <SelectItem value="INITIATED">INITIATED</SelectItem>
                <SelectItem value="HOLD_PENDING">HOLD PENDING</SelectItem>
                <SelectItem value="POLL_CHECK">POLL CHECK</SelectItem>
                <SelectItem value="CALLBACK_RECEIVED">CALLBACK RECEIVED</SelectItem>
                <SelectItem value="WEBHOOK_RECEIVED">WEBHOOK RECEIVED</SelectItem>
                <SelectItem value="COMPLETED">COMPLETED</SelectItem>
                <SelectItem value="LATE_RECOVERY">LATE RECOVERY</SelectItem>
                <SelectItem value="GATEWAY_REJECTED">GATEWAY REJECTED</SelectItem>
                <SelectItem value="FAILED">FAILED</SelectItem>
                <SelectItem value="CANCELLED">CANCELLED</SelectItem>
                <SelectItem value="UNMATCHED_CALLBACK">UNMATCHED CALLBACK</SelectItem>
                <SelectItem value="DISBURSED">DISBURSED</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={channel}
              onValueChange={(v) => {
                setChannel(v)
                setPage(1)
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Channel" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Channels</SelectItem>
                <SelectItem value="WEB">WEB</SelectItem>
                <SelectItem value="MOBILE">MOBILE</SelectItem>
                <SelectItem value="CALLBACK">CALLBACK</SelectItem>
                <SelectItem value="WEBHOOK">WEBHOOK</SelectItem>
                <SelectItem value="ADMIN">ADMIN</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={days}
              onValueChange={(v) => {
                setDays(v)
                setPage(1)
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Date Range" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">Last 24 Hours</SelectItem>
                <SelectItem value="7">Last 7 Days</SelectItem>
                <SelectItem value="30">Last 30 Days</SelectItem>
                <SelectItem value="90">Last 90 Days</SelectItem>
                <SelectItem value="ALL">All Time</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Main Table */}
      <Card className="border-slate-200 dark:border-slate-800 overflow-hidden">
        {loading ? (
          <div className="p-10">
            <PageLoader message="Loading payment lifecycle logs..." />
          </div>
        ) : view === "grouped" ? (
          groups.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No payment timelines matched your current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50 dark:bg-slate-900/80">
                    <TableHead className="w-8" />
                    <TableHead>Last Activity</TableHead>
                    <TableHead>Section & Reference</TableHead>
                    <TableHead>Gateway & Refs</TableHead>
                    <TableHead>Amount & Payer</TableHead>
                    <TableHead>Latest State</TableHead>
                    <TableHead className="text-right">Logs</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {groups.map((group) => {
                    const isExpanded = Boolean(expandedRows[group.correlationKey])
                    const style = getEventStyle(group.latestEventType, group.currentStatus)
                    const entityHref = getEntityHref(group)

                    return (
                      <React.Fragment key={group.correlationKey}>
                        <TableRow className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                          <TableCell className="align-top pt-3.5">
                            <button
                              type="button"
                              onClick={() => toggleGroupExpand(group.correlationKey)}
                              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500"
                              title="Expand connected payment events"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          </TableCell>
                          <TableCell className="align-top whitespace-nowrap text-xs">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {format(new Date(group.lastEventAt), "dd MMM yyyy")}
                            </div>
                            <div className="text-slate-500 font-mono text-[11px]">
                              {format(new Date(group.lastEventAt), "hh:mm:ss a")}
                            </div>
                            {group.channel && (
                              <Badge variant="outline" className="mt-1 text-[10px]">
                                {group.channel}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="align-top text-xs max-w-[240px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-semibold ${sectionBadge(
                                  group.paymentSection
                                )}`}
                              >
                                {group.paymentSection.replace(/_/g, " ")}
                              </Badge>
                              {entityHref && (
                                <Link
                                  href={entityHref}
                                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                                >
                                  Open
                                  <ExternalLink className="h-3 w-3" />
                                </Link>
                              )}
                            </div>
                            <div className="mt-1 font-semibold text-slate-800 dark:text-slate-200 break-all">
                              {group.entityRef || group.entityId || group.correlationKey}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 truncate">
                              {group.correlationKey}
                            </div>
                          </TableCell>
                          <TableCell className="align-top text-xs max-w-[220px]">
                            <div className="font-medium text-slate-800 dark:text-slate-200">
                              {group.gateway}
                              {group.subMethod ? (
                                <span className="text-slate-500 font-normal">
                                  {" "}
                                  ({group.subMethod})
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1 space-y-0.5 font-mono text-[10px] text-slate-500">
                              {group.gatewayFtxnId && (
                                <div className="truncate">FTXN: {group.gatewayFtxnId}</div>
                              )}
                              {group.gatewayTxnId && (
                                <div className="truncate">Txn: {group.gatewayTxnId}</div>
                              )}
                              {group.flotOrderId && (
                                <div className="truncate">Float: {group.flotOrderId}</div>
                              )}
                              {group.omOrderId && (
                                <div className="truncate">OM Order: {group.omOrderId}</div>
                              )}
                              {group.omTxnId && (
                                <div className="truncate">OM Txn: {group.omTxnId}</div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="align-top text-xs">
                            {typeof group.amount === "number" ? (
                              <div className="font-semibold text-slate-900 dark:text-slate-100">
                                {group.currency} {group.amount.toFixed(2)}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                              {group.user?.name || group.payerEmail || group.payerPhone || "Guest / System"}
                            </div>
                            {group.payerPhone && (
                              <div className="text-[10px] font-mono text-slate-500">
                                {group.payerPhone}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="align-top text-xs max-w-[280px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-semibold border ${style.badgeClass}`}
                              >
                                {group.currentStatus}
                              </Badge>
                              <span className="text-[10px] text-slate-500">
                                {formatEventLabel(group.latestEventType)}
                              </span>
                            </div>
                            <p
                              className={`mt-1 text-[11px] line-clamp-2 ${
                                group.errorReason
                                  ? "text-rose-600 dark:text-rose-400 font-medium"
                                  : "text-slate-600 dark:text-slate-400"
                              }`}
                            >
                              {group.errorReason || group.latestMessage || "—"}
                            </p>
                          </TableCell>
                          <TableCell className="align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => toggleGroupExpand(group.correlationKey)}
                                className="h-7 px-2 text-xs gap-1"
                              >
                                <ListFilter className="h-3.5 w-3.5 text-indigo-600" />
                                {group.eventCount} {group.eventCount === 1 ? "log" : "logs"}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  setModalGroup({
                                    correlationKey: group.correlationKey,
                                    title: `${group.paymentSection.replace(/_/g, " ")} · ${
                                      group.entityRef || group.entityId || group.correlationKey
                                    }`,
                                    preloadedLogs: group.events,
                                    entityHref,
                                  })
                                }
                                className="h-7 w-7 p-0"
                                title="Open full modal timeline"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>

                        {isExpanded && (
                          <TableRow className="bg-slate-50/40 dark:bg-slate-950/30">
                            <TableCell colSpan={7} className="p-4">
                              <PaymentLogsTimeline
                                preloadedLogs={group.events}
                                correlationKey={group.correlationKey}
                                title={`Connected Logs for ${
                                  group.entityRef || group.entityId || group.correlationKey
                                }`}
                                showHeaderRefresh={false}
                                showConsoleLink={false}
                                compact
                              />
                            </TableCell>
                          </TableRow>
                        )}
                      </React.Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )
        ) : events.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No raw payment events matched your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-slate-50 dark:bg-slate-900/80">
                  <TableHead>Timestamp</TableHead>
                  <TableHead>Section / Ref</TableHead>
                  <TableHead>Gateway</TableHead>
                  <TableHead>Event / Status</TableHead>
                  <TableHead>Amount & Payer</TableHead>
                  <TableHead>Source / Details</TableHead>
                  <TableHead className="text-right">Chain</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((ev) => {
                  const style = getEventStyle(ev.eventType, ev.status)
                  const entityHref = getEntityHref(ev)
                  return (
                    <TableRow key={ev.id}>
                      <TableCell className="whitespace-nowrap text-xs">
                        <div className="font-medium">
                          {format(new Date(ev.createdAt), "dd MMM yyyy")}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {format(new Date(ev.createdAt), "hh:mm:ss a")}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs max-w-[200px]">
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${sectionBadge(ev.paymentSection)}`}
                        >
                          {ev.paymentSection.replace(/_/g, " ")}
                        </Badge>
                        <div className="font-semibold mt-1 truncate">
                          {ev.entityRef || ev.entityId || "—"}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 truncate">
                          {ev.correlationKey}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="font-medium">{ev.gateway}</div>
                        {ev.gatewayFtxnId && (
                          <div className="text-[10px] font-mono text-slate-500 truncate max-w-[160px]">
                            {ev.gatewayFtxnId}
                          </div>
                        )}
                        {ev.flotOrderId && (
                          <div className="text-[10px] font-mono text-slate-500 truncate max-w-[160px]">
                            {ev.flotOrderId}
                          </div>
                        )}
                        {ev.omOrderId && (
                          <div className="text-[10px] font-mono text-slate-500 truncate max-w-[160px]">
                            OM: {ev.omOrderId}
                          </div>
                        )}
                        {ev.omTxnId && (
                          <div className="text-[10px] font-mono text-slate-500 truncate max-w-[160px]">
                            OM Txn: {ev.omTxnId}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge
                          variant="outline"
                          className={`text-[10px] font-semibold border ${style.badgeClass}`}
                        >
                          {formatEventLabel(ev.eventType)}
                        </Badge>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                          {ev.previousStatus ? `${ev.previousStatus} → ` : ""}
                          <span className="font-semibold">{ev.status}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {typeof ev.amount === "number"
                          ? `${ev.currency} ${ev.amount.toFixed(2)}`
                          : "—"}
                        <div className="text-[11px] text-slate-500">
                          {ev.payerPhone || ev.user?.name || ev.payerEmail || "—"}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs max-w-[280px]">
                        <div className="font-medium text-slate-700 dark:text-slate-300">
                          {ev.source}
                          {ev.durationMs != null ? (
                            <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                              ({ev.durationMs}ms)
                            </span>
                          ) : null}
                        </div>
                        <div
                          className={`text-[11px] line-clamp-2 ${
                            ev.errorReason
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-slate-500"
                          }`}
                        >
                          {ev.errorReason || ev.message || "—"}
                        </div>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs gap-1"
                          onClick={() =>
                            setModalGroup({
                              correlationKey: ev.correlationKey,
                              title: `${ev.paymentSection.replace(/_/g, " ")} · ${
                                ev.entityRef || ev.entityId || ev.correlationKey
                              }`,
                              entityHref,
                            })
                          }
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Timeline
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 text-xs">
          <div className="text-slate-500">
            Showing page <span className="font-semibold text-slate-800 dark:text-slate-200">{page}</span>{" "}
            of <span className="font-semibold text-slate-800 dark:text-slate-200">{totalPages}</span>{" "}
            ({totalCount.toLocaleString()}{" "}
            {view === "grouped" ? "payment timelines" : "events"})
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 gap-1"
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-8 gap-1"
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </Card>

      {/* Modal Timeline Viewer */}
      <Dialog
        open={Boolean(modalGroup)}
        onOpenChange={(open) => {
          if (!open) setModalGroup(null)
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <span>{modalGroup?.title || "Payment Lifecycle Timeline"}</span>
              {modalGroup?.entityHref && (
                <Link
                  href={modalGroup.entityHref}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Open Record Details
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              )}
            </DialogTitle>
            <DialogDescription className="font-mono text-xs break-all">
              Correlation Key: {modalGroup?.correlationKey}
            </DialogDescription>
          </DialogHeader>

          {modalGroup && (
            <PaymentLogsTimeline
              correlationKey={modalGroup.correlationKey}
              preloadedLogs={modalGroup.preloadedLogs}
              title="Connected Lifecycle Events"
              showConsoleLink={false}
              showHeaderRefresh={!modalGroup.preloadedLogs}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
