import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { deriveOrderStatus } from "@/lib/order-status"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import { requireAdminCustomerAccess } from "@/lib/admin-customer-helpers"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse

    const { searchParams } = new URL(request.url)
    const customerId = (searchParams.get("customerId") || "").trim()
    const search = (searchParams.get("search") || "").trim()
    const typeFilter = (searchParams.get("type") || "ALL").toUpperCase()
    const { page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? "20",
    })

    const includeOrders = typeFilter === "ALL" || typeFilter === "PRODUCT_SERVICE"
    const includeFood = typeFilter === "ALL" || typeFilter === "FOOD"
    const includeHotels = typeFilter === "ALL" || typeFilter === "HOTEL"

    const orderWhere: any = {}
    const foodWhere: any = {}
    const hotelWhere: any = {}

    if (customerId) {
      orderWhere.customerId = customerId
      foodWhere.customerId = customerId
      hotelWhere.userId = customerId
    }

    if (search) {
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
        { hotel: { name: { contains: search, mode: "insensitive" } } },
      ]
    }

    const fetchLimit = Math.min(page * perPage, 1000)

    const [productServiceCount, foodCount, hotelCount, orders, foods, hotels] = await Promise.all([
      includeOrders ? prisma.order.count({ where: orderWhere }) : 0,
      includeFood ? prisma.foodOrder.count({ where: foodWhere }) : 0,
      includeHotels ? prisma.hotelBooking.count({ where: hotelWhere }) : 0,
      includeOrders
        ? prisma.order.findMany({
            where: orderWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              orderNumber: true,
              totalAmount: true,
              status: true,
              paymentMethod: true,
              paymentStatus: true,
              createdAt: true,
              customerId: true,
              customer: { select: { name: true, email: true } },
              items: {
                select: {
                  itemStatus: true,
                  productNameSnapshot: true,
                  serviceNameSnapshot: true,
                  quantity: true,
                },
              },
            },
          })
        : [],
      includeFood
        ? prisma.foodOrder.findMany({
            where: foodWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              orderNumber: true,
              totalAmount: true,
              status: true,
              paymentMethod: true,
              paymentStatus: true,
              createdAt: true,
              customerId: true,
              customer: { select: { name: true, email: true } },
              restaurantSeller: {
                select: { businessInfo: { select: { businessName: true } } },
              },
              _count: { select: { items: true } },
            },
          })
        : [],
      includeHotels
        ? prisma.hotelBooking.findMany({
            where: hotelWhere,
            take: fetchLimit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              totalPrice: true,
              status: true,
              paymentMethod: true,
              paymentStatus: true,
              checkIn: true,
              checkOut: true,
              createdAt: true,
              userId: true,
              user: { select: { name: true, email: true } },
              hotel: { select: { name: true } },
              room: { select: { name: true } },
            },
          })
        : [],
    ])

    const combined = [
      ...orders.map((o) => {
        const hasService = o.items.some((i) => i.serviceNameSnapshot)
        const hasProduct = o.items.some((i) => i.productNameSnapshot)
        const itemSummary = o.items
          .slice(0, 2)
          .map((i) => `${i.productNameSnapshot || i.serviceNameSnapshot || "Item"} ×${i.quantity}`)
          .join(", ")
        return {
          id: o.id,
          category: hasService && !hasProduct ? "SERVICE" : "PRODUCT",
          reference: o.orderNumber,
          customerId: o.customerId,
          customerName: o.customer?.name || "Customer",
          customerEmail: o.customer?.email || null,
          summary: o.items.length > 2 ? `${itemSummary} +${o.items.length - 2} more` : itemSummary || "Order",
          amount: o.totalAmount,
          status: o.items.length > 0 ? deriveOrderStatus(o.items.map((i) => i.itemStatus)) : o.status,
          paymentMethod: o.paymentMethod || "COD",
          paymentStatus: o.paymentStatus,
          createdAt: o.createdAt.toISOString(),
        }
      }),
      ...foods.map((f) => ({
        id: f.id,
        category: "FOOD",
        reference: f.orderNumber,
        customerId: f.customerId,
        customerName: f.customer?.name || "Customer",
        customerEmail: f.customer?.email || null,
        summary: `${f.restaurantSeller?.businessInfo?.businessName || "Restaurant"} (${f._count.items} dish${f._count.items === 1 ? "" : "es"})`,
        amount: f.totalAmount,
        status: f.status,
        paymentMethod: f.paymentMethod || "COD",
        paymentStatus: f.paymentStatus,
        createdAt: f.createdAt.toISOString(),
      })),
      ...hotels.map((h) => ({
        id: h.id,
        category: "HOTEL",
        reference: `HB-${h.id.slice(-6).toUpperCase()}`,
        customerId: h.userId,
        customerName: h.user?.name || "Guest",
        customerEmail: h.user?.email || null,
        summary: `${h.hotel?.name || "Hotel"} — ${h.room?.name || "Room"}`,
        amount: h.totalPrice,
        status: h.status,
        paymentMethod: h.paymentMethod || "COD",
        paymentStatus: h.paymentStatus,
        createdAt: h.createdAt.toISOString(),
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

    const totalCount = productServiceCount + foodCount + hotelCount
    const start = (page - 1) * perPage
    const paginated = combined.slice(start, start + perPage)

    return NextResponse.json({
      success: true,
      summary: {
        totalShown: totalCount,
        productServiceCount,
        foodCount,
        hotelCount,
      },
      pagination: {
        page,
        perPage,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / perPage)),
      },
      purchases: paginated,
    })
  } catch (error: any) {
    console.error("[Admin Customer Purchase History GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load purchase history" },
      { status: 500 }
    )
  }
}
