import { NextRequest, NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import {
  requireAdminCustomerAccess,
  VALID_CUSTOMER_HOTEL_WHERE,
  VALID_CUSTOMER_ORDER_WHERE,
} from "@/lib/admin-customer-helpers"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse

    const { searchParams } = new URL(request.url)
    const search = (searchParams.get("search") || "").trim()
    const verified = (searchParams.get("verified") || "ALL").toUpperCase()
    const { skip, take, page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? "15",
    })

    const now = new Date()
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
    const sixMonthsStart = new Date(now.getFullYear(), now.getMonth() - 5, 1)

    const where: any = {
      role: UserRole.CUSTOMER,
    }

    if (verified === "VERIFIED") {
      where.isEmailVerified = true
    } else if (verified === "UNVERIFIED") {
      where.isEmailVerified = false
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
      ]
    }

    const [
      totalRegistered,
      verifiedEmailCount,
      withEmailCount,
      newLast7Days,
      newLast30Days,
      activeBuyersCount,
      filteredCount,
      customers,
      recentSignups,
      walletAgg,
    ] = await Promise.all([
      prisma.user.count({ where: { role: UserRole.CUSTOMER } }),
      prisma.user.count({ where: { role: UserRole.CUSTOMER, isEmailVerified: true } }),
      prisma.user.count({
        where: { role: UserRole.CUSTOMER, email: { not: null }, NOT: { email: "" } },
      }),
      prisma.user.count({ where: { role: UserRole.CUSTOMER, createdAt: { gte: sevenDaysAgo } } }),
      prisma.user.count({ where: { role: UserRole.CUSTOMER, createdAt: { gte: thirtyDaysAgo } } }),
      prisma.user.count({
        where: {
          role: UserRole.CUSTOMER,
          OR: [
            { orders: { some: VALID_CUSTOMER_ORDER_WHERE } },
            { foodOrders: { some: VALID_CUSTOMER_ORDER_WHERE } },
            { hotelBookings: { some: VALID_CUSTOMER_HOTEL_WHERE } },
          ],
        },
      }),
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip,
        take,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          phoneCountryCode: true,
          isEmailVerified: true,
          walletBalance: true,
          createdAt: true,
          addresses: {
            where: { isDefault: true },
            take: 1,
            select: { city: true, state: true, country: true },
          },
          _count: {
            select: {
              orders: { where: VALID_CUSTOMER_ORDER_WHERE },
              foodOrders: { where: VALID_CUSTOMER_ORDER_WHERE },
              hotelBookings: { where: VALID_CUSTOMER_HOTEL_WHERE },
            },
          },
        },
      }),
      prisma.user.findMany({
        where: { role: UserRole.CUSTOMER, createdAt: { gte: sixMonthsStart } },
        select: { createdAt: true },
      }),
      prisma.user.aggregate({
        where: { role: UserRole.CUSTOMER },
        _sum: { walletBalance: true },
      }),
    ])

    const customerIds = customers.map((c) => c.id)

    const [orderSpends, foodSpends, hotelSpends, returnCounts] = customerIds.length
      ? await Promise.all([
          prisma.order.groupBy({
            by: ["customerId"],
            where: {
              customerId: { in: customerIds },
              ...VALID_CUSTOMER_ORDER_WHERE,
            },
            _sum: { totalAmount: true },
          }),
          prisma.foodOrder.groupBy({
            by: ["customerId"],
            where: {
              customerId: { in: customerIds },
              ...VALID_CUSTOMER_ORDER_WHERE,
            },
            _sum: { totalAmount: true },
          }),
          prisma.hotelBooking.groupBy({
            by: ["userId"],
            where: {
              userId: { in: customerIds },
              ...VALID_CUSTOMER_HOTEL_WHERE,
            },
            _sum: { totalPrice: true },
          }),
          prisma.returnRequest.groupBy({
            by: ["customerId"],
            where: { customerId: { in: customerIds } },
            _count: { _all: true },
          }),
        ])
      : [[], [], [], []]

    const spendMap = new Map<string, number>()
    for (const row of orderSpends) {
      spendMap.set(row.customerId, (spendMap.get(row.customerId) || 0) + (row._sum.totalAmount || 0))
    }
    for (const row of foodSpends) {
      spendMap.set(row.customerId, (spendMap.get(row.customerId) || 0) + (row._sum.totalAmount || 0))
    }
    for (const row of hotelSpends) {
      spendMap.set(row.userId, (spendMap.get(row.userId) || 0) + (row._sum.totalPrice || 0))
    }

    const returnMap = new Map<string, number>()
    for (const row of returnCounts) {
      returnMap.set(row.customerId, row._count._all)
    }

    const monthBuckets = new Map<string, { label: string; count: number }>()
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
      const label = d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
      monthBuckets.set(key, { label, count: 0 })
    }
    for (const u of recentSignups) {
      const d = u.createdAt
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
      const bucket = monthBuckets.get(key)
      if (bucket) bucket.count += 1
    }

    return NextResponse.json({
      success: true,
      stats: {
        totalRegistered,
        verifiedEmailCount,
        withEmailCount,
        newLast7Days,
        newLast30Days,
        activeBuyersCount,
        totalWalletBalance: Number(walletAgg._sum.walletBalance || 0),
      },
      growthByMonth: Array.from(monthBuckets.values()),
      pagination: {
        page,
        perPage,
        totalCount: filteredCount,
        totalPages: Math.max(1, Math.ceil(filteredCount / perPage)),
      },
      customers: customers.map((c) => ({
        id: c.id,
        name: c.name || "Unnamed Customer",
        email: c.email?.trim() || null,
        phone: c.phone,
        phoneCountryCode: c.phoneCountryCode,
        isEmailVerified: c.isEmailVerified,
        walletBalance: Number(c.walletBalance || 0),
        createdAt: c.createdAt.toISOString(),
        location: c.addresses[0]
          ? [c.addresses[0].city, c.addresses[0].state].filter(Boolean).join(", ")
          : null,
        productOrderCount: c._count.orders,
        foodOrderCount: c._count.foodOrders,
        hotelBookingCount: c._count.hotelBookings,
        totalOrdersCount: c._count.orders + c._count.foodOrders + c._count.hotelBookings,
        returnRequestCount: returnMap.get(c.id) || 0,
        totalSpent: spendMap.get(c.id) || 0,
      })),
    })
  } catch (error: any) {
    console.error("[Admin Customers GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load customers" },
      { status: 500 }
    )
  }
}
