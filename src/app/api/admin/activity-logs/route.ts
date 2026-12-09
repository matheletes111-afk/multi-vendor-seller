import { NextResponse } from "next/server"
import {
  ActivityActorGroup,
  ActivityCategory,
  ActivityChannel,
  ActivityStatus,
  Prisma,
  UserRole,
} from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canAccessModule, hasBackofficeAccess, isSuperAdmin } from "@/lib/rbac"
import { buildDateRangeFilter, resolveExtendedDateFilter } from "@/lib/admin-date-filters"

export const dynamic = "force-dynamic"

const VALID_ACTOR_GROUPS = new Set<string>(Object.values(ActivityActorGroup))
const VALID_ROLES = new Set<string>(Object.values(UserRole))
const VALID_CATEGORIES = new Set<string>(Object.values(ActivityCategory))
const VALID_CHANNELS = new Set<string>(Object.values(ActivityChannel))
const VALID_STATUSES = new Set<string>(Object.values(ActivityStatus))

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

function buildDeleteWhere(searchParams: URLSearchParams): {
  ok: true
  where: Prisma.PlatformActivityLogWhereInput
  description: string
} | {
  ok: false
  error: string
} {
  const deleteMode = (searchParams.get("deleteMode") || "age").trim().toLowerCase()
  const actorGroupParam = searchParams.get("actorGroup")?.trim().toUpperCase() || "ALL"
  const categoryParam = searchParams.get("category")?.trim().toUpperCase() || "ALL"

  const extra: Prisma.PlatformActivityLogWhereInput = {}
  if (actorGroupParam !== "ALL" && VALID_ACTOR_GROUPS.has(actorGroupParam)) {
    extra.actorGroup = actorGroupParam as ActivityActorGroup
  }
  if (categoryParam !== "ALL" && VALID_CATEGORIES.has(categoryParam)) {
    extra.category = categoryParam as ActivityCategory
  }

  if (deleteMode === "range") {
    const startDate = searchParams.get("startDate")?.trim()
    const endDate = searchParams.get("endDate")?.trim()
    if (!startDate || !endDate) {
      return { ok: false, error: "Both startDate and endDate are required for date range deletion." }
    }
    const rangeFilter = buildDateRangeFilter({ startDate, endDate })
    if (!rangeFilter?.gte || !rangeFilter?.lte || rangeFilter.gte > rangeFilter.lte) {
      return { ok: false, error: "Invalid startDate or endDate range." }
    }
    return {
      ok: true,
      where: { createdAt: rangeFilter, ...extra },
      description: `${startDate} to ${endDate}`,
    }
  }

  const olderThanDays = parsePositiveInt(searchParams.get("olderThanDays"), 90, 1, 3650)
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000)
  return {
    ok: true,
    where: { createdAt: { lt: cutoff }, ...extra },
    description: `older than ${olderThanDays} day(s)`,
  }
}

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user || !hasBackofficeAccess(session.user)) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    if (!canAccessModule(session.user, "activity-logs")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)

    // Optional preview count before Super Admin executes timeframe deletion
    if (searchParams.get("previewDelete") === "true") {
      if (!isSuperAdmin(session.user)) {
        return NextResponse.json({ success: false, error: "Super Admin privileges required" }, { status: 403 })
      }
      const parsed = buildDeleteWhere(searchParams)
      if (!parsed.ok) {
        return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })
      }
      const count = await prisma.platformActivityLog.count({ where: parsed.where })
      return NextResponse.json({
        success: true,
        previewCount: count,
        scopeDescription: parsed.description,
      })
    }

    const page = parsePositiveInt(searchParams.get("page"), 1, 1, 10000)
    const pageSize = parsePositiveInt(searchParams.get("pageSize"), 25, 10, 100)
    const format = searchParams.get("format")?.trim().toLowerCase()
    const exportAll = searchParams.get("exportAll") === "true"

    const actorGroupParam = searchParams.get("actorGroup")?.trim().toUpperCase() || "ALL"
    const actorRoleParam = searchParams.get("actorRole")?.trim().toUpperCase() || "ALL"
    const partnerSectorParam = searchParams.get("partnerSector")?.trim().toUpperCase() || "ALL"
    const categoryParam = searchParams.get("category")?.trim().toUpperCase() || "ALL"
    const actionParam = searchParams.get("action")?.trim().toUpperCase() || "ALL"
    const statusParam = searchParams.get("status")?.trim().toUpperCase() || "ALL"
    const channelParam = searchParams.get("channel")?.trim().toUpperCase() || "ALL"
    const actorUserIdParam = searchParams.get("actorUserId")?.trim() || null
    const partnerIdParam = searchParams.get("partnerId")?.trim() || null
    const search = (searchParams.get("search") || searchParams.get("query") || "").trim()

    const dateFilter = resolveExtendedDateFilter(searchParams)
    const dateWhere: Prisma.PlatformActivityLogWhereInput = dateFilter ? { createdAt: dateFilter } : {}

    const conditions: Prisma.PlatformActivityLogWhereInput[] = []
    if (dateFilter) conditions.push({ createdAt: dateFilter })

    if (actorGroupParam !== "ALL" && VALID_ACTOR_GROUPS.has(actorGroupParam)) {
      conditions.push({ actorGroup: actorGroupParam as ActivityActorGroup })
    }
    if (actorRoleParam !== "ALL" && VALID_ROLES.has(actorRoleParam)) {
      conditions.push({ actorRole: actorRoleParam as UserRole })
    }
    if (partnerSectorParam !== "ALL") {
      conditions.push({ partnerSector: partnerSectorParam })
    }
    if (categoryParam !== "ALL" && VALID_CATEGORIES.has(categoryParam)) {
      conditions.push({ category: categoryParam as ActivityCategory })
    }
    if (actionParam !== "ALL") {
      conditions.push({ action: actionParam })
    }
    if (statusParam !== "ALL" && VALID_STATUSES.has(statusParam)) {
      conditions.push({ status: statusParam as ActivityStatus })
    }
    if (channelParam !== "ALL" && VALID_CHANNELS.has(channelParam)) {
      conditions.push({ channel: channelParam as ActivityChannel })
    }
    if (actorUserIdParam && partnerIdParam) {
      conditions.push({
        OR: [{ actorUserId: actorUserIdParam }, { partnerId: partnerIdParam }],
      })
    } else if (actorUserIdParam) {
      conditions.push({ actorUserId: actorUserIdParam })
    } else if (partnerIdParam) {
      conditions.push({ partnerId: partnerIdParam })
    }
    if (search) {
      conditions.push({
        OR: [
          { actorName: { contains: search, mode: "insensitive" } },
          { actorEmail: { contains: search, mode: "insensitive" } },
          { actorPhone: { contains: search, mode: "insensitive" } },
          { partnerDisplayName: { contains: search, mode: "insensitive" } },
          { entityRef: { contains: search, mode: "insensitive" } },
          { entityId: { contains: search, mode: "insensitive" } },
          { action: { contains: search, mode: "insensitive" } },
          { summary: { contains: search, mode: "insensitive" } },
          { ipAddress: { contains: search, mode: "insensitive" } },
        ],
      })
    }

    const where: Prisma.PlatformActivityLogWhereInput = conditions.length > 0 ? { AND: conditions } : {}

    if (format === "csv" || exportAll) {
      const exportRows = await prisma.platformActivityLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 5000,
      })

      if (format === "csv") {
        const headers = [
          "Date/Time",
          "Actor Group",
          "Panel / Role",
          "Actor Name",
          "Email",
          "Phone",
          "Partner / Store",
          "Sector",
          "Channel",
          "Category",
          "Action",
          "Status",
          "Entity Type",
          "Entity Ref",
          "Rating",
          "Summary",
          "IP Address",
          "Device",
          "Backfilled",
        ]
        const lines = [headers.join(",")]
        for (const r of exportRows) {
          lines.push(
            [
              r.createdAt.toISOString(),
              r.actorGroup,
              r.actorRole || "",
              r.actorName || "",
              r.actorEmail || "",
              r.actorPhone || "",
              r.partnerDisplayName || "",
              r.partnerSector || "",
              r.channel,
              r.category,
              r.action,
              r.status,
              r.entityType || "",
              r.entityRef || "",
              r.rating ?? "",
              r.summary,
              r.ipAddress || "",
              [r.deviceType, r.osName, r.browserOrClient].filter(Boolean).join(" / "),
              r.isBackfilled ? "Yes" : "No",
            ]
              .map(csvEscape)
              .join(",")
          )
        }
        return new NextResponse(lines.join("\n"), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="activity-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
          },
        })
      }

      return NextResponse.json({ success: true, logs: exportRows })
    }

    const [
      logs,
      totalCount,
      windowTotal,
      partnerLogsCount,
      customerLogsCount,
      riderLogsCount,
      adminLogsCount,
      ordersBookingsCount,
      reviewsCount,
      failedCount,
      activePartnerIds,
      activeCustomerIds,
      ratingAgg,
    ] = await Promise.all([
      prisma.platformActivityLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.platformActivityLog.count({ where }),
      prisma.platformActivityLog.count({ where: dateWhere }),
      prisma.platformActivityLog.count({ where: { ...dateWhere, actorGroup: ActivityActorGroup.PARTNER } }),
      prisma.platformActivityLog.count({ where: { ...dateWhere, actorGroup: ActivityActorGroup.CUSTOMER } }),
      prisma.platformActivityLog.count({ where: { ...dateWhere, actorGroup: ActivityActorGroup.RIDER } }),
      prisma.platformActivityLog.count({ where: { ...dateWhere, actorGroup: ActivityActorGroup.ADMIN } }),
      prisma.platformActivityLog.count({
        where: {
          ...dateWhere,
          category: { in: [ActivityCategory.ORDER, ActivityCategory.BOOKING, ActivityCategory.RETURN_EXCHANGE] },
        },
      }),
      prisma.platformActivityLog.count({ where: { ...dateWhere, category: ActivityCategory.REVIEW } }),
      prisma.platformActivityLog.count({
        where: { ...dateWhere, status: { in: [ActivityStatus.FAILED, ActivityStatus.BLOCKED] } },
      }),
      prisma.platformActivityLog.findMany({
        where: { ...dateWhere, actorGroup: ActivityActorGroup.PARTNER, partnerId: { not: null } },
        distinct: ["partnerId"],
        select: { partnerId: true },
      }),
      prisma.platformActivityLog.findMany({
        where: { ...dateWhere, actorGroup: ActivityActorGroup.CUSTOMER, actorUserId: { not: null } },
        distinct: ["actorUserId"],
        select: { actorUserId: true },
      }),
      prisma.platformActivityLog.aggregate({
        where: { ...dateWhere, category: ActivityCategory.REVIEW, rating: { not: null } },
        _avg: { rating: true },
      }),
    ])

    return NextResponse.json({
      success: true,
      logs,
      pagination: {
        page,
        pageSize,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
      },
      kpis: {
        windowTotal,
        partnerLogsCount,
        customerLogsCount,
        riderLogsCount,
        adminLogsCount,
        activePartnersCount: activePartnerIds.length,
        activeCustomersCount: activeCustomerIds.length,
        ordersBookingsCount,
        reviewsCount,
        avgReviewRating: ratingAgg._avg.rating ? Number(ratingAgg._avg.rating.toFixed(2)) : null,
        failedCount,
      },
    })
  } catch (error: any) {
    console.error("[Admin Activity Logs GET Error]:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load activity logs" },
      { status: 500 }
    )
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await auth()
    if (!session?.user || !isSuperAdmin(session.user)) {
      return NextResponse.json(
        { success: false, error: "Super Admin privileges required to delete activity logs." },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const parsed = buildDeleteWhere(searchParams)
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })
    }

    const result = await prisma.platformActivityLog.deleteMany({
      where: parsed.where,
    })

    return NextResponse.json({
      success: true,
      deletedCount: result.count,
      scopeDescription: parsed.description,
    })
  } catch (error: any) {
    console.error("[Admin Activity Logs DELETE Error]:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to delete activity logs" },
      { status: 500 }
    )
  }
}
