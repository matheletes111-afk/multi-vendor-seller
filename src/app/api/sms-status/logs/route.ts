import { NextResponse } from "next/server"
import { normalizePhoneNumber } from "@/lib/twilio-sms"
import {
  fetchTwilioBalance,
  fetchTwilioMessagesWindow,
  fetchTwilioUsageRecords,
  getTwilioErrorExplanation,
  requireAdminApiSession,
} from "@/lib/twilio-diagnostics"

function parsePositiveInt(val: string | null, fallback: number, min: number, max: number): number {
  if (!val) return fallback
  const n = Number.parseInt(val, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function parseDateParam(val: string | null, isEnd: boolean): Date | null {
  if (!val) return null
  const trimmed = val.trim()
  if (!trimmed) return null
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T${isEnd ? "23:59:59.999" : "00:00:00.000"}Z`
    : trimmed
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

function toUtcDateStr(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * GET /api/sms-status/logs
 * Admin-only endpoint returning live Twilio Balance, Usage summary, and SMS message logs.
 * Query params:
 * - from (YYYY-MM-DD or ISO, default: 7 days ago UTC)
 * - to (YYYY-MM-DD or ISO, default: now)
 * - days (integer 1..30, default 7)
 * - status (optional: delivered, sent, failed, undelivered, queued, etc.)
 * - errorCode (optional: e.g. 21408, 30453, 30034)
 * - phone / toNumber (optional phone filter, normalized to E.164)
 * - countryCode (default +232 if phone has no leading +)
 * - limit (1..1000, default 100)
 */
export async function GET(request: Request) {
  try {
    const unauthorized = await requireAdminApiSession()
    if (unauthorized) return unauthorized

    const { searchParams } = new URL(request.url)
    const now = new Date()
    const days = parsePositiveInt(searchParams.get("days"), 7, 1, 30)
    const limit = parsePositiveInt(searchParams.get("limit"), 100, 1, 1000)

    const rawFrom = searchParams.get("from")
    const rawTo = searchParams.get("to")

    let fromDate: Date
    if (rawFrom) {
      const parsed = parseDateParam(rawFrom, false)
      if (!parsed) {
        return NextResponse.json({ success: false, error: "Invalid `from` date parameter." }, { status: 400 })
      }
      fromDate = parsed
    } else {
      const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
      start.setUTCHours(0, 0, 0, 0)
      fromDate = start
    }

    let toDate: Date
    if (rawTo) {
      const parsed = parseDateParam(rawTo, true)
      if (!parsed) {
        return NextResponse.json({ success: false, error: "Invalid `to` date parameter." }, { status: 400 })
      }
      toDate = parsed
    } else {
      toDate = now
    }

    const statusFilter = searchParams.get("status")?.trim().toLowerCase() || ""
    const errorCodeFilter = searchParams.get("errorCode")?.trim() || ""
    const rawPhone =
      searchParams.get("phone") ||
      searchParams.get("toNumber") ||
      searchParams.get("number") ||
      ""
    const countryCode = searchParams.get("countryCode") || "+232"
    const normalizedPhoneFilter = rawPhone.trim()
      ? normalizePhoneNumber(rawPhone.trim(), countryCode)
      : undefined

    const todayStr = toUtcDateStr(now)
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

    // Fetch balance, usage summaries, and logs concurrently
    const [balance, usageToday, usageThisMonth, usageWindow, msgResult] = await Promise.all([
      fetchTwilioBalance(),
      fetchTwilioUsageRecords(todayStr, todayStr),
      fetchTwilioUsageRecords(toUtcDateStr(monthStart), todayStr),
      fetchTwilioUsageRecords(toUtcDateStr(fromDate), toUtcDateStr(toDate)),
      fetchTwilioMessagesWindow({
        fromDate,
        toDate,
        toFilter: normalizedPhoneFilter,
        pageSize: 1000,
        maxPages: 5,
        outboundOnly: true,
        // When filtering by status/errorCode, scan more before slicing to `limit`
        maxMessages: statusFilter || errorCodeFilter ? 5000 : limit,
      }),
    ])

    const filteredMessages = msgResult.messages.filter((m) => {
      if (statusFilter && (m.status || "").toLowerCase() !== statusFilter) return false
      if (errorCodeFilter && String(m.error_code ?? "") !== errorCodeFilter) return false
      return true
    })

    const byStatus: Record<string, number> = {}
    const byErrorCode: Record<string, { count: number; explanation: string }> = {}
    for (const m of filteredMessages) {
      const st = (m.status || "unknown").toLowerCase()
      byStatus[st] = (byStatus[st] || 0) + 1
      if (m.error_code !== undefined && m.error_code !== null) {
        const ec = String(m.error_code)
        if (!byErrorCode[ec]) {
          byErrorCode[ec] = { count: 0, explanation: getTwilioErrorExplanation(st, ec) }
        }
        byErrorCode[ec].count += 1
      }
    }

    const logs = filteredMessages.slice(0, limit).map((m) => ({
      sid: m.sid,
      dateCreated: m.date_created || null,
      dateSent: m.date_sent || m.date_created || null,
      status: m.status,
      direction: m.direction || "outbound-api",
      to: m.to,
      from: m.from,
      numSegments: m.num_segments || null,
      price: m.price ? `${m.price} ${m.price_unit || "USD"}` : null,
      errorCode: m.error_code ?? null,
      errorMessage: m.error_message ?? null,
      explanation: getTwilioErrorExplanation(m.status, m.error_code),
      body: m.body || null,
    }))

    return NextResponse.json({
      success: true,
      timestamp: now.toISOString(),
      filters: {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        status: statusFilter || null,
        errorCode: errorCodeFilter || null,
        phone: normalizedPhoneFilter || null,
        limit,
      },
      accountBalance: balance,
      usageSummary: {
        today: usageToday,
        thisMonth: usageThisMonth,
        selectedWindow: usageWindow,
      },
      logsSummary: {
        configured: msgResult.configured,
        error: msgResult.error,
        pagesFetched: msgResult.pagesFetched,
        truncated: msgResult.truncated || filteredMessages.length > limit,
        totalMatchedInFetch: filteredMessages.length,
        returnedCount: logs.length,
        byStatus,
        byErrorCode,
      },
      logs,
    })
  } catch (error: unknown) {
    console.error("[SMS Logs Route Error]:", error)
    const msg = error instanceof Error ? error.message : "Failed to fetch Twilio balance and SMS logs."
    return NextResponse.json({ success: false, error: msg }, { status: 500 })
  }
}
