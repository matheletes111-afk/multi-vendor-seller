"use client"

import React, { useState, useEffect, useCallback, useRef } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  MapPin,
  Navigation,
  RefreshCw,
  Store,
  Timer,
  TrendingUp,
  Truck,
  XCircle,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { cn, formatCurrency } from "@/lib/utils"
import { loadGoogleMapsScript } from "@/lib/google-maps-loader"

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—"
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

function TripLocationMapModal({
  trip,
  open,
  onOpenChange,
}: {
  trip: any | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const [mapError, setMapError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !trip) return
    let cancelled = false

    async function renderMap() {
      try {
        setMapError(null)
        await loadGoogleMapsScript()
        if (cancelled || !mapContainerRef.current || !(window as any).google?.maps) return
        const gmaps = (window as any).google.maps

        const points: Array<{ lat: number; lng: number; label: string; title: string }> = []
        if (trip.offerLocation?.latitude != null && trip.offerLocation?.longitude != null) {
          points.push({
            lat: trip.offerLocation.latitude,
            lng: trip.offerLocation.longitude,
            label: "R",
            title: "Rider Location When Offered",
          })
        }
        if (trip.pickupLocation?.latitude != null && trip.pickupLocation?.longitude != null) {
          points.push({
            lat: trip.pickupLocation.latitude,
            lng: trip.pickupLocation.longitude,
            label: "P",
            title: `Pickup: ${trip.pickupLocation.name}`,
          })
        }
        if (trip.dropoffLocation?.latitude != null && trip.dropoffLocation?.longitude != null) {
          points.push({
            lat: trip.dropoffLocation.latitude,
            lng: trip.dropoffLocation.longitude,
            label: "D",
            title: `Drop-off: ${trip.dropoffLocation.name}`,
          })
        }
        if (trip.deliveryLocation?.latitude != null && trip.deliveryLocation?.longitude != null) {
          points.push({
            lat: trip.deliveryLocation.latitude,
            lng: trip.deliveryLocation.longitude,
            label: "✓",
            title: "Rider Location at Delivery Completion",
          })
        }

        if (points.length === 0) {
          setMapError("No GPS coordinates recorded for this trip.")
          return
        }

        const map = new gmaps.Map(mapContainerRef.current, {
          center: { lat: points[0].lat, lng: points[0].lng },
          zoom: 13,
          mapTypeControl: false,
          streetViewControl: false,
        })

        const bounds = new gmaps.LatLngBounds()
        points.forEach((pt) => {
          const pos = new gmaps.LatLng(pt.lat, pt.lng)
          bounds.extend(pos)
          new gmaps.Marker({
            position: pos,
            map,
            label: pt.label,
            title: pt.title,
          })
        })

        if (points.length > 1) {
          map.fitBounds(bounds, 48)
          new gmaps.Polyline({
            path: points.map((p) => ({ lat: p.lat, lng: p.lng })),
            geodesic: true,
            strokeColor: "#6d28d9",
            strokeOpacity: 0.75,
            strokeWeight: 3,
            map,
          })
        }
      } catch (err: any) {
        if (!cancelled) {
          setMapError(err?.message || "Failed to load Google Maps")
        }
      }
    }

    renderMap()
    return () => {
      cancelled = true
    }
  }, [open, trip])

  if (!trip) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl w-[95vw] rounded-3xl p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-base sm:text-lg font-bold flex items-center gap-2">
            <MapPin className="w-5 h-5 text-violet-600" />
            Trip Locations — Order #{trip.orderNumber}
          </DialogTitle>
          <DialogDescription className="text-xs">
            R = Rider at Offer · P = Store Pickup · D = Customer Drop-off · ✓ = Delivered GPS
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {mapError ? (
            <div className="p-8 rounded-2xl border border-dashed text-center text-xs text-muted-foreground">
              {mapError}
            </div>
          ) : (
            <div ref={mapContainerRef} className="w-full h-[340px] rounded-2xl border bg-muted overflow-hidden" />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl border bg-muted/20 space-y-1">
              <div className="font-bold text-foreground flex items-center gap-1.5">
                <Store className="w-3.5 h-3.5 text-blue-600" /> Pickup: {trip.pickupLocation?.name}
              </div>
              <div className="text-muted-foreground">{trip.pickupLocation?.address || "—"}</div>
              {trip.pickupLocation?.latitude != null && (
                <div className="font-mono text-[11px] text-muted-foreground">
                  {trip.pickupLocation.latitude.toFixed(5)}, {trip.pickupLocation.longitude.toFixed(5)}
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl border bg-muted/20 space-y-1">
              <div className="font-bold text-foreground flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-emerald-600" /> Drop-off: {trip.dropoffLocation?.name}
              </div>
              <div className="text-muted-foreground">{trip.dropoffLocation?.address || "—"}</div>
              {trip.dropoffLocation?.latitude != null && (
                <div className="font-mono text-[11px] text-muted-foreground">
                  {trip.dropoffLocation.latitude.toFixed(5)}, {trip.dropoffLocation.longitude.toFixed(5)}
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl border bg-muted/20 space-y-1">
              <div className="font-bold text-foreground">Rider GPS at Offer</div>
              {trip.offerLocation?.latitude != null ? (
                <div className="font-mono text-[11px] text-muted-foreground">
                  {trip.offerLocation.latitude.toFixed(5)}, {trip.offerLocation.longitude.toFixed(5)}
                </div>
              ) : (
                <div className="text-muted-foreground">Not captured</div>
              )}
            </div>

            <div className="p-3 rounded-xl border bg-muted/20 space-y-1">
              <div className="font-bold text-foreground">Rider GPS at Completion</div>
              {trip.deliveryLocation?.latitude != null ? (
                <div className="font-mono text-[11px] text-muted-foreground">
                  {trip.deliveryLocation.latitude.toFixed(5)}, {trip.deliveryLocation.longitude.toFixed(5)}
                </div>
              ) : (
                <div className="text-muted-foreground">Not captured</div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function RiderMonitoringDetailClient({ riderId }: { riderId: string }) {
  const [period, setPeriod] = useState<string>("today")
  const [startDate, setStartDate] = useState<string>("")
  const [endDate, setEndDate] = useState<string>("")
  const [statusFilter, setStatusFilter] = useState<string>("ALL")

  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<any>(null)
  const [selectedTrip, setSelectedTrip] = useState<any | null>(null)

  const fetchDetail = useCallback(async () => {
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
      if (statusFilter && statusFilter !== "ALL") {
        params.set("status", statusFilter)
      }

      const res = await fetch(`/api/admin/riders/${riderId}/monitoring?${params.toString()}`)
      const json = await res.json()
      if (!res.ok) {
        throw new Error(json.error || "Failed to load rider monitoring details")
      }
      setData(json)
    } catch (err: any) {
      setError(err?.message || "Failed to load rider monitoring details")
    } finally {
      setLoading(false)
    }
  }, [riderId, period, startDate, endDate, statusFilter])

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDetail()
    }, 200)
    return () => clearTimeout(timer)
  }, [fetchDetail])

  const rider = data?.rider
  const dailyBreakdown: any[] = data?.dailyBreakdown || []
  const trips: any[] = data?.trips || []

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-[1600px] mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Link href="/admin/riders/monitoring">
              <Button variant="ghost" size="sm" className="h-8 px-2.5 rounded-xl text-xs gap-1">
                <ArrowLeft className="w-3.5 h-3.5" /> Fleet Monitoring
              </Button>
            </Link>
            {rider?.trips?.deliberateNonAcceptanceFlag && (
              <Badge variant="destructive" className="text-[10px] font-bold">
                High Non-Acceptance / Ignored Orders Alert
              </Badge>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {rider?.name || "Rider Monitoring"}
          </h1>
          {rider && (
            <p className="text-xs sm:text-sm text-muted-foreground">
              {rider.phone ? `${rider.phoneCountryCode} ${rider.phone}` : rider.email}
              {rider.vehicleNumber ? ` • Vehicle: ${rider.vehicleNumber}` : ""}
              {rider.selectedZones?.length ? ` • Zones: ${rider.selectedZones.join(", ")}` : ""}
            </p>
          )}
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => fetchDetail()}
          disabled={loading}
          className="rounded-xl h-9 text-xs gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {/* Date Range & Status Filter Bar */}
      <div className="p-4 rounded-2xl bg-card border shadow-xs space-y-3">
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

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 px-3 rounded-xl border bg-background text-xs font-medium text-foreground"
          >
            <option value="ALL">All Offers &amp; Trips</option>
            <option value="DELIVERED">Delivered Only</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="NON_ACCEPTED">Non-Accepted (Timed Out + Rejected)</option>
            <option value="TIMED_OUT">Timed Out (Ignored 60s)</option>
            <option value="REJECTED">Manually Rejected</option>
            <option value="CANCELLED_BY_RIDER">Cancelled After Accept</option>
          </select>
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
              onClick={() => fetchDetail()}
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

      {/* KPI Cards */}
      {rider && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-2xl border bg-card shadow-xs space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span>Completed Trips</span>
              <Truck className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-3xl font-black text-foreground tabular-nums">
              {rider.trips.deliveredCount}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {rider.trips.inProgressCount} in progress · {rider.trips.totalOffersReceived} offers received
            </p>
          </div>

          <div className="p-5 rounded-2xl border bg-card shadow-xs space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span>Total Generated ({data?.range?.label})</span>
              <TrendingUp className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-3xl font-black text-foreground tabular-nums">
              {formatCurrency(rider.generated.totalGenerated)}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Delivery Fees: {formatCurrency(rider.generated.deliveryFees)} · Orders: {formatCurrency(rider.generated.orderValue)}
            </p>
          </div>

          <div className="p-5 rounded-2xl border bg-card shadow-xs space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span>Response Speed</span>
              <Timer className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-3xl font-black text-foreground tabular-nums">
              {formatDuration(rider.responseMetrics.avgResponseTimeSeconds)}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Fastest: {formatDuration(rider.responseMetrics.fastestAcceptSeconds)} · Slowest: {formatDuration(rider.responseMetrics.slowestAcceptSeconds)} · Prompt (≤15s): {rider.responseMetrics.promptAcceptCount}
            </p>
          </div>

          <div className="p-5 rounded-2xl border bg-rose-50/40 dark:bg-rose-950/20 border-rose-200/80 dark:border-rose-900/60 shadow-xs space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-rose-700 dark:text-rose-300">
              <span>Non-Acceptance Analysis</span>
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            </div>
            <div className="text-3xl font-black text-rose-700 dark:text-rose-300 tabular-nums">
              {rider.trips.nonAcceptanceCount}
            </div>
            <p className="text-[11px] text-rose-600 dark:text-rose-400">
              {rider.trips.timedOutCount} ignored (60s) · {rider.trips.rejectedCount} rejected · {rider.trips.postAcceptCancelledCount} post-accept cancel
            </p>
          </div>
        </div>
      )}

      {/* Daily Breakdown Table */}
      {dailyBreakdown.length > 0 && (
        <div className="rounded-3xl border bg-card shadow-xs overflow-hidden">
          <div className="p-4 border-b bg-muted/30 text-sm font-bold text-foreground">
            Day-by-Day Performance Breakdown
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 border-b text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Delivered Trips</th>
                  <th className="py-3 px-4">Delivery Fees</th>
                  <th className="py-3 px-4">Order Value</th>
                  <th className="py-3 px-4">Total Generated</th>
                  <th className="py-3 px-4">Avg Response</th>
                  <th className="py-3 px-4">Ignored / Rejected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {dailyBreakdown.map((d) => (
                  <tr key={d.date} className="hover:bg-muted/20">
                    <td className="py-2.5 px-4 font-semibold text-foreground">{d.date} ({d.label})</td>
                    <td className="py-2.5 px-4 font-bold">{d.deliveredCount}</td>
                    <td className="py-2.5 px-4">{formatCurrency(d.deliveryFees)}</td>
                    <td className="py-2.5 px-4">{formatCurrency(d.orderValue)}</td>
                    <td className="py-2.5 px-4 font-bold">{formatCurrency(d.totalGenerated)}</td>
                    <td className="py-2.5 px-4">{formatDuration(d.avgResponseTimeSeconds)}</td>
                    <td className="py-2.5 px-4">
                      <span className={d.timedOutCount > 0 ? "text-rose-600 font-semibold" : "text-muted-foreground"}>
                        {d.timedOutCount} ignored
                      </span>
                      {" · "}
                      <span className={d.rejectedCount > 0 ? "text-amber-600 font-semibold" : "text-muted-foreground"}>
                        {d.rejectedCount} rejected
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Detailed Trip, Response Time & Location Table */}
      <div className="rounded-3xl border bg-card shadow-xs overflow-hidden">
        <div className="p-4 border-b bg-muted/30 flex items-center justify-between">
          <div className="text-sm font-bold text-foreground">
            Trips, Response Times &amp; Locations ({trips.length})
          </div>
        </div>

        {loading && trips.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted-foreground">Loading trip log...</div>
        ) : trips.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted-foreground">
            No trips or offers found in this period.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 border-b text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="py-3 px-4">Order &amp; Time</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Response SLA</th>
                  <th className="py-3 px-4">Pickup &amp; Drop-off Locations</th>
                  <th className="py-3 px-4">Generated</th>
                  <th className="py-3 px-4 text-right">Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {trips.map((t) => (
                  <tr key={t.id} className="hover:bg-muted/20">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-bold text-foreground">#{t.orderNumber}</div>
                      <div className="text-[11px] text-muted-foreground">
                        Offered: {new Date(t.offeredAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </div>
                      {t.deliveredAt && (
                        <div className="text-[11px] text-emerald-600">
                          Delivered: {new Date(t.deliveredAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap">
                      <Badge
                        className={cn(
                          "text-[10px] font-bold",
                          t.status === "DELIVERED"
                            ? "bg-emerald-600 text-white"
                            : t.status === "TIMED_OUT"
                            ? "bg-rose-600 text-white"
                            : t.status === "REJECTED" || t.status === "CANCELLED_BY_RIDER"
                            ? "bg-amber-600 text-white"
                            : "bg-blue-600 text-white"
                        )}
                      >
                        {t.status.replace(/_/g, " ")}
                      </Badge>
                      <div className="text-[10px] text-muted-foreground mt-1">
                        {t.dispatchMode?.replace(/_/g, " ")} · Attempt #{t.attemptNumber}
                      </div>
                      {t.cancellationReason && (
                        <div className="text-[10px] text-rose-600 max-w-[180px] truncate" title={t.cancellationReason}>
                          {t.cancellationReason}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-bold text-foreground tabular-nums">
                        {formatDuration(t.responseTimeSeconds)}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {t.responseCategory === "PROMPT" && (
                          <span className="text-emerald-600 font-semibold flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Prompt
                          </span>
                        )}
                        {t.responseCategory === "MODERATE" && "Normal"}
                        {t.responseCategory === "SLOW" && (
                          <span className="text-amber-600 font-semibold flex items-center gap-1">
                            <Clock className="w-3 h-3" /> Slow
                          </span>
                        )}
                        {t.responseCategory === "TIMED_OUT" && (
                          <span className="text-rose-600 font-semibold flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> Ignored (60s)
                          </span>
                        )}
                        {t.responseCategory === "REJECTED" && (
                          <span className="text-amber-700 font-semibold flex items-center gap-1">
                            <XCircle className="w-3 h-3" /> Rejected
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-3 px-4 max-w-[320px]">
                      <div className="text-[11px] font-semibold text-foreground truncate">
                        From: {t.pickupLocation?.name}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate">
                        {t.pickupLocation?.address || "—"}
                      </div>
                      <div className="text-[11px] font-semibold text-foreground truncate mt-1">
                        To: {t.dropoffLocation?.name}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate">
                        {t.dropoffLocation?.address || "—"}
                        {t.distanceKm != null ? ` • ${t.distanceKm} km` : ""}
                      </div>
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap">
                      {t.status === "DELIVERED" ? (
                        <div>
                          <div className="font-bold text-foreground">{formatCurrency(t.totalGenerated)}</div>
                          <div className="text-[10px] text-muted-foreground">
                            Fee: {formatCurrency(t.deliveryFee)} · Order: {formatCurrency(t.orderValue)}
                          </div>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>

                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setSelectedTrip(t)}
                        className="h-8 rounded-xl text-xs gap-1"
                      >
                        <MapPin className="w-3.5 h-3.5 text-violet-600" />
                        View Map
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <TripLocationMapModal
        trip={selectedTrip}
        open={Boolean(selectedTrip)}
        onOpenChange={(open) => !open && setSelectedTrip(null)}
      />
    </div>
  )
}
