import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { creditHotelSellerForBooking } from "@/lib/hotel-ledger"
import { notifyHotelBookingConfirmed } from "@/lib/notifications"
import { validateCoupon } from "@/lib/coupons"
import { isSellerSubscriptionActive } from "@/lib/subscriptions"
import { PlanType } from "@prisma/client"
import { AFRIMONEY_POLLING_CONFIG, buildAfriMoneyExternalRef, getAfriMoneyConfig, initiateAfriMoneyPushUssd } from "@/lib/afrimoney"
import { reconcileHotelBookingPayment } from "@/lib/afrimoney-reconcile"
import { createFlotPaymentLink, normalizeFlotPaymentType } from "@/lib/flot"
import { buildOrangeMoneyOrderId, buildOrangeMoneyUrls, createOrangeMoneyWebPayment, getOrangeMoneyConfig } from "@/lib/orangemoney"
import { logPaymentEvent } from "@/lib/payment-logger"

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    if (!session?.user || !session.user.id) {
      return NextResponse.json({ success: false, error: "Authentication required to book a room" }, { status: 401 })
    }

    if (session.user.role !== "CUSTOMER") {
      return NextResponse.json({ success: false, error: "Only users with the customer role can book hotel rooms" }, { status: 403 })
    }

    const { id: roomId } = await params
    const body = await request.json().catch(() => ({}))
    const {
      checkIn,
      checkOut,
      numberOfRooms = 1,
      guestName,
      guestPhone,
      adults = 2,
      children = 0,
      couponCode,
      paymentMethod,
      payerMsisdn,
      flotPaymentType: rawFlotPaymentType,
      paymentType: rawPaymentType,
    } = body

    const requestedPaymentMethod =
      paymentMethod === "AFRIMONEY"
        ? "AFRIMONEY"
        : paymentMethod === "ORANGE_MONEY"
        ? "ORANGE_MONEY"
        : paymentMethod === "FLOAT"
        ? "FLOAT"
        : "COD"
    const flotPaymentType = normalizeFlotPaymentType(rawFlotPaymentType ?? rawPaymentType, "card")
    const payerPhone = typeof payerMsisdn === "string" ? payerMsisdn.trim() : (guestPhone ? String(guestPhone).trim() : "")

    if (requestedPaymentMethod === "AFRIMONEY" && !payerPhone && !(couponCode && String(couponCode).trim())) {
      return NextResponse.json({ success: false, error: "AfriMoney phone number (payerMsisdn) is required for AfriMoney payment" }, { status: 400 })
    }

    if (!checkIn || !checkOut || !guestName || !guestPhone) {
      return NextResponse.json({ success: false, error: "Missing required booking details (check-in, check-out, guest name/phone)" }, { status: 400 })
    }

    const checkInDate = new Date(checkIn)
    const checkOutDate = new Date(checkOut)

    // Normalize dates to start of day to avoid timezone hours skewing stay calculations
    checkInDate.setHours(0, 0, 0, 0)
    checkOutDate.setHours(0, 0, 0, 0)

    const now = new Date()
    now.setHours(0, 0, 0, 0)

    if (checkInDate < now) {
      return NextResponse.json({ success: false, error: "Check-in date cannot be in the past" }, { status: 400 })
    }

    if (checkOutDate <= checkInDate) {
      return NextResponse.json({ success: false, error: "Check-out date must be after check-in date" }, { status: 400 })
    }

    const room = await prisma.room.findFirst({
      where: { id: roomId, isActive: true, isDeleted: false },
      include: { hotel: true }
    })

    if (!room || !room.hotel || room.hotel.isDeleted || !room.hotel.isActive) {
      return NextResponse.json({ success: false, error: "Room or hotel not found or no longer active" }, { status: 404 })
    }

    const isSubActive = await isSellerSubscriptionActive(PlanType.HOTEL, room.hotel.hotelSellerId)
    if (!isSubActive) {
      return NextResponse.json({ success: false, error: "This hotel is currently not accepting new bookings because its subscription has expired." }, { status: 400 })
    }

    // Validate numberOfRooms within range
    const roomsToBook = Math.max(1, parseInt(String(numberOfRooms), 10) || 1)
    if (roomsToBook > room.totalRooms) {
      return NextResponse.json({ success: false, error: `Maximum ${room.totalRooms} rooms can be booked for this category` }, { status: 400 })
    }

    // Generate list of dates of stay (excluding checkOut night)
    const stayDates: Date[] = []
    let currentDate = new Date(checkInDate)
    while (currentDate < checkOutDate) {
      stayDates.push(new Date(currentDate))
      currentDate.setDate(currentDate.getDate() + 1)
    }

    if (stayDates.length === 0) {
      return NextResponse.json({ success: false, error: "Stay duration must be at least 1 night" }, { status: 400 })
    }

    // Query availability for all stay dates
    const availabilities = await prisma.roomAvailability.findMany({
      where: {
        roomId: room.id,
        date: { in: stayDates }
      }
    })

    // Check availability and calculate price for each date
    let totalPrice = 0
    const availMap = new Map(availabilities.map((a) => [a.date.toDateString(), a]))

    for (const date of stayDates) {
      const avail = availMap.get(date.toDateString())
      if (avail) {
        if (avail.isBlocked) {
          return NextResponse.json({ success: false, error: `Room is unavailable/blocked on ${date.toLocaleDateString()}` }, { status: 400 })
        }
        if (avail.bookedCount + roomsToBook > room.totalRooms) {
          return NextResponse.json({ success: false, error: `Sold out: No rooms available on ${date.toLocaleDateString()}` }, { status: 400 })
        }
        totalPrice += (avail.priceOverride ?? room.price)
      } else {
        totalPrice += room.price
      }
    }

    totalPrice *= roomsToBook

    // Validate coupon
    let coupon = null
    let couponDiscount = 0
    if (couponCode) {
      const validationResult = await validateCoupon({
        code: couponCode.trim().toUpperCase(),
        type: "HOTEL",
        subtotal: totalPrice,
        items: [],
        userId: session.user.id!
      })

      if (!validationResult.valid) {
        return NextResponse.json({ success: false, error: validationResult.error }, { status: 400 })
      }
      coupon = validationResult.coupon
      couponDiscount = validationResult.discountAmount || 0
    }

    const finalPrice = Math.max(0, totalPrice - couponDiscount)

    if (requestedPaymentMethod === "AFRIMONEY" && finalPrice > 0 && !payerPhone) {
      return NextResponse.json(
        { success: false, error: "AfriMoney phone number (payerMsisdn) is required for AfriMoney payment" },
        { status: 400 }
      )
    }

    const hotelSellerRec = await prisma.hotelSeller.findUnique({
      where: { id: room.hotel.hotelSellerId },
      select: { commissionRate: true },
    })
    const globalSetting = await prisma.globalSetting.findFirst().catch(() => null)
    const defaultRate = globalSetting?.hotelBaseCommission ?? 10.0
    const commRate = typeof hotelSellerRec?.commissionRate === "number" ? hotelSellerRec.commissionRate : defaultRate
    const commAmount = Number(((totalPrice * commRate) / 100).toFixed(2))
    const sellerNetPayout = Math.max(0, Number((totalPrice - commAmount).toFixed(2)))

    // Perform transaction to create booking and update/upsert RoomAvailability records
    const booking = await prisma.$transaction(async (tx) => {
      // Create the HotelBooking record
      const newBooking = await tx.hotelBooking.create({
        data: {
          userId: session.user.id!,
          roomId: room.id,
          hotelId: room.hotelId,
          guestName: guestName.trim(),
          guestPhone: guestPhone.trim(),
          checkIn: checkInDate,
          checkOut: checkOutDate,
          numberOfRooms: roomsToBook,
          adults,
          children,
          subtotal: totalPrice,
          commissionRate: commRate,
          commissionAmount: commAmount,
          sellerNetPayout,
          paymentMethod: requestedPaymentMethod,
          paymentStatus: "PENDING",
          settlementStatus:
            requestedPaymentMethod === "AFRIMONEY" ||
            requestedPaymentMethod === "FLOAT" ||
            requestedPaymentMethod === "ORANGE_MONEY"
              ? "ESCROW_HELD"
              : "PENDING",
          totalPrice: finalPrice,
          couponId: coupon ? coupon.id : null,
          couponCode: coupon ? coupon.code : null,
          couponDiscount,
          status:
            requestedPaymentMethod === "AFRIMONEY" || requestedPaymentMethod === "ORANGE_MONEY"
              ? "PENDING"
              : "CONFIRMED"
        },
        include: { room: { include: { hotel: true } } }
      })

      if (coupon) {
        await tx.couponUsage.create({
          data: {
            couponId: coupon.id,
            userId: session.user.id!,
            hotelBookingId: newBooking.id
          }
        })
      }

      // Only credit the hotel seller immediately if Cash on Delivery/Arrival
      if (
        requestedPaymentMethod !== "AFRIMONEY" &&
        requestedPaymentMethod !== "FLOAT" &&
        requestedPaymentMethod !== "ORANGE_MONEY"
      ) {
        await creditHotelSellerForBooking(tx, newBooking.id)
      }

      // Increment bookedCount for each date
      for (const date of stayDates) {
        await tx.roomAvailability.upsert({
          where: {
            roomId_date: {
              roomId: room.id,
              date
            }
          },
          update: {
            bookedCount: { increment: roomsToBook }
          },
          create: {
            roomId: room.id,
            date,
            bookedCount: roomsToBook,
            isBlocked: false
          }
        })
      }

      return newBooking
    })

    let afriTxnId: string | undefined = undefined
    let ussdPromptSent = false
    let pushMessage = ""
    let flotPaymentLink: string | null = null
    let flotCode: string | null = null
    let flotOrderId: string | null = null
    let omPaymentUrl: string | null = null
    let omOrderId: string | null = null
    let omPayToken: string | null = null
    let omCurrency: string | undefined = undefined

    await logPaymentEvent({
      paymentSection: "HOTEL_BOOKING",
      entityId: booking.id,
      entityRef: booking.id,
      hotelBookingId: booking.id,
      userId: session.user.id,
      gateway: requestedPaymentMethod,
      subMethod: requestedPaymentMethod === "FLOAT" ? flotPaymentType : null,
      eventType: "INITIATED",
      status: "INITIATED",
      source: "Web Hotel Booking",
      channel: "WEB",
      amount: booking.totalPrice,
      payerPhone: payerPhone || null,
      payerEmail: session.user.email || null,
      message: `Hotel booking ${booking.id} initiated via ${requestedPaymentMethod}`,
      requestPayload: {
        paymentMethod: requestedPaymentMethod,
        flotPaymentType: requestedPaymentMethod === "FLOAT" ? flotPaymentType : undefined,
        roomId: room.id,
        roomsToBook,
      },
      request,
    })

    if (
      (requestedPaymentMethod === "AFRIMONEY" ||
        requestedPaymentMethod === "FLOAT" ||
        requestedPaymentMethod === "ORANGE_MONEY") &&
      booking.totalPrice <= 0
    ) {
      const reconciled = await reconcileHotelBookingPayment(booking.id, {
        outcome: "COMPLETED",
        method: requestedPaymentMethod,
        sourceLabel: "100% Coupon Hotel Booking",
        channel: "WEB",
      })
      if (reconciled) {
        booking.status = "CONFIRMED"
        booking.paymentStatus = "COMPLETED"
        booking.settlementStatus = "ESCROW_HELD"
        booking.paidAt = reconciled.paidAt ?? new Date()
      }
    } else if (requestedPaymentMethod === "AFRIMONEY") {
      const mainConfig = getAfriMoneyConfig("MAIN")
      const externalRef = buildAfriMoneyExternalRef("HTL", booking.id)
      const startedAt = Date.now()
      try {
        const pushResult = await initiateAfriMoneyPushUssd(
          {
            amount: booking.totalPrice,
            payerMsisdn: payerPhone,
            externalReferenceId: externalRef,
            remarks: `Hotel Booking ${booking.id}`,
          },
          mainConfig
        )
        const durationMs = Date.now() - startedAt

        if (pushResult.success) {
          ussdPromptSent = true
          afriTxnId = pushResult.txnId
          pushMessage = pushResult.message || "USSD push prompt sent to your phone. Please enter your AfriMoney PIN."
          await prisma.hotelBooking.update({
            where: { id: booking.id },
            data: {
              afriFtxnId: externalRef,
              afriTxnId: pushResult.txnId || null,
              afriMsisdn: payerPhone,
              afriMerchantWallet: mainConfig.merchantMsisdn || null,
              accountBucket: "MAIN",
            },
          })
          await logPaymentEvent({
            paymentSection: "HOTEL_BOOKING",
            entityId: booking.id,
            entityRef: booking.id,
            hotelBookingId: booking.id,
            userId: session.user.id,
            gateway: "AFRIMONEY",
            eventType: "HOLD_PENDING",
            status: "PENDING",
            previousStatus: "INITIATED",
            source: "Web Hotel Booking",
            channel: "WEB",
            amount: booking.totalPrice,
            payerPhone,
            gatewayTxnId: pushResult.txnId || null,
            gatewayFtxnId: externalRef,
            merchantWallet: mainConfig.merchantMsisdn || null,
            accountBucket: "MAIN",
            gatewayStatusCode: pushResult.status || null,
            durationMs,
            message: pushMessage,
            requestPayload: { amount: booking.totalPrice, payerMsisdn: payerPhone, externalReferenceId: externalRef },
            responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
            request,
          })
        } else {
          await logPaymentEvent({
            paymentSection: "HOTEL_BOOKING",
            entityId: booking.id,
            entityRef: booking.id,
            hotelBookingId: booking.id,
            userId: session.user.id,
            gateway: "AFRIMONEY",
            eventType: "GATEWAY_REJECTED",
            status: "FAILED",
            previousStatus: "INITIATED",
            source: "Web Hotel Booking",
            channel: "WEB",
            amount: booking.totalPrice,
            payerPhone,
            gatewayTxnId: pushResult.txnId || null,
            gatewayFtxnId: externalRef,
            gatewayStatusCode: pushResult.status || null,
            durationMs,
            errorReason: pushResult.message || "Failed to initiate AfriMoney USSD payment",
            requestPayload: { amount: booking.totalPrice, payerMsisdn: payerPhone, externalReferenceId: externalRef },
            responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
            request,
          })
          // Rollback availability & coupon
          for (const date of stayDates) {
            await prisma.roomAvailability.updateMany({
              where: { roomId: room.id, date },
              data: { bookedCount: { decrement: roomsToBook } },
            }).catch(() => null)
          }
          await prisma.couponUsage.deleteMany({
            where: { hotelBookingId: booking.id },
          }).catch(() => null)
          await prisma.hotelBooking.delete({ where: { id: booking.id } }).catch(() => null)
          return NextResponse.json(
            { success: false, error: pushResult.message || "Failed to initiate AfriMoney USSD payment. Please check your phone number and try again." },
            { status: 400 }
          )
        }
      } catch (pushErr: any) {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Hotel Booking",
          channel: "WEB",
          amount: booking.totalPrice,
          payerPhone,
          gatewayFtxnId: externalRef,
          durationMs: Date.now() - startedAt,
          errorReason: pushErr?.message || "AfriMoney connection error",
          requestPayload: { amount: booking.totalPrice, payerMsisdn: payerPhone, externalReferenceId: externalRef },
          request,
        })
        for (const date of stayDates) {
          await prisma.roomAvailability.updateMany({
            where: { roomId: room.id, date },
            data: { bookedCount: { decrement: roomsToBook } },
          }).catch(() => null)
        }
        await prisma.couponUsage.deleteMany({
          where: { hotelBookingId: booking.id },
        }).catch(() => null)
        await prisma.hotelBooking.delete({ where: { id: booking.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: `AfriMoney connection error: ${pushErr?.message || "Payment service unavailable"}` },
          { status: 502 }
        )
      }
    } else if (requestedPaymentMethod === "FLOAT") {
      const externalRef = `HOTEL_${booking.id}`
      const startedAt = Date.now()
      try {
        const flotRes = await createFlotPaymentLink({
          orderId: externalRef,
          amount: booking.totalPrice,
          currency: "SLE",
          type: flotPaymentType,
        })
        const durationMs = Date.now() - startedAt

        flotPaymentLink = flotRes.link
        flotCode = flotRes.code || null
        flotOrderId = externalRef

        await prisma.hotelBooking.update({
          where: { id: booking.id },
          data: {
            flotOrderId: externalRef,
            flotInternalOrderId: flotRes.id,
            flotPaymentLink: flotRes.link || flotRes.code || null,
            paymentMethod: "FLOAT",
            accountBucket: "MAIN",
          },
        })
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: session.user.id,
          gateway: "FLOAT",
          subMethod: flotPaymentType,
          accountBucket: "MAIN",
          eventType: "HOLD_PENDING",
          status: "PENDING",
          previousStatus: "INITIATED",
          source: "Web Hotel Booking",
          channel: "WEB",
          amount: booking.totalPrice,
          flotOrderId: externalRef,
          flotInternalOrderId: flotRes.id,
          durationMs,
          message: "Float payment link created for hotel booking",
          requestPayload: { orderId: externalRef, amount: booking.totalPrice, currency: "SLE", type: flotPaymentType },
          responsePayload: flotRes,
          request,
        })
      } catch (flotErr: any) {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: session.user.id,
          gateway: "FLOAT",
          subMethod: flotPaymentType,
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Hotel Booking",
          channel: "WEB",
          amount: booking.totalPrice,
          flotOrderId: externalRef,
          durationMs: Date.now() - startedAt,
          errorReason: flotErr?.message || "Float payment initiation failed",
          requestPayload: { orderId: externalRef, amount: booking.totalPrice, currency: "SLE", type: flotPaymentType },
          request,
        })
        for (const date of stayDates) {
          await prisma.roomAvailability.updateMany({
            where: { roomId: room.id, date },
            data: { bookedCount: { decrement: roomsToBook } },
          }).catch(() => null)
        }
        await prisma.couponUsage.deleteMany({
          where: { hotelBookingId: booking.id },
        }).catch(() => null)
        await prisma.hotelBooking.delete({ where: { id: booking.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: `Float payment initiation failed: ${flotErr?.message || "Payment service unavailable"}` },
          { status: 502 }
        )
      }
    } else if (requestedPaymentMethod === "ORANGE_MONEY") {
      const mainConfig = getOrangeMoneyConfig("MAIN")
      const externalOrderId = buildOrangeMoneyOrderId("HTL", booking.id)
      const urls = buildOrangeMoneyUrls({ type: "htl", entityId: booking.id })
      const webPayRes = await createOrangeMoneyWebPayment(
        {
          orderId: externalOrderId,
          amount: booking.totalPrice,
          returnUrl: urls.returnUrl,
          cancelUrl: urls.cancelUrl,
          notifUrl: urls.notifUrl,
          reference: `MEEEM Hotel ${booking.id.slice(-8)}`,
          lang: "en",
        },
        mainConfig
      )

      if (!webPayRes.success || !webPayRes.payToken || !webPayRes.paymentUrl) {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: session.user.id,
          gateway: "ORANGE_MONEY",
          accountBucket: "MAIN",
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Hotel Booking",
          channel: "WEB",
          amount: booking.totalPrice,
          currency: mainConfig.currency,
          omOrderId: externalOrderId,
          httpStatus: webPayRes.httpStatus,
          gatewayStatusCode: webPayRes.errorCode || String(webPayRes.httpStatus),
          durationMs: webPayRes.durationMs,
          errorReason: webPayRes.errorMessage || "Orange Money WebPay initiation failed",
          responsePayload: webPayRes.raw,
          request,
        })
        for (const date of stayDates) {
          await prisma.roomAvailability.updateMany({
            where: { roomId: room.id, date },
            data: { bookedCount: { decrement: roomsToBook } },
          }).catch(() => null)
        }
        await prisma.couponUsage.deleteMany({
          where: { hotelBookingId: booking.id },
        }).catch(() => null)
        await prisma.hotelBooking.delete({ where: { id: booking.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: webPayRes.errorMessage || "Orange Money payment initiation failed. Please try again." },
          { status: 502 }
        )
      }

      omPaymentUrl = webPayRes.paymentUrl
      omOrderId = webPayRes.orderId
      omPayToken = webPayRes.payToken
      omCurrency = webPayRes.currency
      pushMessage = "Orange Money WebPay checkout link created. Complete payment to confirm your room booking."

      await prisma.hotelBooking.update({
        where: { id: booking.id },
        data: {
          paymentMethod: "ORANGE_MONEY",
          omOrderId: webPayRes.orderId,
          omPayToken: webPayRes.payToken,
          omNotifToken: webPayRes.notifToken,
          omPaymentUrl: webPayRes.paymentUrl,
          omMerchantWallet: mainConfig.channelMsisdn || null,
          omAmountSent: webPayRes.amountSent,
          accountBucket: "MAIN",
        },
      })

      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        hotelBookingId: booking.id,
        userId: session.user.id,
        gateway: "ORANGE_MONEY",
        accountBucket: "MAIN",
        merchantWallet: mainConfig.channelMsisdn || null,
        eventType: "HOLD_PENDING",
        status: "PENDING",
        previousStatus: "INITIATED",
        source: "Web Hotel Booking",
        channel: "WEB",
        amount: booking.totalPrice,
        currency: webPayRes.currency,
        omOrderId: webPayRes.orderId,
        omPayToken: webPayRes.payToken,
        httpStatus: webPayRes.httpStatus,
        gatewayStatusCode: String(webPayRes.httpStatus),
        durationMs: webPayRes.durationMs,
        message: "Orange Money WebPay link created for hotel booking",
        responsePayload: { ...webPayRes.raw, notif_token: undefined },
        request,
      })
    }

    // ── Send Email, SMS & Mobile FCM Push Notifications (Only for COD here; prepaid sent on payment confirmation)
    if (requestedPaymentMethod === "COD") {
      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        hotelBookingId: booking.id,
        userId: session.user.id,
        gateway: "COD",
        eventType: "HOLD_PENDING",
        status: "PENDING",
        previousStatus: "INITIATED",
        source: "Web Hotel Booking",
        channel: "WEB",
        amount: booking.totalPrice,
        payerPhone: payerPhone || null,
        message: `Pay at hotel / COD booking ${booking.id} confirmed`,
        request,
      })
      await notifyHotelBookingConfirmed(booking.id)
    }

    return NextResponse.json({
      success: true,
      message:
        requestedPaymentMethod === "AFRIMONEY"
          ? "AfriMoney prompt sent"
          : requestedPaymentMethod === "ORANGE_MONEY"
          ? "Orange Money payment link generated"
          : requestedPaymentMethod === "FLOAT"
          ? "Float card payment link generated"
          : "Booking confirmed successfully",
      data: booking,
      paymentMethod: requestedPaymentMethod,
      ussdPromptSent,
      requiresPaymentVerification: ussdPromptSent || Boolean(omPaymentUrl),
      ...(ussdPromptSent
        ? {
            pollingTimeoutSeconds: AFRIMONEY_POLLING_CONFIG.timeoutSeconds,
            pollingIntervalMs: AFRIMONEY_POLLING_CONFIG.intervalMs,
          }
        : {}),
      afriTxnId,
      flotPaymentLink,
      flotCode,
      ussdCode: flotCode,
      flotPaymentType,
      flotOrderId,
      omPaymentUrl,
      omOrderId,
      omPayToken,
      omCurrency,
      promptMessage: pushMessage,
    })
  } catch (error) {
    console.error("Booking error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
