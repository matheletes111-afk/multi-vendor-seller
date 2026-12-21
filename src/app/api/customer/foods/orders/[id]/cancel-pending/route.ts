import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerFoodOrderPayment } from "@/lib/afrimoney-reconcile"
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
  const foodOrder = await prisma.foodOrder.findFirst({
    where: {
      id,
      customerId,
    },
  })

  if (!foodOrder) {
    return NextResponse.json({ error: "Food order not found" }, { status: 404 })
  }

  if (foodOrder.paymentStatus !== "PENDING" || foodOrder.status !== "PENDING") {
    return NextResponse.json({
      success: false,
      message: "Food order is already completed or processed.",
      status: foodOrder.status,
      paymentStatus: foodOrder.paymentStatus,
    })
  }

  const liveCheck = await verifyCustomerFoodOrderPayment(foodOrder.id, customerId, { isMobile: false }).catch(() => null)
  if (liveCheck?.paymentStatus === "COMPLETED" || liveCheck?.status === "CONFIRMED") {
    return NextResponse.json({
      success: false,
      message: "Food order payment is already completed.",
      status: liveCheck.status,
      paymentStatus: "COMPLETED",
    })
  }

  // Atomically cancel order & payment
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
      message: "Food order is already completed or processed.",
    })
  }

  // Restore coupon
  await prisma.couponUsage.deleteMany({
    where: { foodOrderId: foodOrder.id },
  }).catch(() => null)

  const channel = request.headers.get("authorization")?.startsWith("Bearer ") ? "MOBILE" : "WEB"
  await logPaymentEvent({
    paymentSection: "FOOD_ORDER",
    entityId: foodOrder.id,
    entityRef: foodOrder.orderNumber,
    foodOrderId: foodOrder.id,
    userId: customerId,
    gateway: foodOrder.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: foodOrder.paymentStatus,
    source: "Customer Cancel Pending",
    channel,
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
    message: "Customer cancelled pending food order before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending food order cancelled successfully.",
  })
}

