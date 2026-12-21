import { NextResponse } from "next/server"
import { PaymentGateway, PaymentLogEventType, PaymentSection, Prisma } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canAccessModule, isSuperAdmin } from "@/lib/rbac"
import { getPaymentLogsForEntity } from "@/lib/payment-logger"

export const dynamic = "force-dynamic"

const VALID_SECTIONS = new Set<string>(Object.values(PaymentSection))
const VALID_GATEWAYS = new Set<string>(Object.values(PaymentGateway))
const VALID_EVENT_TYPES = new Set<string>(Object.values(PaymentLogEventType))

const GATEWAY_FILTER_ALIASES: Record<string, PaymentGateway> = {
  COUPON_100: "COUPON",
  COUPON_100_PERCENT: "COUPON",
  INTERNAL_PAYOUT: "BANK_PAYOUT",
  PAYOUT_DISBURSEMENT: "BANK_PAYOUT",
  CARD: "STRIPE",
  APPLE: "APPLE_IAP",
  IAP: "APPLE_IAP",
  FLOT: "FLOAT",
  AFRI_MONEY: "AFRIMONEY",
  ORANGEMONEY: "ORANGE_MONEY",
  ORANGE: "ORANGE_MONEY",
  OM: "ORANGE_MONEY",
  CASH_ON_DELIVERY: "COD",
  FREE: "ADMIN_GRANT",
  FREE_TRIAL: "ADMIN_GRANT",
  GO_LIVE_FREE_PERIOD: "ADMIN_GRANT",
}

function buildStatusCondition(statusParam: string): Prisma.PaymentLogWhereInput | null {
  if (!statusParam || statusParam === "ALL") return null
  if (statusParam === "FAILED_OR_REJECTED") {
    return {
      OR: [
        { status: { in: ["FAILED", "ERROR", "CANCELLED"] } },
        { eventType: { in: ["FAILED", "GATEWAY_REJECTED", "UNMATCHED_CALLBACK", "CANCELLED"] } },
      ],
    }
  }
  if (statusParam === "PENDING") {
    return { status: { in: ["PENDING", "HOLD", "HOLD_PENDING"] } }
  }
  if (statusParam === "COMPLETED") {
    return { status: { in: ["COMPLETED", "ACTIVE", "QUEUED"] } }
  }
  return { status: statusParam }
}

function matchesLatestStatus(
  latest: { status: string; eventType: PaymentLogEventType } | undefined,
  statusParam: string
): boolean {
  if (!statusParam || statusParam === "ALL") return true
  if (!latest) return false
  if (statusParam === "FAILED_OR_REJECTED") {
    return (
      ["FAILED", "ERROR", "CANCELLED"].includes(latest.status) ||
      ["FAILED", "GATEWAY_REJECTED", "UNMATCHED_CALLBACK", "CANCELLED"].includes(latest.eventType)
    )
  }
  if (statusParam === "PENDING") {
    return ["PENDING", "HOLD", "HOLD_PENDING"].includes(latest.status)
  }
  if (statusParam === "COMPLETED") {
    return ["COMPLETED", "ACTIVE", "QUEUED"].includes(latest.status)
  }
  return latest.status === statusParam
}

function parsePositiveInt(val: string | null, fallback: number, min: number, max: number): number {
  if (!val) return fallback
  const n = Number.parseInt(val, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function csvEscape(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val)
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function canViewEntityLogs(user: any, section?: string | null): boolean {
  if (canAccessModule(user, "payment-logs")) return true
  if (!section) return false
  switch (section) {
    case "ORDER":
      return canAccessModule(user, "orders") || canAccessModule(user, "all-sellers")
    case "FOOD_ORDER":
      return canAccessModule(user, "restaurant-orders") || canAccessModule(user, "restaurant-sellers")
    case "HOTEL_BOOKING":
      return canAccessModule(user, "bookings") || canAccessModule(user, "hotel-sellers")
    case "SELLER_AD":
      return canAccessModule(user, "seller-ads")
    case "SUBSCRIPTION":
      return (
        canAccessModule(user, "subscriptions") ||
        canAccessModule(user, "all-sellers") ||
        canAccessModule(user, "sellers") ||
        canAccessModule(user, "hotel-sellers") ||
        canAccessModule(user, "restaurant-sellers")
      )
    case "PAYOUT":
      return canAccessModule(user, "payouts") || canAccessModule(user, "bookings")
    default:
      return false
  }
}

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const entityId = searchParams.get("entityId")?.trim() || null
    const correlationKeyParam = searchParams.get("correlationKey")?.trim() || null
    const gatewayTxnIdParam = searchParams.get("gatewayTxnId")?.trim() || null
    const gatewayFtxnIdParam = searchParams.get("gatewayFtxnId")?.trim() || null
    const flotOrderIdParam = searchParams.get("flotOrderId")?.trim() || null
    const omOrderIdParam = searchParams.get("omOrderId")?.trim() || null
    const omTxnIdParam = searchParams.get("omTxnId")?.trim() || null
    const sectionParam = searchParams.get("paymentSection")?.trim().toUpperCase() || null
    const validSection =
      sectionParam && sectionParam !== "ALL" && VALID_SECTIONS.has(sectionParam)
        ? (sectionParam as PaymentSection)
        : undefined

    // Mode 1: Entity timeline lookup for section detail pages or drawer
    if (
      entityId ||
      correlationKeyParam ||
      gatewayTxnIdParam ||
      gatewayFtxnIdParam ||
      flotOrderIdParam ||
      omOrderIdParam ||
      omTxnIdParam
    ) {
      if (!canViewEntityLogs(session.user, validSection || null)) {
        return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
      }

      const logs = await getPaymentLogsForEntity({
        paymentSection: validSection,
        entityId,
        correlationKey: correlationKeyParam,
        gatewayTxnId: gatewayTxnIdParam,
        gatewayFtxnId: gatewayFtxnIdParam,
        flotOrderId: flotOrderIdParam,
        omOrderId: omOrderIdParam,
        omTxnId: omTxnIdParam,
      })

      return NextResponse.json({
        success: true,
        mode: "entity",
        correlationKey: logs[0]?.correlationKey || correlationKeyParam || null,
        logs,
        totalEvents: logs.length,
      })
    }

    // Mode 2: Master Payment Logs Console
    if (!canAccessModule(session.user, "payment-logs")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    }

    const view = searchParams.get("view")?.trim().toLowerCase() === "events" ? "events" : "grouped"
    const page = parsePositiveInt(searchParams.get("page"), 1, 1, 10000)
    const pageSize = parsePositiveInt(searchParams.get("pageSize"), 25, 10, 100)
    const format = searchParams.get("format")?.trim().toLowerCase()

    const gatewayParam = searchParams.get("gateway")?.trim().toUpperCase() || "ALL"
    const eventTypeParam = searchParams.get("eventType")?.trim().toUpperCase() || "ALL"
    const statusParam = searchParams.get("status")?.trim().toUpperCase() || "ALL"
    const channelParam = searchParams.get("channel")?.trim().toUpperCase() || "ALL"
    const search = (searchParams.get("search") || searchParams.get("query") || "").trim()
    const daysParam = searchParams.get("days")?.trim().toUpperCase() || "30"

    let sinceDate: Date | null = null
    if (daysParam !== "ALL") {
      const daysNum = Number.parseInt(daysParam, 10)
      const validDays = Number.isFinite(daysNum) && daysNum > 0 && daysNum <= 365 ? daysNum : 30
      sinceDate = new Date(Date.now() - validDays * 24 * 60 * 60 * 1000)
    }

    const dateWhere: Prisma.PaymentLogWhereInput = sinceDate
      ? { createdAt: { gte: sinceDate } }
      : {}

    const filterConditions: Prisma.PaymentLogWhereInput[] = []
    if (sinceDate) filterConditions.push({ createdAt: { gte: sinceDate } })

    if (validSection) {
      filterConditions.push({ paymentSection: validSection })
    }
    if (gatewayParam !== "ALL") {
      const resolvedGateway = VALID_GATEWAYS.has(gatewayParam)
        ? (gatewayParam as PaymentGateway)
        : GATEWAY_FILTER_ALIASES[gatewayParam] || null
      if (resolvedGateway && VALID_GATEWAYS.has(resolvedGateway)) {
        filterConditions.push({ gateway: resolvedGateway })
      }
    }
    if (eventTypeParam !== "ALL" && VALID_EVENT_TYPES.has(eventTypeParam)) {
      filterConditions.push({ eventType: eventTypeParam as PaymentLogEventType })
    }
    const statusCondition = buildStatusCondition(statusParam)
    if (channelParam !== "ALL") {
      filterConditions.push({ channel: channelParam })
    }
    if (search) {
      filterConditions.push({
        OR: [
          { correlationKey: { contains: search, mode: "insensitive" } },
          { entityId: { contains: search, mode: "insensitive" } },
          { entityRef: { contains: search, mode: "insensitive" } },
          { gatewayTxnId: { contains: search, mode: "insensitive" } },
          { gatewayFtxnId: { contains: search, mode: "insensitive" } },
          { flotOrderId: { contains: search, mode: "insensitive" } },
          { flotInternalOrderId: { contains: search, mode: "insensitive" } },
          { flotRequestId: { contains: search, mode: "insensitive" } },
          { omOrderId: { contains: search, mode: "insensitive" } },
          { omPayToken: { contains: search, mode: "insensitive" } },
          { omTxnId: { contains: search, mode: "insensitive" } },
          { payerPhone: { contains: search, mode: "insensitive" } },
          { payerEmail: { contains: search, mode: "insensitive" } },
          { message: { contains: search, mode: "insensitive" } },
          { errorReason: { contains: search, mode: "insensitive" } },
          { source: { contains: search, mode: "insensitive" } },
          { user: { name: { contains: search, mode: "insensitive" } } },
          { user: { email: { contains: search, mode: "insensitive" } } },
          { user: { phone: { contains: search, mode: "insensitive" } } },
        ],
      })
    }

    const baseWhere: Prisma.PaymentLogWhereInput =
      filterConditions.length > 0 ? { AND: filterConditions } : {}
    const eventFilterConditions = statusCondition
      ? [...filterConditions, statusCondition]
      : filterConditions
    const where: Prisma.PaymentLogWhereInput =
      eventFilterConditions.length > 0 ? { AND: eventFilterConditions } : {}

    if (format === "csv") {
      const exportRows = await prisma.paymentLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 5000,
        include: {
          user: { select: { name: true, email: true, phone: true } },
        },
      })

      const header = [
        "Timestamp",
        "Correlation Key",
        "Section",
        "Entity ID",
        "Reference",
        "Gateway",
        "SubMethod",
        "Event Type",
        "Status",
        "Previous Status",
        "Source",
        "Channel",
        "Amount",
        "Currency",
        "Payer Phone",
        "Payer Email",
        "User Name",
        "Gateway Txn ID",
        "Gateway Ftxn ID",
        "Float Order ID",
        "Float Request ID",
        "OM Order ID",
        "OM Txn ID",
        "Gateway Code",
        "HTTP Status",
        "Duration (ms)",
        "Message",
        "Error Reason",
      ]

      const lines = [header.map(csvEscape).join(",")]
      for (const r of exportRows) {
        lines.push(
          [
            r.createdAt.toISOString(),
            r.correlationKey,
            r.paymentSection,
            r.entityId,
            r.entityRef,
            r.gateway,
            r.subMethod,
            r.eventType,
            r.status,
            r.previousStatus,
            r.source,
            r.channel,
            r.amount,
            r.currency,
            r.payerPhone,
            r.payerEmail,
            r.user?.name,
            r.gatewayTxnId,
            r.gatewayFtxnId,
            r.flotOrderId,
            r.flotRequestId,
            r.omOrderId,
            r.omTxnId,
            r.gatewayStatusCode,
            r.httpStatus,
            r.durationMs,
            r.message,
            r.errorReason,
          ]
            .map(csvEscape)
            .join(",")
        )
      }

      return new NextResponse(lines.join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="payment-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      })
    }

    const [sectionGroups, statusGroups, gatewayGroups, eventTypeGroups, totalAllEvents] =
      await Promise.all([
        prisma.paymentLog.groupBy({
          by: ["paymentSection"],
          where: dateWhere,
          _count: { _all: true },
        }),
        prisma.paymentLog.groupBy({
          by: ["status"],
          where: dateWhere,
          _count: { _all: true },
        }),
        prisma.paymentLog.groupBy({
          by: ["gateway"],
          where: dateWhere,
          _count: { _all: true },
        }),
        prisma.paymentLog.groupBy({
          by: ["eventType"],
          where: dateWhere,
          _count: { _all: true },
        }),
        prisma.paymentLog.count({ where: dateWhere }),
      ])

    const sectionCounts: Record<string, number> = {}
    for (const g of sectionGroups) sectionCounts[g.paymentSection] = g._count._all

    const statusCounts: Record<string, number> = {}
    for (const g of statusGroups) statusCounts[g.status] = g._count._all

    const gatewayCounts: Record<string, number> = {}
    for (const g of gatewayGroups) gatewayCounts[g.gateway] = g._count._all

    const eventTypeCounts: Record<string, number> = {}
    for (const g of eventTypeGroups) eventTypeCounts[g.eventType] = g._count._all

    const kpis = {
      totalEvents: totalAllEvents,
      completedCount:
        (eventTypeCounts["COMPLETED"] || 0) +
        (eventTypeCounts["LATE_RECOVERY"] || 0) +
        (eventTypeCounts["DISBURSED"] || 0),
      failedOrRejectedCount:
        (eventTypeCounts["FAILED"] || 0) +
        (eventTypeCounts["GATEWAY_REJECTED"] || 0),
      cancelledCount: eventTypeCounts["CANCELLED"] || 0,
      holdPendingCount: eventTypeCounts["HOLD_PENDING"] || 0,
      unmatchedCount: eventTypeCounts["UNMATCHED_CALLBACK"] || 0,
      lateRecoveryCount: eventTypeCounts["LATE_RECOVERY"] || 0,
      sectionCounts,
      statusCounts,
      gatewayCounts,
      eventTypeCounts,
    }

    if (view === "events") {
      const [totalCount, logs] = await Promise.all([
        prisma.paymentLog.count({ where }),
        prisma.paymentLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: {
            user: {
              select: { id: true, name: true, email: true, phone: true, role: true },
            },
          },
        }),
      ])

      return NextResponse.json({
        success: true,
        view: "events",
        kpis,
        logs,
        pagination: {
          page,
          pageSize,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
        },
      })
    }

    // Grouped view (1 payment transaction -> N connected events)
    const matchedMetaRows = await prisma.paymentLog.findMany({
      where: baseWhere,
      orderBy: { createdAt: "desc" },
      take: 8000,
      select: {
        correlationKey: true,
        createdAt: true,
      },
    })

    const candidateKeys: string[] = []
    const seenKeys = new Set<string>()
    for (const row of matchedMetaRows) {
      if (!seenKeys.has(row.correlationKey)) {
        seenKeys.add(row.correlationKey)
        candidateKeys.push(row.correlationKey)
      }
    }

    let orderedKeys = candidateKeys
    if (statusParam !== "ALL" && candidateKeys.length > 0) {
      const latestByKey = new Map<string, { status: string; eventType: PaymentLogEventType }>()
      for (let i = 0; i < candidateKeys.length; i += 1000) {
        const chunk = candidateKeys.slice(i, i + 1000)
        const rows = await prisma.paymentLog.findMany({
          where: { correlationKey: { in: chunk } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            correlationKey: true,
            status: true,
            eventType: true,
          },
        })
        for (const r of rows) {
          if (!latestByKey.has(r.correlationKey)) {
            latestByKey.set(r.correlationKey, r)
          }
        }
      }
      orderedKeys = candidateKeys.filter((key) =>
        matchesLatestStatus(latestByKey.get(key), statusParam)
      )
    }

    const totalGroups = orderedKeys.length
    const skip = (page - 1) * pageSize
    const pageKeys = orderedKeys.slice(skip, skip + pageSize)

    const connectedEvents =
      pageKeys.length > 0
        ? await prisma.paymentLog.findMany({
            where: { correlationKey: { in: pageKeys } },
            orderBy: { createdAt: "asc" },
            include: {
              user: {
                select: { id: true, name: true, email: true, phone: true, role: true },
              },
            },
          })
        : []

    const eventsByKey = new Map<string, typeof connectedEvents>()
    for (const ev of connectedEvents) {
      const bucket = eventsByKey.get(ev.correlationKey)
      if (bucket) {
        bucket.push(ev)
      } else {
        eventsByKey.set(ev.correlationKey, [ev])
      }
    }

    const groups = pageKeys
      .map((key) => {
        const events = eventsByKey.get(key) || []
        if (events.length === 0) return null
        const first = events[0]
        const latest = events[events.length - 1]
        const nonPollLatest =
          [...events].reverse().find((e) => e.eventType !== "POLL_CHECK") || latest
        const firstError = [...events].reverse().find((e) => e.errorReason)?.errorReason || null
        const reversedEvents = [...events].reverse()
        const firstTxn = reversedEvents.find((e) => e.gatewayTxnId)?.gatewayTxnId || null
        const firstFtxn = reversedEvents.find((e) => e.gatewayFtxnId)?.gatewayFtxnId || null
        const firstFlotOrder = reversedEvents.find((e) => e.flotOrderId)?.flotOrderId || null
        const firstOmOrder = reversedEvents.find((e) => e.omOrderId)?.omOrderId || null
        const firstOmTxn = reversedEvents.find((e) => e.omTxnId)?.omTxnId || null
        const user =
          [...events].reverse().find((e) => e.user)?.user || null

        return {
          correlationKey: key,
          paymentSection: nonPollLatest.paymentSection,
          entityId: nonPollLatest.entityId || first.entityId,
          entityRef: nonPollLatest.entityRef || first.entityRef,
          orderId: nonPollLatest.orderId || first.orderId,
          foodOrderId: nonPollLatest.foodOrderId || first.foodOrderId,
          hotelBookingId: nonPollLatest.hotelBookingId || first.hotelBookingId,
          sellerAdId: nonPollLatest.sellerAdId || first.sellerAdId,
          subscriptionPurchaseId:
            nonPollLatest.subscriptionPurchaseId || first.subscriptionPurchaseId,
          payoutRequestId: nonPollLatest.payoutRequestId || first.payoutRequestId,
          gateway: nonPollLatest.gateway,
          subMethod: nonPollLatest.subMethod || first.subMethod,
          currentStatus: latest.status,
          latestEventType: latest.eventType,
          latestMessage: latest.errorReason || latest.message || first.message,
          errorReason: firstError,
          amount: nonPollLatest.amount ?? first.amount,
          currency: nonPollLatest.currency || first.currency,
          payerPhone: nonPollLatest.payerPhone || first.payerPhone,
          payerEmail: nonPollLatest.payerEmail || first.payerEmail,
          gatewayTxnId: firstTxn,
          gatewayFtxnId: firstFtxn,
          flotOrderId: firstFlotOrder,
          omOrderId: firstOmOrder,
          omTxnId: firstOmTxn,
          channel: first.channel || latest.channel,
          user,
          eventCount: events.length,
          startedAt: first.createdAt,
          lastEventAt: latest.createdAt,
          events,
        }
      })
      .filter(Boolean)

    return NextResponse.json({
      success: true,
      view: "grouped",
      kpis,
      groups,
      pagination: {
        page,
        pageSize,
        totalCount: totalGroups,
        totalPages: Math.max(1, Math.ceil(totalGroups / pageSize)),
      },
    })
  } catch (error) {
    console.error("[Admin Payment Logs GET Error]:", error)
    return NextResponse.json(
      { success: false, error: "Failed to load payment logs" },
      { status: 500 }
    )
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await auth()
    if (!session?.user || !isSuperAdmin(session.user)) {
      return NextResponse.json(
        { success: false, error: "Super Admin access required" },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const olderThanDays = parsePositiveInt(searchParams.get("olderThanDays"), 90, 7, 365)
    const onlyPolling = searchParams.get("onlyPolling") !== "false"
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000)

    const result = await prisma.paymentLog.deleteMany({
      where: {
        createdAt: { lt: cutoff },
        ...(onlyPolling ? { eventType: "POLL_CHECK", status: "PENDING" } : {}),
      },
    })

    return NextResponse.json({
      success: true,
      deletedCount: result.count,
      olderThanDays,
      onlyPolling,
    })
  } catch (error) {
    console.error("[Admin Payment Logs DELETE Error]:", error)
    return NextResponse.json(
      { success: false, error: "Failed to clean up payment logs" },
      { status: 500 }
    )
  }
}
