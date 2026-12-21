import { NextRequest, NextResponse } from "next/server"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerFoodOrderPayment } from "@/lib/afrimoney-reconcile"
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
  const foodOrder = await prisma.foodOrder.findFirst({
    where: {
      id,
      customerId: authStatus.userId,
    },
  })

  if (!foodOrder) {
    return NextResponse.json({ error: "Food order not found" }, { status: 404 })
  }

  if (foodOrder.paymentStatus !== "PENDING" || foodOrder.status !== "PENDING") {
    return NextResponse.json({
      success: false,
      message: "Food order is already confirmed or completed.",
      status: foodOrder.status,
      paymentStatus: foodOrder.paymentStatus,
    })
  }

  const liveCheck = await verifyCustomerFoodOrderPayment(foodOrder.id, authStatus.userId, { isMobile: true }).catch(() => null)
  if (liveCheck?.paymentStatus === "COMPLETED" || liveCheck?.status === "CONFIRMED") {
    return NextResponse.json({
      success: false,
      message: "Food order payment is already completed.",
      status: liveCheck.status,
      paymentStatus: "COMPLETED",
    })
  }

  // Atomically cancel order & release resources
  const cancelled = await prisma.foodOrder.updateMany({
    where: { id: foodOrder.id, paymentStatus: "PENDING", status: "PENDING" },
    data: {
      status: "CANCELLED",
      paymentStatus: "FAILED",
      settlementStatus: "CANCELLED",
    },
  })
  if (cancelled.count === 0) {
    return NextResponse.json({
      success: false,
      message: "Food order is already confirmed or completed.",
    })
  }

  // Release coupon if used
  await prisma.couponUsage.deleteMany({
    where: { foodOrderId: foodOrder.id },
  }).catch(() => null)

  await logPaymentEvent({
    paymentSection: "FOOD_ORDER",
    entityId: foodOrder.id,
    entityRef: foodOrder.orderNumber,
    foodOrderId: foodOrder.id,
    userId: authStatus.userId,
    gateway: foodOrder.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: foodOrder.paymentStatus,
    source: "Mobile Customer Cancel Pending",
    channel: "MOBILE",
    amount: foodOrder.totalAmount,
    merchantWallet: foodOrder.afriMerchantWallet || foodOrder.omMerchantWallet,
    accountBucket: foodOrder.accountBucket,
    payerPhone: foodOrder.afriMsisdn || foodOrder.omMsisdn,
    gatewayTxnId: foodOrder.afriTxnId || foodOrder.omTxnId,
    gatewayFtxnId: foodOrder.afriFtxnId,
    flotOrderId: foodOrder.flotOrderId,
    flotInternalOrderId: foodOrder.flotInternalOrderId,
    omOrderId: foodOrder.omOrderId,
    omPayToken: foodOrder.omPayToken,
    omTxnId: foodOrder.omTxnId,
    message: "Mobile customer cancelled pending food order before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending food order cancelled and resources released.",
  })
}
