import { NextRequest, NextResponse } from "next/server"
import { getMobileRiderAuth } from "../../_helpers/rider-auth"
import { prisma } from "@/lib/prisma"
import { DeliveryAssignmentStatus, Prisma } from "@prisma/client"
import {
  buildEnrichedAssignmentPayload,
  resolveManyAssignmentLocations,
} from "@/lib/order-location"
import {
  buildRiderAssignmentDateWhere,
  computeAssignmentPackageOrderAmount,
  getRiderDeliveryStats,
  parseRiderDateRange,
} from "@/lib/rider-delivery-stats"

export async function GET(request: NextRequest) {
  const authResult = await getMobileRiderAuth(request)
  if (!authResult.ok) {
    if (authResult.error === "forbidden") {
      return NextResponse.json({ success: false, error: "Access denied. Riders only." }, { status: 403 })
    }
    if (authResult.error === "suspended") {
      return NextResponse.json({ success: false, error: "Rider account is suspended." }, { status: 403 })
    }
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  try {
    const { searchParams } = new URL(request.url)
    const tab = (searchParams.get("tab") || "active").toLowerCase() // active, offered, completed, cancelled, all
    const period = searchParams.get("period") || "all"
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const search = searchParams.get("search")?.trim() || ""

    const parsedRange = parseRiderDateRange({
      period,
      startDate,
      endDate,
    })
    if (!parsedRange.ok) {
      return NextResponse.json(
        { success: false, error: parsedRange.error },
        { status: 400 }
      )
    }
    const dateFilter = parsedRange.prismaFilter

    // Auto-expire stale OFFERED assignments on the fly
    const expireNow = new Date()
    await prisma.riderDeliveryAssignment.updateMany({
      where: {
        riderId: authResult.rider.id,
        status: "OFFERED",
        expiresAt: { lt: expireNow },
      },
      data: {
        status: "TIMED_OUT",
        respondedAt: expireNow,
        responseTimeSeconds: 60,
      },
    }).catch(() => null)

    const activeStatuses: DeliveryAssignmentStatus[] = [
      DeliveryAssignmentStatus.ACCEPTED,
      DeliveryAssignmentStatus.AT_PICKUP,
      DeliveryAssignmentStatus.PICKED_UP,
      DeliveryAssignmentStatus.OUT_FOR_DELIVERY,
    ]
    const offeredStatuses: DeliveryAssignmentStatus[] = [DeliveryAssignmentStatus.OFFERED]
    const completedStatuses: DeliveryAssignmentStatus[] = [DeliveryAssignmentStatus.DELIVERED]
    const cancelledStatuses: DeliveryAssignmentStatus[] = [
      DeliveryAssignmentStatus.REJECTED,
      DeliveryAssignmentStatus.TIMED_OUT,
      DeliveryAssignmentStatus.CANCELLED_BY_RIDER,
      DeliveryAssignmentStatus.REASSIGNED_BY_ADMIN,
    ]

    let statusFilter: Prisma.EnumDeliveryAssignmentStatusFilter | undefined = undefined
    if (tab === "offered") {
      statusFilter = { in: offeredStatuses }
    } else if (tab === "active") {
      statusFilter = { in: activeStatuses }
    } else if (tab === "completed") {
      statusFilter = { in: completedStatuses }
    } else if (tab === "cancelled") {
      statusFilter = { in: cancelledStatuses }
    }

    const andClauses: Prisma.RiderDeliveryAssignmentWhereInput[] = []
    const dateScope =
      tab === "completed" ? "completed" : tab === "all" ? "all" : "offered_only"
    const dateWhere = buildRiderAssignmentDateWhere(dateFilter, dateScope)
    if (dateWhere) {
      andClauses.push(dateWhere as Prisma.RiderDeliveryAssignmentWhereInput)
    }

    if (search) {
      andClauses.push({
        OR: [
          { order: { orderNumber: { contains: search, mode: "insensitive" } } },
          { order: { shippingFullName: { contains: search, mode: "insensitive" } } },
          { order: { shippingPhone: { contains: search, mode: "insensitive" } } },
          { order: { shippingCity: { contains: search, mode: "insensitive" } } },
          { order: { customer: { name: { contains: search, mode: "insensitive" } } } },
          { seller: { store: { name: { contains: search, mode: "insensitive" } } } },
        ],
      })
    }

    const [statusCounts, assignments, deliveryStats] = await Promise.all([
      prisma.riderDeliveryAssignment.groupBy({
        by: ["status"],
        where: { riderId: authResult.rider.id },
        _count: { _all: true },
      }),
      prisma.riderDeliveryAssignment.findMany({
        where: {
          riderId: authResult.rider.id,
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(andClauses.length > 0 ? { AND: andClauses } : {}),
        },
        include: {
          seller: {
            include: {
              store: true,
              businessInfo: true,
              user: { select: { name: true, phone: true } },
            },
          },
          order: {
            include: {
              seller: {
                include: {
                  store: true,
                  businessInfo: true,
                  user: { select: { name: true, phone: true } },
                },
              },
              customer: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                  phoneCountryCode: true,
                  image: true,
                },
              },
              items: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                      images: true,
                    },
                  },
                  productVariant: {
                    select: {
                      id: true,
                      name: true,
                      weight: true,
                      height: true,
                      width: true,
                      depth: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { offeredAt: "desc" },
      }),
      getRiderDeliveryStats(authResult.rider.id, {
        selectedRange: parsedRange,
        includeBreakdown: true,
      }),
    ])

    let activeCount = 0
    let offeredCount = 0
    let completedCount = 0
    let cancelledCount = 0
    let allCount = 0

    for (const item of statusCounts) {
      const c = item._count._all
      allCount += c
      if (activeStatuses.includes(item.status)) activeCount += c
      else if (offeredStatuses.includes(item.status)) offeredCount += c
      else if (completedStatuses.includes(item.status)) completedCount += c
      else if (cancelledStatuses.includes(item.status)) cancelledCount += c
    }

    const resolvedLocations = await resolveManyAssignmentLocations(assignments, 3)

    const mappedAssignments = assignments.map((a, idx) => {
      const filteredItems = a.order.items.filter(
        (item) => !a.sellerId || item.sellerId === a.sellerId
      )
      const itemsShippingSum = filteredItems.reduce(
        (sum, item) => sum + (Number(item.shippingAmount) || 0),
        0
      )
      const earningForThisDelivery = itemsShippingSum > 0 ? itemsShippingSum : Number(a.order?.shipping || 0)
      const packageAmount = computeAssignmentPackageOrderAmount(a, filteredItems)
      const enriched = buildEnrichedAssignmentPayload(a, resolvedLocations[idx])

      return {
        ...enriched,
        packageAmount,
        earningForThisDelivery,
        deliveryFee: earningForThisDelivery,
        deliveryEarning: earningForThisDelivery,
        earning: earningForThisDelivery,
        order: enriched.order
          ? {
              ...enriched.order,
              items: filteredItems,
            }
          : null,
      }
    })

    return NextResponse.json({
      success: true,
      tab,
      filters: {
        period: parsedRange.period,
        startDate: parsedRange.startDate ? parsedRange.startDate.toISOString() : null,
        endDate: parsedRange.endDate ? parsedRange.endDate.toISOString() : null,
        isCustom: parsedRange.isCustom,
        search,
      },
      counts: {
        all: allCount,
        active: activeCount,
        offered: offeredCount,
        completed: completedCount,
        cancelled: cancelledCount,
      },
      deliveryStats: {
        daily: deliveryStats.daily,
        weekly: deliveryStats.weekly,
        thisWeek: deliveryStats.thisWeek,
        monthly: deliveryStats.monthly,
        last30Days: deliveryStats.last30Days,
        allTime: deliveryStats.allTime,
        custom: deliveryStats.custom,
        selectedRange: deliveryStats.selectedRange,
      },
      dailyBreakdown: deliveryStats.dailyBreakdown,
      count: mappedAssignments.length,
      data: mappedAssignments,
    })
  } catch (error: any) {
    console.error("[Mobile API] Rider orders fetch error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to fetch orders" },
      { status: 500 }
    )
  }
}
