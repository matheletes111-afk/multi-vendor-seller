"use client"

import React, { useCallback, useEffect, useState } from "react"
import {
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Globe,
  Smartphone,
  Terminal,
  Search,
  RefreshCw,
  Download,
  Eye,
  Server,
  MapPin,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Trash2,
  UserCheck,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { PageLoader } from "@/components/ui/page-loader"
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

interface RegistrationUserSnapshot {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  phoneCountryCode: string | null
  role: string
  isEmailVerified: boolean
  createdAt: string
}

interface RegistrationLogRow {
  id: string
  userId: string | null
  user: RegistrationUserSnapshot | null
  panelRole: string | null
  endpoint: string
  httpMethod: string
  sourceChannel: "WEB" | "MOBILE_APP" | "API_SCRIPT" | "WEB_OAUTH" | "MOBILE_SOCIAL" | string
  clientHint: string | null
  status: "SUCCESS" | "BLOCKED" | "FAILED" | string
  statusCode: number
  blockReason: string | null
  errorMessage: string | null
  attemptedName: string | null
  attemptedEmail: string | null
  attemptedPhone: string | null
  phoneCountryCode: string | null
  provider: string | null
  ipAddress: string
  forwardedFor: string | null
  userAgent: string | null
  deviceType: string | null
  osName: string | null
  browserOrClient: string | null
  origin: string | null
  referer: string | null
  acceptLanguage: string | null
  deviceId: string | null
  platform: string | null
  appVersion: string | null
  hasMobileToken: boolean
  turnstilePresent: boolean
  countryCode: string | null
  countryName: string | null
  region: string | null
  city: string | null
  timezone: string | null
  latitude: number | null
  longitude: number | null
  isp: string | null
  isProxyOrHosting: boolean | null
  geoSource: string | null
  metadata: Record<string, any> | null
  createdAt: string
}

interface LogsSummary {
  windowTotal: number
  successCount: number
  blockedCount: number
  failedCount: number
  proxyCount: number
  byChannel: Array<{ channel: string; count: number }>
  byPanel: Array<{ panelRole: string; count: number }>
  topCountries: Array<{ countryCode: string; countryName: string; count: number }>
  topBlockReasons: Array<{ reason: string; count: number }>
  topIps: Array<{
    ipAddress: string
    totalCount: number
    blockedOrFailedCount: number
    countryCode: string | null
    countryName: string | null
    city: string | null
    isp: string | null
    isProxyOrHosting: boolean | null
  }>
}

const ROLE_LABELS: Record<string, string> = {
  CUSTOMER: "Customer",
  SELLER_PRODUCT: "Product Seller",
  SELLER_SERVICE: "Service Seller",
  SELLER_HOTEL: "Hotel Seller",
  SELLER_RESTAURANT: "Restaurant Seller",
  RIDER: "Delivery Rider",
  ADMIN: "Admin",
}

const CHANNEL_META: Record<string, { label: string; className: string }> = {
  WEB: {
    label: "Web Browser",
    className: "bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300",
  },
  MOBILE_APP: {
    label: "Mobile App",
    className: "bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300",
  },
  API_SCRIPT: {
    label: "Postman / Script",
    className: "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300",
  },
  WEB_OAUTH: {
    label: "Web OAuth",
    className: "bg-teal-100 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300",
  },
  MOBILE_SOCIAL: {
    label: "Mobile Social",
    className: "bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/50 dark:text-purple-300",
  },
}

const STATUS_META: Record<string, { label: string; className: string }> = {
  SUCCESS: {
    label: "Real / Created",
    className: "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300",
  },
  BLOCKED: {
    label: "Blocked Bot",
    className: "bg-red-100 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-300",
  },
  FAILED: {
    label: "Failed / Duplicate",
    className: "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300",
  },
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
  } catch {
    return iso
  }
}

export function RegistrationLogsClient({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [loading, setLoading] = useState(true)
  const [logs, setLogs] = useState<RegistrationLogRow[]>([])
  const [summary, setSummary] = useState<LogsSummary | null>(null)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalCount, setTotalCount] = useState(0)

  const [days, setDays] = useState("7")
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [channelFilter, setChannelFilter] = useState("ALL")
  const [panelFilter, setPanelFilter] = useState("ALL")
  const [blockReasonFilter, setBlockReasonFilter] = useState("")
  const [countryFilter, setCountryFilter] = useState("")
  const [searchInput, setSearchInput] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")

  const [selectedRow, setSelectedRow] = useState<RegistrationLogRow | null>(null)
  const [pruning, setPruning] = useState(false)
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null)

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  const buildQueryString = useCallback(
    (overridePage?: number, extra?: Record<string, string>) => {
      const params = new URLSearchParams()
      params.set("page", String(overridePage ?? page))
      params.set("pageSize", "25")
      params.set("days", days)
      params.set("status", statusFilter)
      params.set("sourceChannel", channelFilter)
      params.set("panelRole", panelFilter)
      if (blockReasonFilter) params.set("blockReason", blockReasonFilter)
      if (countryFilter) params.set("country", countryFilter)
      if (debouncedSearch) params.set("search", debouncedSearch)
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          params.set(k, v)
        }
      }
      return params.toString()
    },
    [page, days, statusFilter, channelFilter, panelFilter, blockReasonFilter, countryFilter, debouncedSearch]
  )

  const fetchLogs = useCallback(async () => {
    try {
      setLoading(true)
      const res = await fetch(`/api/admin/registration-logs?${buildQueryString()}`, {
        cache: "no-store",
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.success) {
        setLogs(json.logs || [])
        setSummary(json.summary || null)
        setTotalPages(json.pagination?.totalPages || 1)
        setTotalCount(json.pagination?.totalCount || 0)
      } else {
        setFeedback({ type: "error", text: json.error || "Failed to load registration logs" })
      }
    } catch {
      setFeedback({ type: "error", text: "Network error while loading registration logs" })
    } finally {
      setLoading(false)
    }
  }, [buildQueryString])

  useEffect(() => {
    fetchLogs()
  }, [fetchLogs])

  const resetFilters = () => {
    setDays("7")
    setStatusFilter("ALL")
    setChannelFilter("ALL")
    setPanelFilter("ALL")
    setBlockReasonFilter("")
    setCountryFilter("")
    setSearchInput("")
    setDebouncedSearch("")
    setPage(1)
  }

  const handlePruneOldBlocked = async () => {
    if (!confirm("Delete blocked/failed bot log entries older than 30 days?")) return
    try {
      setPruning(true)
      setFeedback(null)
      const res = await fetch("/api/admin/registration-logs?olderThanDays=30&onlyBlocked=true", {
        method: "DELETE",
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.success) {
        setFeedback({
          type: "success",
          text: `Pruned ${json.deletedCount} old blocked/failed log record(s) older than 30 days.`,
        })
        fetchLogs()
      } else {
        setFeedback({ type: "error", text: json.error || "Failed to prune logs." })
      }
    } catch {
      setFeedback({ type: "error", text: "Error pruning old logs." })
    } finally {
      setPruning(false)
    }
  }

  return (
    <div className="p-4 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2.5">
            <ShieldAlert className="h-7 w-7 text-rose-600" />
            Registration & Bot Activity Logs
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Real-time audit log of every real user signup and every blocked bot, script, or Postman probe across all Web, Mobile, and Social panels.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => fetchLogs()} disabled={loading}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href={`/api/admin/registration-logs?${buildQueryString(1, { format: "csv" })}`}>
              <Download className="h-4 w-4 mr-1.5" />
              Export CSV
            </a>
          </Button>
          {isSuperAdmin && (
            <Button
              variant="outline"
              size="sm"
              className="text-red-600 hover:text-red-700 border-red-200 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950/30"
              onClick={handlePruneOldBlocked}
              disabled={pruning}
            >
              <Trash2 className="h-4 w-4 mr-1.5" />
              {pruning ? "Pruning..." : "Prune 30d+ Bots"}
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-200"
              : "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-200"
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-xs underline ml-4">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
        <Card className="cursor-pointer hover:border-slate-400 transition-colors" onClick={() => { setStatusFilter("ALL"); setPage(1) }}>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider">Total Attempts</CardDescription>
            <CardTitle className="text-2xl sm:text-3xl font-black">{summary?.windowTotal ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {days === "ALL" ? "All recorded history" : `Last ${days} day(s)`}
          </CardContent>
        </Card>

        <Card className="cursor-pointer border-emerald-200/70 hover:border-emerald-400 transition-colors" onClick={() => { setStatusFilter("SUCCESS"); setPage(1) }}>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" /> Real Signups
            </CardDescription>
            <CardTitle className="text-2xl sm:text-3xl font-black text-emerald-700 dark:text-emerald-400">
              {summary?.successCount ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Accounts created</CardContent>
        </Card>

        <Card className="cursor-pointer border-red-200/70 hover:border-red-400 transition-colors" onClick={() => { setStatusFilter("BLOCKED"); setPage(1) }}>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider text-red-700 dark:text-red-400 flex items-center gap-1">
              <ShieldX className="h-3.5 w-3.5" /> Blocked Bots
            </CardDescription>
            <CardTitle className="text-2xl sm:text-3xl font-black text-red-700 dark:text-red-400">
              {summary?.blockedCount ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Turnstile / Rate / Country</CardContent>
        </Card>

        <Card className="cursor-pointer border-amber-200/70 hover:border-amber-400 transition-colors" onClick={() => { setStatusFilter("FAILED"); setPage(1) }}>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-1">
              <AlertTriangle className="h-3.5 w-3.5" /> Failed / Dupes
            </CardDescription>
            <CardTitle className="text-2xl sm:text-3xl font-black text-amber-700 dark:text-amber-400">
              {summary?.failedCount ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Validation or existing user</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider text-purple-700 dark:text-purple-400 flex items-center gap-1">
              <Server className="h-3.5 w-3.5" /> Proxy / Hosting IPs
            </CardDescription>
            <CardTitle className="text-2xl sm:text-3xl font-black text-purple-700 dark:text-purple-400">
              {summary?.proxyCount ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">VPN / VPS / Cloud IPs</CardContent>
        </Card>
      </div>

      {/* Forensic Insights Row */}
      {summary && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">Traffic by Channel & Country</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex flex-wrap gap-1.5">
                {summary.byChannel.length === 0 ? (
                  <span className="text-muted-foreground">No traffic yet</span>
                ) : (
                  summary.byChannel.map((c) => {
                    const meta = CHANNEL_META[c.channel] || { label: c.channel, className: "bg-slate-100 text-slate-700" }
                    return (
                      <button
                        key={c.channel}
                        type="button"
                        onClick={() => { setChannelFilter(channelFilter === c.channel ? "ALL" : c.channel); setPage(1) }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-opacity hover:opacity-80 ${meta.className}`}
                      >
                        <span>{meta.label}</span>
                        <span className="font-bold">{c.count}</span>
                      </button>
                    )
                  })
                )}
              </div>
              <div className="border-t pt-2.5">
                <div className="text-[11px] font-semibold uppercase text-muted-foreground mb-1.5">Top Locations</div>
                <div className="flex flex-wrap gap-1.5">
                  {summary.topCountries.length === 0 ? (
                    <span className="text-muted-foreground">Waiting for geo data</span>
                  ) : (
                    summary.topCountries.map((co) => (
                      <button
                        key={co.countryCode}
                        type="button"
                        onClick={() => { setCountryFilter(countryFilter === co.countryCode ? "" : co.countryCode); setPage(1) }}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs ${
                          countryFilter === co.countryCode
                            ? "bg-blue-600 text-white border-blue-600"
                            : "bg-muted/50 hover:bg-muted"
                        }`}
                      >
                        <MapPin className="h-3 w-3" />
                        <span>{co.countryCode}</span>
                        <span className="font-bold">({co.count})</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">Top Block & Failure Reasons</CardTitle>
            </CardHeader>
            <CardContent>
              {summary.topBlockReasons.length === 0 ? (
                <p className="text-xs text-muted-foreground">No blocked or failed attempts recorded in this window.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {summary.topBlockReasons.map((r) => (
                    <button
                      key={r.reason}
                      type="button"
                      onClick={() => { setBlockReasonFilter(blockReasonFilter === r.reason ? "" : r.reason); setPage(1) }}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${
                        blockReasonFilter === r.reason
                          ? "bg-rose-600 text-white border-rose-600"
                          : "bg-rose-50/70 text-rose-800 border-rose-200 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-900"
                      }`}
                    >
                      <span>{r.reason}</span>
                      <span className="font-bold">{r.count}</span>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">Most Active IP Addresses</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 max-h-40 overflow-y-auto">
              {summary.topIps.length === 0 ? (
                <p className="text-xs text-muted-foreground">No IPs recorded in this window.</p>
              ) : (
                summary.topIps.map((ip) => (
                  <button
                    key={ip.ipAddress}
                    type="button"
                    onClick={() => { setSearchInput(ip.ipAddress); setPage(1) }}
                    className="w-full flex items-center justify-between text-left rounded-md px-2 py-1 text-xs hover:bg-muted transition-colors"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-semibold">{ip.ipAddress}</span>
                      {(ip.city || ip.countryCode) && (
                        <span className="text-muted-foreground ml-1.5">
                          ({[ip.city, ip.countryCode].filter(Boolean).join(", ")})
                        </span>
                      )}
                      {ip.isProxyOrHosting && (
                        <Badge variant="outline" className="ml-1.5 text-[10px] px-1 py-0 bg-purple-50 text-purple-700 border-purple-200">
                          VPS/Proxy
                        </Badge>
                      )}
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5 font-mono">
                      <span>{ip.totalCount}</span>
                      {ip.blockedOrFailedCount > 0 && (
                        <span className="text-red-600 font-bold">({ip.blockedOrFailedCount} blk)</span>
                      )}
                    </div>
                  </button>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Filter Bar */}
      <Card>
        <CardContent className="pt-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="lg:col-span-2 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search IP, phone, email, name, endpoint, city, ISP..."
                className="pl-9"
              />
            </div>

            <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1) }}>
              <SelectTrigger>
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Outcomes</SelectItem>
                <SelectItem value="SUCCESS">Real Signups Only</SelectItem>
                <SelectItem value="BLOCKED">Blocked Bots Only</SelectItem>
                <SelectItem value="FAILED">Failed / Duplicates Only</SelectItem>
                <SelectItem value="FAKE_ONLY">All Fake (Blocked + Failed)</SelectItem>
              </SelectContent>
            </Select>

            <Select value={channelFilter} onValueChange={(v) => { setChannelFilter(v); setPage(1) }}>
              <SelectTrigger>
                <SelectValue placeholder="Channel" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Channels</SelectItem>
                <SelectItem value="WEB">Web Browser</SelectItem>
                <SelectItem value="MOBILE_APP">Mobile App</SelectItem>
                <SelectItem value="API_SCRIPT">Postman / Bot Script</SelectItem>
                <SelectItem value="WEB_OAUTH">Web OAuth</SelectItem>
                <SelectItem value="MOBILE_SOCIAL">Mobile Social</SelectItem>
              </SelectContent>
            </Select>

            <Select value={panelFilter} onValueChange={(v) => { setPanelFilter(v); setPage(1) }}>
              <SelectTrigger>
                <SelectValue placeholder="Panel" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Panels</SelectItem>
                <SelectItem value="CUSTOMER">Customer</SelectItem>
                <SelectItem value="SELLER_PRODUCT">Product Seller</SelectItem>
                <SelectItem value="SELLER_SERVICE">Service Seller</SelectItem>
                <SelectItem value="SELLER_HOTEL">Hotel Seller</SelectItem>
                <SelectItem value="SELLER_RESTAURANT">Restaurant Seller</SelectItem>
                <SelectItem value="RIDER">Delivery Rider</SelectItem>
                <SelectItem value="ADMIN">Admin (Blocked)</SelectItem>
              </SelectContent>
            </Select>

            <div className="flex gap-2">
              <Select value={days} onValueChange={(v) => { setDays(v); setPage(1) }}>
                <SelectTrigger>
                  <SelectValue placeholder="Time" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Last 24 Hours</SelectItem>
                  <SelectItem value="7">Last 7 Days</SelectItem>
                  <SelectItem value="30">Last 30 Days</SelectItem>
                  <SelectItem value="90">Last 90 Days</SelectItem>
                  <SelectItem value="ALL">All Time</SelectItem>
                </SelectContent>
              </Select>
              {(statusFilter !== "ALL" ||
                channelFilter !== "ALL" ||
                panelFilter !== "ALL" ||
                blockReasonFilter ||
                countryFilter ||
                searchInput) && (
                <Button variant="ghost" size="sm" onClick={resetFilters} className="shrink-0">
                  Clear
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Main Logs Table */}
      <Card>
        <CardContent className="pt-5">
          {loading && logs.length === 0 ? (
            <PageLoader />
          ) : logs.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <ShieldCheck className="h-10 w-10 text-muted-foreground mx-auto opacity-60" />
              <p className="font-medium text-base">No registration logs match your filters</p>
              <p className="text-xs text-muted-foreground">
                Logs appear automatically whenever anyone attempts registration via Web, Mobile Apps, OAuth, or Postman/Scripts.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time</TableHead>
                      <TableHead>Outcome & Reason</TableHead>
                      <TableHead>Source & Endpoint</TableHead>
                      <TableHead>Panel</TableHead>
                      <TableHead>Submitted Identity</TableHead>
                      <TableHead>IP & Location</TableHead>
                      <TableHead>Device / Security</TableHead>
                      <TableHead className="text-right">Inspect</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.map((row) => {
                      const st = STATUS_META[row.status] || { label: row.status, className: "bg-slate-100 text-slate-700" }
                      const ch = CHANNEL_META[row.sourceChannel] || { label: row.sourceChannel, className: "bg-slate-100 text-slate-700" }
                      const locParts = [row.city, row.region, row.countryCode].filter(Boolean)

                      return (
                        <TableRow key={row.id} className="hover:bg-muted/40">
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                            <div className="flex items-center gap-1">
                              <Clock className="h-3 w-3 shrink-0" />
                              {formatDateTime(row.createdAt)}
                            </div>
                          </TableCell>

                          <TableCell className="min-w-[160px]">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="outline" className={`text-[11px] font-semibold ${st.className}`}>
                                {st.label}
                              </Badge>
                              <span className="text-[11px] font-mono text-muted-foreground">
                                HTTP {row.statusCode}
                              </span>
                            </div>
                            {row.blockReason && (
                              <div className="text-[11px] font-mono text-rose-600 dark:text-rose-400 mt-1">
                                {row.blockReason}
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="min-w-[200px]">
                            <div className="flex items-center gap-1.5">
                              {row.sourceChannel === "WEB" || row.sourceChannel === "WEB_OAUTH" ? (
                                <Globe className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                              ) : row.sourceChannel === "MOBILE_APP" || row.sourceChannel === "MOBILE_SOCIAL" ? (
                                <Smartphone className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                              ) : (
                                <Terminal className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                              )}
                              <Badge variant="outline" className={`text-[10px] ${ch.className}`}>
                                {ch.label}
                              </Badge>
                            </div>
                            <div className="font-mono text-[11px] text-muted-foreground mt-1 truncate max-w-[240px]" title={row.endpoint}>
                              {row.endpoint}
                            </div>
                            {row.clientHint && (
                              <div className="text-[11px] text-muted-foreground truncate max-w-[240px]">
                                {row.clientHint}
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="whitespace-nowrap text-xs font-medium">
                            {row.panelRole ? ROLE_LABELS[row.panelRole] || row.panelRole : "—"}
                            {row.provider && (
                              <div className="text-[10px] uppercase text-muted-foreground mt-0.5">
                                {row.provider}
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="min-w-[180px] text-xs">
                            <div className="font-medium truncate max-w-[200px]">
                              {row.attemptedName || row.user?.name || "—"}
                            </div>
                            {(row.attemptedPhone || row.phoneCountryCode) && (
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {[row.phoneCountryCode, row.attemptedPhone].filter(Boolean).join(" ")}
                              </div>
                            )}
                            {row.attemptedEmail && (
                              <div className="text-[11px] text-muted-foreground truncate max-w-[200px]">
                                {row.attemptedEmail}
                              </div>
                            )}
                            {row.user && (
                              <div className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                                <UserCheck className="h-3 w-3" />
                                {row.user.isEmailVerified ? "Verified User" : "Unverified User"}
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="min-w-[170px] text-xs">
                            <div className="font-mono font-semibold flex items-center gap-1.5">
                              {row.ipAddress}
                              {row.isProxyOrHosting && (
                                <Badge variant="outline" className="text-[9px] px-1 py-0 bg-purple-100 text-purple-800 border-purple-200">
                                  Proxy/VPS
                                </Badge>
                              )}
                            </div>
                            <div className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                              <MapPin className="h-3 w-3 shrink-0" />
                              <span className="truncate max-w-[170px]">
                                {locParts.length > 0 ? locParts.join(", ") : "Unknown Geo"}
                              </span>
                            </div>
                            {row.isp && (
                              <div className="text-[10px] text-muted-foreground truncate max-w-[180px]" title={row.isp}>
                                {row.isp}
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="min-w-[140px] text-xs">
                            <div>{row.browserOrClient || "Unknown"}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {[row.deviceType, row.osName].filter(Boolean).join(" · ")}
                            </div>
                            <div className="flex gap-1 mt-1 flex-wrap">
                              {row.turnstilePresent && (
                                <Badge variant="outline" className="text-[9px] px-1 py-0">Turnstile</Badge>
                              )}
                              {row.hasMobileToken && (
                                <Badge variant="outline" className="text-[9px] px-1 py-0 border-indigo-300 text-indigo-700">App Token</Badge>
                              )}
                            </div>
                          </TableCell>

                          <TableCell className="text-right">
                            <Button variant="ghost" size="sm" onClick={() => setSelectedRow(row)}>
                              <Eye className="h-4 w-4 mr-1" />
                              View
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t mt-4 text-xs text-muted-foreground">
                <span>
                  Showing {(page - 1) * 25 + 1}–{Math.min(page * 25, totalCount)} of {totalCount} log(s)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-4 w-4 mr-1" />
                    Prev
                  </Button>
                  <span className="font-mono px-2">
                    Page {page} / {totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages || loading}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                    <ChevronRight className="h-4 w-4 ml-1" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Detail Inspection Modal */}
      <Dialog open={Boolean(selectedRow)} onOpenChange={(o) => !o && setSelectedRow(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {selectedRow?.status === "SUCCESS" ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              ) : selectedRow?.status === "BLOCKED" ? (
                <XCircle className="h-5 w-5 text-red-600" />
              ) : (
                <AlertTriangle className="h-5 w-5 text-amber-600" />
              )}
              Registration Attempt Forensics
            </DialogTitle>
            <DialogDescription>
              Full network, device, geo-location, and outcome details captured at registration time.
            </DialogDescription>
          </DialogHeader>

          {selectedRow && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 bg-muted/20">
                <div>
                  <span className="text-muted-foreground block">Timestamp</span>
                  <span className="font-medium">{formatDateTime(selectedRow.createdAt)}</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Outcome / HTTP</span>
                  <span className="font-semibold">
                    {selectedRow.status} (HTTP {selectedRow.statusCode}) {selectedRow.blockReason ? `· ${selectedRow.blockReason}` : ""}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Endpoint</span>
                  <span className="font-mono break-all">{selectedRow.httpMethod} {selectedRow.endpoint}</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Channel / Client Hint</span>
                  <span className="font-medium">{selectedRow.sourceChannel} ({selectedRow.clientHint || "—"})</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Panel Role / Provider</span>
                  <span className="font-medium">{selectedRow.panelRole || "—"} {selectedRow.provider ? `(${selectedRow.provider})` : ""}</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Linked User ID</span>
                  <span className="font-mono">{selectedRow.userId || "None (Blocked / Failed)"}</span>
                </div>
              </div>

              {selectedRow.errorMessage && (
                <div className="rounded-lg border border-red-200 bg-red-50/70 p-3 text-red-900 dark:bg-red-950/30 dark:border-red-900 dark:text-red-200">
                  <span className="font-semibold block mb-0.5">Server Error / Rejection Message</span>
                  <span>{selectedRow.errorMessage}</span>
                </div>
              )}

              <div className="rounded-lg border p-3 space-y-2">
                <div className="font-semibold text-sm">Submitted Input Snapshot</div>
                <div className="grid grid-cols-2 gap-2">
                  <div><span className="text-muted-foreground">Name:</span> {selectedRow.attemptedName || "—"}</div>
                  <div><span className="text-muted-foreground">Email:</span> {selectedRow.attemptedEmail || "—"}</div>
                  <div><span className="text-muted-foreground">Phone Code:</span> {selectedRow.phoneCountryCode || "—"}</div>
                  <div><span className="text-muted-foreground">Phone:</span> {selectedRow.attemptedPhone || "—"}</div>
                </div>
              </div>

              <div className="rounded-lg border p-3 space-y-2">
                <div className="font-semibold text-sm">IP & Geo Location ({selectedRow.geoSource || "unknown"})</div>
                <div className="grid grid-cols-2 gap-2">
                  <div><span className="text-muted-foreground">Client IP:</span> <span className="font-mono">{selectedRow.ipAddress}</span></div>
                  <div><span className="text-muted-foreground">Country:</span> {selectedRow.countryName || selectedRow.countryCode || "—"}</div>
                  <div><span className="text-muted-foreground">Region / City:</span> {[selectedRow.city, selectedRow.region].filter(Boolean).join(", ") || "—"}</div>
                  <div><span className="text-muted-foreground">Timezone:</span> {selectedRow.timezone || "—"}</div>
                  <div><span className="text-muted-foreground">ISP / Org:</span> {selectedRow.isp || "—"}</div>
                  <div><span className="text-muted-foreground">Hosting/Proxy/VPN:</span> {selectedRow.isProxyOrHosting === null ? "Unknown" : selectedRow.isProxyOrHosting ? "Yes (Suspicious)" : "No"}</div>
                  {selectedRow.latitude != null && selectedRow.longitude != null && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">Coordinates:</span> {selectedRow.latitude}, {selectedRow.longitude}
                    </div>
                  )}
                  {selectedRow.forwardedFor && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground block">Proxy Chain Headers:</span>
                      <span className="font-mono break-all text-[11px]">{selectedRow.forwardedFor}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border p-3 space-y-2">
                <div className="font-semibold text-sm">Device, Headers & Security Tokens</div>
                <div className="grid grid-cols-2 gap-2">
                  <div><span className="text-muted-foreground">Browser / Client:</span> {selectedRow.browserOrClient || "—"}</div>
                  <div><span className="text-muted-foreground">Device / OS:</span> {[selectedRow.deviceType, selectedRow.osName].filter(Boolean).join(" / ") || "—"}</div>
                  <div><span className="text-muted-foreground">Turnstile Present:</span> {selectedRow.turnstilePresent ? "Yes" : "No"}</div>
                  <div><span className="text-muted-foreground">Valid Mobile App Token:</span> {selectedRow.hasMobileToken ? "Yes" : "No"}</div>
                  <div><span className="text-muted-foreground">Platform / App Version:</span> {[selectedRow.platform, selectedRow.appVersion].filter(Boolean).join(" v") || "—"}</div>
                  <div><span className="text-muted-foreground">Device ID:</span> <span className="font-mono">{selectedRow.deviceId || "—"}</span></div>
                  <div className="col-span-2"><span className="text-muted-foreground">Origin / Referer:</span> {[selectedRow.origin, selectedRow.referer].filter(Boolean).join(" | ") || "—"}</div>
                  <div className="col-span-2"><span className="text-muted-foreground">Accept-Language:</span> {selectedRow.acceptLanguage || "—"}</div>
                  <div className="col-span-2">
                    <span className="text-muted-foreground block">Raw User-Agent:</span>
                    <span className="font-mono break-all text-[11px]">{selectedRow.userAgent || "—"}</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
