import { NextRequest, NextResponse } from "next/server"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { debitHotelSellerForCancellation } from "@/lib/hotel-ledger"
import { notifyHotelBookingCancelled } from "@/lib/notifications"

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await getMobileCustomerAuth(request)
    if (!auth.ok) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const userId = auth.userId
    const { id: bookingId } = await params

    const booking = await prisma.hotelBooking.findFirst({
      where: {
        id: bookingId,
        userId,
      },
      include: {
        room: { include: { hotel: true } },
      }
    })

    if (!booking) {
      return NextResponse.json({ success: false, error: "Booking not found" }, { status: 404 })
    }

    if (booking.status === "CANCELLED") {
      return NextResponse.json({ success: false, error: "Booking is already cancelled" }, { status: 400 })
    }

    const now = new Date()
    const checkInTime = new Date(booking.checkIn)

    // Calculate time difference in hours
    const diffInMs = checkInTime.getTime() - now.getTime()
    const diffInHours = diffInMs / (1000 * 60 * 60)

    if (diffInHours < 24) {
      return NextResponse.json({ success: false, error: "Bookings can only be cancelled at least 24 hours before check-in date" }, { status: 400 })
    }

    // Release inventory dates
    const stayDates: Date[] = []
    let currentDate = new Date(booking.checkIn.getTime())
    const checkOutDate = new Date(booking.checkOut.getTime())

    while (currentDate < checkOutDate) {
      stayDates.push(new Date(currentDate.getTime()))
      currentDate.setDate(currentDate.getDate() + 1)
    }

    const roomsToRelease = booking.numberOfRooms
    const isRefunded = booking.paymentStatus === "COMPLETED" && booking.totalPrice > 0

    const didCancel = await prisma.$transaction(async (tx) => {
      // 1. Atomically update Booking status to CANCELLED (prevents duplicate refunds on concurrent calls)
      const cancelled = await tx.hotelBooking.updateMany({
        where: { id: bookingId, status: { not: "CANCELLED" } },
        data: { status: "CANCELLED" }
      })
      if (cancelled.count === 0) {
        return false
      }

      // Debit the hotel seller balance & create ledger transaction (no-op for COD/unpaid)
      await debitHotelSellerForCancellation(tx, bookingId)

      // 2. Decrement bookedCount in room availability for each stay date
      for (const date of stayDates) {
        const avail = await tx.roomAvailability.findUnique({
          where: {
            roomId_date: {
              roomId: booking.roomId,
              date
            }
          }
        })
        if (avail) {
          const newBookedCount = Math.max(0, avail.bookedCount - roomsToRelease)
          await tx.roomAvailability.update({
            where: {
              roomId_date: {
                roomId: booking.roomId,
                date
              }
            },
            data: {
              bookedCount: newBookedCount
            }
          })
        }
      }

      // 3. Refund to user wallet balance ONLY if prepaid payment was actually completed
      if (isRefunded) {
        const refundAmount = booking.totalPrice
        await tx.user.update({
          where: { id: userId },
          data: {
            walletBalance: { increment: refundAmount }
          }
        })

        // 4. Create WalletTransaction log
        await tx.walletTransaction.create({
          data: {
            userId,
            amount: refundAmount,
            reason: `Hotel Booking Cancellation Refund`,
            note: `Refund for booking ID: ${bookingId}`
          }
        })
      }

      return true
    })

    if (!didCancel) {
      return NextResponse.json({ success: false, error: "Booking is already cancelled" }, { status: 400 })
    }

    // ── Send Email, SMS & Mobile FCM Push Notifications ──────────────────────
    try {
      const [customerUser, hotelSeller] = await Promise.all([
        prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true },
        }),
        prisma.hotelSeller.findUnique({
          where: { id: booking.room.hotel.hotelSellerId },
          include: { user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } } },
        }),
      ])

      if (customerUser) {
        await notifyHotelBookingCancelled({
          bookingId,
          hotelName: booking.room.hotel.name,
          customer: customerUser,
          hotelSellerUser: hotelSeller?.user ?? null,
          isRefunded,
        })
      }
    } catch (emailErr) {
      console.error("Failed to send booking cancellation notifications:", emailErr)
    }

    return NextResponse.json({
      success: true,
      message: isRefunded
        ? "Booking cancelled and refund processed successfully."
        : "Booking cancelled successfully.",
    })
  } catch (error) {
    console.error("Cancellation error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
