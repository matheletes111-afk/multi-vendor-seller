import { NextRequest, NextResponse } from "next/server"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { verifyCustomerHotelBookingPayment } from "@/lib/afrimoney-reconcile"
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
  const booking = await prisma.hotelBooking.findFirst({
    where: {
      id,
      userId: authStatus.userId,
    },
  })

  if (!booking) {
    return NextResponse.json({ error: "Booking not found" }, { status: 404 })
  }

  if (booking.paymentStatus !== "PENDING" || booking.status !== "PENDING") {
    return NextResponse.json({
      success: false,
      message: "Booking is already confirmed or completed.",
      status: booking.status,
      paymentStatus: booking.paymentStatus,
    })
  }

  const liveCheck = await verifyCustomerHotelBookingPayment(booking.id, authStatus.userId, { isMobile: true }).catch(() => null)
  if (liveCheck?.paymentStatus === "COMPLETED" || liveCheck?.status === "CONFIRMED") {
    return NextResponse.json({
      success: false,
      message: "Hotel booking payment is already completed.",
      status: liveCheck.status,
      paymentStatus: "COMPLETED",
    })
  }

  // Atomically cancel booking & release room availability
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
      message: "Booking is already confirmed or completed.",
    })
  }

  await prisma.roomAvailability.updateMany({
    where: {
      roomId: booking.roomId,
      date: { gte: booking.checkIn, lt: booking.checkOut },
    },
    data: { bookedCount: { decrement: booking.numberOfRooms } },
  }).catch(() => null)

  // Release coupon if used
  await prisma.couponUsage.deleteMany({
    where: { hotelBookingId: booking.id },
  }).catch(() => null)

  await logPaymentEvent({
    paymentSection: "HOTEL_BOOKING",
    entityId: booking.id,
    entityRef: booking.id,
    hotelBookingId: booking.id,
    userId: authStatus.userId,
    gateway: booking.paymentMethod,
    eventType: "CANCELLED",
    status: "CANCELLED",
    previousStatus: booking.paymentStatus,
    source: "Mobile Customer Cancel Pending",
    channel: "MOBILE",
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
    message: "Mobile customer cancelled pending hotel booking before payment completion",
    request,
  })

  return NextResponse.json({
    success: true,
    message: "Pending booking cancelled and room released.",
  })
}
