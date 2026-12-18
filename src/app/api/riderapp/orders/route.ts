import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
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

export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id || session.user.role !== "RIDER") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const rider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: { id: true },
    })

    if (!rider) {
      return NextResponse.json({ error: "Rider profile not found" }, { status: 404 })
    }

    const { searchParams } = new URL(req.url)
    const tab = (searchParams.get("tab") || "active").toLowerCase() // active, offered, completed, cancelled, all
    const specificStatus = searchParams.get("status") // specific DeliveryAssignmentStatus or ALL
    const search = searchParams.get("search")?.trim() || ""
    const period = searchParams.get("period") || "all" // all, today, yesterday, week, month, custom
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const paymentMethod = searchParams.get("paymentMethod") || "ALL" // ALL, COD, PREPAID
    const paymentStatus = searchParams.get("paymentStatus") || "ALL" // ALL, PAID, PENDING, FAILED
    const city = searchParams.get("city") || "ALL"
    const sortBy = searchParams.get("sortBy") || "newest" // newest, oldest, earning_desc, distance_desc, distance_asc

    // 1. Build Tab & Status Filters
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

    let statusConstraint: Prisma.EnumDeliveryAssignmentStatusFilter | undefined = undefined

    if (specificStatus && specificStatus !== "ALL") {
      statusConstraint = { equals: specificStatus as DeliveryAssignmentStatus }
    } else if (tab === "offered") {
      statusConstraint = { in: offeredStatuses }
    } else if (tab === "active") {
      statusConstraint = { in: activeStatuses }
    } else if (tab === "completed") {
      statusConstraint = { in: completedStatuses }
    } else if (tab === "cancelled") {
      statusConstraint = { in: cancelledStatuses }
    }

    // 2. Build Date Filter (supports daily/weekly/monthly presets and custom startDate/endDate)
    const parsedRange = parseRiderDateRange({
      period,
      startDate,
      endDate,
    })
    if (!parsedRange.ok) {
      return NextResponse.json({ error: parsedRange.error }, { status: 400 })
    }
    const dateFilter = parsedRange.prismaFilter

    // 3. Build Nested Order Constraints
    const orderConstraints: Prisma.OrderWhereInput = {}

    if (paymentMethod && paymentMethod !== "ALL") {
      if (paymentMethod === "COD") {
        orderConstraints.paymentMethod = { equals: "COD", mode: "insensitive" }
      } else if (paymentMethod === "PREPAID" || paymentMethod === "ONLINE") {
        orderConstraints.paymentMethod = { not: "COD" }
      }
    }

    if (paymentStatus && paymentStatus !== "ALL") {
      orderConstraints.paymentStatus = paymentStatus as any
    }

    if (city && city !== "ALL") {
      orderConstraints.shippingCity = { equals: city, mode: "insensitive" }
    }

    // 4. Assemble Base WHERE Query (keep dateConstraint & search separate via AND)
    const andClauses: Prisma.RiderDeliveryAssignmentWhereInput[] = []

    const dateScope =
      tab === "completed" || specificStatus === "DELIVERED"
        ? "completed"
        : tab === "all" && (!specificStatus || specificStatus === "ALL")
          ? "all"
          : "offered_only"
    const dateWhere = buildRiderAssignmentDateWhere(dateFilter, dateScope)
    if (dateWhere) {
      andClauses.push(dateWhere as Prisma.RiderDeliveryAssignmentWhereInput)
    }

    // 5. Build Search Constraint
    if (search) {
      andClauses.push({
        OR: [
          { order: { orderNumber: { contains: search, mode: "insensitive" } } },
          { order: { shippingFullName: { contains: search, mode: "insensitive" } } },
          { order: { shippingPhone: { contains: search, mode: "insensitive" } } },
          { order: { shippingCity: { contains: search, mode: "insensitive" } } },
          { order: { shippingAddressLine1: { contains: search, mode: "insensitive" } } },
          { order: { customer: { name: { contains: search, mode: "insensitive" } } } },
          { order: { customer: { phone: { contains: search, mode: "insensitive" } } } },
          { seller: { store: { name: { contains: search, mode: "insensitive" } } } },
          { seller: { businessInfo: { businessName: { contains: search, mode: "insensitive" } } } },
          { deliveryOtp: { contains: search, mode: "insensitive" } },
        ],
      })
    }

    const where: Prisma.RiderDeliveryAssignmentWhereInput = {
      riderId: rider.id,
      ...(statusConstraint ? { status: statusConstraint } : {}),
      ...(Object.keys(orderConstraints).length > 0 ? { order: orderConstraints } : {}),
      ...(andClauses.length > 0 ? { AND: andClauses } : {}),
    }

    // 6. Sorting
    let orderBy: Prisma.RiderDeliveryAssignmentOrderByWithRelationInput = { offeredAt: "desc" }
    if (sortBy === "oldest") {
      orderBy = { offeredAt: "asc" }
    } else if (sortBy === "distance_desc") {
      orderBy = { distanceKm: "desc" }
    } else if (sortBy === "distance_asc") {
      orderBy = { distanceKm: "asc" }
    }

    // 7. Parallel fetch: tab counts for rider + filtered assignments + daily/weekly/monthly stats
    const [statusCounts, assignments, deliveryStats] = await Promise.all([
      prisma.riderDeliveryAssignment.groupBy({
        by: ["status"],
        where: { riderId: rider.id },
        _count: { _all: true },
      }),
      prisma.riderDeliveryAssignment.findMany({
        where,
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
                },
              },
            },
          },
        },
        orderBy,
      }),
      getRiderDeliveryStats(rider.id, {
        selectedRange: parsedRange,
        includeBreakdown: true,
      }),
    ])

    // 8. Compute Tab Counters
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

    // 9. Annotate each assignment with delivery earnings and scope seller/items
    let annotatedAssignments = assignments.map((a, idx) => {
      const assignedItems = (a.order?.items || []).filter(
        (item) => !a.sellerId || item.sellerId === a.sellerId
      )
      const earningForThisDelivery =
        assignedItems.reduce(
          (sum, item) => sum + (Number((item as any).shippingAmount) || 0),
          0
        ) || Number(a.order?.shipping || 0)
      const packageAmount = computeAssignmentPackageOrderAmount(a, assignedItems)
      const enriched = buildEnrichedAssignmentPayload(a, resolvedLocations[idx])

      return {
        ...enriched,
        packageAmount,
        earningForThisDelivery,
        order: enriched.order
          ? {
              ...enriched.order,
              items: assignedItems,
            }
          : null,
      }
    })

    // In-memory sort if earning_desc was chosen
    if (sortBy === "earning_desc") {
      annotatedAssignments.sort(
        (a, b) => (b.earningForThisDelivery || 0) - (a.earningForThisDelivery || 0)
      )
    }

    const totalEarnings = annotatedAssignments.reduce(
      (sum, a) => sum + (Number(a.earningForThisDelivery) || 0),
      0
    )

    return NextResponse.json({
      success: true,
      tab,
      filters: {
        period: parsedRange.period,
        startDate: parsedRange.startDate ? parsedRange.startDate.toISOString() : null,
        endDate: parsedRange.endDate ? parsedRange.endDate.toISOString() : null,
        isCustom: parsedRange.isCustom,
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
      filteredCount: annotatedAssignments.length,
      totalEarnings,
      assignments: annotatedAssignments,
    })
  } catch (error: any) {
    console.error("[API] Rider orders fetch error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to fetch orders" },
      { status: 500 }
    )
  }
}
