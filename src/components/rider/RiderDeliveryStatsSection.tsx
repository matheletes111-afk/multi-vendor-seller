"use client"

import React, { useEffect, useState } from "react"
import Link from "next/link"
import {
  Calendar,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Clock,
  Loader2,
  PackageCheck,
  TrendingUp,
  ArrowRight,
  RotateCcw,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import { cn, formatCurrency } from "@/lib/utils"

export interface DeliveryBucket {
  label: string
  period: string
  deliveredCount: number
  inProgressCount: number
  offeredCount: number
  cancelledCount: number
  totalAssignedCount: number
  earnings: number
  prepaidEarnings: number
  codEarnings: number
  startDate: string | null
  endDate: string | null
}

export interface DailyBreakdownItem {
  date: string
  label: string
  deliveredCount: number
  inProgressCount: number
  offeredCount: number
  cancelledCount: number
  earnings: number
}

export interface RiderDeliveryStatsData {
  daily?: DeliveryBucket
  weekly?: DeliveryBucket
  thisWeek?: DeliveryBucket
  monthly?: DeliveryBucket
  last30Days?: DeliveryBucket
  allTime?: DeliveryBucket
  custom?: DeliveryBucket | null
  selectedRange?: DeliveryBucket
  dailyBreakdown?: DailyBreakdownItem[]
}

interface RiderDeliveryStatsSectionProps {
  initialStats?: RiderDeliveryStatsData | null
  title?: string
  subtitle?: string
  showBreakdownTimeline?: boolean
  hideOrdersLinks?: boolean
  hideAmounts?: boolean
  controlledPeriod?: string
  onPeriodSelected?: (selection: {
    period: string
    startDate: string
    endDate: string
  }) => void
}

const EMPTY_BUCKET: DeliveryBucket = {
  label: "",
  period: "",
  deliveredCount: 0,
  inProgressCount: 0,
  offeredCount: 0,
  cancelledCount: 0,
  totalAssignedCount: 0,
  earnings: 0,
  prepaidEarnings: 0,
  codEarnings: 0,
  startDate: null,
  endDate: null,
}

export function RiderDeliveryStatsSection({
  initialStats,
  title = "Delivery Performance (Daily, Weekly & Monthly)",
  subtitle = "Monitor completed deliveries and earnings across today, weekly, monthly, or any custom date range.",
  showBreakdownTimeline = true,
  hideOrdersLinks = false,
  hideAmounts = false,
  controlledPeriod,
  onPeriodSelected,
}: RiderDeliveryStatsSectionProps) {
  const [stats, setStats] = useState<RiderDeliveryStatsData | null>(initialStats || null)
  const [activePeriod, setActivePeriod] = useState<string>(controlledPeriod || "week")
  const [startDate, setStartDate] = useState<string>("")
  const [endDate, setEndDate] = useState<string>("")
  const [loading, setLoading] = useState<boolean>(!initialStats)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (controlledPeriod) {
      setActivePeriod(controlledPeriod)
    }
  }, [controlledPeriod])

  useEffect(() => {
    if (initialStats && activePeriod !== "custom") {
      setStats((prev) => ({
        ...(prev || {}),
        ...initialStats,
      }))
      setLoading(false)
    }
  }, [initialStats, activePeriod])

  useEffect(() => {
    if (!initialStats) {
      fetchStats("week", "", "")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchStats = async (period: string, from: string, to: string) => {
    setError(null)
    if (period === "custom") {
      if (!from && !to) {
        setError("Please select at least a start date or an end date.")
        return
      }
      if (from && to && from > to) {
        setError("Start date cannot be later than end date.")
        return
      }
    }

    try {
      setLoading(true)
      const params = new URLSearchParams()
      params.set("period", period)
      if (period === "custom") {
        if (from) params.set("startDate", from)
        if (to) params.set("endDate", to)
      }
      const res = await fetch(`/api/riderapp/delivery-stats?${params.toString()}`)
      const json = await res.json()
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to load delivery stats")
        return
      }

      setStats({
        ...(json.summary || {}),
        selectedRange: json.selectedRange,
        dailyBreakdown: json.dailyBreakdown || [],
      })
      setActivePeriod(period)
      onPeriodSelected?.({
        period,
        startDate: period === "custom" ? from : "",
        endDate: period === "custom" ? to : "",
      })
    } catch (err: any) {
      setError(err?.message || "Network error loading delivery stats")
    } finally {
      setLoading(false)
    }
  }

  const daily = stats?.daily || EMPTY_BUCKET
  const weekly = stats?.weekly || EMPTY_BUCKET
  const thisWeek = stats?.thisWeek || EMPTY_BUCKET
  const monthly = stats?.monthly || EMPTY_BUCKET
  const last30Days = stats?.last30Days || EMPTY_BUCKET
  const allTime = stats?.allTime || EMPTY_BUCKET
  const customBucket = stats?.custom || null
  const selectedRange = stats?.selectedRange || weekly
  const breakdown = stats?.dailyBreakdown || []

  const maxDeliveredInBreakdown = Math.max(
    1,
    ...breakdown.map((d) => d.deliveredCount || 0)
  )

  const handleResetCustom = () => {
    setStartDate("")
    setEndDate("")
    setError(null)
    fetchStats("week", "", "")
  }

  const cards = [
    {
      key: "today",
      title: "Daily Deliveries",
      badgeText: "Today",
      bucket: daily,
      subLine: `${daily.inProgressCount} active today · ${daily.totalAssignedCount} total tasks`,
      accent:
        "from-blue-500/15 via-blue-500/5 to-cyan-500/10 border-blue-500/25 text-blue-600 dark:text-blue-400",
      iconBg: "bg-blue-500/20 text-blue-600 dark:text-blue-400",
      icon: Clock,
      ordersHref: "/riderapp/orders?tab=completed&period=today",
    },
    {
      key: "week",
      title: "Weekly Deliveries",
      badgeText: "Last 7 Days",
      bucket: weekly,
      subLine: hideAmounts
        ? `Mon–Today: ${thisWeek.deliveredCount} delivered`
        : `Mon–Today: ${thisWeek.deliveredCount} delivered (${formatCurrency(thisWeek.earnings)})`,
      accent:
        "from-emerald-500/15 via-emerald-500/5 to-teal-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400",
      iconBg: "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400",
      icon: CalendarDays,
      ordersHref: "/riderapp/orders?tab=completed&period=week",
    },
    {
      key: "month",
      title: "Monthly Deliveries",
      badgeText: "This Month",
      bucket: monthly,
      subLine: hideAmounts
        ? `Last 30 days: ${last30Days.deliveredCount} delivered`
        : `Last 30 days: ${last30Days.deliveredCount} delivered (${formatCurrency(last30Days.earnings)})`,
      accent:
        "from-violet-500/15 via-violet-500/5 to-purple-500/10 border-violet-500/25 text-violet-600 dark:text-violet-400",
      iconBg: "bg-violet-500/20 text-violet-600 dark:text-violet-400",
      icon: Calendar,
      ordersHref: "/riderapp/orders?tab=completed&period=month",
    },
    {
      key: customBucket ? "custom" : "all",
      title: customBucket ? "Custom Range" : "Lifetime Deliveries",
      badgeText: customBucket ? `${startDate || "..."} to ${endDate || "..."}` : "All Time",
      bucket: customBucket || allTime,
      subLine: customBucket
        ? `${customBucket.inProgressCount} active · ${customBucket.totalAssignedCount} assigned in range`
        : `${allTime.inProgressCount} active · ${allTime.totalAssignedCount} total assignments`,
      accent:
        "from-amber-500/15 via-amber-500/5 to-orange-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400",
      iconBg: "bg-amber-500/20 text-amber-600 dark:text-amber-400",
      icon: CalendarRange,
      ordersHref: customBucket
        ? `/riderapp/orders?tab=completed&period=custom${startDate ? `&startDate=${encodeURIComponent(startDate)}` : ""}${endDate ? `&endDate=${encodeURIComponent(endDate)}` : ""}`
        : "/riderapp/orders?tab=completed&period=all",
    },
  ]

  return (
    <div className="p-5 sm:p-6 rounded-3xl bg-card border shadow-xs space-y-5">
      {/* Section Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <PackageCheck className="w-5 h-5" />
            </div>
            <h2 className="text-base sm:text-lg font-extrabold text-foreground tracking-tight">
              {title}
            </h2>
            {loading && <Loader2 className="w-4 h-4 animate-spin text-blue-600" />}
          </div>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>

        {/* Preset Pills */}
        <div className="flex items-center gap-1.5 flex-wrap bg-muted/40 p-1.5 rounded-2xl border">
          {[
            { id: "today", label: "Daily (Today)" },
            { id: "week", label: "Weekly (7D)" },
            { id: "this_week", label: "This Week" },
            { id: "month", label: "This Month" },
            { id: "last_30_days", label: "30 Days" },
            { id: "all", label: "All Time" },
          ].map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => fetchStats(preset.id, startDate, endDate)}
              className={cn(
                "px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer",
                activePeriod === preset.id
                  ? "bg-blue-600 text-white shadow-xs"
                  : "text-muted-foreground hover:text-foreground hover:bg-background/70"
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4 Delivery Counter Cards (Daily, Weekly, Monthly, Custom/All-Time) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {cards.map((card) => {
          const Icon = card.icon
          const isSelected = activePeriod === card.key
          return (
            <div
              key={card.key}
              onClick={() => {
                if (card.key !== "custom") {
                  fetchStats(card.key, startDate, endDate)
                }
              }}
              className={cn(
                "p-4 sm:p-5 rounded-2xl bg-gradient-to-br border shadow-xs space-y-2.5 transition-all cursor-pointer",
                card.accent,
                isSelected && "ring-2 ring-blue-500/50 shadow-sm"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-wider block">
                    {card.title}
                  </span>
                  <Badge
                    variant="secondary"
                    className="mt-1 text-[10px] font-semibold px-2 py-0 bg-background/80 text-foreground"
                  >
                    {card.badgeText}
                  </Badge>
                </div>
                <div className={cn("p-2 rounded-xl shrink-0", card.iconBg)}>
                  <Icon className="w-4 h-4" />
                </div>
              </div>

              <div className="flex items-baseline justify-between gap-2 pt-0.5">
                <div>
                  <span className="text-3xl font-black text-foreground tabular-nums">
                    {card.bucket.deliveredCount}
                  </span>
                  <span className="text-xs font-semibold text-muted-foreground ml-1.5">
                    {card.bucket.deliveredCount === 1 ? "delivery" : "deliveries"}
                  </span>
                </div>
                {!hideAmounts && (
                  <span className="text-xs font-extrabold text-foreground tabular-nums">
                    {formatCurrency(card.bucket.earnings || 0)}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50 text-[11px] text-muted-foreground">
                <span className="truncate">{card.subLine}</span>
                {!hideOrdersLinks && (
                  <Link
                    href={card.ordersHref}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-0.5 font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                  >
                    View
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Custom Time Range Selector Bar */}
      <div className="p-4 rounded-2xl bg-muted/30 border border-border/80 flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
          <div className="space-y-1">
            <label
              htmlFor="rider-stats-start-date"
              className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block"
            >
              Custom From Date
            </label>
            <Input
              id="rider-stats-start-date"
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value)
                setError(null)
              }}
              className="h-9 text-xs rounded-xl bg-background"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="rider-stats-end-date"
              className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block"
            >
              Custom To Date
            </label>
            <Input
              id="rider-stats-end-date"
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value)
                setError(null)
              }}
              className="h-9 text-xs rounded-xl bg-background"
            />
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            size="sm"
            onClick={() => fetchStats("custom", startDate, endDate)}
            disabled={loading || (!startDate && !endDate)}
            className="h-9 px-4 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white gap-1.5"
          >
            <CalendarRange className="w-3.5 h-3.5" />
            Apply Custom Range
          </Button>
          {(startDate || endDate || activePeriod === "custom") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetCustom}
              disabled={loading}
              className="h-9 px-3 rounded-xl text-xs font-semibold gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Day-by-Day Delivery Breakdown for Selected Period */}
      {showBreakdownTimeline && breakdown.length > 0 && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <h3 className="text-xs sm:text-sm font-bold text-foreground">
                Day-by-Day Breakdown — {selectedRange.label || "Selected Period"}
              </h3>
            </div>
            <div className="flex items-center gap-3 text-xs font-semibold">
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {selectedRange.deliveredCount} Delivered
              </span>
              {!hideAmounts && (
                <>
                  <span className="text-muted-foreground">·</span>
                  <span className="text-foreground font-bold">
                    {formatCurrency(selectedRange.earnings || 0)}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 max-h-[260px] overflow-y-auto pr-1">
            {breakdown.slice(-28).map((day) => {
              const barPct = Math.round((day.deliveredCount / maxDeliveredInBreakdown) * 100)
              return (
                <div
                  key={day.date}
                  className={cn(
                    "p-2.5 rounded-xl border text-xs space-y-1.5 transition-colors",
                    day.deliveredCount > 0
                      ? "bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-500/25"
                      : "bg-muted/20 border-border/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-bold text-[11px] text-foreground truncate">
                      {day.label}
                    </span>
                    <span
                      className={cn(
                        "text-[11px] font-black tabular-nums",
                        day.deliveredCount > 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                      )}
                    >
                      {day.deliveredCount}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all"
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  {!hideAmounts && (
                    <div className="text-[10px] font-semibold text-muted-foreground tabular-nums truncate">
                      {formatCurrency(day.earnings || 0)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
