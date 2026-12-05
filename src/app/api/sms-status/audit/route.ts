import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { formatFullPhoneNumber } from "@/lib/twilio-sms"
import {
  fetchTwilioBalance,
  fetchTwilioMessagesWindow,
  getTwilioErrorExplanation,
  requireAdminApiSession,
  type TwilioRawMessage,
} from "@/lib/twilio-diagnostics"

const DELIVERED_STATUSES = new Set(["delivered", "sent"])
const IN_TRANSIT_STATUSES = new Set(["queued", "sending", "accepted", "scheduled", "receiving"])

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
  // Support YYYY-MM-DD cleanly across full UTC day
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T${isEnd ? "23:59:59.999" : "00:00:00.000"}Z`
    : trimmed
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

function incrementCount(map: Record<string, number>, key: string, by: number = 1) {
  map[key] = (map[key] || 0) + by
}

/**
 * GET /api/sms-status/audit
 * Admin-only bulk audit comparing DB registrations against Twilio outbound SMS logs.
 * Query params:
 * - from (YYYY-MM-DD or ISO, default: 7 days ago UTC)
 * - to (YYYY-MM-DD or ISO, default: now)
 * - days (integer 1..30, ignored if `from` is provided)
 * - role (optional UserRole filter, e.g. SELLER_HOTEL, RIDER, SELLER_PRODUCT, CUSTOMER)
 * - name (optional case-insensitive name substring, e.g. Kala)
 * - maxPages (1..25, default 15 -> up to 15,000 Twilio messages)
 * - detailsLimit (10..500, default 100)
 */
export async function GET(request: Request) {
  try {
    const unauthorized = await requireAdminApiSession()
    if (unauthorized) return unauthorized

    const { searchParams } = new URL(request.url)
    const now = new Date()

    const rawFrom = searchParams.get("from")
    const rawTo = searchParams.get("to")
    const days = parsePositiveInt(searchParams.get("days"), 7, 1, 30)
    const maxPages = parsePositiveInt(searchParams.get("maxPages"), 15, 1, 25)
    const detailsLimit = parsePositiveInt(searchParams.get("detailsLimit"), 100, 10, 500)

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

    const rawRole = searchParams.get("role")?.trim()
    let roleFilter: UserRole | undefined
    if (rawRole) {
      if (!Object.values(UserRole).includes(rawRole as UserRole)) {
        return NextResponse.json({ success: false, error: `Invalid role filter: ${rawRole}` }, { status: 400 })
      }
      roleFilter = rawRole as UserRole
    }

    const nameFilter = searchParams.get("name")?.trim() || undefined

    // 1. Fetch DB users created in [fromDate, toDate]
    const dbUsers = await prisma.user.findMany({
      where: {
        createdAt: { gte: fromDate, lte: toDate },
        ...(roleFilter ? { role: roleFilter } : {}),
        ...(nameFilter ? { name: { contains: nameFilter, mode: "insensitive" } } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        phoneCountryCode: true,
        role: true,
        isEmailVerified: true,
        emailOtpSentAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    })

    // 2. Fetch Twilio balance and outbound messages across the time window concurrently
    const [accountBalance, twilioResult] = await Promise.all([
      fetchTwilioBalance(),
      fetchTwilioMessagesWindow({
        fromDate,
        toDate,
        maxPages,
        pageSize: 1000,
        outboundOnly: true,
      }),
    ])
    const {
      configured: twilioConfigured,
      messages: twilioMessagesInWindow,
      pagesFetched,
      truncated,
      error: twilioError,
    } = twilioResult

    // 3. Index Twilio messages by E.164 recipient and build Twilio-level aggregates
    const twilioByTo = new Map<string, TwilioRawMessage[]>()
    const twilioByDigits = new Map<string, TwilioRawMessage[]>()
    const twilioByStatus: Record<string, number> = {}
    const twilioByErrorCode: Record<string, { count: number; explanation: string }> = {}
    const costByCurrency: Record<string, number> = {}
    const deliveredTwilioRaw: TwilioRawMessage[] = []

    for (const msg of twilioMessagesInWindow) {
      const status = (msg.status || "unknown").toLowerCase()
      incrementCount(twilioByStatus, status)

      if (msg.error_code !== undefined && msg.error_code !== null) {
        const codeStr = String(msg.error_code)
        if (!twilioByErrorCode[codeStr]) {
          twilioByErrorCode[codeStr] = {
            count: 0,
            explanation: getTwilioErrorExplanation(status, codeStr),
          }
        }
        twilioByErrorCode[codeStr].count += 1
      }

      if (msg.price) {
        const numericPrice = Math.abs(Number.parseFloat(msg.price))
        if (Number.isFinite(numericPrice) && numericPrice > 0) {
          const unit = msg.price_unit || "USD"
          costByCurrency[unit] = (costByCurrency[unit] || 0) + numericPrice
        }
      }

      if (DELIVERED_STATUSES.has(status)) {
        deliveredTwilioRaw.push(msg)
      }

      const toStr = (msg.to || "").trim()
      if (toStr) {
        const list = twilioByTo.get(toStr) || []
        list.push(msg)
        twilioByTo.set(toStr, list)

        const digits = toStr.replace(/\D/g, "")
        if (digits) {
          const dList = twilioByDigits.get(digits) || []
          dList.push(msg)
          twilioByDigits.set(digits, dList)
        }
      }
    }

    // Index DB users by normalized E.164 so delivered Twilio logs can show who received them
    const dbUserByE164 = new Map<string, (typeof dbUsers)[number]>()
    for (const u of dbUsers) {
      const e164 = formatFullPhoneNumber(u.phone, u.phoneCountryCode)
      if (e164 && !dbUserByE164.has(e164)) {
        dbUserByE164.set(e164, u)
      }
    }

    // 4. Reconcile every DB registration with Twilio records
    const outcomeSummary = {
      deliveredOrSent: 0,
      failedOrBlocked: 0,
      inTransit: 0,
      noTwilioRecord: 0,
      noPhone: 0,
    }

    const byRole: Record<
      string,
      {
        total: number
        deliveredOrSent: number
        failedOrBlocked: number
        inTransit: number
        noTwilioRecord: number
        emailVerified: number
      }
    > = {}

    const byNameMap = new Map<
      string,
      {
        name: string
        count: number
        roles: Set<string>
        deliveredOrSent: number
        failedOrBlocked: number
        noTwilioRecord: number
        emailVerified: number
        errorCodes: Record<string, number>
        firstAt: Date
        lastAt: Date
      }
    >()

    const byCountryCode: Record<
      string,
      {
        total: number
        deliveredOrSent: number
        failedOrBlocked: number
        noTwilioRecord: number
        errorCodes: Record<string, number>
      }
    > = {}

    const deliveredAccounts: Array<Record<string, unknown>> = []
    const failedSampleAccounts: Array<Record<string, unknown>> = []

    for (const u of dbUsers) {
      if (!byRole[u.role]) {
        byRole[u.role] = {
          total: 0,
          deliveredOrSent: 0,
          failedOrBlocked: 0,
          inTransit: 0,
          noTwilioRecord: 0,
          emailVerified: 0,
        }
      }
      byRole[u.role].total += 1
      if (u.isEmailVerified) byRole[u.role].emailVerified += 1

      const cc = u.phoneCountryCode || "UNKNOWN"
      if (!byCountryCode[cc]) {
        byCountryCode[cc] = {
          total: 0,
          deliveredOrSent: 0,
          failedOrBlocked: 0,
          noTwilioRecord: 0,
          errorCodes: {},
        }
      }
      byCountryCode[cc].total += 1

      const displayName = (u.name || "(no name)").trim() || "(no name)"
      let nameEntry = byNameMap.get(displayName)
      if (!nameEntry) {
        nameEntry = {
          name: displayName,
          count: 0,
          roles: new Set<string>(),
          deliveredOrSent: 0,
          failedOrBlocked: 0,
          noTwilioRecord: 0,
          emailVerified: 0,
          errorCodes: {},
          firstAt: u.createdAt,
          lastAt: u.createdAt,
        }
        byNameMap.set(displayName, nameEntry)
      }
      nameEntry.count += 1
      nameEntry.roles.add(u.role)
      if (u.isEmailVerified) nameEntry.emailVerified += 1
      if (u.createdAt < nameEntry.firstAt) nameEntry.firstAt = u.createdAt
      if (u.createdAt > nameEntry.lastAt) nameEntry.lastAt = u.createdAt

      const e164 = formatFullPhoneNumber(u.phone, u.phoneCountryCode)
      if (!e164) {
        outcomeSummary.noPhone += 1
        outcomeSummary.noTwilioRecord += 1
        byRole[u.role].noTwilioRecord += 1
        byCountryCode[cc].noTwilioRecord += 1
        nameEntry.noTwilioRecord += 1
        continue
      }

      const e164Digits = e164.replace(/\D/g, "")
      const allMatched = twilioByTo.get(e164) || twilioByDigits.get(e164Digits) || []

      // Prefer messages sent at/after account creation (10s skew allowed)
      const createdMinMs = u.createdAt.getTime() - 10 * 1000
      const windowMatched = allMatched.filter((m) => {
        const tsStr = m.date_created || m.date_sent
        const tsMs = tsStr ? Date.parse(tsStr) : Number.NaN
        return !Number.isFinite(tsMs) || tsMs >= createdMinMs
      })
      const msgs = windowMatched.length > 0 ? windowMatched : allMatched

      if (msgs.length === 0) {
        outcomeSummary.noTwilioRecord += 1
        byRole[u.role].noTwilioRecord += 1
        byCountryCode[cc].noTwilioRecord += 1
        nameEntry.noTwilioRecord += 1
        continue
      }

      const deliveredMsg = msgs.find((m) => DELIVERED_STATUSES.has((m.status || "").toLowerCase()))
      const pendingMsg = msgs.find((m) => IN_TRANSIT_STATUSES.has((m.status || "").toLowerCase()))

      if (deliveredMsg) {
        outcomeSummary.deliveredOrSent += 1
        byRole[u.role].deliveredOrSent += 1
        byCountryCode[cc].deliveredOrSent += 1
        nameEntry.deliveredOrSent += 1

        if (deliveredAccounts.length < detailsLimit) {
          deliveredAccounts.push({
            userId: u.id,
            name: u.name,
            role: u.role,
            phone: e164,
            email: u.email,
            isEmailVerified: u.isEmailVerified,
            createdAt: u.createdAt,
            twilioSid: deliveredMsg.sid,
            twilioStatus: deliveredMsg.status,
            price: deliveredMsg.price ? `${deliveredMsg.price} ${deliveredMsg.price_unit || ""}`.trim() : null,
            dateSent: deliveredMsg.date_sent || deliveredMsg.date_created,
          })
        }
      } else if (pendingMsg) {
        outcomeSummary.inTransit += 1
        byRole[u.role].inTransit += 1
      } else {
        const firstFailed = msgs[0]
        const errCode =
          firstFailed?.error_code !== undefined && firstFailed?.error_code !== null
            ? String(firstFailed.error_code)
            : "unknown"

        outcomeSummary.failedOrBlocked += 1
        byRole[u.role].failedOrBlocked += 1
        byCountryCode[cc].failedOrBlocked += 1
        incrementCount(byCountryCode[cc].errorCodes, errCode)
        nameEntry.failedOrBlocked += 1
        incrementCount(nameEntry.errorCodes, errCode)

        if (failedSampleAccounts.length < 25) {
          failedSampleAccounts.push({
            userId: u.id,
            name: u.name,
            role: u.role,
            phone: e164,
            createdAt: u.createdAt,
            twilioSid: firstFailed?.sid,
            twilioStatus: firstFailed?.status,
            errorCode: firstFailed?.error_code ?? null,
            explanation: getTwilioErrorExplanation(firstFailed?.status, firstFailed?.error_code),
          })
        }
      }
    }

    const topNamePatterns = Array.from(byNameMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 50)
      .map((entry) => ({
        name: entry.name,
        count: entry.count,
        roles: Array.from(entry.roles),
        deliveredOrSent: entry.deliveredOrSent,
        failedOrBlocked: entry.failedOrBlocked,
        noTwilioRecord: entry.noTwilioRecord,
        emailVerified: entry.emailVerified,
        errorCodes: entry.errorCodes,
        firstAt: entry.firstAt,
        lastAt: entry.lastAt,
      }))

    const sortedCountryCodes = Object.entries(byCountryCode)
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 60)
      .map(([countryCode, stats]) => ({ countryCode, ...stats }))

    const formattedCosts = Object.fromEntries(
      Object.entries(costByCurrency).map(([cur, sum]) => [cur, Number(sum.toFixed(4))])
    )

    const deliveredTwilioList = deliveredTwilioRaw.slice(0, detailsLimit).map((m) => {
      const toStr = (m.to || "").trim()
      const matchedUser = toStr ? dbUserByE164.get(toStr) : undefined
      return {
        sid: m.sid,
        to: m.to,
        from: m.from,
        status: m.status,
        price: m.price ? `${m.price} ${m.price_unit || ""}`.trim() : null,
        dateSent: m.date_sent || m.date_created,
        body: m.body,
        matchedUser: matchedUser
          ? {
              id: matchedUser.id,
              name: matchedUser.name,
              role: matchedUser.role,
              isEmailVerified: matchedUser.isEmailVerified,
              createdAt: matchedUser.createdAt,
            }
          : null,
      }
    })

    return NextResponse.json({
      success: true,
      timestamp: now.toISOString(),
      window: {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        roleFilter: roleFilter || null,
        nameFilter: nameFilter || null,
      },
      accountBalance,
      twilioOverview: {
        configured: twilioConfigured,
        error: twilioError,
        pagesFetched,
        truncated,
        totalMessagesInWindow: twilioMessagesInWindow.length,
        byStatus: twilioByStatus,
        byErrorCode: twilioByErrorCode,
        totalEstimatedCostByCurrency: formattedCosts,
        deliveredOrSentCount: deliveredTwilioRaw.length,
        deliveredOrSentMessages: deliveredTwilioList,
      },
      databaseUsersAudit: {
        totalAccountsInWindow: dbUsers.length,
        smsOutcomeSummary: outcomeSummary,
        byRole,
        byNamePattern: topNamePatterns,
        byPhoneCountryCode: sortedCountryCodes,
        deliveredToRegisteredUsers: deliveredAccounts,
        failedSampleAccounts,
      },
    })
  } catch (error: unknown) {
    console.error("[SMS Status Audit Route Error]:", error)
    const msg = error instanceof Error ? error.message : "Failed to run SMS audit."
    return NextResponse.json({ success: false, error: msg }, { status: 500 })
  }
}
