import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { queryAfriMoneyTransaction } from "@/lib/afrimoney"
import { verifyFlotPaymentAttempt } from "@/lib/flot"
import { creditHotelSellerForBooking } from "@/lib/hotel-ledger"
import { notifyHotelBookingConfirmed, notifyPaymentFailed } from "@/lib/notifications"

export const dynamic = "force-dynamic"

async function resolveCustomerUserId(request: NextRequest): Promise<string | null> {
  const session = await auth()
  if (session?.user?.id) return session.user.id

  const mobileAuth = await getMobileCustomerAuth(request)
  if (mobileAuth.ok) return mobileAuth.userId

  return null
}

export async function GET(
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

  if (booking.paymentStatus === "COMPLETED" || booking.paymentStatus === "FAILED") {
    return NextResponse.json({
      success: booking.paymentStatus === "COMPLETED",
      paymentStatus: booking.paymentStatus,
      status: booking.status,
      paidAt: booking.paidAt,
      afriTxnId: booking.afriTxnId,
      flotOrderId: booking.flotOrderId,
      paymentMethod: booking.paymentMethod,
      data: booking,
    })
  }

  if (booking.afriFtxnId) {
    try {
      const enqRes = await queryAfriMoneyTransaction(booking.afriFtxnId).catch(() => null)
      const txnStatus = enqRes?.COMMAND?.TXNSTATUS || enqRes?.txn_status || ""
      const isSuccess = txnStatus.toUpperCase() === "TS" || txnStatus.toUpperCase() === "SUCCESS"
      const isFailed = txnStatus.toUpperCase() === "TF" || txnStatus.toUpperCase().includes("FAIL")

      if (isSuccess) {
        const txnId = enqRes?.COMMAND?.TXNID || enqRes?.transaction_id || null
        const transitioned = await prisma.hotelBooking.updateMany({
          where: { id: booking.id, paymentStatus: { not: "COMPLETED" } },
          data: {
            paymentStatus: "COMPLETED",
            status: "CONFIRMED",
            settlementStatus: "ESCROW_HELD",
            afriTxnId: txnId || booking.afriTxnId,
            paidAt: new Date(),
          },
        })

        await creditHotelSellerForBooking(prisma, booking.id).catch((err) =>
          console.error("Error crediting hotel seller:", err)
        )
        if (transitioned.count > 0) {
          await notifyHotelBookingConfirmed(booking.id)
        }

        return NextResponse.json({
          success: true,
          paymentStatus: "COMPLETED",
          status: "CONFIRMED",
          paidAt: new Date(),
          afriTxnId: txnId || booking.afriTxnId,
        })
      } else if (isFailed) {
        const transitionedFail = await prisma.hotelBooking.updateMany({
          where: { id: booking.id, paymentStatus: "PENDING" },
          data: {
            paymentStatus: "FAILED",
            status: "CANCELLED",
            settlementStatus: "CANCELLED",
          },
        })

        if (transitionedFail.count > 0) {
          // Rollback room availability
          try {
            const start = new Date(booking.checkIn)
            const end = new Date(booking.checkOut)
            for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
              await prisma.roomAvailability.updateMany({
                where: {
                  roomId: booking.roomId,
                  date: new Date(d.toISOString().split("T")[0]),
                },
                data: {
                  bookedCount: { decrement: booking.numberOfRooms },
                },
              })
            }
          } catch (availErr) {
            console.warn("[Verify Payment] Could not release room availability:", availErr)
          }

          await prisma.couponUsage.deleteMany({
            where: { hotelBookingId: booking.id },
          }).catch(() => null)

          await notifyPaymentFailed({
            userId: booking.userId,
            entityType: "HOTEL_BOOKING",
            reference: booking.id,
            entityId: booking.id,
            amount: booking.totalPrice,
          })
        }

        return NextResponse.json({
          success: false,
          paymentStatus: "FAILED",
          status: "CANCELLED",
        })
      }
    } catch (queryErr) {
      console.warn("[Verify Payment] AfriMoney transaction query error:", queryErr)
    }
  }

  // Active query to Float gateway if Float identifiers exist
  if (booking.flotOrderId && booking.flotInternalOrderId) {
    try {
      const attempt = await verifyFlotPaymentAttempt({
        externalOrderId: booking.flotOrderId,
        internalOrderId: booking.flotInternalOrderId,
      })

      if (attempt?.status === "completed") {
        const transitioned = await prisma.hotelBooking.updateMany({
          where: { id: booking.id, paymentStatus: { not: "COMPLETED" } },
          data: {
            paymentStatus: "COMPLETED",
            paymentMethod: "FLOAT",
            status: "CONFIRMED",
            settlementStatus: "ESCROW_HELD",
            paidAt: new Date(),
          },
        })
        const updatedBooking = (await prisma.hotelBooking.findUnique({ where: { id: booking.id } })) ?? booking

        await creditHotelSellerForBooking(prisma, booking.id).catch((err) =>
          console.error("Error crediting hotel seller:", err)
        )
        if (transitioned.count > 0) {
          await notifyHotelBookingConfirmed(booking.id)
        }

        return NextResponse.json({
          success: true,
          paymentStatus: "COMPLETED",
          status: "CONFIRMED",
          paidAt: updatedBooking.paidAt,
          paymentMethod: "FLOAT",
          flotOrderId: booking.flotOrderId,
          data: updatedBooking,
        })
      } else if (attempt?.status === "failed") {
        return NextResponse.json({
          success: false,
          paymentStatus: "FAILED",
          status: booking.status,
          flotOrderId: booking.flotOrderId,
          paymentMethod: "FLOAT",
          message: "Float card payment attempt was unsuccessful. You may retry or choose another payment method.",
        })
      }
    } catch (flotQueryErr) {
      console.warn("[Hotel Verify Payment] Float attempt query error:", flotQueryErr)
    }
  }

  return NextResponse.json({
    success: false,
    paymentStatus: booking.paymentStatus,
    status: booking.status,
  })
}

