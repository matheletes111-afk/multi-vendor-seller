import { NextRequest, NextResponse } from "next/server"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerOrderPayment } from "@/lib/afrimoney-reconcile"
import { logPaymentEvent } from "@/lib/payment-logger"

export const dynamic = "force-dynamic"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileCustomerAuth(request)
  if (!authStatus.ok || !authStatus.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const order = await prisma.order.findFirst({
    where: {
      id,
      customerId: authStatus.userId,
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

  const liveCheck = await verifyCustomerOrderPayment(order.id, authStatus.userId, { isMobile: true }).catch(() => null)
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
    where: { orderId: order.id },
    data: {
      itemStatus: "CANCELLED",
      settlementStatus: "CANCELLED",
    },
  })

  // Restore inventory stock and service slots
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

  // Release coupon if used
  await prisma.couponUsage.deleteMany({
    where: { orderId: order.id },
  }).catch(() => null)

  await logPaymentEvent({
    paymentSection: "ORDER",
    entityId: order.id,
    entityRef: order.orderNumber,
    orderId: order.id,
    userId: authStatus.userId,
    gateway: order.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: order.paymentStatus,
    source: "Mobile Customer Cancel Pending",
    channel: "MOBILE",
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
    message: "Mobile customer cancelled pending order before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending order cancelled and resources released.",
  })
}
