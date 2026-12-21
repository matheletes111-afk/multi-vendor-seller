import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerOrderPayment } from "@/lib/afrimoney-reconcile"
import { logPaymentEvent } from "@/lib/payment-logger"

export const dynamic = "force-dynamic"

async function resolveCustomerUserId(request: NextRequest): Promise<string | null> {
  const session = await auth()
  if (session?.user?.id) return session.user.id

  const mobileAuth = await getMobileCustomerAuth(request)
  if (mobileAuth.ok) return mobileAuth.userId

  return null
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const customerId = await resolveCustomerUserId(request)
  if (!customerId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const order = await prisma.order.findFirst({
    where: {
      id,
      customerId,
    },
    include: {
      items: true,
    },
  })

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 })
  }

  // Only cancel if payment is still pending
  if (order.paymentStatus !== "PENDING" || order.status !== "PENDING") {
    return NextResponse.json({
      success: false,
      message: "Order is already completed or processed.",
      status: order.status,
      paymentStatus: order.paymentStatus,
    })
  }

  // Final live gateway verification before cancelling (prevents race with late approval/callback)
  const liveCheck = await verifyCustomerOrderPayment(order.id, customerId, { isMobile: false }).catch(() => null)
  if (liveCheck?.paymentStatus === "COMPLETED" || liveCheck?.status === "CONFIRMED") {
    return NextResponse.json({
      success: false,
      message: "Order payment is already completed.",
      status: liveCheck.status,
      paymentStatus: "COMPLETED",
    })
  }

  // Atomically mark order & items as CANCELLED
  const cancelledOrder = await prisma.order.updateMany({
    where: { id: order.id, paymentStatus: "PENDING", status: "PENDING" },
    data: {
      status: "CANCELLED",
      paymentStatus: "FAILED",
    },
  })
  if (cancelledOrder.count === 0) {
    return NextResponse.json({
      success: false,
      message: "Order is already completed or processed.",
    })
  }

  await prisma.orderItem.updateMany({
    where: { orderId: order.id, itemStatus: "PENDING" },
    data: { itemStatus: "CANCELLED", settlementStatus: "CANCELLED" },
  })

  // Restore inventory & booked slots
  for (const item of order.items) {
    if (item.productVariantId) {
      await prisma.productVariant.update({
        where: { id: item.productVariantId },
        data: { stock: { increment: item.quantity } },
      }).catch(() => null)
    }
    if (item.serviceSlotId) {
      await prisma.serviceSlot.update({
        where: { id: item.serviceSlotId },
        data: { isBooked: false },
      }).catch(() => null)
    }
  }

  // Restore coupon usage
  await prisma.couponUsage.deleteMany({
    where: { orderId: order.id },
  }).catch(() => null)

  const channel = request.headers.get("authorization")?.startsWith("Bearer ") ? "MOBILE" : "WEB"
  await logPaymentEvent({
    paymentSection: "ORDER",
    entityId: order.id,
    entityRef: order.orderNumber,
    orderId: order.id,
    userId: customerId,
    gateway: order.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: order.paymentStatus,
    source: "Customer Cancel Pending",
    channel,
    amount: order.totalAmount,
    merchantWallet: order.afriMerchantWallet || order.omMerchantWallet,
    accountBucket: order.accountBucket,
    payerPhone: order.afriMsisdn || order.omMsisdn,
    gatewayTxnId: order.afriTxnId || order.omTxnId,
    gatewayFtxnId: order.afriFtxnId,
    flotOrderId: order.flotOrderId,
    flotInternalOrderId: order.flotInternalOrderId,
    omOrderId: order.omOrderId,
    omPayToken: order.omPayToken,
    omTxnId: order.omTxnId,
    message: "Customer cancelled pending order before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending payment order cancelled and inventory restored.",
  })
}

