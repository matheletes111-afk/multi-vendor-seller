"use client"

import React, { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bike,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  MapPin,
  RefreshCw,
  Search,
  Timer,
  TrendingUp,
  XCircle,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Badge } from "@/ui/badge"
import { cn, formatCurrency } from "@/lib/utils"
import { LOCATION_ZONES } from "@/lib/location-zones"

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—"
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

export function RiderMonitoringClient() {
  const [period, setPeriod] = useState<string>("today")
  const [startDate, setStartDate] = useState<string>("")
  const [endDate, setEndDate] = useState<string>("")
  const [search, setSearch] = useState<string>("")
  const [zone, setZone] = useState<string>("ALL")
  const [sortBy, setSortBy] = useState<string>("trips")
  const [onlyFlagged, setOnlyFlagged] = useState<boolean>(false)

  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<any>(null)

  const fetchMonitoring = useCallback(async () => {
    if (period === "custom" && !startDate && !endDate) {
      return
    }
    if (period === "custom" && startDate && endDate && startDate > endDate) {
      setError("Start date cannot be after end date.")
      return
    }

    try {
      setLoading(true)
      setError(null)
      const params = new URLSearchParams()
      params.set("period", period)
      if (period === "custom") {
        if (startDate) params.set("startDate", startDate)
        if (endDate) params.set("endDate", endDate)
      }
      if (search.trim()) params.set("search", search.trim())
      if (zone && zone !== "ALL") params.set("zone", zone)
      params.set("sortBy", sortBy)
      if (onlyFlagged) params.set("flagged", "true")

      const res = await fetch(`/api/admin/riders/monitoring?${params.toString()}`)
      const json = await res.json()
      if (!res.ok) {
        throw new Error(json.error || "Failed to load rider monitoring data")
      }
      setData(json)
    } catch (err: any) {
      setError(err?.message || "Failed to load rider monitoring data")
    } finally {
      setLoading(false)
    }
  }, [period, startDate, endDate, search, zone, sortBy, onlyFlagged])

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchMonitoring()
    }, 250)
    return () => clearTimeout(timer)
  }, [fetchMonitoring])

  const overview = data?.overview || {
    totalRiders: 0,
    activeRidersWithTrips: 0,
    totalDeliveredTrips: 0,
    totalInProgressTrips: 0,
    totalOffersSent: 0,
    totalAccepted: 0,
    totalRejected: 0,
    totalTimedOut: 0,
    totalNonAcceptance: 0,
    flaggedRidersCount: 0,
    fleetAcceptanceRatePct: 100,
    fleetAvgResponseTimeSeconds: null,
    totalDeliveryFeesGenerated: 0,
    totalOrderValueGenerated: 0,
    totalGenerated: 0,
  }

  const riders: any[] = data?.riders || []

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Link href="/admin/riders">
              <Button variant="ghost" size="sm" className="h-8 px-2.5 rounded-xl text-xs gap-1">
                <ArrowLeft className="w-3.5 h-3.5" /> Riders
              </Button>
            </Link>
            <Badge className="bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300 border-none text-[10px] font-bold uppercase tracking-wider">
              Super Admin Monitoring
            </Badge>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <Activity className="w-6 h-6 text-violet-600" />
            Rider Fleet Performance &amp; Monitoring
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Track trip counts, date-wise generated revenue, order response times, deliberate non-acceptance, and trip locations for salaried riders.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Link href="/admin/riders/live-track">
            <Button variant="outline" size="sm" className="rounded-xl h-9 text-xs gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-emerald-600" />
              Live GPS Map
            </Button>
          </Link>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchMonitoring()}
            disabled={loading}
            className="rounded-xl h-9 text-xs gap-1.5"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Date Range & Filter Bar */}
      <div className="p-4 rounded-2xl bg-card border shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap bg-muted/40 p-1.5 rounded-xl border">
            <Calendar className="w-3.5 h-3.5 text-muted-foreground ml-1.5" />
            {[
              { id: "today", label: "Daily (Today)" },
              { id: "yesterday", label: "Yesterday" },
              { id: "week", label: "Weekly (7D)" },
              { id: "this_week", label: "This Week" },
              { id: "month", label: "Monthly" },
              { id: "last_30_days", label: "30 Days" },
              { id: "all", label: "All Time" },
              { id: "custom", label: "Custom" },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setPeriod(p.id)
                  setError(null)
                }}
                className={cn(
                  "px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer",
                  period === p.id
                    ? "bg-violet-600 text-white shadow-xs"
                    : "text-muted-foreground hover:text-foreground hover:bg-background"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative min-w-[200px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search rider name, phone, plate..."
                className="h-9 pl-8 text-xs rounded-xl bg-background"
              />
            </div>

            <select
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              className="h-9 px-3 rounded-xl border bg-background text-xs font-medium text-foreground"
            >
              <option value="ALL">All Zones</option>
              {LOCATION_ZONES.map((z) => (
                <option key={z.zone} value={z.zone}>
                  {z.zone}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="h-9 px-3 rounded-xl border bg-background text-xs font-medium text-foreground"
            >
              <option value="trips">Sort: Most Trips</option>
              <option value="generated">Sort: Highest Generated</option>
              <option value="fees">Sort: Highest Delivery Fees</option>
              <option value="responseTime">Sort: Fastest Response</option>
              <option value="nonAcceptance">Sort: Most Non-Acceptance</option>
            </select>

            <Button
              type="button"
              variant={onlyFlagged ? "destructive" : "outline"}
              size="sm"
              onClick={() => setOnlyFlagged((v) => !v)}
              className="h-9 rounded-xl text-xs gap-1.5"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              Flagged ({overview.flaggedRidersCount})
            </Button>
          </div>
        </div>

        {period === "custom" && (
          <div className="pt-3 border-t flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1 max-w-md">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-muted-foreground">From Date</label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="h-9 text-xs rounded-xl bg-background"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-muted-foreground">To Date</label>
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
              size="sm"
              onClick={() => fetchMonitoring()}
              disabled={loading || (!startDate && !endDate)}
              className="h-9 rounded-xl text-xs bg-violet-600 hover:bg-violet-700 text-white"
            >
              Apply Custom Range
            </Button>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
      </div>

      {/* KPI Summary Ribbon */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="p-4 rounded-2xl border bg-card shadow-xs space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Delivered Trips</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-foreground tabular-nums">
            {overview.totalDeliveredTrips}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {overview.totalInProgressTrips} in progress · {overview.activeRidersWithTrips} active riders
          </p>
        </div>

        <div className="p-4 rounded-2xl border bg-card shadow-xs space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Generated Value</span>
            <TrendingUp className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-2xl font-black text-foreground tabular-nums">
            {formatCurrency(overview.totalGenerated || 0)}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Fees: {formatCurrency(overview.totalDeliveryFeesGenerated || 0)} · Orders: {formatCurrency(overview.totalOrderValueGenerated || 0)}
          </p>
        </div>

        <div className="p-4 rounded-2xl border bg-card shadow-xs space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Avg Response Time</span>
            <Timer className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="text-2xl font-black text-foreground tabular-nums">
            {formatDuration(overview.fleetAvgResponseTimeSeconds)}
          </div>
          <p className="text-[11px] text-muted-foreground">
            From order offer to rider action
          </p>
        </div>

        <div className="p-4 rounded-2xl border bg-card shadow-xs space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Acceptance Rate</span>
            <Bike className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-foreground tabular-nums">
            {overview.fleetAcceptanceRatePct}%
          </div>
          <p className="text-[11px] text-muted-foreground">
            {overview.totalAccepted} accepted of {overview.totalOffersSent} offers
          </p>
        </div>

        <div className="p-4 rounded-2xl border bg-rose-50/40 dark:bg-rose-950/20 border-rose-200/80 dark:border-rose-900/60 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-rose-700 dark:text-rose-300">
            <span>Non-Acceptance / Ignored</span>
            <AlertTriangle className="w-4 h-4 text-rose-600" />
          </div>
          <div className="text-2xl font-black text-rose-700 dark:text-rose-300 tabular-nums">
            {overview.totalNonAcceptance}
          </div>
          <p className="text-[11px] text-rose-600 dark:text-rose-400">
            {overview.totalTimedOut} timed out (60s) · {overview.totalRejected} rejected
          </p>
        </div>
      </div>

      {/* Per-Rider Monitoring Table */}
      <div className="rounded-3xl border bg-card shadow-xs overflow-hidden">
        <div className="p-4 border-b bg-muted/30 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold text-foreground">
            Rider Breakdown ({data?.range?.label || "Selected Period"})
          </div>
          <div className="text-xs text-muted-foreground">
            Showing {riders.length} {riders.length === 1 ? "rider" : "riders"}
          </div>
        </div>

        {loading && riders.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
            <RefreshCw className="w-6 h-6 animate-spin text-violet-600" />
            Loading rider performance metrics...
          </div>
        ) : riders.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted-foreground">
            No riders matched the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 border-b text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="py-3.5 px-4">Rider</th>
                  <th className="py-3.5 px-4">Trips</th>
                  <th className="py-3.5 px-4">Generated Value</th>
                  <th className="py-3.5 px-4">Response Time</th>
                  <th className="py-3.5 px-4">Non-Acceptance</th>
                  <th className="py-3.5 px-4">Current GPS</th>
                  <th className="py-3.5 px-4 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {riders.map((r) => (
                  <tr key={r.riderId} className="hover:bg-muted/20 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 font-bold flex items-center justify-center shrink-0 overflow-hidden border">
                          {r.profileImage ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img src={r.profileImage} alt={r.name} className="w-full h-full object-cover" />
                          ) : (
                            (r.name?.[0] || "R").toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-foreground truncate flex items-center gap-1.5">
                            <span>{r.name}</span>
                            {r.trips.deliberateNonAcceptanceFlag && (
                              <Badge variant="destructive" className="text-[9px] px-1.5 py-0">
                                Alert
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {r.phone ? `${r.phoneCountryCode} ${r.phone}` : r.email}
                            {r.vehicleNumber ? ` • ${r.vehicleNumber}` : ""}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-black text-sm text-foreground tabular-nums">
                        {r.trips.deliveredCount} <span className="text-[11px] font-medium text-muted-foreground">delivered</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {r.trips.inProgressCount} active · {r.trips.totalOffersReceived} offers
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-black text-sm text-foreground tabular-nums">
                        {formatCurrency(r.generated.totalGenerated)}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        Fees: {formatCurrency(r.generated.deliveryFees)} · Orders: {formatCurrency(r.generated.orderValue)}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-bold text-foreground tabular-nums">
                        Avg: {formatDuration(r.responseMetrics.avgResponseTimeSeconds)}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        Fast: {formatDuration(r.responseMetrics.fastestAcceptSeconds)} · Slow: {formatDuration(r.responseMetrics.slowestAcceptSeconds)}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[10px] font-bold",
                            r.trips.deliberateNonAcceptanceFlag
                              ? "bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/40 dark:text-rose-300"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300"
                          )}
                        >
                          {r.trips.acceptanceRatePct}% accepted
                        </Badge>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2">
                        <span className={r.trips.timedOutCount > 0 ? "text-rose-600 font-semibold" : ""}>
                          {r.trips.timedOutCount} ignored
                        </span>
                        <span>·</span>
                        <span className={r.trips.rejectedCount > 0 ? "text-amber-600 font-semibold" : ""}>
                          {r.trips.rejectedCount} rejected
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {r.currentLatitude != null && r.currentLongitude != null ? (
                        <div className="text-[11px]">
                          <span className="font-mono text-foreground">
                            {r.currentLatitude.toFixed(4)}, {r.currentLongitude.toFixed(4)}
                          </span>
                          <div className="text-muted-foreground">
                            {r.isOnline ? "Online" : "Offline"}
                            {r.lastLocationUpdate ? ` · ${new Date(r.lastLocationUpdate).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">No GPS</span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <Link href={`/admin/riders/${r.riderId}/monitoring`}>
                        <Button size="sm" variant="outline" className="h-8 rounded-xl text-xs gap-1.5">
                          <Eye className="w-3.5 h-3.5 text-violet-600" />
                          Trips &amp; Locations
                        </Button>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
