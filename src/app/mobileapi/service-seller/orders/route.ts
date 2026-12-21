import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { getMobileSellerAuth } from "../../_helpers/seller-auth"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import { deriveOrderStatus } from "@/lib/order-status"
import { parseStoredFlotLink } from "@/lib/flot"

/** GET orders for current service seller (mobile). */
export async function GET(request: NextRequest) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_SERVICE)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const [seller, globalSetting] = await Promise.all([
    prisma.seller.findUnique({
      where: { userId: authStatus.userId },
      select: { id: true, commissionRate: true },
    }),
    (prisma as any).globalSetting.findFirst({
      select: { baseCommission: true, serviceBaseCommission: true },
    }) as Promise<{ baseCommission?: number; serviceBaseCommission?: number } | null>,
  ])

  const commissionRate =
    (seller as any)?.commissionRate ??
    (globalSetting as any)?.serviceBaseCommission ??
    (globalSetting as any)?.baseCommission ??
    10.0

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const { searchParams } = new URL(request.url)
  const { skip, take, page, perPage } = getPaginationFromSearchParams({
    page: searchParams.get("page") ?? undefined,
    perPage: searchParams.get("perPage") ?? undefined,
  })

  const orderNumber = searchParams.get("orderNumber")
  const customerName = searchParams.get("customerName")
  const email = searchParams.get("email")
  const serviceName = searchParams.get("serviceName")
  const startDate = searchParams.get("startDate")
  const endDate = searchParams.get("endDate")
  const status = searchParams.get("status")

  const where: any = {
    items: {
      some: {
        sellerId: seller.id,
        serviceId: { not: null },
      },
    },
  }

  if (orderNumber) {
    const cleanOrderNumber = orderNumber.startsWith("#") ? orderNumber.slice(1) : orderNumber
    where.orderNumber = { contains: cleanOrderNumber, mode: "insensitive" }
  }

  if (customerName || email) {
    where.customer = {}
    if (customerName) {
      where.customer.name = { contains: customerName, mode: "insensitive" }
    }
    if (email) {
      where.customer.email = { contains: email, mode: "insensitive" }
    }
  }

  if (serviceName) {
    where.items.some.OR = [
      { serviceNameSnapshot: { contains: serviceName, mode: "insensitive" } },
      { service: { name: { contains: serviceName, mode: "insensitive" } } },
    ]
  }

  if (startDate || endDate) {
    const dateFilter: any = {}
    if (startDate) {
      const start = new Date(startDate)
      if (!isNaN(start.getTime())) {
        dateFilter.gte = start
      }
    }
    if (endDate) {
      const end = new Date(endDate)
      if (!isNaN(end.getTime())) {
        end.setHours(23, 59, 59, 999)
        dateFilter.lte = end
      }
    }
    if (Object.keys(dateFilter).length > 0) {
      where.createdAt = dateFilter
    }
  }

  if (status && status !== "ALL") {
    where.items.some.itemStatus = status
  }

  const [orders, totalCount] = await Promise.all([
    prisma.order.findMany({
      where,
      skip,
      take,
      include: {
        customer: true,
        items: {
          where: { sellerId: seller.id, serviceId: { not: null } },
          include: {
            service: { select: { images: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.order.count({ where }),
  ])

  const totalPages = Math.ceil(totalCount / perPage) || 1

  function firstImageUrl(images: unknown): string | null {
    if (Array.isArray(images) && images.length > 0 && typeof images[0] === "string") return images[0]
    if (typeof images === "string") return images
    try {
      const parsed = typeof images === "string" ? JSON.parse(images) : images
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "string") return parsed[0]
    } catch { /* ignore */ }
    return null
  }

  const serialized = orders.map((order) => {
    const sellerItems = order.items
    const sellerSubtotal = sellerItems.reduce((sum, item) => sum + item.subtotal, 0)
    let sellerCouponDiscount = 0
    if (order.couponDiscount && order.subtotal > 0) {
      sellerCouponDiscount = Number(((order.couponDiscount * sellerSubtotal) / order.subtotal).toFixed(2))
    }
    const grossAmount = Math.max(0, sellerItems.reduce((sum, item) => sum + (item.subtotalInclGst ?? item.subtotal + item.gstAmount) + item.shippingAmount, 0) - sellerCouponDiscount)
    const commissionAmount = Math.round(grossAmount * (commissionRate / 100) * 100) / 100
    const sellerNet = Math.max(0, Math.round((grossAmount - commissionAmount) * 100) / 100)
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: deriveOrderStatus(sellerItems.map((item) => item.itemStatus)),
      totalAmount: grossAmount,
      commissionRate,
      commissionAmount,
      sellerNet,
      createdAt: order.createdAt,
      customer: {
        name: order.customer?.name ?? null,
        email: order.customer?.email ?? null,
      },
      couponCode: order.couponCode,
      couponDiscount: sellerCouponDiscount,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      afriTxnId: order.afriTxnId ?? null,
      flotOrderId: order.flotOrderId ?? null,
      omOrderId: order.omOrderId ?? null,
      omTxnId: order.omTxnId ?? null,
      ...parseStoredFlotLink(order.flotPaymentLink),
      paidAt: order.paidAt ? order.paidAt.toISOString() : null,
      items: sellerItems.map(item => {
        const imageUrl = firstImageUrl(item.service?.images) ?? null
        return {
          id: item.id,
          serviceNameSnapshot: item.serviceNameSnapshot,
          quantity: item.quantity,
          price: item.price,
          imageUrl,
          status: item.itemStatus
        }
      })
    }
  })

  return NextResponse.json({
    orders: serialized,
    commissionRate,
    totalCount,
    totalPages,
    page,
    perPage,
  })
}
