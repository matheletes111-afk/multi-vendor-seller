"use client"

import React, { useState, useEffect } from "react"
import Link from "next/link"
import {
  Package,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  Store,
  MapPin,
  ShieldCheck,
  ChevronRight,
  Calendar,
  Truck,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import { cn, formatCurrency } from "@/lib/utils"
import { RiderDeliveryStatsSection } from "@/components/rider/RiderDeliveryStatsSection"

interface RiderRevenueClientProps {
  initialPeriod?: string
  initialStartDate?: string
  initialEndDate?: string
}

export function RiderRevenueClient({
  initialPeriod = "all",
  initialStartDate = "",
  initialEndDate = "",
}: RiderRevenueClientProps = {}) {
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<"all" | "delivered" | "inprogress">("all")
  const [periodFilter, setPeriodFilter] = useState<string>(initialPeriod || "all")
  const [startDate, setStartDate] = useState<string>(initialStartDate || "")
  const [endDate, setEndDate] = useState<string>(initialEndDate || "")
  const [dateError, setDateError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState("")

  const fetchTrips = async () => {
    if (periodFilter === "custom") {
      if (!startDate && !endDate) {
        setDateError(null)
        setLoading(false)
        return
      }
      if (startDate && endDate && startDate > endDate) {
        setDateError("Start date cannot be after end date.")
        return
      }
    }

    try {
      setDateError(null)
      setLoading(true)
      const params = new URLSearchParams()
      params.set("status", statusFilter)
      params.set("period", periodFilter)
      if (periodFilter === "custom") {
        if (startDate) params.set("startDate", startDate)
        if (endDate) params.set("endDate", endDate)
      }
      if (searchQuery.trim()) {
        params.set("search", searchQuery.trim())
      }

      const res = await fetch(`/api/riderapp/revenue?${params.toString()}`)
      const json = await res.json()
      if (res.ok) {
        setData(json)
      } else {
        setDateError(json.error || "Failed to load trip records.")
      }
    } catch (err) {
      console.error("Failed to fetch rider trips:", err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const handler = setTimeout(() => {
      fetchTrips()
    }, 250)
    return () => clearTimeout(handler)
  }, [statusFilter, periodFilter, startDate, endDate, searchQuery])

  const summary = data?.summary || {
    deliveredCount: 0,
    inProgressCount: 0,
    totalDeliveriesCount: 0,
  }

  const deliveries: any[] = data?.deliveries || []

  return (
    <div className="w-full p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Header Banner */}
      <div
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6 sm:p-8 bg-blue-700 bg-gradient-to-r from-blue-700 via-indigo-700 to-violet-800 text-white rounded-3xl shadow-md relative overflow-hidden"
        style={{
          background: "linear-gradient(135deg, #1d4ed8 0%, #4338ca 50%, #6d28d9 100%)",
        }}
      >
        <div className="relative z-10 space-y-2 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-white/20 backdrop-blur-md text-xs font-bold text-white border border-white/30 shadow-xs mb-1">
            <Truck className="w-3.5 h-3.5" />
            <span>Rider Trip History</span>
          </div>
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight text-white drop-shadow-xs">
            My Trips &amp; Delivery Log
          </h1>
          <p className="text-xs sm:text-sm text-blue-100 font-medium leading-relaxed max-w-xl">
            View your total completed trips, ongoing deliveries, pickup and drop-off locations, and order details.
          </p>
        </div>

        <div className="relative z-10 flex items-center gap-2.5 self-start sm:self-center flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchTrips()}
            disabled={loading}
            className="rounded-xl text-xs font-semibold gap-1.5 bg-white/15 hover:bg-white/25 text-white border-white/30 shadow-xs backdrop-blur-sm"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
          <Link href="/riderapp/orders">
            <Button
              size="sm"
              className="rounded-xl text-xs gap-1.5 bg-white text-blue-900 hover:bg-blue-50 font-bold shadow-md hover:shadow-lg transition-all"
            >
              <Truck className="w-3.5 h-3.5 text-blue-700" />
              Delivery Queue
            </Button>
          </Link>
        </div>

        <div className="absolute -right-8 -bottom-8 w-64 h-64 bg-white/10 rounded-full blur-2xl pointer-events-none" />
      </div>

      {/* Total Trip KPI Cards (No earnings / wallet / COD sections) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-gradient-to-br from-emerald-500/15 via-emerald-500/5 to-teal-500/10 border border-emerald-500/25 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Delivered Trips</span>
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-foreground tabular-nums">
            {summary.deliveredCount || 0}
          </div>
          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
            Successfully completed trips
          </p>
        </div>

        <div className="p-5 rounded-2xl bg-gradient-to-br from-indigo-500/15 via-indigo-500/5 to-violet-500/10 border border-indigo-500/25 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-indigo-600 dark:text-indigo-400">
            <span className="text-xs font-bold uppercase tracking-wider">Active / In-Progress Trips</span>
            <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-400">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-foreground tabular-nums">
            {summary.inProgressCount || 0}
          </div>
          <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold">
            Ongoing pickups &amp; deliveries
          </p>
        </div>

        <div className="p-5 rounded-2xl bg-gradient-to-br from-blue-500/15 via-blue-500/5 to-cyan-500/10 border border-blue-500/25 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-blue-600 dark:text-blue-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Assigned Trips</span>
            <div className="p-2 rounded-xl bg-blue-500/20 text-blue-600 dark:text-blue-400">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-foreground tabular-nums">
            {summary.totalDeliveriesCount || 0}
          </div>
          <p className="text-[11px] text-blue-600 dark:text-blue-400 font-semibold">
            All trips in selected filter
          </p>
        </div>
      </div>

      {/* Daily, Weekly, Monthly & Custom Date Range Trip Counts */}
      <RiderDeliveryStatsSection
        title="Trip Summary (Daily, Weekly, Monthly & Custom)"
        subtitle="Click any timeframe or apply a custom date range to filter your trips below."
        hideAmounts={true}
        controlledPeriod={periodFilter}
        initialStats={
          data?.deliveryStats
            ? {
                ...data.deliveryStats,
                dailyBreakdown: data.dailyBreakdown || [],
              }
            : null
        }
        onPeriodSelected={(selection) => {
          setPeriodFilter(selection.period)
          setStartDate(selection.startDate || "")
          setEndDate(selection.endDate || "")
        }}
      />

      {/* Filter & Search Bar */}
      <div className="p-4 rounded-2xl bg-card border shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-muted/60 rounded-xl w-fit">
            {[
              { id: "all", label: "All Trips" },
              { id: "delivered", label: "Delivered" },
              { id: "inprogress", label: "In Progress" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id as any)}
                className={cn(
                  "px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all",
                  statusFilter === tab.id
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-xl border text-xs flex-wrap">
              <Calendar className="w-3.5 h-3.5 text-muted-foreground ml-1.5" />
              {[
                { id: "all", label: "All Time" },
                { id: "today", label: "Today" },
                { id: "week", label: "Weekly (7D)" },
                { id: "month", label: "Monthly" },
                { id: "custom", label: "Custom" },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPeriodFilter(p.id)
                    setDateError(null)
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-semibold transition-all text-[11px]",
                    periodFilter === p.id
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[220px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search order #, store, customer..."
                className="h-9 pl-8 text-xs rounded-xl bg-background"
              />
            </div>
          </div>
        </div>

        {periodFilter === "custom" && (
          <div className="pt-3 border-t border-border/70 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-muted-foreground block">
                  From Date
                </label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="h-9 text-xs rounded-xl bg-background"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-muted-foreground block">
                  To Date
                </label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="h-9 text-xs rounded-xl bg-background"
                />
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPeriodFilter("all")
                setStartDate("")
                setEndDate("")
                setDateError(null)
              }}
              className="h-9 rounded-xl text-xs"
            >
              Reset Date Range
            </Button>
          </div>
        )}

        {dateError && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300">
            {dateError}
          </div>
        )}
      </div>

      {/* Trip Details List */}
      <div className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-bold text-foreground flex items-center gap-2">
            <Truck className="w-4 h-4 text-blue-600" />
            Trip Details ({deliveries.length})
          </h2>
          <span className="text-xs text-muted-foreground font-medium">
            Showing {deliveries.length} {deliveries.length === 1 ? "trip" : "trips"}
          </span>
        </div>

        {loading && deliveries.length === 0 ? (
          <div className="p-16 text-center text-muted-foreground text-xs flex flex-col items-center gap-2">
            <RefreshCw className="w-6 h-6 animate-spin text-blue-600" />
            Loading trip records...
          </div>
        ) : deliveries.length === 0 ? (
          <div className="p-12 text-center border-2 border-dashed rounded-3xl bg-card border-border/80 space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 flex items-center justify-center mx-auto">
              <Truck className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-foreground">
                No Trip Records Found
              </h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Accept and complete delivery orders to see your trip history here.
              </p>
            </div>
            <Link href="/riderapp/orders">
              <Button size="sm" className="rounded-xl text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold">
                View Available Orders
              </Button>
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {deliveries.map((delivery) => {
              const isDelivered = delivery.isDelivered
              const formattedDate = delivery.deliveredAt
                ? new Date(delivery.deliveredAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : new Date(delivery.offeredAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })

              const orderAmount = Number(delivery.orderTotalAmount ?? delivery.totalAmount ?? 0)

              return (
                <div
                  key={delivery.id}
                  className={cn(
                    "p-5 rounded-3xl border bg-card transition-all space-y-4 shadow-xs",
                    isDelivered
                      ? "border-emerald-200 dark:border-emerald-950/60 bg-gradient-to-r from-card via-card to-emerald-500/5"
                      : "border-blue-200 dark:border-blue-950/60 bg-gradient-to-r from-card via-card to-blue-500/5"
                  )}
                >
                  {/* Top Row */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-border/60">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="font-mono text-sm font-bold text-foreground">
                        #{delivery.orderNumber}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        • {formattedDate}
                      </span>

                      {delivery.distanceKm && (
                        <Badge variant="outline" className="text-[10px] rounded-lg">
                          {delivery.distanceKm} km trip
                        </Badge>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <Badge
                        className={cn(
                          "text-[10px] font-bold px-2.5 py-0.5 rounded-full capitalize",
                          isDelivered
                            ? "bg-emerald-600 text-white"
                            : "bg-blue-600 text-white"
                        )}
                      >
                        {isDelivered ? (
                          <span className="flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Delivered
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" /> In Progress
                          </span>
                        )}
                      </Badge>

                      <Link href={`/riderapp/orders/${delivery.assignmentId}`}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-[11px] rounded-lg text-muted-foreground hover:text-foreground"
                        >
                          View Order <ChevronRight className="w-3 h-3 ml-0.5" />
                        </Button>
                      </Link>
                    </div>
                  </div>

                  {/* Middle Section: Route & Order Items */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div className="space-y-2">
                      <div className="flex items-start gap-2.5">
                        <div className="w-6 h-6 rounded-lg bg-blue-100 dark:bg-blue-950 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                          <Store className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-foreground truncate">
                            {delivery.store?.name}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {delivery.store?.address || "Store pickup address"}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <div className="w-6 h-6 rounded-lg bg-emerald-100 dark:bg-emerald-950 text-emerald-600 flex items-center justify-center shrink-0 mt-0.5">
                          <MapPin className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-foreground truncate">
                            {delivery.customer?.name}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {delivery.customer?.dropAddress || "Customer delivery address"}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="p-3 rounded-2xl bg-muted/20 border border-border/60 space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
                        <span>Items in package ({delivery.totalItemsCount})</span>
                        <span>Qty</span>
                      </div>
                      <div className="space-y-1.5 max-h-24 overflow-y-auto pr-1">
                        {delivery.items.map((item: any) => (
                          <div key={item.id} className="flex items-center justify-between text-xs gap-2">
                            <span className="truncate text-foreground font-medium">{item.name}</span>
                            <span className="font-bold text-muted-foreground shrink-0">{item.quantity}x</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Bottom Row: Proof & Order Amount */}
                  <div className="pt-3 border-t border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-muted/10 -mx-5 -mb-5 px-5 py-3 rounded-b-3xl">
                    <div className="flex items-center gap-4 text-xs">
                      {delivery.deliveryProofImage ? (
                        <span className="text-[11px] font-semibold text-emerald-600 flex items-center gap-1">
                          <ShieldCheck className="w-3.5 h-3.5" /> OTP &amp; Photo Verified
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          Trip Status: {delivery.status?.replace(/_/g, " ")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center sm:justify-end gap-2 text-right">
                      <span className="text-xs text-muted-foreground font-medium">
                        Order Amount:
                      </span>
                      <div className="px-3 py-1 rounded-xl bg-background border border-border text-foreground font-black text-sm">
                        {formatCurrency(orderAmount)}
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
