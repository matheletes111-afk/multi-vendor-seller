import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerFoodOrderPayment } from "@/lib/afrimoney-reconcile"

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

  return NextResponse.json({
    success: true,
    message: "Pending food order cancelled successfully.",
  })
}

