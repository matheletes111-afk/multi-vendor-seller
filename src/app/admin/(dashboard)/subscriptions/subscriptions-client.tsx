"use client"

import { useState, useEffect, useMemo } from "react"
import { useSearchParams, useRouter, usePathname } from "next/navigation"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { Input } from "@/ui/input"
import { AdminPagination } from "@/components/admin/admin-pagination"
import { PageLoader } from "@/components/ui/page-loader"
import { formatCurrency, formatDate, cn } from "@/lib/utils"
import {
  TrendingUp,
  Users,
  CheckCircle,
  Layers,
  Filter,
  Calendar,
  X,
  ArrowRight,
  Search,
  Eye,
  RefreshCw,
  FileSpreadsheet,
} from "lucide-react"
import { PlanSnapshotModal } from "@/components/subscription/plan-snapshot-modal"
import { exportSubscriptionsToExcel } from "@/lib/admin-module-export"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/ui/dialog"
import { PaymentLogsTimeline } from "@/components/admin/payments/payment-logs-timeline"

const formatPlanDuration = (durationDays?: number) => {
  const days = durationDays || 30
  if (days === 30) return "/month"
  if (days === 60) return "/2 months"
  if (days === 90) return "/3 months"
  if (days === 180) return "/6 months"
  if (days === 365) return "/year"
  return `/${days} days`
}

const formatPlanDurationShort = (durationDays?: number) => {
  const days = durationDays || 30
  if (days === 30) return " /mo"
  if (days === 60) return " /2mo"
  if (days === 90) return " /3mo"
  if (days === 180) return " /6mo"
  if (days === 365) return " /yr"
  return ` /${days}d`
}

export function SubscriptionsClient() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const [selectedSubForSnapshot, setSelectedSubForSnapshot] = useState<any | null>(null)
  const [selectedSubForLogs, setSelectedSubForLogs] = useState<any | null>(null)

  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1)
  const perPage = Math.min(50, Math.max(1, parseInt(searchParams.get("perPage") ?? "10", 10) || 10))

  // Filter states from URL
  const year = searchParams.get("year") || ""
  const month = searchParams.get("month") || ""
  const from = searchParams.get("from") || ""
  const to = searchParams.get("to") || ""
  const searchQ = searchParams.get("search") || ""

  const [searchInput, setSearchInput] = useState(searchQ)
  useEffect(() => {
    setSearchInput(searchQ)
  }, [searchQ])

  const [data, setData] = useState<{
    subscriptions: any[]
    totalCount: number
    totalPages: number
    stats: { totalCount: number; activeCount: number; totalRevenue: number; plansCount: number }
    plans: any[]
    planCountMap: Record<string, number>
    planActiveMap: Record<string, number>
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchUrl = useMemo(() => {
    const params = new URLSearchParams(searchParams.toString())
    return `/api/admin/subscriptions?${params.toString()}`
  }, [searchParams])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(fetchUrl)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fetch subscriptions")
        return res.json()
      })
      .then((json) => {
        if (!cancelled) setData(json)
      })
      .catch((e) => {
        if (!cancelled) setError(e.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [fetchUrl])

  const updateFilters = (updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString())
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === "") {
        params.delete(key)
      } else {
        params.set(key, value)
      }
    })
    // Reset to page 1 when filters change
    params.set("page", "1")
    router.push(`${pathname}?${params.toString()}`)
  }

  const clearFilters = () => {
    setSearchInput("")
    router.push(pathname)
  }

  const [isExporting, setIsExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)

  const handleExportExcel = async () => {
    if (isExporting) return
    setIsExporting(true)
    setExportMessage(null)
    try {
      const q = new URLSearchParams(searchParams.toString())
      q.set("export", "true")
      const res = await fetch(`/api/admin/subscriptions?${q.toString()}`)
      const resJson = await res.json()
      if (!res.ok) throw new Error(resJson.error || "Failed to fetch subscriptions for export")
      const list = resJson.subscriptions || []
      if (list.length === 0) {
        setExportMessage({ type: "error", text: "No subscriptions found matching current filters to export." })
        return
      }
      await exportSubscriptionsToExcel(list)
      setExportMessage({ type: "success", text: `Export successful! Downloaded all ${list.length} filtered subscriptions.` })
      setTimeout(() => setExportMessage(null), 6000)
    } catch (err: any) {
      console.error("Export error:", err)
      setExportMessage({ type: "error", text: err?.message || "Failed to export subscriptions." })
    } finally {
      setIsExporting(false)
    }
  }

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <PageLoader message="Loading subscription data…" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="container mx-auto p-6">
        <div className="py-12 text-center text-destructive">{error}</div>
      </div>
    )
  }

  if (!data) return null

  const { stats, plans, planCountMap, planActiveMap, subscriptions, totalCount, totalPages } = data

  const currentYear = new Date().getFullYear()
  const years = Array.from({ length: 5 }, (_, i) => (currentYear - i).toString())
  const months = [
    { label: "January", value: "1" },
    { label: "February", value: "2" },
    { label: "March", value: "3" },
    { label: "April", value: "4" },
    { label: "May", value: "5" },
    { label: "June", value: "6" },
    { label: "July", value: "7" },
    { label: "August", value: "8" },
    { label: "September", value: "9" },
    { label: "October", value: "10" },
    { label: "November", value: "11" },
    { label: "December", value: "12" },
  ]

  const currentTab = (searchParams.get("sellerType") || "PRODUCT_SERVICE").toUpperCase()

  return (
    <div className="container mx-auto p-6 space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-medium text-foreground">
            Subscription Management
          </h1>
          <p className="text-muted-foreground mt-2 text-sm font-medium">
            Monitor revenue trends and manage seller plans
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="px-3 py-1 text-sm font-medium">
            {totalCount} Total Records
          </Badge>
          <Button
            onClick={handleExportExcel}
            disabled={isExporting || totalCount === 0}
            className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs text-xs sm:text-sm cursor-pointer"
          >
            {isExporting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
            Export Excel
          </Button>
        </div>
      </div>

      {exportMessage && (
        <div
          className={cn(
            "p-3 rounded-xl border flex items-center justify-between text-xs sm:text-sm font-medium animate-in fade-in duration-200",
            exportMessage.type === "success"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
              : "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
          )}
        >
          <span>{exportMessage.text}</span>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            className="text-muted-foreground hover:text-foreground text-xs p-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* Tabs Section */}
      <div className="flex border-b border-muted gap-2">
        {[
          { id: "PRODUCT_SERVICE", label: "Product & Service" },
          { id: "HOTEL", label: "Hotels" },
          { id: "RESTAURANT", label: "Restaurants" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => updateFilters({ sellerType: tab.id })}
            className={cn(
              "px-6 py-3 text-sm font-medium border-b-2 -mb-px transition-all duration-200",
              currentTab === tab.id
                ? "border-primary text-primary font-bold"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Stats Overview */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
        <Card className="relative overflow-hidden border-none shadow-lg bg-gradient-to-br from-blue-500/10 to-transparent dark:from-blue-500/5">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">Total Revenue</CardTitle>
              <div className="p-2 bg-blue-500/10 rounded-full">
                <TrendingUp className="w-4 h-4 text-blue-500" />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-medium">{formatCurrency(stats.totalRevenue)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {from || to || year ? "For selected period" : "Lifetime volume"}
            </p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-none shadow-lg bg-gradient-to-br from-green-500/10 to-transparent dark:from-green-500/5">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">Active Subscriptions</CardTitle>
              <div className="p-2 bg-green-500/10 rounded-full">
                <CheckCircle className="w-4 h-4 text-green-500" />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-medium text-green-600 dark:text-green-400">
              {stats.activeCount}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Currently generating revenue
            </p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-none shadow-lg bg-gradient-to-br from-purple-500/10 to-transparent dark:from-purple-500/5">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">Total Sellers</CardTitle>
              <div className="p-2 bg-purple-500/10 rounded-full">
                <Users className="w-4 h-4 text-purple-500" />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-medium">{stats.totalCount}</div>
            <p className="text-xs text-muted-foreground mt-1">
              All-time subscribers
            </p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-none shadow-lg bg-gradient-to-br from-orange-500/10 to-transparent dark:from-orange-500/5">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium text-muted-foreground">Available Plans</CardTitle>
              <div className="p-2 bg-orange-500/10 rounded-full">
                <Layers className="w-4 h-4 text-orange-500" />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-medium">{stats.plansCount}</div>
            <p className="text-xs text-muted-foreground mt-1">
              Configured service tiers
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters Section */}
      <Card className="border-none shadow-sm bg-muted/30">
        <CardHeader className="pb-4 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-primary" />
            <CardTitle className="text-lg font-medium">Revenue Filters</CardTitle>
          </div>
          {(year || month || from || to || searchQ) && (
            <Button
              variant="outline"
              size="sm"
              onClick={clearFilters}
              className="h-8 text-xs font-medium bg-background hover:bg-destructive hover:text-destructive-foreground transition-all duration-300"
            >
              <X className="w-3.5 h-3.5 mr-1" />
              Clear All Filters
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search by seller name, email, phone, store / business name, plan, status (Active, Canceled)..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") updateFilters({ search: searchInput })
              }}
              className="pl-10 pr-24 h-11 bg-background rounded-xl border-muted shadow-sm focus-visible:ring-primary/20 text-sm"
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {searchInput && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSearchInput("")
                    updateFilters({ search: null })
                  }}
                  className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                onClick={() => updateFilters({ search: searchInput })}
                className="h-8 px-4 text-xs font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-lg shadow-sm"
              >
                Search
              </Button>
            </div>
          </div>

          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-2">
              <label className="text-sm font-medium flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5" /> Yearly
              </label>
              <Select
                value={year}
                onValueChange={(val) => updateFilters({ year: val, from: null, to: null })}
              >
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder="Select Year" />
                </SelectTrigger>
                <SelectContent>
                  {years.map(y => (
                    <SelectItem key={y} value={y}>{y}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5" /> Monthly
              </label>
              <Select
                value={month}
                onValueChange={(val) => updateFilters({ month: val, from: null, to: null })}
                disabled={!year}
              >
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder={year ? "Select Month" : "Pick Year First"} />
                </SelectTrigger>
                <SelectContent>
                  {months.map(m => (
                    <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2 lg:col-span-2">
              <label className="text-sm font-medium flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5" /> Custom Range
              </label>
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={from}
                  onChange={(e) => updateFilters({ from: e.target.value, year: null, month: null })}
                  className="bg-background"
                />
                <ArrowRight className="w-4 h-4 text-muted-foreground shrink-0" />
                <Input
                  type="date"
                  value={to}
                  onChange={(e) => updateFilters({ to: e.target.value, year: null, month: null })}
                  className="bg-background"
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-medium flex items-center gap-2">
            <Layers className="w-6 h-6 text-primary" />
            Subscription Plans
          </h2>
          <Link href="/admin/subscriptions/new">
            <Button className="font-semibold bg-primary hover:bg-primary/95">
              + Create Plan
            </Button>
          </Link>
        </div>
        <div className="grid gap-6 md:grid-cols-3">
          {plans.map((plan: any) => {
            const planTotal = planCountMap[plan.id] ?? 0
            const planActive = planActiveMap[plan.id] ?? 0
            return (
              <Card key={plan.id} className="group hover:shadow-xl transition-all duration-300 border-2 hover:border-primary/20">
                <CardHeader className="pb-4">
                  <div className="flex justify-between items-start">
                    <div>
                      <CardTitle className="text-xl font-medium">{plan.displayName}</CardTitle>
                      <CardDescription className="line-clamp-2 mt-1">{plan.description}</CardDescription>
                    </div>
                    <Link href={`/admin/subscriptions/edit/${plan.id}`}>
                      <Button variant="ghost" size="icon" className="rounded-full group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                        <ArrowRight className="w-4 h-4" />
                      </Button>
                    </Link>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-baseline gap-1">
                    <span className="text-4xl font-medium">{formatCurrency(plan.price)}</span>
                    <span className="text-muted-foreground font-medium text-sm">{formatPlanDuration(plan.duration)}</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div className="bg-muted px-3 py-2 rounded-lg">
                      <p className="text-muted-foreground text-xs uppercase font-medium">Active</p>
                      <p className="text-lg font-medium">{planActive}</p>
                    </div>
                    <div className="bg-muted px-3 py-2 rounded-lg">
                      <p className="text-muted-foreground text-xs uppercase font-medium">Total</p>
                      <p className="text-lg font-medium">{planTotal}</p>
                    </div>
                    <div className="bg-muted px-3 py-2 rounded-lg col-span-2 flex items-center justify-between">
                      <p className="text-muted-foreground text-xs uppercase font-medium">Est. Monthly Revenue</p>
                      <p className="text-sm font-bold text-primary">{formatCurrency(planActive * plan.price)}</p>
                    </div>
                  </div>

                  {plan.type === "HOTEL" ? (
                    <div className="space-y-2 pt-2 border-t text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Total Hotels</span>
                        <span className="font-medium">{plan.maxProducts === null ? "Unlimited" : plan.maxProducts}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Total Rooms</span>
                        <span className="font-medium">{plan.maxRooms === null || plan.maxRooms === undefined ? "Unlimited" : plan.maxRooms}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Orders / Bookings</span>
                        <span className="font-medium">{plan.maxOrders === null ? "Unlimited" : `${plan.maxOrders}/mo`}</span>
                      </div>
                    </div>
                  ) : plan.type === "RESTAURANT" ? (
                    <div className="space-y-2 pt-2 border-t text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Max Menu Items</span>
                        <span className="font-medium">{plan.maxProducts === null ? "Unlimited" : plan.maxProducts}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Orders</span>
                        <span className="font-medium">{plan.maxOrders === null ? "Unlimited" : `${plan.maxOrders}/mo`}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2 pt-2 border-t text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Products / Services</span>
                        <span className="font-medium">{plan.maxProducts === null ? "Unlimited" : plan.maxProducts}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Orders</span>
                        <span className="font-medium">{plan.maxOrders === null ? "Unlimited" : `${plan.maxOrders}/mo`}</span>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      </div>

      <Card className="border-none shadow-xl overflow-hidden transition-all duration-500">
        <CardHeader className="bg-muted/30 py-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <CardTitle className="text-xl">Detailed Subscription History</CardTitle>
              <CardDescription>
                Showing {subscriptions.length} of {totalCount} total subscriptions matching filters
              </CardDescription>
            </div>
            {loading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                Refreshing...
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent bg-muted/20">
                <TableHead className="py-4 pl-6">Seller / Store</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Created At</TableHead>
                <TableHead className="pr-6 text-right">Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subscriptions.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-20">
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      <Filter className="w-12 h-12 opacity-20" />
                      <p className="text-lg font-medium">No results found for current filters</p>
                      <Button variant="link" onClick={clearFilters}>Reset Filters</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                subscriptions.map((subscription: any) => (
                  <TableRow key={subscription.id} className="group hover:bg-muted/30 transition-colors">
                    <TableCell className="py-4 pl-6">
                      <div className="font-bold text-foreground flex items-center gap-2">
                        {subscription.seller?.user?.name || "Seller"}
                        {(subscription.seller?.store?.name || subscription.seller?.businessInfo?.businessName) && (
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-muted text-muted-foreground">
                            {subscription.seller?.store?.name || subscription.seller?.businessInfo?.businessName}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground font-medium mt-0.5">
                        {subscription.seller?.user?.email} {subscription.seller?.user?.phone && `• +${subscription.seller?.user?.phoneCountryCode || ""} ${subscription.seller?.user?.phone}`}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-medium whitespace-nowrap">
                        {subscription.seller?.type === "PRODUCT"
                          ? "Product Seller"
                          : subscription.seller?.type === "SERVICE"
                            ? "Service Seller"
                            : subscription.seller?.type === "HOTEL" || subscription.plan?.type === "HOTEL"
                              ? "Hotel Seller"
                              : subscription.seller?.type === "RESTAURANT" || subscription.plan?.type === "RESTAURANT"
                                ? "Restaurant Seller"
                                : "Product Seller"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <span className="font-medium text-primary">
                          {subscription.plan?.displayName}
                        </span>
                        {(() => {
                          const method = (subscription.paymentMethod || "").toUpperCase();
                          const provider = (subscription.provider || "").toLowerCase();
                          const isOrange = method === "ORANGE_MONEY" || provider === "orange_money" || Boolean(subscription.omTxnId) || Boolean(subscription.omOrderId);
                          const isAfri = method === "AFRIMONEY" || provider === "afrimoney" || Boolean(subscription.afriTxnId) || Boolean(subscription.afriFtxnId) || Boolean(subscription.afriMsisdn);
                          const isFlot = method === "FLOAT" || provider === "flot" || provider === "float" || Boolean(subscription.flotOrderId);
                          const isApple = provider === "apple_iap" || Boolean(subscription.latestTransactionId) || Boolean(subscription.originalTransactionId);
                          const isStripe = provider === "stripe";
                          const isCoupon = Boolean(subscription.couponCode) && (subscription.finalPaidAmount === 0 || subscription.paidPrice === 0);

                          if (isOrange) {
                            return (
                              <div className="flex flex-col gap-0.5">
                                <span className="text-[10px] font-bold text-orange-800 dark:text-orange-300 bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-700 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                  <span>🟠</span> Orange Money
                                </span>
                                {(subscription.omTxnId || subscription.omOrderId) && (
                                  <span className="text-[9px] font-mono text-slate-400 truncate max-w-[130px]" title={subscription.omTxnId || subscription.omOrderId || ""}>
                                    {subscription.omTxnId || subscription.omOrderId}
                                  </span>
                                )}
                              </div>
                            );
                          }

                          if (isAfri) {
                            return (
                              <div className="flex flex-col gap-0.5">
                                <span className="text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                  <span>📱</span> AfriMoney
                                </span>
                                {subscription.afriMsisdn && (
                                  <span className="text-[10px] font-mono text-slate-500">
                                    {subscription.afriMsisdn}
                                  </span>
                                )}
                                {(subscription.afriTxnId || subscription.afriFtxnId) && (
                                  <span className="text-[9px] font-mono text-slate-400 truncate max-w-[130px]" title={subscription.afriTxnId || subscription.afriFtxnId || ""}>
                                    Txn: {subscription.afriTxnId || subscription.afriFtxnId}
                                  </span>
                                )}
                              </div>
                            );
                          }

                          if (isFlot) {
                            return (
                              <div className="flex flex-col gap-0.5">
                                <span className="text-[10px] font-bold text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-300 dark:border-blue-700 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                  <span>💳</span> Float
                                </span>
                                {subscription.flotOrderId && (
                                  <span className="text-[9px] font-mono text-slate-400 truncate max-w-[130px]" title={subscription.flotOrderId}>
                                    {subscription.flotOrderId}
                                  </span>
                                )}
                              </div>
                            );
                          }

                          if (isApple) {
                            return (
                              <span className="text-[10px] font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                 Apple IAP
                              </span>
                            );
                          }

                          if (isStripe) {
                            return (
                              <span className="text-[10px] font-semibold text-purple-800 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                💳 Stripe
                              </span>
                            );
                          }

                          if (isCoupon) {
                            return (
                              <span className="text-[10px] font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                                🎟️ 100% Coupon
                              </span>
                            );
                          }

                          return (
                            <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-1.5 py-0.5 rounded w-fit inline-flex items-center gap-1">
                              Standard
                            </span>
                          );
                        })()}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        className={`rounded-full px-3 ${
                          subscription.status === "IN_GRACE_PERIOD"
                            ? "bg-amber-500 hover:bg-amber-600 text-white border-transparent"
                            : subscription.status === "EXPIRED"
                              ? "bg-rose-500 hover:bg-rose-600 text-white border-transparent"
                              : subscription.status === "REVOKED"
                                ? "bg-red-800 hover:bg-red-900 text-white border-transparent"
                                : ""
                        }`}
                        variant={
                          subscription.status === "ACTIVE"
                            ? "default"
                            : subscription.status === "CANCELED"
                              ? "secondary"
                              : subscription.status === "PAST_DUE"
                                ? "destructive"
                                : "outline"
                        }
                      >
                        {subscription.status.replace(/_/g, " ")}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">
                        {(() => {
                          const originalPrice = subscription.catalogPrice !== null && subscription.catalogPrice !== undefined
                            ? subscription.catalogPrice
                            : (subscription.plan?.price ?? 0)
                          const finalPrice = subscription.finalPaidAmount !== null && subscription.finalPaidAmount !== undefined
                            ? subscription.finalPaidAmount
                            : (subscription.paidPrice ?? originalPrice)

                          return subscription.couponCode ? (
                            <div>
                              <span className="line-through text-muted-foreground text-xs mr-1">{formatCurrency(originalPrice)}</span>
                              <span className="text-emerald-600 font-bold">{formatCurrency(finalPrice)}</span>
                              <div className="text-[10px] text-purple-600 font-semibold bg-purple-50 dark:bg-purple-950/40 px-1.5 py-0.5 rounded inline-block mt-0.5">
                                Coupon: {subscription.couponCode} (-{formatCurrency(subscription.couponDiscount || 0)})
                              </div>
                            </div>
                          ) : (
                            <>
                              {formatCurrency(finalPrice)}
                              {finalPrice > 0 && (
                                <span className="text-muted-foreground text-xs font-normal">
                                  {formatPlanDurationShort(subscription.plan?.duration)}
                                </span>
                              )}
                            </>
                          )
                        })()}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground font-medium">
                      {subscription.currentPeriodStart && subscription.currentPeriodEnd
                        ? `${formatDate(subscription.currentPeriodStart)} – ${formatDate(subscription.currentPeriodEnd)}`
                        : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground font-medium">
                      {formatDate(subscription.createdAt)}
                    </TableCell>
                    <TableCell className="pr-6 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl font-semibold border border-slate-200 dark:border-slate-800"
                          onClick={() => setSelectedSubForLogs(subscription)}
                        >
                          Logs
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2.5 text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-xl font-bold flex items-center gap-1.5 border border-indigo-100 dark:border-indigo-900/50 shadow-sm"
                          onClick={() => setSelectedSubForSnapshot(subscription)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Plan Details</span>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
        <PlanSnapshotModal
          isOpen={!!selectedSubForSnapshot}
          onClose={() => setSelectedSubForSnapshot(null)}
          subscription={selectedSubForSnapshot}
        />
        <Dialog
          open={!!selectedSubForLogs}
          onOpenChange={(open) => {
            if (!open) setSelectedSubForLogs(null)
          }}
        >
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                Subscription Payment Logs ·{" "}
                {selectedSubForLogs?.plan?.displayName ||
                  selectedSubForLogs?.plan?.name ||
                  selectedSubForLogs?.id}
              </DialogTitle>
              <DialogDescription>
                All initiation, USSD/Float hold, verification poll, and callback events linked to
                this subscription purchase.
              </DialogDescription>
            </DialogHeader>
            {selectedSubForLogs && (
              <PaymentLogsTimeline
                paymentSection="SUBSCRIPTION"
                entityId={selectedSubForLogs.purchaseId || selectedSubForLogs.id}
                gatewayTxnId={selectedSubForLogs.afriTxnId || null}
                gatewayFtxnId={selectedSubForLogs.afriFtxnId || null}
                flotOrderId={selectedSubForLogs.flotOrderId || null}
                searchFallback={
                  selectedSubForLogs.afriFtxnId ||
                  selectedSubForLogs.afriTxnId ||
                  selectedSubForLogs.flotOrderId ||
                  selectedSubForLogs.omTxnId ||
                  selectedSubForLogs.omOrderId ||
                  selectedSubForLogs.id
                }
                title="Subscription Lifecycle Timeline"
                compact
              />
            )}
          </DialogContent>
        </Dialog>
        {totalCount > 0 && (
          <div className="border-t p-6 bg-muted/10">
            <AdminPagination
              basePath="/admin/subscriptions"
              currentPage={page}
              totalPages={totalPages}
              totalCount={totalCount}
              pageSize={perPage}
              params={searchParams}
            />
          </div>
        )}
      </Card>
    </div>
  )
}
