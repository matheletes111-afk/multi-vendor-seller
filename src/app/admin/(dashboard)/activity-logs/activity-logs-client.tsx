"use client"

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { format } from "date-fns"
import {
  Activity,
  AlertTriangle,
  Award,
  Bike,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  Package,
  RefreshCw,
  Search,
  ShoppingBag,
  Star,
  Store,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  Utensils,
  Wrench,
  X,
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs"
import { PageLoader } from "@/components/ui/page-loader"
import { exportRowsToExcel } from "@/lib/admin-seller-export"
import { formatCurrency } from "@/lib/utils"

interface ActivityLogRow {
  id: string
  actorGroup: string
  actorRole: string | null
  actorUserId: string | null
  actorName: string | null
  actorEmail: string | null
  actorPhone: string | null
  partnerSector: string | null
  partnerId: string | null
  partnerDisplayName: string | null
  category: string
  action: string
  status: string
  channel: string
  sourceEndpoint: string | null
  entityType: string | null
  entityId: string | null
  entityRef: string | null
  summary: string
  rating: number | null
  details: Record<string, any> | null
  ipAddress: string | null
  userAgent: string | null
  deviceType: string | null
  osName: string | null
  browserOrClient: string | null
  isBackfilled: boolean
  createdAt: string
}

interface ActivityKpis {
  windowTotal: number
  partnerLogsCount: number
  customerLogsCount: number
  riderLogsCount: number
  adminLogsCount: number
  activePartnersCount: number
  activeCustomersCount: number
  ordersBookingsCount: number
  reviewsCount: number
  avgReviewRating: number | null
  failedCount: number
}

interface ItemSaleRow {
  id: string
  name: string
  partnerName: string
  category: string
  isActive: boolean
  unitsSold: number
  ordersCount: number
  revenue: number
}

interface SectorSalesSummary {
  totalActiveItems: number
  itemsWithSales: number
  itemsWithZeroSales: number
  mostSold: ItemSaleRow[]
  leastSold: ItemSaleRow[]
}

interface RiderPerfRow {
  riderId: string
  userId: string
  name: string
  phone: string | null
  vehicleName: string | null
  vehicleNumber: string | null
  isOnline: boolean
  operationalStatus?: "FREE" | "ON_DELIVERY" | "OFFLINE"
  lastLocationUpdate?: string | null
  isApproved: boolean
  isSuspended: boolean
  offeredCount: number
  acceptedCount: number
  rejectedCount: number
  timedOutCount: number
  cancelledCount: number
  deliveredCount: number
  acceptanceRate: number
  completionRate: number
  proofRate: number
  avgAcceptSec: number | null
  avgPickupMin: number | null
  avgDeliveryMin: number | null
  totalDeliveryFees: number
  totalCodCollected: number
}

interface AnalyticsPayload {
  trendSeries: Array<{
    key: string
    label: string
    partner: number
    customer: number
    rider: number
    admin: number
    total: number
  }>
  byRole: Array<{ role: string; count: number }>
  byCategory: Array<{ category: string; count: number }>
  topActivePartners: Array<{ partnerId: string; name: string; sector: string; count: number }>
  dormantApprovedPartners: Array<{
    partnerId: string
    name: string
    sector: string
    email: string | null
    phone: string | null
  }>
  topActiveCustomers: Array<{ userId: string; name: string; email: string | null; count: number }>
  riderPerformance: RiderPerfRow[]
  itemSales: {
    PRODUCT: SectorSalesSummary
    SERVICE: SectorSalesSummary
    RESTAURANT: SectorSalesSummary
    HOTEL: SectorSalesSummary
  }
}

const ROLE_LABELS: Record<string, string> = {
  CUSTOMER: "Customer",
  SELLER_PRODUCT: "Product Seller",
  SELLER_SERVICE: "Service Seller",
  SELLER_HOTEL: "Hotel Seller",
  SELLER_RESTAURANT: "Restaurant Seller",
  RIDER: "Rider",
  ADMIN: "Admin",
}

const PANEL_FILTER_OPTIONS = [
  { value: "ALL", label: "All Panels & Users" },
  { value: "CUSTOMER", label: "Customers" },
  { value: "SELLER_PRODUCT", label: "Product Sellers" },
  { value: "SELLER_SERVICE", label: "Service Sellers" },
  { value: "SELLER_HOTEL", label: "Hotel Sellers" },
  { value: "SELLER_RESTAURANT", label: "Restaurant Sellers" },
  { value: "RIDER", label: "Riders" },
  { value: "ADMIN", label: "Admin / Staff" },
]

const CATEGORY_OPTIONS = [
  { value: "ALL", label: "All Categories" },
  { value: "AUTH", label: "Auth & Logins" },
  { value: "ONBOARDING", label: "Onboarding & Approval" },
  { value: "ORDER", label: "Orders" },
  { value: "BOOKING", label: "Hotel Bookings" },
  { value: "DELIVERY", label: "Rider Deliveries" },
  { value: "RETURN_EXCHANGE", label: "Returns & Exchanges" },
  { value: "REVIEW", label: "Ratings & Comments" },
  { value: "ADS", label: "Seller Ads" },
  { value: "SUBSCRIPTION", label: "Subscriptions" },
  { value: "PAYOUT", label: "Payouts" },
  { value: "SUPPORT", label: "Support Tickets" },
  { value: "ACCOUNT", label: "Account / Payment Unlock" },
  { value: "ADMIN_GOVERNANCE", label: "Admin Governance" },
]

function statusBadgeClass(status: string) {
  switch (status) {
    case "SUCCESS":
      return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300"
    case "FAILED":
    case "BLOCKED":
      return "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300"
    default:
      return "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300"
  }
}

function toLocalYmd(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function actorBadgeClass(group: string) {
  switch (group) {
    case "PARTNER":
      return "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300"
    case "CUSTOMER":
      return "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300"
    case "RIDER":
      return "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300"
    case "ADMIN":
      return "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300"
    default:
      return "bg-slate-100 text-slate-700 border-slate-200"
  }
}

export function ActivityLogsClient({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [activeTab, setActiveTab] = useState("logs")

  // Simple Time-based filters
  const [timeframe, setTimeframe] = useState("monthly")
  const [specificDate, setSpecificDate] = useState("")
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")

  // Faceted filters
  const [panelFilter, setPanelFilter] = useState("ALL")
  const [categoryFilter, setCategoryFilter] = useState("ALL")
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [channelFilter, setChannelFilter] = useState("ALL")
  const [actorUserIdFilter, setActorUserIdFilter] = useState("")
  const [partnerIdFilter, setPartnerIdFilter] = useState("")
  const [actorFilterLabel, setActorFilterLabel] = useState("")
  const [searchInput, setSearchInput] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [page, setPage] = useState(1)
  const pageSize = 25

  // Data state
  const [loading, setLoading] = useState(true)
  const [analyticsLoading, setAnalyticsLoading] = useState(true)
  const [logs, setLogs] = useState<ActivityLogRow[]>([])
  const [kpis, setKpis] = useState<ActivityKpis | null>(null)
  const [totalCount, setTotalCount] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null)

  // Item Sales sector switch
  const [salesSector, setSalesSector] = useState<"PRODUCT" | "SERVICE" | "RESTAURANT" | "HOTEL">("PRODUCT")

  // Inspect modal
  const [selectedLog, setSelectedLog] = useState<ActivityLogRow | null>(null)

  // Export & feedback
  const [exporting, setExporting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null)

  // Super Admin Delete Logs under timeframe modal
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [deleteMode, setDeleteMode] = useState<"age" | "range">("age")
  const [olderThanDays, setOlderThanDays] = useState("90")
  const [delStartDate, setDelStartDate] = useState("")
  const [delEndDate, setDelEndDate] = useState("")
  const [delActorGroup, setDelActorGroup] = useState("ALL")
  const [delCategory, setDelCategory] = useState("ALL")
  const [previewCount, setPreviewCount] = useState<number | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => {
      const trimmed = searchInput.trim()
      setSearchQuery((prev) => {
        if (prev === trimmed) return prev
        setPage(1)
        return trimmed
      })
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  const buildTimeParams = useCallback(() => {
    const qs = new URLSearchParams()
    qs.set("timeframe", timeframe)
    if (timeframe === "specific" && specificDate) qs.set("specificDate", specificDate)
    if (timeframe === "custom") {
      if (startDate) qs.set("startDate", startDate)
      if (endDate) qs.set("endDate", endDate)
    }
    return qs
  }, [timeframe, specificDate, startDate, endDate])

  const buildFeedParams = useCallback(
    (extra?: Record<string, string>) => {
      const qs = buildTimeParams()
      qs.set("page", String(page))
      qs.set("pageSize", String(pageSize))
      if (panelFilter !== "ALL") qs.set("actorRole", panelFilter)
      if (categoryFilter !== "ALL") qs.set("category", categoryFilter)
      if (statusFilter !== "ALL") qs.set("status", statusFilter)
      if (channelFilter !== "ALL") qs.set("channel", channelFilter)
      if (actorUserIdFilter) qs.set("actorUserId", actorUserIdFilter)
      if (partnerIdFilter) qs.set("partnerId", partnerIdFilter)
      if (searchQuery) qs.set("search", searchQuery)
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          qs.set(k, v)
        }
      }
      return qs.toString()
    },
    [
      buildTimeParams,
      page,
      pageSize,
      panelFilter,
      categoryFilter,
      statusFilter,
      channelFilter,
      actorUserIdFilter,
      partnerIdFilter,
      searchQuery,
    ]
  )

  const fetchLogs = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      try {
        const res = await fetch(`/api/admin/activity-logs?${buildFeedParams()}`, {
          cache: "no-store",
          signal,
        })
        const json = await res.json()
        if (res.ok && json.success) {
          setLogs(json.logs || [])
          setKpis(json.kpis || null)
          setTotalCount(json.pagination?.totalCount ?? 0)
          setTotalPages(json.pagination?.totalPages ?? 1)
        } else {
          setFeedback({ type: "error", text: json.error || "Failed to load activity logs." })
        }
      } catch (e: any) {
        if (e?.name !== "AbortError") {
          console.error("Failed to fetch activity logs:", e)
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false)
        }
      }
    },
    [buildFeedParams]
  )

  const fetchAnalytics = useCallback(
    async (signal?: AbortSignal) => {
      setAnalyticsLoading(true)
      try {
        const qs = buildTimeParams()
        const res = await fetch(`/api/admin/activity-logs/analytics?${qs.toString()}`, {
          cache: "no-store",
          signal,
        })
        const json = await res.json()
        if (res.ok && json.success) {
          setAnalytics(json)
        }
      } catch (e: any) {
        if (e?.name !== "AbortError") {
          console.error("Failed to fetch activity analytics:", e)
        }
      } finally {
        if (!signal?.aborted) {
          setAnalyticsLoading(false)
        }
      }
    },
    [buildTimeParams]
  )

  useEffect(() => {
    const controller = new AbortController()
    fetchLogs(controller.signal)
    return () => controller.abort()
  }, [fetchLogs])

  useEffect(() => {
    const controller = new AbortController()
    fetchAnalytics(controller.signal)
    return () => controller.abort()
  }, [fetchAnalytics])

  const handleRefresh = () => {
    fetchLogs()
    fetchAnalytics()
  }

  const handleExportExcel = async () => {
    setExporting(true)
    try {
      const res = await fetch(`/api/admin/activity-logs?${buildFeedParams({ exportAll: "true" })}`, {
        cache: "no-store",
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        setFeedback({ type: "error", text: json.error || "Failed to export Excel file." })
        return
      }
      const rows: ActivityLogRow[] = json.logs || []
      if (rows.length === 0) {
        setFeedback({ type: "error", text: "No activity logs available to export for the selected filters." })
        return
      }
      const formatted = rows.map((r, idx) => ({
        "SL No": String(idx + 1),
        "Date / Time": format(new Date(r.createdAt), "yyyy-MM-dd HH:mm:ss"),
        "Actor Group": r.actorGroup,
        "Panel / Role": r.actorRole ? ROLE_LABELS[r.actorRole] || r.actorRole : "",
        "Actor Name": r.actorName || "",
        "Email": r.actorEmail || "",
        "Phone": r.actorPhone || "",
        "Partner / Store": r.partnerDisplayName || "",
        "Sector": r.partnerSector || "",
        "Channel": r.channel,
        "Category": r.category,
        "Action": r.action,
        "Status": r.status,
        "Entity Type": r.entityType || "",
        "Entity Ref": r.entityRef || "",
        "Rating": r.rating != null ? String(r.rating) : "",
        "Summary": r.summary,
        "IP Address": r.ipAddress || "",
      }))
      await exportRowsToExcel(
        `activity_logs_${new Date().toISOString().slice(0, 10)}.xlsx`,
        "Activity Logs",
        formatted
      )
    } catch {
      setFeedback({ type: "error", text: "Failed to export Excel file." })
    } finally {
      setExporting(false)
    }
  }

  const handlePreviewDelete = useCallback(async () => {
    if (!isSuperAdmin) return
    if (deleteMode === "range" && (!delStartDate || !delEndDate)) {
      setPreviewCount(null)
      return
    }
    setPreviewLoading(true)
    try {
      const qs = new URLSearchParams()
      qs.set("previewDelete", "true")
      qs.set("deleteMode", deleteMode)
      if (deleteMode === "age") qs.set("olderThanDays", olderThanDays)
      else {
        qs.set("startDate", delStartDate)
        qs.set("endDate", delEndDate)
      }
      if (delActorGroup !== "ALL") qs.set("actorGroup", delActorGroup)
      if (delCategory !== "ALL") qs.set("category", delCategory)

      const res = await fetch(`/api/admin/activity-logs?${qs.toString()}`, { cache: "no-store" })
      const json = await res.json()
      if (res.ok && json.success) {
        setPreviewCount(json.previewCount)
      } else {
        setPreviewCount(null)
      }
    } catch {
      setPreviewCount(null)
    } finally {
      setPreviewLoading(false)
    }
  }, [isSuperAdmin, deleteMode, olderThanDays, delStartDate, delEndDate, delActorGroup, delCategory])

  useEffect(() => {
    if (deleteModalOpen) {
      handlePreviewDelete()
    }
  }, [deleteModalOpen, handlePreviewDelete])

  const handleConfirmDelete = async () => {
    if (!isSuperAdmin) return
    setDeleting(true)
    try {
      const qs = new URLSearchParams()
      qs.set("deleteMode", deleteMode)
      if (deleteMode === "age") qs.set("olderThanDays", olderThanDays)
      else {
        qs.set("startDate", delStartDate)
        qs.set("endDate", delEndDate)
      }
      if (delActorGroup !== "ALL") qs.set("actorGroup", delActorGroup)
      if (delCategory !== "ALL") qs.set("category", delCategory)

      const res = await fetch(`/api/admin/activity-logs?${qs.toString()}`, { method: "DELETE" })
      const json = await res.json()
      if (res.ok && json.success) {
        setDeleteModalOpen(false)
        setFeedback({
          type: "success",
          text: `Deleted ${json.deletedCount} activity log(s) (${json.scopeDescription}).`,
        })
        handleRefresh()
      } else {
        setFeedback({ type: "error", text: json.error || "Failed to delete logs." })
      }
    } catch {
      setFeedback({ type: "error", text: "Error occurred while deleting logs." })
    } finally {
      setDeleting(false)
    }
  }

  const filterByActor = (opts: { userId?: string | null; partnerId?: string | null; label: string }) => {
    setActorUserIdFilter(opts.userId || "")
    setPartnerIdFilter(opts.partnerId || "")
    setActorFilterLabel(opts.label)
    setPage(1)
    setSelectedLog(null)
    setActiveTab("logs")
  }

  const clearActorFilter = () => {
    setActorUserIdFilter("")
    setPartnerIdFilter("")
    setActorFilterLabel("")
    setPage(1)
  }

  const maxTrendTotal = useMemo(() => {
    if (!analytics?.trendSeries?.length) return 1
    return Math.max(1, ...analytics.trendSeries.map((d) => d.total))
  }, [analytics])

  const currentSales = analytics?.itemSales?.[salesSector]

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Activity className="h-6 w-6 text-sky-600" />
            Activity Logs & Daily Monitoring
          </h1>
          <p className="text-sm text-muted-foreground">
            Monitor all 4 Seller Panels, Customers, Riders & Admin activity, item sales performance, and rider delivery quality.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleRefresh} className="rounded-xl">
            <RefreshCw className="h-4 w-4 mr-1.5" />
            Refresh
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportExcel}
            disabled={exporting}
            className="rounded-xl"
          >
            <FileSpreadsheet className="h-4 w-4 mr-1.5 text-emerald-600" />
            {exporting ? "Exporting..." : "Excel"}
          </Button>
          <Button variant="outline" size="sm" asChild className="rounded-xl">
            <a href={`/api/admin/activity-logs?${buildFeedParams({ format: "csv" })}`}>
              <Download className="h-4 w-4 mr-1.5" />
              CSV
            </a>
          </Button>
          {isSuperAdmin && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setDeleteModalOpen(true)}
              className="rounded-xl"
            >
              <Trash2 className="h-4 w-4 mr-1.5" />
              Delete Logs
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between px-4 py-2.5 rounded-xl border text-sm ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              : "bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="ml-4 opacity-70 hover:opacity-100">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Simple Time-Based & Panel Filter Bar */}
      <Card className="rounded-2xl">
        <CardContent className="pt-4 pb-4 space-y-3">
          {/* Quick Timeframe Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground mr-1 flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" /> Timeframe:
            </span>
            {[
              { id: "today", label: "Today" },
              { id: "weekly", label: "7 Days" },
              { id: "monthly", label: "30 Days" },
              { id: "90days", label: "90 Days" },
              { id: "365days", label: "1 Year" },
              { id: "specific", label: "Specific Date" },
              { id: "custom", label: "Custom Range" },
              { id: "all", label: "All Time" },
            ].map((tf) => (
              <Button
                key={tf.id}
                size="sm"
                variant={timeframe === tf.id ? "default" : "outline"}
                onClick={() => {
                  const todayStr = toLocalYmd(new Date())
                  if (tf.id === "specific" && !specificDate) {
                    setSpecificDate(todayStr)
                  }
                  if (tf.id === "custom" && (!startDate || !endDate)) {
                    const weekAgo = new Date()
                    weekAgo.setDate(weekAgo.getDate() - 7)
                    if (!startDate) setStartDate(toLocalYmd(weekAgo))
                    if (!endDate) setEndDate(todayStr)
                  }
                  setTimeframe(tf.id)
                  setPage(1)
                }}
                className="h-7 text-xs rounded-lg px-2.5"
              >
                {tf.label}
              </Button>
            ))}

            {timeframe === "specific" && (
              <Input
                type="date"
                value={specificDate}
                onChange={(e) => {
                  setSpecificDate(e.target.value)
                  setPage(1)
                }}
                className="h-7 w-40 text-xs ml-2"
              />
            )}

            {timeframe === "custom" && (
              <div className="flex items-center gap-1.5 ml-2">
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value)
                    setPage(1)
                  }}
                  className="h-7 w-36 text-xs"
                />
                <span className="text-xs text-muted-foreground">to</span>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value)
                    setPage(1)
                  }}
                  className="h-7 w-36 text-xs"
                />
              </div>
            )}
          </div>

          {/* Search & Dropdown Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="relative lg:col-span-2">
              <Search className="h-4 w-4 absolute left-3 top-2.5 text-muted-foreground" />
              <Input
                placeholder="Search name, store, email, phone, order #, IP..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-9 h-9 rounded-xl text-sm"
              />
            </div>

            <Select
              value={panelFilter}
              onValueChange={(v) => {
                setPanelFilter(v)
                setPage(1)
              }}
            >
              <SelectTrigger className="h-9 rounded-xl text-sm">
                <SelectValue placeholder="Panel / User" />
              </SelectTrigger>
              <SelectContent>
                {PANEL_FILTER_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={categoryFilter}
              onValueChange={(v) => {
                setCategoryFilter(v)
                setPage(1)
              }}
            >
              <SelectTrigger className="h-9 rounded-xl text-sm">
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent>
                {CATEGORY_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex gap-2">
              <Select
                value={statusFilter}
                onValueChange={(v) => {
                  setStatusFilter(v)
                  setPage(1)
                }}
              >
                <SelectTrigger className="h-9 rounded-xl text-sm">
                  <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Status</SelectItem>
                  <SelectItem value="SUCCESS">Success</SelectItem>
                  <SelectItem value="INFO">Info</SelectItem>
                  <SelectItem value="FAILED">Failed</SelectItem>
                  <SelectItem value="BLOCKED">Blocked</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={channelFilter}
                onValueChange={(v) => {
                  setChannelFilter(v)
                  setPage(1)
                }}
              >
                <SelectTrigger className="h-9 rounded-xl text-sm">
                  <SelectValue placeholder="Channel" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Channels</SelectItem>
                  <SelectItem value="WEB">Web</SelectItem>
                  <SelectItem value="MOBILE_APP">Mobile App</SelectItem>
                  <SelectItem value="ADMIN_PANEL">Admin</SelectItem>
                  <SelectItem value="SYSTEM">System</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {actorFilterLabel && (
            <div className="flex items-center gap-2 text-xs">
              <Badge variant="secondary" className="gap-1.5 py-1 px-2.5">
                <Filter className="h-3 w-3" />
                Filtered to: {actorFilterLabel}
                <button onClick={clearActorFilter} className="ml-1 hover:text-destructive">
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4 Simple Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="rounded-2xl">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-medium">
              <span>Total Activities (Window)</span>
              <Activity className="h-4 w-4 text-sky-600" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{kpis?.windowTotal ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Partners: {kpis?.partnerLogsCount ?? 0} • Customers: {kpis?.customerLogsCount ?? 0} • Riders: {kpis?.riderLogsCount ?? 0}
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-medium">
              <span>Active Partners & Users</span>
              <Users className="h-4 w-4 text-indigo-600" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold">
              {(kpis?.activePartnersCount ?? 0) + (kpis?.activeCustomersCount ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Active Partners: {kpis?.activePartnersCount ?? 0} • Active Customers: {kpis?.activeCustomersCount ?? 0}
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-medium">
              <span>Orders, Bookings & Returns</span>
              <ShoppingBag className="h-4 w-4 text-emerald-600" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{kpis?.ordersBookingsCount ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Failed / Blocked events: {kpis?.failedCount ?? 0}
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-medium">
              <span>Ratings & Comments</span>
              <Star className="h-4 w-4 text-amber-500" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{kpis?.reviewsCount ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Average Rating: {kpis?.avgReviewRating ? `${kpis.avgReviewRating} ★` : "N/A"}
          </CardContent>
        </Card>
      </div>

      {/* Main 4 Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="grid grid-cols-2 lg:grid-cols-4 w-full lg:w-auto h-auto p-1 rounded-xl">
          <TabsTrigger value="logs" className="rounded-lg py-2 text-xs sm:text-sm">
            Activity Logs ({totalCount})
          </TabsTrigger>
          <TabsTrigger value="insights" className="rounded-lg py-2 text-xs sm:text-sm">
            Partners & Users Insights
          </TabsTrigger>
          <TabsTrigger value="sales" className="rounded-lg py-2 text-xs sm:text-sm">
            Most & Least Sold Items
          </TabsTrigger>
          <TabsTrigger value="riders" className="rounded-lg py-2 text-xs sm:text-sm">
            Rider Performance & Logs
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: CHRONOLOGICAL ACTIVITY FEED */}
        <TabsContent value="logs">
          <Card className="rounded-2xl">
            <CardContent className="p-0">
              {loading ? (
                <div className="p-10">
                  <PageLoader message="Loading activity logs..." />
                </div>
              ) : logs.length === 0 ? (
                <div className="p-12 text-center text-sm text-muted-foreground">
                  No activity logs match the selected timeframe and filters.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Time</TableHead>
                        <TableHead>Actor & Panel</TableHead>
                        <TableHead>Category & Action</TableHead>
                        <TableHead>Summary</TableHead>
                        <TableHead>Channel / IP</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Details</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {logs.map((row) => (
                        <TableRow key={row.id}>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                            <div>{format(new Date(row.createdAt), "MMM dd, yyyy")}</div>
                            <div>{format(new Date(row.createdAt), "hh:mm:ss a")}</div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Badge variant="outline" className={`text-[10px] ${actorBadgeClass(row.actorGroup)}`}>
                                  {row.actorRole ? ROLE_LABELS[row.actorRole] || row.actorRole : row.actorGroup}
                                </Badge>
                                {row.partnerSector && (
                                  <Badge variant="outline" className="text-[10px]">
                                    {row.partnerSector}
                                  </Badge>
                                )}
                              </div>
                              <div className="text-xs font-medium">
                                {row.partnerDisplayName || row.actorName || row.actorEmail || row.actorPhone || "System"}
                              </div>
                              {row.actorEmail && row.partnerDisplayName && (
                                <div className="text-[11px] text-muted-foreground">{row.actorEmail}</div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="text-[11px] font-semibold text-muted-foreground">{row.category}</div>
                            <div className="text-xs font-mono font-medium">{row.action}</div>
                            {row.entityRef && (
                              <div className="text-[11px] text-sky-600 dark:text-sky-400 truncate max-w-[180px]">
                                {row.entityType}: {row.entityRef}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="max-w-md text-xs">
                            <div className="line-clamp-2">{row.summary}</div>
                            {row.rating != null && (
                              <span className="inline-flex items-center gap-0.5 text-amber-500 font-semibold mt-0.5">
                                {row.rating} <Star className="h-3 w-3 fill-amber-500" />
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            <div>{row.channel}</div>
                            {row.ipAddress && <div className="text-[11px] font-mono">{row.ipAddress}</div>}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-[10px] ${statusBadgeClass(row.status)}`}>
                              {row.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedLog(row)}
                              className="h-7 px-2 text-xs"
                            >
                              <Eye className="h-3.5 w-3.5 mr-1" />
                              View
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}

              {/* Pagination */}
              <div className="flex items-center justify-between px-4 py-3 border-t text-xs text-muted-foreground">
                <span>
                  Page {page} of {totalPages} ({totalCount} total logs)
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-7 px-2"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-7 px-2"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: PARTNERS & USERS INSIGHTS */}
        <TabsContent value="insights" className="space-y-4">
          {analyticsLoading ? (
            <Card className="rounded-2xl p-10">
              <PageLoader message="Calculating partner & user insights..." />
            </Card>
          ) : !analytics ? null : (
            <>
              {/* Activity Trend Bar Chart */}
              <Card className="rounded-2xl">
                <CardHeader>
                  <CardTitle className="text-base">Activity Timeline (Partners vs Customers vs Riders)</CardTitle>
                  <CardDescription>Daily / Hourly / Monthly scale across the selected timeframe</CardDescription>
                </CardHeader>
                <CardContent>
                  {analytics.trendSeries.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No activity data in this timeframe.</p>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {analytics.trendSeries.map((b) => {
                        const partnerPct = b.partner > 0 ? Math.max(1, Math.round((b.partner / maxTrendTotal) * 100)) : 0
                        const customerPct = b.customer > 0 ? Math.max(1, Math.round((b.customer / maxTrendTotal) * 100)) : 0
                        const riderPct = b.rider > 0 ? Math.max(1, Math.round((b.rider / maxTrendTotal) * 100)) : 0
                        const adminPct = b.admin > 0 ? Math.max(1, Math.round((b.admin / maxTrendTotal) * 100)) : 0
                        return (
                          <div key={b.key} className="grid grid-cols-12 items-center gap-2 text-xs">
                            <div className="col-span-3 sm:col-span-2 text-muted-foreground truncate">{b.label}</div>
                            <div className="col-span-6 sm:col-span-7 bg-muted rounded-full h-3 overflow-hidden flex">
                              <div
                                style={{ width: `${partnerPct}%` }}
                                className="bg-indigo-500 h-full"
                                title={`Partners: ${b.partner}`}
                              />
                              <div
                                style={{ width: `${customerPct}%` }}
                                className="bg-teal-500 h-full"
                                title={`Customers: ${b.customer}`}
                              />
                              <div
                                style={{ width: `${riderPct}%` }}
                                className="bg-amber-500 h-full"
                                title={`Riders: ${b.rider}`}
                              />
                              <div
                                style={{ width: `${adminPct}%` }}
                                className="bg-purple-500 h-full"
                                title={`Admin: ${b.admin}`}
                              />
                            </div>
                            <div className="col-span-3 text-right font-medium">
                              {b.total} <span className="text-muted-foreground font-normal">(P:{b.partner} C:{b.customer} R:{b.rider})</span>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Most Active Partners */}
                <Card className="rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Store className="h-4 w-4 text-indigo-600" />
                      Most Active Partners
                    </CardTitle>
                    <CardDescription>Top sellers across all 4 panels</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {analytics.topActivePartners.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No partner activity in window.</p>
                    ) : (
                      analytics.topActivePartners.map((p) => (
                        <div key={p.partnerId} className="flex items-center justify-between text-xs py-1 border-b last:border-0">
                          <div className="min-w-0 pr-2">
                            <div className="font-medium truncate">{p.name}</div>
                            <div className="text-[11px] text-muted-foreground">{p.sector}</div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Badge variant="secondary">{p.count} logs</Badge>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              onClick={() => filterByActor({ partnerId: p.partnerId, label: p.name })}
                            >
                              Logs
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </CardContent>
                </Card>

                {/* Dormant Approved Partners */}
                <Card className="rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-500" />
                      Inactive / Dormant Approved Partners
                    </CardTitle>
                    <CardDescription>Approved sellers with 0 activity in timeframe</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2 max-h-80 overflow-y-auto">
                    {analytics.dormantApprovedPartners.length === 0 ? (
                      <p className="text-xs text-emerald-600">All approved partners were active in this period!</p>
                    ) : (
                      analytics.dormantApprovedPartners.map((d) => (
                        <div key={d.partnerId} className="flex items-center justify-between text-xs py-1 border-b last:border-0">
                          <div className="min-w-0 pr-2">
                            <div className="font-medium truncate">{d.name}</div>
                            <div className="text-[11px] text-muted-foreground truncate">
                              {d.sector} • {d.email || d.phone || "No contact"}
                            </div>
                          </div>
                          <Badge variant="outline" className="text-[10px] shrink-0">0 activity</Badge>
                        </div>
                      ))
                    )}
                  </CardContent>
                </Card>

                {/* Most Active Customers */}
                <Card className="rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <UserCheck className="h-4 w-4 text-teal-600" />
                      Most Active Customers
                    </CardTitle>
                    <CardDescription>Highest orders, bookings, reviews & logins</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {analytics.topActiveCustomers.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No customer activity in window.</p>
                    ) : (
                      analytics.topActiveCustomers.map((c) => (
                        <div key={c.userId} className="flex items-center justify-between text-xs py-1 border-b last:border-0">
                          <div className="min-w-0 pr-2">
                            <div className="font-medium truncate">{c.name}</div>
                            {c.email && <div className="text-[11px] text-muted-foreground truncate">{c.email}</div>}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Badge variant="secondary">{c.count} logs</Badge>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              onClick={() => filterByActor({ userId: c.userId, label: c.name })}
                            >
                              Logs
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </TabsContent>

        {/* TAB 3: MOST & LEAST SOLD ITEMS */}
        <TabsContent value="sales" className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { key: "PRODUCT" as const, label: "Products", icon: Package },
              { key: "SERVICE" as const, label: "Services", icon: Wrench },
              { key: "RESTAURANT" as const, label: "Restaurant Foods", icon: Utensils },
              { key: "HOTEL" as const, label: "Hotels", icon: Building2 },
            ].map((sec) => {
              const Icon = sec.icon
              return (
                <Button
                  key={sec.key}
                  size="sm"
                  variant={salesSector === sec.key ? "default" : "outline"}
                  onClick={() => setSalesSector(sec.key)}
                  className="rounded-xl"
                >
                  <Icon className="h-4 w-4 mr-1.5" />
                  {sec.label}
                </Button>
              )
            })}
            {currentSales && (
              <span className="text-xs text-muted-foreground ml-auto">
                Active Catalog: {currentSales.totalActiveItems} • Sold: {currentSales.itemsWithSales} • Zero Sales: {currentSales.itemsWithZeroSales}
              </span>
            )}
          </div>

          {analyticsLoading ? (
            <Card className="rounded-2xl p-10">
              <PageLoader message="Calculating most & least sold items..." />
            </Card>
          ) : !currentSales ? null : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Most Sold */}
              <Card className="rounded-2xl">
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                    <TrendingUp className="h-4 w-4" />
                    Most Sold Items (Top 20)
                  </CardTitle>
                  <CardDescription>Highest units / bookings in selected timeframe</CardDescription>
                </CardHeader>
                <CardContent className="p-0 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Seller / Store</TableHead>
                        <TableHead className="text-right">Units</TableHead>
                        <TableHead className="text-right">Revenue</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {currentSales.mostSold.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-8">
                            No sales recorded in this timeframe.
                          </TableCell>
                        </TableRow>
                      ) : (
                        currentSales.mostSold.map((item) => (
                          <TableRow key={item.id}>
                            <TableCell className="text-xs">
                              <div className="font-medium">{item.name}</div>
                              <div className="text-[11px] text-muted-foreground">{item.category}</div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{item.partnerName}</TableCell>
                            <TableCell className="text-right text-xs font-bold">{item.unitsSold}</TableCell>
                            <TableCell className="text-right text-xs">{formatCurrency(item.revenue)}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {/* Least Sold */}
              <Card className="rounded-2xl">
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2 text-rose-700 dark:text-rose-400">
                    <TrendingDown className="h-4 w-4" />
                    Least Sold / Zero Sales (Bottom 20)
                  </CardTitle>
                  <CardDescription>Slow-moving or unsold active items for planning</CardDescription>
                </CardHeader>
                <CardContent className="p-0 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Seller / Store</TableHead>
                        <TableHead className="text-right">Units</TableHead>
                        <TableHead className="text-right">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {currentSales.leastSold.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-8">
                            No catalog items found.
                          </TableCell>
                        </TableRow>
                      ) : (
                        currentSales.leastSold.map((item) => (
                          <TableRow key={item.id}>
                            <TableCell className="text-xs">
                              <div className="font-medium">{item.name}</div>
                              <div className="text-[11px] text-muted-foreground">{item.category}</div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{item.partnerName}</TableCell>
                            <TableCell className="text-right text-xs font-bold">{item.unitsSold}</TableCell>
                            <TableCell className="text-right">
                              <Badge variant={item.isActive ? "outline" : "secondary"} className="text-[10px]">
                                {item.isActive ? "Active" : "Inactive"}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        {/* TAB 4: RIDER PERFORMANCE & LOGS */}
        <TabsContent value="riders">
          <Card className="rounded-2xl">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Award className="h-5 w-5 text-amber-500" />
                Rider Performance Scorecard (Who Is Doing Good Jobs)
              </CardTitle>
              <CardDescription>
                Ranked by completed deliveries, acceptance rate, completion reliability, and delivery speed in the selected timeframe.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {analyticsLoading ? (
                <div className="p-10">
                  <PageLoader message="Loading rider performance metrics..." />
                </div>
              ) : !analytics?.riderPerformance?.length ? (
                <div className="p-10 text-center text-sm text-muted-foreground">No riders found.</div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rider</TableHead>
                      <TableHead className="text-center">Status</TableHead>
                      <TableHead className="text-right">Offered</TableHead>
                      <TableHead className="text-right">Accepted</TableHead>
                      <TableHead className="text-right">Delivered</TableHead>
                      <TableHead className="text-right">Cancel / Timeout</TableHead>
                      <TableHead className="text-right">Accept % / Complete %</TableHead>
                      <TableHead className="text-right">Avg Speed</TableHead>
                      <TableHead className="text-right">Fees / COD</TableHead>
                      <TableHead className="text-right">Logs</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {analytics.riderPerformance.map((r) => (
                      <TableRow key={r.riderId}>
                        <TableCell className="text-xs">
                          <div className="font-semibold flex items-center gap-1.5">
                            <Bike className="h-3.5 w-3.5 text-amber-600" />
                            {r.name}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {r.phone || "No phone"} {r.vehicleNumber ? `• ${r.vehicleNumber}` : ""}
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          {r.isSuspended ? (
                            <Badge variant="destructive" className="text-[10px]">Suspended</Badge>
                          ) : !r.isApproved ? (
                            <Badge variant="secondary" className="text-[10px]">Pending</Badge>
                          ) : r.operationalStatus === "ON_DELIVERY" ? (
                            <Badge className="text-[10px] bg-blue-600">On Delivery</Badge>
                          ) : r.isOnline ? (
                            <Badge className="text-[10px] bg-emerald-600">Online</Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-[10px]"
                              title={
                                r.lastLocationUpdate
                                  ? `Last GPS ping: ${new Date(r.lastLocationUpdate).toLocaleString()}`
                                  : "Offline (no recent GPS heartbeat)"
                              }
                            >
                              Offline
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs">{r.offeredCount}</TableCell>
                        <TableCell className="text-right text-xs">{r.acceptedCount}</TableCell>
                        <TableCell className="text-right text-xs font-bold text-emerald-600">
                          {r.deliveredCount}
                        </TableCell>
                        <TableCell className="text-right text-xs text-rose-600">
                          {r.cancelledCount} / {r.timedOutCount}
                        </TableCell>
                        <TableCell className="text-right text-xs">
                          <span className="font-medium">{r.acceptanceRate}%</span>
                          {" / "}
                          <span className={r.completionRate >= 80 ? "text-emerald-600 font-bold" : "text-amber-600 font-bold"}>
                            {r.completionRate}%
                          </span>
                        </TableCell>
                        <TableCell className="text-right text-[11px] text-muted-foreground whitespace-nowrap">
                          <div>Accept: {r.avgAcceptSec != null ? `${r.avgAcceptSec}s` : "-"}</div>
                          <div>Deliver: {r.avgDeliveryMin != null ? `${r.avgDeliveryMin}m` : "-"}</div>
                        </TableCell>
                        <TableCell className="text-right text-xs whitespace-nowrap">
                          <div>Fee: {formatCurrency(r.totalDeliveryFees)}</div>
                          <div className="text-[11px] text-muted-foreground">COD: {formatCurrency(r.totalCodCollected)}</div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs rounded-lg"
                            onClick={() =>
                              filterByActor({
                                userId: r.userId,
                                partnerId: r.riderId,
                                label: `Rider: ${r.name}`,
                              })
                            }
                          >
                            View Logs
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Inspect Log Modal */}
      <Dialog open={Boolean(selectedLog)} onOpenChange={(open) => !open && setSelectedLog(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-sky-600" />
              Activity Log Details
            </DialogTitle>
            <DialogDescription>
              {selectedLog ? format(new Date(selectedLog.createdAt), "PPpp") : ""}
            </DialogDescription>
          </DialogHeader>

          {selectedLog && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3 bg-muted/40 p-3 rounded-xl">
                <div>
                  <div className="text-muted-foreground">Actor</div>
                  <div className="font-semibold">
                    {selectedLog.partnerDisplayName || selectedLog.actorName || "System"}
                  </div>
                  <div className="text-muted-foreground">
                    {selectedLog.actorRole || selectedLog.actorGroup}
                    {selectedLog.partnerSector ? ` (${selectedLog.partnerSector})` : ""}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Contact & Network</div>
                  <div>{selectedLog.actorEmail || selectedLog.actorPhone || "N/A"}</div>
                  <div className="font-mono text-[11px]">
                    {selectedLog.ipAddress || "No IP"} • {selectedLog.channel}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Action</div>
                  <div className="font-mono font-semibold">{selectedLog.action}</div>
                  <div>{selectedLog.category}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Device / Endpoint</div>
                  <div>
                    {[selectedLog.deviceType, selectedLog.osName, selectedLog.browserOrClient]
                      .filter(Boolean)
                      .join(" / ") || "N/A"}
                  </div>
                  <div className="font-mono text-[11px] truncate">{selectedLog.sourceEndpoint || "-"}</div>
                </div>
              </div>

              <div>
                <div className="font-semibold mb-1">Summary</div>
                <div className="p-2.5 rounded-lg border bg-background">{selectedLog.summary}</div>
              </div>

              {selectedLog.details && (
                <div>
                  <div className="font-semibold mb-1">Event Metadata</div>
                  <pre className="p-3 rounded-lg bg-slate-950 text-slate-100 overflow-x-auto text-[11px]">
                    {JSON.stringify(selectedLog.details, null, 2)}
                  </pre>
                </div>
              )}

              {(selectedLog.actorGroup === "PARTNER" || selectedLog.actorGroup === "RIDER"
                ? selectedLog.actorUserId || selectedLog.partnerId
                : selectedLog.actorUserId) && (
                <div className="pt-2 flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => {
                      const isPartnerOrRider =
                        selectedLog.actorGroup === "PARTNER" || selectedLog.actorGroup === "RIDER"
                      filterByActor({
                        userId: selectedLog.actorUserId,
                        partnerId: isPartnerOrRider ? selectedLog.partnerId : null,
                        label: isPartnerOrRider
                          ? selectedLog.partnerDisplayName || selectedLog.actorName || "Partner"
                          : selectedLog.actorName || selectedLog.actorEmail || "Actor",
                      })
                    }}
                  >
                    Filter All Logs by This Actor
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Super Admin Delete Logs Under Timeframe Dialog */}
      <Dialog open={deleteModalOpen} onOpenChange={setDeleteModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <Trash2 className="h-5 w-5" />
              Delete Activity Logs Under Timeframe
            </DialogTitle>
            <DialogDescription>
              Permanently remove activity logs by age or custom date range. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={deleteMode === "age" ? "default" : "outline"}
                onClick={() => setDeleteMode("age")}
                className="flex-1"
              >
                Older Than (Days)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={deleteMode === "range" ? "default" : "outline"}
                onClick={() => setDeleteMode("range")}
                className="flex-1"
              >
                Date Range
              </Button>
            </div>

            {deleteMode === "age" ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Delete logs older than</label>
                <Select value={olderThanDays} onValueChange={setOlderThanDays}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">Older than 7 days</SelectItem>
                    <SelectItem value="30">Older than 30 days</SelectItem>
                    <SelectItem value="90">Older than 90 days</SelectItem>
                    <SelectItem value="180">Older than 180 days (6 months)</SelectItem>
                    <SelectItem value="365">Older than 365 days (1 year)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs font-medium text-muted-foreground">From Date</label>
                  <Input
                    type="date"
                    value={delStartDate}
                    onChange={(e) => setDelStartDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">To Date</label>
                  <Input
                    type="date"
                    value={delEndDate}
                    onChange={(e) => setDelEndDate(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs font-medium text-muted-foreground">Actor Group</label>
                <Select value={delActorGroup} onValueChange={setDelActorGroup}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Groups</SelectItem>
                    <SelectItem value="PARTNER">Partners</SelectItem>
                    <SelectItem value="CUSTOMER">Customers</SelectItem>
                    <SelectItem value="RIDER">Riders</SelectItem>
                    <SelectItem value="ADMIN">Admins</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground">Category</label>
                <Select value={delCategory} onValueChange={setDelCategory}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CATEGORY_OPTIONS.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-muted text-xs flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground shrink-0" />
              {previewLoading ? (
                <span>Calculating matching logs...</span>
              ) : previewCount !== null ? (
                <span>
                  <strong>{previewCount}</strong> activity log(s) match this timeframe and will be permanently deleted.
                </span>
              ) : (
                <span>Select valid timeframe dates to preview count.</span>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleting || previewCount === null || previewCount === 0}
              onClick={handleConfirmDelete}
            >
              {deleting ? "Deleting..." : `Delete ${previewCount ?? 0} Log(s)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
