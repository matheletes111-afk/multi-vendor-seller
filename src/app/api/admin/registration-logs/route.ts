import { NextResponse } from "next/server"
import { Prisma, UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canAccessModule, isSuperAdmin } from "@/lib/rbac"

const VALID_ROLES = new Set<string>(Object.values(UserRole))
const VALID_CHANNELS = new Set(["WEB", "MOBILE_APP", "API_SCRIPT", "WEB_OAUTH", "MOBILE_SOCIAL"])
const VALID_STATUSES = new Set(["SUCCESS", "BLOCKED", "FAILED", "FAKE_ONLY"])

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

/**
 * GET /api/admin/registration-logs
 * Returns paginated registration audit logs (real + blocked + failed across all panels/channels)
 * along with aggregate KPI counts, channel/panel breakdowns, top countries, block reasons, and IPs.
 */
export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    if (!canAccessModule(session.user, "registration-logs")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const page = parsePositiveInt(searchParams.get("page"), 1, 1, 10000)
    const pageSize = parsePositiveInt(searchParams.get("pageSize"), 25, 10, 100)
    const format = searchParams.get("format")?.trim().toLowerCase()

    const statusParam = searchParams.get("status")?.trim().toUpperCase() || "ALL"
    const channelParam = searchParams.get("sourceChannel")?.trim().toUpperCase() || "ALL"
    const roleParam = searchParams.get("panelRole")?.trim().toUpperCase() || "ALL"
    const blockReasonParam = searchParams.get("blockReason")?.trim() || ""
    const countryParam = searchParams.get("country")?.trim().toUpperCase() || ""
    const search = (searchParams.get("search") || searchParams.get("query") || "").trim()
    const daysParam = searchParams.get("days")?.trim().toUpperCase() || "7"

    let sinceDate: Date | null = null
    if (daysParam !== "ALL") {
      const daysNum = Number.parseInt(daysParam, 10)
      const validDays = Number.isFinite(daysNum) && daysNum > 0 && daysNum <= 365 ? daysNum : 7
      sinceDate = new Date(Date.now() - validDays * 24 * 60 * 60 * 1000)
    }

    const dateWhere: Prisma.RegistrationLogWhereInput = sinceDate
      ? { createdAt: { gte: sinceDate } }
      : {}

    const filterConditions: Prisma.RegistrationLogWhereInput[] = []
    if (sinceDate) filterConditions.push({ createdAt: { gte: sinceDate } })

    if (statusParam !== "ALL" && VALID_STATUSES.has(statusParam)) {
      if (statusParam === "FAKE_ONLY") {
        filterConditions.push({ status: { in: ["BLOCKED", "FAILED"] } })
      } else {
        filterConditions.push({ status: statusParam })
      }
    }

    if (channelParam !== "ALL" && VALID_CHANNELS.has(channelParam)) {
      filterConditions.push({ sourceChannel: channelParam })
    }

    if (roleParam !== "ALL" && VALID_ROLES.has(roleParam)) {
      filterConditions.push({ panelRole: roleParam as UserRole })
    }

    if (blockReasonParam) {
      filterConditions.push({ blockReason: blockReasonParam })
    }

    if (countryParam) {
      filterConditions.push({
        OR: [
          { countryCode: { equals: countryParam, mode: "insensitive" } },
          { countryName: { contains: countryParam, mode: "insensitive" } },
        ],
      })
    }

    if (search) {
      filterConditions.push({
        OR: [
          { ipAddress: { contains: search, mode: "insensitive" } },
          { attemptedName: { contains: search, mode: "insensitive" } },
          { attemptedEmail: { contains: search, mode: "insensitive" } },
          { attemptedPhone: { contains: search, mode: "insensitive" } },
          { endpoint: { contains: search, mode: "insensitive" } },
          { city: { contains: search, mode: "insensitive" } },
          { countryName: { contains: search, mode: "insensitive" } },
          { isp: { contains: search, mode: "insensitive" } },
          { browserOrClient: { contains: search, mode: "insensitive" } },
          { errorMessage: { contains: search, mode: "insensitive" } },
          { userId: { contains: search, mode: "insensitive" } },
        ],
      })
    }

    const where: Prisma.RegistrationLogWhereInput =
      filterConditions.length > 0 ? { AND: filterConditions } : {}

    if (format === "csv") {
      const exportRows = await prisma.registrationLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 2000,
      })
      const header = [
        "Timestamp (UTC)",
        "Status",
        "HTTP Status",
        "Block Reason",
        "Source Channel",
        "Client Hint",
        "Panel Role",
        "Endpoint",
        "IP Address",
        "Country Code",
        "Country Name",
        "Region",
        "City",
        "ISP",
        "Proxy/Hosting",
        "Attempted Name",
        "Attempted Email",
        "Country Prefix",
        "Attempted Phone",
        "User ID",
        "Device Type",
        "OS",
        "Browser/Client",
        "Has Mobile Token",
        "Turnstile Present",
        "Error Message",
      ]
      const lines = [header.map(csvEscape).join(",")]
      for (const r of exportRows) {
        lines.push(
          [
            r.createdAt.toISOString(),
            r.status,
            r.statusCode,
            r.blockReason,
            r.sourceChannel,
            r.clientHint,
            r.panelRole,
            r.endpoint,
            r.ipAddress,
            r.countryCode,
            r.countryName,
            r.region,
            r.city,
            r.isp,
            r.isProxyOrHosting,
            r.attemptedName,
            r.attemptedEmail,
            r.phoneCountryCode,
            r.attemptedPhone,
            r.userId,
            r.deviceType,
            r.osName,
            r.browserOrClient,
            r.hasMobileToken,
            r.turnstilePresent,
            r.errorMessage,
          ]
            .map(csvEscape)
            .join(",")
        )
      }
      return new NextResponse(lines.join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="registration-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      })
    }

    const [
      totalFiltered,
      logs,
      statusGroups,
      channelGroups,
      panelGroups,
      proxyCount,
      countryGroups,
      reasonGroups,
      ipGroups,
    ] = await Promise.all([
      prisma.registrationLog.count({ where }),
      prisma.registrationLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              phoneCountryCode: true,
              role: true,
              isEmailVerified: true,
              createdAt: true,
            },
          },
        },
      }),
      prisma.registrationLog.groupBy({
        by: ["status"],
        where: dateWhere,
        _count: { _all: true },
      }),
      prisma.registrationLog.groupBy({
        by: ["sourceChannel"],
        where: dateWhere,
        _count: { _all: true },
      }),
      prisma.registrationLog.groupBy({
        by: ["panelRole"],
        where: dateWhere,
        _count: { _all: true },
      }),
      prisma.registrationLog.count({
        where: { ...dateWhere, isProxyOrHosting: true },
      }),
      prisma.registrationLog.groupBy({
        by: ["countryCode", "countryName"],
        where: { ...dateWhere, countryCode: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { countryCode: "desc" } },
        take: 10,
      }),
      prisma.registrationLog.groupBy({
        by: ["blockReason"],
        where: { ...dateWhere, blockReason: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { blockReason: "desc" } },
        take: 10,
      }),
      prisma.registrationLog.groupBy({
        by: ["ipAddress"],
        where: dateWhere,
        _count: { _all: true },
        orderBy: { _count: { ipAddress: "desc" } },
        take: 8,
      }),
    ])

    let successCount = 0
    let blockedCount = 0
    let failedCount = 0
    for (const g of statusGroups) {
      if (g.status === "SUCCESS") successCount = g._count._all
      else if (g.status === "BLOCKED") blockedCount = g._count._all
      else if (g.status === "FAILED") failedCount = g._count._all
    }
    const windowTotal = successCount + blockedCount + failedCount

    // Fetch country/ISP metadata + blocked count for top 8 IPs cleanly
    const topIpList = ipGroups.map((g) => g.ipAddress)
    const [topIpSamples, topIpBlocked] =
      topIpList.length > 0
        ? await Promise.all([
            prisma.registrationLog.findMany({
              where: { ipAddress: { in: topIpList } },
              distinct: ["ipAddress"],
              orderBy: { createdAt: "desc" },
              select: {
                ipAddress: true,
                countryCode: true,
                countryName: true,
                city: true,
                isp: true,
                isProxyOrHosting: true,
              },
            }),
            prisma.registrationLog.groupBy({
              by: ["ipAddress"],
              where: { ...dateWhere, ipAddress: { in: topIpList }, status: { in: ["BLOCKED", "FAILED"] } },
              _count: { _all: true },
            }),
          ])
        : [[], []]

    const sampleByIp = new Map(topIpSamples.map((s) => [s.ipAddress, s]))
    const blockedByIp = new Map(topIpBlocked.map((b) => [b.ipAddress, b._count._all]))

    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize))

    return NextResponse.json({
      success: true,
      summary: {
        windowTotal,
        successCount,
        blockedCount,
        failedCount,
        proxyCount,
        byChannel: channelGroups.map((g) => ({
          channel: g.sourceChannel,
          count: g._count._all,
        })),
        byPanel: panelGroups.map((g) => ({
          panelRole: g.panelRole || "UNKNOWN",
          count: g._count._all,
        })),
        topCountries: countryGroups.map((g) => ({
          countryCode: g.countryCode || "UNKNOWN",
          countryName: g.countryName || g.countryCode || "Unknown",
          count: g._count._all,
        })),
        topBlockReasons: reasonGroups.map((g) => ({
          reason: g.blockReason || "UNKNOWN",
          count: g._count._all,
        })),
        topIps: ipGroups.map((g) => {
          const sample = sampleByIp.get(g.ipAddress)
          return {
            ipAddress: g.ipAddress,
            totalCount: g._count._all,
            blockedOrFailedCount: blockedByIp.get(g.ipAddress) || 0,
            countryCode: sample?.countryCode ?? null,
            countryName: sample?.countryName ?? null,
            city: sample?.city ?? null,
            isp: sample?.isp ?? null,
            isProxyOrHosting: sample?.isProxyOrHosting ?? null,
          }
        }),
      },
      logs,
      pagination: {
        page,
        pageSize,
        totalCount: totalFiltered,
        totalPages,
      },
    })
  } catch (error) {
    console.error("[Admin Registration Logs GET Error]:", error)
    return NextResponse.json({ success: false, error: "Failed to load registration logs" }, { status: 500 })
  }
}

/**
 * DELETE /api/admin/registration-logs?olderThanDays=30
 * Super-Admin-only cleanup of old blocked/failed log noise.
 */
export async function DELETE(request: Request) {
  try {
    const session = await auth()
    if (!session?.user || !isSuperAdmin(session.user)) {
      return NextResponse.json({ success: false, error: "Super Admin access required" }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const olderThanDays = parsePositiveInt(searchParams.get("olderThanDays"), 30, 7, 365)
    const onlyBlocked = searchParams.get("onlyBlocked") !== "false"
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000)

    const result = await prisma.registrationLog.deleteMany({
      where: {
        createdAt: { lt: cutoff },
        ...(onlyBlocked ? { status: { in: ["BLOCKED", "FAILED"] } } : {}),
      },
    })

    return NextResponse.json({
      success: true,
      deletedCount: result.count,
      olderThanDays,
      onlyBlocked,
    })
  } catch (error) {
    console.error("[Admin Registration Logs DELETE Error]:", error)
    return NextResponse.json({ success: false, error: "Failed to prune registration logs" }, { status: 500 })
  }
}
