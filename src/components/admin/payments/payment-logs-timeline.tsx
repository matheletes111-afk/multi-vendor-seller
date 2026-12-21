"use client"

import React, { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { format } from "date-fns"
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  Webhook,
  XCircle,
} from "lucide-react"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"

export interface PaymentLogEntry {
  id: string
  paymentSection: string
  correlationKey: string
  entityId: string | null
  entityRef: string | null
  orderId: string | null
  foodOrderId: string | null
  hotelBookingId: string | null
  sellerAdId: string | null
  subscriptionPurchaseId: string | null
  payoutRequestId: string | null
  userId: string | null
  gateway: string
  subMethod: string | null
  eventType: string
  status: string
  previousStatus: string | null
  source: string
  channel: string | null
  amount: number | null
  currency: string
  payerPhone: string | null
  payerEmail: string | null
  gatewayTxnId: string | null
  gatewayFtxnId: string | null
  flotOrderId: string | null
  flotInternalOrderId: string | null
  flotRequestId: string | null
  omOrderId?: string | null
  omPayToken?: string | null
  omTxnId?: string | null
  httpStatus: number | null
  gatewayStatusCode: string | null
  durationMs: number | null
  message: string | null
  errorReason: string | null
  requestPayload: unknown
  responsePayload: unknown
  ipAddress: string | null
  userAgent: string | null
  createdAt: string
  user?: {
    id: string
    name: string | null
    email: string | null
    phone: string | null
    role?: string | null
  } | null
}

interface PaymentLogsTimelineProps {
  paymentSection?:
    | "ORDER"
    | "FOOD_ORDER"
    | "HOTEL_BOOKING"
    | "SELLER_AD"
    | "SUBSCRIPTION"
    | "PAYOUT"
  entityId?: string | null
  correlationKey?: string | null
  gatewayTxnId?: string | null
  gatewayFtxnId?: string | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
  preloadedLogs?: PaymentLogEntry[]
  title?: string
  compact?: boolean
  showHeaderRefresh?: boolean
  showConsoleLink?: boolean
  searchFallback?: string | null
}

export function getEventStyle(eventType: string, status: string) {
  const upperEvent = (eventType || "").toUpperCase()
  const upperStatus = (status || "").toUpperCase()

  if (
    upperEvent === "COMPLETED" ||
    upperEvent === "LATE_RECOVERY" ||
    upperEvent === "DISBURSED" ||
    upperStatus === "COMPLETED" ||
    upperStatus === "ACTIVE" ||
    upperStatus === "QUEUED" ||
    upperStatus === "DISBURSED"
  ) {
    return {
      dotBg: "bg-emerald-500",
      badgeClass:
        "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800",
      icon: CheckCircle2,
    }
  }

  if (
    upperEvent === "GATEWAY_REJECTED" ||
    upperEvent === "FAILED" ||
    upperEvent === "UNMATCHED_CALLBACK" ||
    upperStatus === "FAILED" ||
    upperStatus === "ERROR"
  ) {
    return {
      dotBg: "bg-rose-500",
      badgeClass:
        "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800",
      icon: XCircle,
    }
  }

  if (upperEvent === "CANCELLED" || upperStatus === "CANCELLED") {
    return {
      dotBg: "bg-slate-400",
      badgeClass:
        "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
      icon: AlertTriangle,
    }
  }

  if (upperEvent === "CALLBACK_RECEIVED" || upperEvent === "WEBHOOK_RECEIVED") {
    return {
      dotBg: "bg-indigo-500",
      badgeClass:
        "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800",
      icon: Webhook,
    }
  }

  return {
    dotBg: "bg-amber-500",
    badgeClass:
      "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
    icon: Clock,
  }
}

export function formatEventLabel(eventType: string) {
  return eventType.replace(/_/g, " ")
}

export function PaymentLogsTimeline({
  paymentSection,
  entityId,
  correlationKey,
  gatewayTxnId,
  gatewayFtxnId,
  flotOrderId,
  omOrderId,
  omTxnId,
  preloadedLogs,
  title = "Payment Audit Timeline",
  compact = false,
  showHeaderRefresh = true,
  showConsoleLink = true,
  searchFallback,
}: PaymentLogsTimelineProps) {
  const [logs, setLogs] = useState<PaymentLogEntry[]>(preloadedLogs || [])
  const [loading, setLoading] = useState(!preloadedLogs)
  const [error, setError] = useState<string | null>(null)
  const [expandedPayloads, setExpandedPayloads] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (preloadedLogs) {
      setLogs(preloadedLogs)
      setLoading(false)
    }
  }, [preloadedLogs])

  const fetchLogs = useCallback(async () => {
    if (preloadedLogs && !entityId && !correlationKey) return
    if (!entityId && !correlationKey && !gatewayTxnId && !gatewayFtxnId && !flotOrderId && !omOrderId && !omTxnId) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams()
      if (paymentSection) qs.set("paymentSection", paymentSection)
      if (entityId) qs.set("entityId", entityId)
      if (correlationKey) qs.set("correlationKey", correlationKey)
      if (gatewayTxnId) qs.set("gatewayTxnId", gatewayTxnId)
      if (gatewayFtxnId) qs.set("gatewayFtxnId", gatewayFtxnId)
      if (flotOrderId) qs.set("flotOrderId", flotOrderId)
      if (omOrderId) qs.set("omOrderId", omOrderId)
      if (omTxnId) qs.set("omTxnId", omTxnId)

      const res = await fetch(`/api/admin/payment-logs?${qs.toString()}`, {
        cache: "no-store",
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to load payment logs")
      }
      setLogs(Array.isArray(json.logs) ? json.logs : [])
    } catch (err: any) {
      setError(err?.message || "Could not load payment logs")
    } finally {
      setLoading(false)
    }
  }, [
    preloadedLogs,
    paymentSection,
    entityId,
    correlationKey,
    gatewayTxnId,
    gatewayFtxnId,
    flotOrderId,
    omOrderId,
    omTxnId,
  ])

  useEffect(() => {
    if (!preloadedLogs) {
      fetchLogs()
    }
  }, [preloadedLogs, fetchLogs])

  const togglePayload = (id: string) => {
    setExpandedPayloads((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const consoleSearchQuery =
    searchFallback ||
    entityId ||
    correlationKey ||
    logs[0]?.entityRef ||
    logs[0]?.omTxnId ||
    logs[0]?.omOrderId ||
    logs[0]?.gatewayFtxnId ||
    logs[0]?.flotOrderId ||
    ""

  return (
    <div
      className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ${
        compact ? "p-3.5" : "p-5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <Activity className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {title}
              </h3>
              <Badge variant="outline" className="text-[11px] font-medium">
                {logs.length} {logs.length === 1 ? "event" : "events"}
              </Badge>
            </div>
            {logs[0]?.correlationKey && (
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                {logs[0].correlationKey}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {showHeaderRefresh && !preloadedLogs && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fetchLogs}
              disabled={loading}
              className="h-7 px-2.5 text-xs gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          )}
          {showConsoleLink && consoleSearchQuery && (
            <Link
              href={`/admin/payment-logs?search=${encodeURIComponent(consoleSearchQuery)}`}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 transition-colors"
            >
              Full Console
              <ExternalLink className="h-3 w-3" />
            </Link>
          )}
        </div>
      </div>

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
          <RefreshCw className="h-4 w-4 animate-spin text-indigo-500" />
          Loading connected payment logs...
        </div>
      ) : error ? (
        <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          No payment lifecycle events logged yet for this record. Events initiated from now on
          (prompts, gateway responses, polls, callbacks, webhooks, and failures) will appear here.
        </div>
      ) : (
        <div className="relative pl-5 space-y-3 before:content-[''] before:absolute before:left-[9px] before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-200 dark:before:bg-slate-800">
          {logs.map((log, index) => {
            const style = getEventStyle(log.eventType, log.status)
            const IconComponent = style.icon
            const isExpanded = Boolean(expandedPayloads[log.id])
            const hasPayloads =
              log.requestPayload !== null ||
              log.responsePayload !== null ||
              Boolean(log.ipAddress) ||
              Boolean(log.userAgent)

            return (
              <div key={log.id} className="relative">
                <span
                  className={`absolute -left-5 top-1.5 h-4 w-4 rounded-full ${style.dotBg} ring-4 ring-white dark:ring-slate-900 flex items-center justify-center`}
                >
                  <IconComponent className="h-2.5 w-2.5 text-white" />
                </span>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-mono text-slate-400">
                        #{index + 1}
                      </span>
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-semibold px-2 py-0.5 border ${style.badgeClass}`}
                      >
                        {formatEventLabel(log.eventType)}
                      </Badge>
                      <Badge
                        variant="outline"
                        className="text-[10px] font-medium px-2 py-0.5 bg-white dark:bg-slate-900"
                      >
                        {log.gateway}
                        {log.subMethod ? ` · ${log.subMethod}` : ""}
                      </Badge>
                      {log.previousStatus && log.previousStatus !== log.status ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          <span className="text-slate-400">{log.previousStatus}</span>
                          <ArrowRight className="h-3 w-3 text-slate-400" />
                          <span className="font-semibold">{log.status}</span>
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                          {log.status}
                        </span>
                      )}
                      {log.channel && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
                          {log.channel}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {typeof log.durationMs === "number" && (
                        <span className="font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-1.5 py-0.5 rounded text-[10px]">
                          {log.durationMs}ms
                        </span>
                      )}
                      <span>
                        {format(new Date(log.createdAt), "dd MMM yyyy, hh:mm:ss a")}
                      </span>
                    </div>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="text-slate-700 dark:text-slate-200">
                      <span className="font-medium text-slate-500 dark:text-slate-400">
                        {log.source}:{" "}
                      </span>
                      <span>{log.message || "Recorded payment state event"}</span>
                    </div>
                    {typeof log.amount === "number" && (
                      <span className="font-semibold text-slate-800 dark:text-slate-100 text-xs">
                        {log.currency} {log.amount.toFixed(2)}
                      </span>
                    )}
                  </div>

                  {log.errorReason && (
                    <div className="mt-2 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 px-2.5 py-1.5 text-xs text-rose-700 dark:text-rose-300">
                      <span className="font-semibold">Error: </span>
                      {log.errorReason}
                    </div>
                  )}

                  {(log.gatewayTxnId ||
                    log.gatewayFtxnId ||
                    log.flotOrderId ||
                    log.flotRequestId ||
                    log.omOrderId ||
                    log.omPayToken ||
                    log.omTxnId ||
                    log.gatewayStatusCode ||
                    log.payerPhone ||
                    log.httpStatus) && (
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 font-mono">
                      {log.payerPhone && <span>Phone: {log.payerPhone}</span>}
                      {log.gatewayFtxnId && <span>FTXN: {log.gatewayFtxnId}</span>}
                      {log.gatewayTxnId && <span>Txn: {log.gatewayTxnId}</span>}
                      {log.flotOrderId && <span>FloatOrder: {log.flotOrderId}</span>}
                      {log.flotRequestId && <span>FloatReq: {log.flotRequestId}</span>}
                      {log.omOrderId && <span>OM Order: {log.omOrderId}</span>}
                      {log.omTxnId && <span>OM Txn: {log.omTxnId}</span>}
                      {log.omPayToken && <span>OM Token: {log.omPayToken.slice(0, 12)}…</span>}
                      {log.gatewayStatusCode && (
                        <span>Code: {log.gatewayStatusCode}</span>
                      )}
                      {log.httpStatus != null && <span>HTTP: {log.httpStatus}</span>}
                    </div>
                  )}

                  {hasPayloads && (
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() => togglePayload(log.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <Code2 className="h-3 w-3" />
                        {isExpanded ? "Hide Gateway Payloads" : "Inspect Gateway Payloads & Client Info"}
                      </button>

                      {isExpanded && (
                        <div className="mt-2 space-y-2 text-[11px]">
                          {(log.ipAddress || log.userAgent) && (
                            <div className="rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2 font-mono text-slate-600 dark:text-slate-400 break-all">
                              {log.ipAddress && <div>IP: {log.ipAddress}</div>}
                              {log.userAgent && <div>UA: {log.userAgent}</div>}
                            </div>
                          )}
                          {log.requestPayload !== null &&
                            log.requestPayload !== undefined && (
                              <div>
                                <div className="font-semibold text-slate-500 mb-1">
                                  Request Payload
                                </div>
                                <pre className="rounded bg-slate-900 text-slate-100 p-2.5 overflow-x-auto max-h-56 text-[11px] leading-relaxed">
                                  {JSON.stringify(log.requestPayload, null, 2)}
                                </pre>
                              </div>
                            )}
                          {log.responsePayload !== null &&
                            log.responsePayload !== undefined && (
                              <div>
                                <div className="font-semibold text-slate-500 mb-1">
                                  Gateway / Response Payload
                                </div>
                                <pre className="rounded bg-slate-900 text-slate-100 p-2.5 overflow-x-auto max-h-56 text-[11px] leading-relaxed">
                                  {JSON.stringify(log.responsePayload, null, 2)}
                                </pre>
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
