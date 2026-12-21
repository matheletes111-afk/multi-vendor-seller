import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerHotelBookingPayment } from "@/lib/afrimoney-reconcile"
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
  const booking = await prisma.hotelBooking.findFirst({
    where: {
      id,
      userId: customerId,
    },
  })

  if (!booking) {
    return NextResponse.json({ error: "Hotel booking not found" }, { status: 404 })
  }

  if (booking.paymentStatus !== "PENDING" || booking.status !== "PENDING") {
    return NextResponse.json({
      success: false,
      message: "Hotel booking is already completed or processed.",
      status: booking.status,
      paymentStatus: booking.paymentStatus,
    })
  }

  const liveCheck = await verifyCustomerHotelBookingPayment(booking.id, customerId, { isMobile: false }).catch(() => null)
  if (liveCheck?.paymentStatus === "COMPLETED" || liveCheck?.status === "CONFIRMED") {
    return NextResponse.json({
      success: false,
      message: "Hotel booking payment is already completed.",
      status: liveCheck.status,
      paymentStatus: "COMPLETED",
    })
  }

  // Atomically cancel booking & payment
  const cancelled = await prisma.hotelBooking.updateMany({
    where: { id: booking.id, paymentStatus: "PENDING", status: "PENDING" },
    data: {
      status: "CANCELLED",
      paymentStatus: "FAILED",
      settlementStatus: "CANCELLED",
    },
  })
  if (cancelled.count === 0) {
    return NextResponse.json({
      success: false,
      message: "Hotel booking is already completed or processed.",
    })
  }

  // Rollback room availability (date-range matches UTC midnight dates safely across timezones)
  try {
    await prisma.roomAvailability.updateMany({
      where: {
        roomId: booking.roomId,
        date: { gte: booking.checkIn, lt: booking.checkOut },
      },
      data: {
        bookedCount: { decrement: booking.numberOfRooms },
      },
    })
  } catch (availErr) {
    console.warn("[Cancel Pending Booking] Could not release room availability:", availErr)
  }

  // Restore coupon
  await prisma.couponUsage.deleteMany({
    where: { hotelBookingId: booking.id },
  }).catch(() => null)

  const channel = request.headers.get("authorization")?.startsWith("Bearer ") ? "MOBILE" : "WEB"
  await logPaymentEvent({
    paymentSection: "HOTEL_BOOKING",
    entityId: booking.id,
    entityRef: booking.id,
    hotelBookingId: booking.id,
    userId: customerId,
    gateway: booking.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: booking.paymentStatus,
    source: "Customer Cancel Pending",
    channel,
    amount: booking.totalPrice,
    merchantWallet: booking.afriMerchantWallet || booking.omMerchantWallet,
    accountBucket: booking.accountBucket,
    payerPhone: booking.afriMsisdn || booking.omMsisdn,
    gatewayTxnId: booking.afriTxnId || booking.omTxnId,
    gatewayFtxnId: booking.afriFtxnId,
    flotOrderId: booking.flotOrderId,
    flotInternalOrderId: booking.flotInternalOrderId,
    omOrderId: booking.omOrderId,
    omPayToken: booking.omPayToken,
    omTxnId: booking.omTxnId,
    message: "Customer cancelled pending hotel booking before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending hotel booking cancelled and room availability released.",
  })
}

