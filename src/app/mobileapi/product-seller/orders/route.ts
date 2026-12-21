import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { getMobileSellerAuth } from "../../_helpers/seller-auth"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import { deriveOrderStatus } from "@/lib/order-status"
import { parseStoredFlotLink } from "@/lib/flot"

/** GET orders for current product seller (mobile). */
export async function GET(request: NextRequest) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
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
      select: { baseCommission: true, productBaseCommission: true },
    }) as Promise<{ baseCommission?: number; productBaseCommission?: number } | null>,
  ])

  const commissionRate =
    (seller as any)?.commissionRate ??
    (globalSetting as any)?.productBaseCommission ??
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
  const productName = searchParams.get("productName")
  const startDate = searchParams.get("startDate")
  const endDate = searchParams.get("endDate")
  const status = searchParams.get("status")

  const where: any = {
    items: {
      some: {
        sellerId: seller.id,
        productId: { not: null },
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

  if (productName) {
    where.items.some.OR = [
      { productNameSnapshot: { contains: productName, mode: "insensitive" } },
      { product: { name: { contains: productName, mode: "insensitive" } } },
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
          where: { sellerId: seller.id, productId: { not: null } },
          include: {
            product: { select: { images: true } },
            productVariant: { select: { images: true } },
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
    const itemGross = Math.max(0, sellerItems.reduce((sum, item) => sum + (item.subtotalInclGst ?? item.subtotal + item.gstAmount), 0) - sellerCouponDiscount)
    const selfShipping = sellerItems.filter(i => i.isSelfDelivery).reduce((s, i) => s + (i.shippingAmount || 0), 0)
    const commissionAmount = Math.round(itemGross * (commissionRate / 100) * 100) / 100
    const sellerNet = Math.max(0, Math.round((itemGross - commissionAmount + selfShipping) * 100) / 100)
    const totalShipping = sellerItems.reduce((sum, item) => sum + item.shippingAmount, 0)
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: deriveOrderStatus(sellerItems.map((item) => item.itemStatus)),
      totalAmount: itemGross + totalShipping,
      itemGross,
      itemTotalWithShipping: itemGross + totalShipping,
      commissionRate,
      commissionAmount,
      sellerNet,
      netRevenue: sellerNet,
      netEarnings: sellerNet,
      subtotal: sellerSubtotal,
      tax: sellerItems.reduce((sum, item) => sum + item.gstAmount, 0),
      shipping: totalShipping,
      customerPaidShipping: totalShipping,
      deliveryBoyCharges: 0,
      deliveryFeeDeducted: 0,
      deliveryFeeEarned: selfShipping,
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
        const imageUrl = firstImageUrl(item.productVariant?.images) ?? firstImageUrl(item.product?.images) ?? firstImageUrl(item.service?.images) ?? null
        const lineGross = Number((item.subtotalInclGst ?? item.subtotal + item.gstAmount).toFixed(2))
        const isSelf = Boolean(item.isSelfDelivery)
        const ship = Number((item.shippingAmount || 0).toFixed(2))
        const comm = Number((item.commissionAmount || 0).toFixed(2))
        const lineNet = isSelf
          ? Number(Math.max(0, lineGross + ship - comm).toFixed(2))
          : Number(Math.max(0, lineGross - comm).toFixed(2))
        return {
          id: item.id,
          productNameSnapshot: item.productNameSnapshot,
          quantity: item.quantity,
          price: item.price,
          subtotal: item.subtotal,
          hasGst: item.hasGst,
          gstAmount: item.gstAmount,
          subtotalInclGst: item.subtotalInclGst,
          itemGross: lineGross,
          itemTotalWithShipping: Number((lineGross + ship).toFixed(2)),
          shippingAmount: item.shippingAmount,
          commissionAmount: comm,
          commissionRateSnapshot: item.commissionRateSnapshot,
          deliveryFeeDeducted: 0,
          deliveryFeeEarned: isSelf ? ship : 0,
          sellerNet: lineNet,
          netRevenue: lineNet,
          netPayout: lineNet,
          isSelfDelivery: isSelf,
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
