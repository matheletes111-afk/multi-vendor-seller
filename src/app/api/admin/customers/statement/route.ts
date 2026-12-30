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
    const customerId = (searchParams.get("customerId") || "").trim()
    const search = (searchParams.get("search") || "").trim()
    const entryType = (searchParams.get("entryType") || "ALL").toUpperCase() // ALL | CREDITS | PURCHASES
    const { page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? "25",
    })

    const includeCredits = entryType === "ALL" || entryType === "CREDITS"
    const includePurchases = entryType === "ALL" || entryType === "PURCHASES"

    const walletWhere: any = {}
    const orderWhere: any = { ...VALID_CUSTOMER_ORDER_WHERE }
    const foodWhere: any = { ...VALID_CUSTOMER_ORDER_WHERE }
    const hotelWhere: any = { ...VALID_CUSTOMER_HOTEL_WHERE }

    if (customerId) {
      walletWhere.userId = customerId
      orderWhere.customerId = customerId
      foodWhere.customerId = customerId
      hotelWhere.userId = customerId
    }

    if (search) {
      walletWhere.OR = [
        { reason: { contains: search, mode: "insensitive" } },
        { note: { contains: search, mode: "insensitive" } },
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
      ]
      orderWhere.OR = [
        { orderNumber: { contains: search, mode: "insensitive" } },
        { customer: { name: { contains: search, mode: "insensitive" } } },
        { customer: { email: { contains: search, mode: "insensitive" } } },
      ]
      foodWhere.OR = [
        { orderNumber: { contains: search, mode: "insensitive" } },
        { customer: { name: { contains: search, mode: "insensitive" } } },
        { customer: { email: { contains: search, mode: "insensitive" } } },
      ]
      hotelWhere.OR = [
        { guestName: { contains: search, mode: "insensitive" } },
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
      ]
    }

    const fetchLimit = Math.min(page * perPage, 1000)

    const [
      selectedCustomer,
      walletSumAgg,
      walletTotalCount,
      orderTotalCount,
      foodTotalCount,
      hotelTotalCount,
      walletAgg,
      orderAgg,
      foodAgg,
      hotelAgg,
      walletRows,
      orderRows,
      foodRows,
      hotelRows,
    ] = await Promise.all([
      customerId
        ? prisma.user.findFirst({
            where: { id: customerId, role: UserRole.CUSTOMER },
            select: { id: true, name: true, email: true, walletBalance: true },
          })
        : null,
      prisma.user.aggregate({
        where: customerId ? { id: customerId } : { role: UserRole.CUSTOMER },
        _sum: { walletBalance: true },
      }),
      includeCredits ? prisma.walletTransaction.count({ where: walletWhere }) : 0,
      includePurchases ? prisma.order.count({ where: orderWhere }) : 0,
      includePurchases ? prisma.foodOrder.count({ where: foodWhere }) : 0,
      includePurchases ? prisma.hotelBooking.count({ where: hotelWhere }) : 0,
      includeCredits
        ? prisma.walletTransaction.aggregate({ where: walletWhere, _sum: { amount: true } })
        : null,
      includePurchases
        ? prisma.order.aggregate({ where: orderWhere, _sum: { totalAmount: true } })
        : null,
      includePurchases
        ? prisma.foodOrder.aggregate({ where: foodWhere, _sum: { totalAmount: true } })
        : null,
      includePurchases
        ? prisma.hotelBooking.aggregate({ where: hotelWhere, _sum: { totalPrice: true } })
        : null,
      includeCredits
        ? prisma.walletTransaction.findMany({
            where: walletWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            include: {
              user: { select: { id: true, name: true, email: true } },
            },
          })
        : [],
      includePurchases
        ? prisma.order.findMany({
            where: orderWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              orderNumber: true,
              totalAmount: true,
              paymentMethod: true,
              paymentStatus: true,
              createdAt: true,
              customerId: true,
              customer: { select: { name: true, email: true } },
            },
          })
        : [],
      includePurchases
        ? prisma.foodOrder.findMany({
            where: foodWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              orderNumber: true,
              totalAmount: true,
              paymentMethod: true,
              paymentStatus: true,
              createdAt: true,
              customerId: true,
              customer: { select: { name: true, email: true } },
            },
          })
        : [],
      includePurchases
        ? prisma.hotelBooking.findMany({
            where: hotelWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              totalPrice: true,
              paymentMethod: true,
              paymentStatus: true,
              createdAt: true,
              userId: true,
              user: { select: { name: true, email: true } },
              hotel: { select: { name: true } },
            },
          })
        : [],
    ])

    const entries = [
      ...walletRows.map((w) => {
        const amt = Number(w.amount)
        return {
          id: `wallet-${w.id}`,
          kind: amt >= 0 ? ("CREDIT" as const) : ("DEBIT" as const),
          source: "Wallet / Refund",
          reference: w.returnRequestId
            ? `RET-${w.returnRequestId.slice(-6).toUpperCase()}`
            : `WAL-${w.id.slice(-6).toUpperCase()}`,
          customerId: w.userId,
          customerName: w.user?.name || "Customer",
          customerEmail: w.user?.email || null,
          description: w.note || w.reason,
          method: "WALLET",
          status: "COMPLETED",
          amount: amt,
          createdAt: w.createdAt.toISOString(),
        }
      }),
      ...orderRows.map((o) => ({
        id: `order-${o.id}`,
        kind: "PURCHASE" as const,
        source: "Product / Service Order",
        reference: o.orderNumber,
        customerId: o.customerId,
        customerName: o.customer?.name || "Customer",
        customerEmail: o.customer?.email || null,
        description:
          o.paymentStatus === "COMPLETED"
            ? `Paid for Order ${o.orderNumber}`
            : `Order ${o.orderNumber} (${o.paymentMethod || "COD"} — ${o.paymentStatus})`,
        method: o.paymentMethod || "COD",
        status: o.paymentStatus,
        amount: -Math.abs(o.totalAmount),
        createdAt: o.createdAt.toISOString(),
      })),
      ...foodRows.map((f) => ({
        id: `food-${f.id}`,
        kind: "PURCHASE" as const,
        source: "Restaurant Order",
        reference: f.orderNumber,
        customerId: f.customerId,
        customerName: f.customer?.name || "Customer",
        customerEmail: f.customer?.email || null,
        description:
          f.paymentStatus === "COMPLETED"
            ? `Paid for Food Order ${f.orderNumber}`
            : `Food Order ${f.orderNumber} (${f.paymentMethod || "COD"} — ${f.paymentStatus})`,
        method: f.paymentMethod || "COD",
        status: f.paymentStatus,
        amount: -Math.abs(f.totalAmount),
        createdAt: f.createdAt.toISOString(),
      })),
      ...hotelRows.map((h) => ({
        id: `hotel-${h.id}`,
        kind: "PURCHASE" as const,
        source: "Hotel Booking",
        reference: `HB-${h.id.slice(-6).toUpperCase()}`,
        customerId: h.userId,
        customerName: h.user?.name || "Guest",
        customerEmail: h.user?.email || null,
        description: `Hotel booking at ${h.hotel?.name || "Hotel"} (${h.paymentStatus})`,
        method: h.paymentMethod || "COD",
        status: h.paymentStatus,
        amount: -Math.abs(h.totalPrice),
        createdAt: h.createdAt.toISOString(),
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

    const totalSpent =
      Number(orderAgg?._sum.totalAmount || 0) +
      Number(foodAgg?._sum.totalAmount || 0) +
      Number(hotelAgg?._sum.totalPrice || 0)
    const totalWalletCredits = Number(walletAgg?._sum.amount || 0)

    const totalCount = walletTotalCount + orderTotalCount + foodTotalCount + hotelTotalCount
    const start = (page - 1) * perPage
    const paginated = entries.slice(start, start + perPage)

    return NextResponse.json({
      success: true,
      selectedCustomer: selectedCustomer
        ? {
            id: selectedCustomer.id,
            name: selectedCustomer.name || "Customer",
            email: selectedCustomer.email,
            walletBalance: Number(selectedCustomer.walletBalance || 0),
          }
        : null,
      summary: {
        totalSpent,
        totalWalletCredits,
        currentWalletBalance: Number(walletSumAgg._sum.walletBalance || 0),
        totalEntries: totalCount,
      },
      pagination: {
        page,
        perPage,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / perPage)),
      },
      entries: paginated,
    })
  } catch (error: any) {
    console.error("[Admin Customer Statement GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load customer statement" },
      { status: 500 }
    )
  }
}
