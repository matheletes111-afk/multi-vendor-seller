import { PlatformAccountBucket } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import {
  getAfriMoneyBucketMsisdn,
  getAfriMoneyConfig,
  hasRealAfriMoneyReceiptId,
  queryAfriMoneyPaymentStatus,
  shouldRunAfriMoneyGatewayEnquiry,
  type AfriMoneyOutcome,
} from "@/lib/afrimoney"
import { verifyFlotPaymentAttempt } from "@/lib/flot"
import {
  getOrangeMoneyBucketMsisdn,
  getOrangeMoneyConfig,
  queryOrangeMoneyTransactionStatus,
} from "@/lib/orangemoney"
import { creditHotelSellerForBooking } from "@/lib/hotel-ledger"
import {
  notifyFoodOrderConfirmed,
  notifyHotelBookingConfirmed,
  notifyPaymentFailed,
  notifyProductServiceOrderConfirmed,
} from "@/lib/notifications"
import { logPaymentEvent } from "@/lib/payment-logger"

export type PaymentGatewayMethod = "AFRIMONEY" | "FLOAT" | "ORANGE_MONEY"

export interface ReconcileGatewayPaymentInput {
  outcome: Exclude<AfriMoneyOutcome, "PENDING">
  method: PaymentGatewayMethod
  txnId?: string | null
  ftxnId?: string | null
  flotOrderId?: string | null
  flotRequestId?: string | null
  omOrderId?: string | null
  omPayToken?: string | null
  omTxnId?: string | null
  payerMsisdn?: string | null
  amount?: number | null
  sourceLabel: string
  channel?: "WEB" | "MOBILE" | "WEBHOOK" | "CALLBACK" | "SYSTEM"
  rawMetadata?: any
  gatewayStatusCode?: string | null
  durationMs?: number | null
  message?: string | null
  errorReason?: string | null
}

export interface VerifyPaymentOptions {
  allowRecheckFailed?: boolean
  isMobile?: boolean
}

/**
 * Applies a COMPLETED or FAILED payment transition for a Product/Service Order idempotently.
 * Handles late success callbacks/enquiries even if cancel-pending already marked the order CANCELLED.
 */
export async function reconcileOrderPayment(
  orderId: string,
  input: ReconcileGatewayPaymentInput
) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true },
  })
  if (!order) return null

  const {
    outcome,
    method,
    txnId,
    ftxnId,
    flotOrderId,
    flotRequestId,
    omOrderId,
    omPayToken,
    omTxnId,
    payerMsisdn,
    amount,
    sourceLabel,
    rawMetadata,
  } = input

  if (outcome === "COMPLETED") {
    const wasCancelled = order.status === "CANCELLED"
    const nextStatus =
      order.status === "PENDING" || wasCancelled ? "CONFIRMED" : order.status
    const now = order.paidAt || new Date()
    const nextFlotRequestId =
      flotRequestId !== undefined
        ? flotRequestId
        : order.flotRequestId?.startsWith("FAIL:")
        ? null
        : order.flotRequestId

    const transitioned = await prisma.order.updateMany({
      where: { id: order.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        status: nextStatus,
        paymentMethod: method,
        ...(method === "AFRIMONEY"
          ? {
              afriTxnId: txnId || order.afriTxnId,
              afriFtxnId: ftxnId || order.afriFtxnId,
              afriMsisdn: payerMsisdn || order.afriMsisdn,
            }
          : method === "ORANGE_MONEY"
          ? {
              omOrderId: omOrderId || order.omOrderId,
              omPayToken: omPayToken || order.omPayToken,
              omTxnId: omTxnId || txnId || order.omTxnId,
              omMsisdn: payerMsisdn || order.omMsisdn,
            }
          : {
              flotOrderId: flotOrderId || order.flotOrderId,
              flotRequestId: nextFlotRequestId,
            }),
        paidAt: now,
      },
    })

    if (transitioned.count > 0) {
      await prisma.orderItem.updateMany({
        where: { orderId: order.id, itemStatus: { in: ["PENDING", "CANCELLED"] } },
        data: { itemStatus: "CONFIRMED", settlementStatus: "ESCROW_HELD" },
      })
      await prisma.orderItem.updateMany({
        where: { orderId: order.id, settlementStatus: { in: ["PENDING", "CANCELLED"] } },
        data: { settlementStatus: "ESCROW_HELD" },
      })

      // Re-reserve inventory, service slots, and coupon usage if recovered after cancellation
      if (wasCancelled) {
        for (const item of order.items) {
          if (item.productVariantId) {
            await prisma.productVariant.update({
              where: { id: item.productVariantId },
              data: { stock: { decrement: item.quantity } },
            }).catch(() => null)
          }
          if (item.serviceSlotId) {
            await prisma.serviceSlot.update({
              where: { id: item.serviceSlotId },
              data: { isBooked: true },
            }).catch(() => null)
          }
        }
        if (order.couponId) {
          const existingUsage = await prisma.couponUsage.findFirst({
            where: { orderId: order.id },
          }).catch(() => null)
          if (!existingUsage) {
            await prisma.couponUsage.create({
              data: {
                couponId: order.couponId,
                userId: order.customerId,
                orderId: order.id,
              },
            }).catch(() => null)
          }
        }
      }

      const orderLineItems = await prisma.orderItem.findMany({
        where: { orderId: order.id },
        select: { id: true },
      })
      if (orderLineItems.length > 0) {
        const refLabel =
          method === "FLOAT"
            ? order.flotOrderId || "CONFIRMED"
            : method === "ORANGE_MONEY"
            ? omTxnId || txnId || order.omTxnId || order.omOrderId || "CONFIRMED"
            : txnId || order.afriTxnId || "SUCCESS"
        const methodDisplayLabel =
          method === "FLOAT"
            ? "Float card"
            : method === "ORANGE_MONEY"
            ? "Orange Money"
            : "AfriMoney"
        await prisma.orderItemStatusHistory.createMany({
          data: orderLineItems.map((item) => ({
            orderItemId: item.id,
            status: "CONFIRMED",
            note: `${methodDisplayLabel} payment verified: ${refLabel}`,
            location: sourceLabel,
          })),
        }).catch(() => null)
      }

      await prisma.cartItem.deleteMany({
        where: { userId: order.customerId },
      }).catch(() => null)

      const existingPayment = await prisma.payment.findFirst({
        where: { orderId: order.id },
        orderBy: { createdAt: "desc" },
      })
      const gatewayRef =
        method === "FLOAT"
          ? order.flotOrderId || existingPayment?.gatewayReferenceId
          : method === "ORANGE_MONEY"
          ? omTxnId || txnId || order.omTxnId || order.omOrderId || existingPayment?.gatewayReferenceId
          : txnId || order.afriTxnId || existingPayment?.gatewayReferenceId

      if (existingPayment) {
        await prisma.payment.update({
          where: { id: existingPayment.id },
          data: {
            status: "COMPLETED",
            method,
            gatewayReferenceId: gatewayRef,
            ...(rawMetadata !== undefined ? { metadata: rawMetadata } : {}),
          },
        })
      } else {
        await prisma.payment.create({
          data: {
            orderId: order.id,
            amount: Number(amount) || order.totalAmount,
            status: "COMPLETED",
            method,
            gatewayReferenceId: gatewayRef || null,
            ...(rawMetadata !== undefined ? { metadata: rawMetadata } : {}),
          },
        })
      }

      await notifyProductServiceOrderConfirmed(order.id)

      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: order.customerId,
        gateway: method,
        merchantWallet:
          method === "AFRIMONEY"
            ? order.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
            : method === "ORANGE_MONEY"
            ? order.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN")
            : null,
        accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
        eventType: wasCancelled ? "LATE_RECOVERY" : "COMPLETED",
        status: "COMPLETED",
        previousStatus: order.paymentStatus,
        source: sourceLabel,
        channel: input.channel || null,
        amount: Number(amount) || order.totalAmount,
        payerPhone: payerMsisdn || order.afriMsisdn || order.omMsisdn,
        gatewayTxnId:
          method === "ORANGE_MONEY"
            ? omTxnId || txnId || order.omTxnId
            : txnId || order.afriTxnId,
        gatewayFtxnId: ftxnId || order.afriFtxnId,
        flotOrderId: flotOrderId || order.flotOrderId,
        flotRequestId: nextFlotRequestId,
        omOrderId: omOrderId || order.omOrderId,
        omPayToken: omPayToken || order.omPayToken,
        omTxnId: omTxnId || txnId || order.omTxnId,
        gatewayStatusCode: input.gatewayStatusCode || null,
        durationMs: input.durationMs ?? null,
        message:
          input.message ||
          (wasCancelled
            ? `Late payment confirmation recovered cancelled order ${order.orderNumber}`
            : `Order ${order.orderNumber} payment completed via ${method}`),
        responsePayload: rawMetadata,
      })
    } else {
      await prisma.cartItem.deleteMany({
        where: { userId: order.customerId },
      }).catch(() => null)
    }

    return {
      success: true,
      paymentStatus: "COMPLETED",
      status: nextStatus,
      paidAt: now,
      afriTxnId: txnId || order.afriTxnId,
      flotOrderId: order.flotOrderId,
      omOrderId: omOrderId || order.omOrderId,
      omTxnId: omTxnId || txnId || order.omTxnId,
      paymentMethod: method,
    }
  }

  // FAILED outcome (only transition PENDING orders so already-completed orders aren't rolled back)
  const transitionedFail = await prisma.order.updateMany({
    where: { id: order.id, paymentStatus: "PENDING" },
    data: {
      paymentStatus: "FAILED",
      status: order.status === "PENDING" ? "CANCELLED" : order.status,
      ...(method === "AFRIMONEY"
        ? {
            paymentMethod: method,
            afriTxnId: txnId || order.afriTxnId,
            afriFtxnId: ftxnId || order.afriFtxnId,
            afriMsisdn: payerMsisdn || order.afriMsisdn,
          }
        : method === "ORANGE_MONEY"
        ? {
            paymentMethod: method,
            omOrderId: omOrderId || order.omOrderId,
            omPayToken: omPayToken || order.omPayToken,
            omTxnId: omTxnId || txnId || order.omTxnId,
          }
        : {}),
    },
  })

  if (transitionedFail.count > 0) {
    await prisma.orderItem.updateMany({
      where: { orderId: order.id, itemStatus: "PENDING" },
      data: { itemStatus: "CANCELLED", settlementStatus: "CANCELLED" },
    })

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

    await prisma.couponUsage.deleteMany({
      where: { orderId: order.id },
    }).catch(() => null)

    const existingPayment = await prisma.payment.findFirst({
      where: { orderId: order.id },
      orderBy: { createdAt: "desc" },
    })
    if (existingPayment) {
      await prisma.payment.update({
        where: { id: existingPayment.id },
        data: {
          status: "FAILED",
          method,
          gatewayReferenceId: txnId || existingPayment.gatewayReferenceId,
          ...(rawMetadata !== undefined ? { metadata: rawMetadata } : {}),
        },
      }).catch(() => null)
    } else {
      await prisma.payment.create({
        data: {
          orderId: order.id,
          amount: Number(amount) || order.totalAmount,
          status: "FAILED",
          method,
          gatewayReferenceId: txnId || null,
          ...(rawMetadata !== undefined ? { metadata: rawMetadata } : {}),
        },
      }).catch(() => null)
    }

    await notifyPaymentFailed({
      userId: order.customerId,
      entityType: "ORDER",
      reference: order.orderNumber,
      entityId: order.id,
      amount: order.totalAmount,
    })

    await logPaymentEvent({
      paymentSection: "ORDER",
      entityId: order.id,
      entityRef: order.orderNumber,
      orderId: order.id,
      userId: order.customerId,
      gateway: method,
      merchantWallet:
        method === "AFRIMONEY"
          ? order.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
          : method === "ORANGE_MONEY"
          ? order.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN")
          : null,
      accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
      eventType: "FAILED",
      status: "FAILED",
      previousStatus: order.paymentStatus,
      source: sourceLabel,
      channel: input.channel || null,
      amount: Number(amount) || order.totalAmount,
      payerPhone: payerMsisdn || order.afriMsisdn || order.omMsisdn,
      gatewayTxnId:
        method === "ORANGE_MONEY"
          ? omTxnId || txnId || order.omTxnId
          : txnId || order.afriTxnId,
      gatewayFtxnId: ftxnId || order.afriFtxnId,
      flotOrderId: flotOrderId || order.flotOrderId,
      flotRequestId: flotRequestId ?? order.flotRequestId,
      omOrderId: omOrderId || order.omOrderId,
      omPayToken: omPayToken || order.omPayToken,
      omTxnId: omTxnId || txnId || order.omTxnId,
      gatewayStatusCode: input.gatewayStatusCode || null,
      durationMs: input.durationMs ?? null,
      message: input.message || `Order ${order.orderNumber} payment failed via ${method}`,
      errorReason: input.errorReason || null,
      responsePayload: rawMetadata,
    })
  }

  return {
    success: false,
    paymentStatus: "FAILED",
    status: "CANCELLED",
  }
}

/**
 * Applies a COMPLETED or FAILED payment transition for a FoodOrder idempotently.
 */
export async function reconcileFoodOrderPayment(
  foodOrderId: string,
  input: ReconcileGatewayPaymentInput
) {
  const foodOrder = await prisma.foodOrder.findUnique({
    where: { id: foodOrderId },
  })
  if (!foodOrder) return null

  const { outcome, method, txnId, ftxnId, flotOrderId, flotRequestId, omOrderId, omPayToken, omTxnId, payerMsisdn } = input

  if (outcome === "COMPLETED") {
    const wasCancelled = foodOrder.status === "CANCELLED"
    const nextStatus =
      foodOrder.status === "PENDING" || wasCancelled ? "CONFIRMED" : foodOrder.status
    const now = foodOrder.paidAt || new Date()
    const nextFlotRequestId =
      flotRequestId !== undefined
        ? flotRequestId
        : foodOrder.flotRequestId?.startsWith("FAIL:")
        ? null
        : foodOrder.flotRequestId

    const transitioned = await prisma.foodOrder.updateMany({
      where: { id: foodOrder.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        status: nextStatus,
        paymentMethod: method,
        settlementStatus: "ESCROW_HELD",
        ...(method === "AFRIMONEY"
          ? {
              afriTxnId: txnId || foodOrder.afriTxnId,
              afriFtxnId: ftxnId || foodOrder.afriFtxnId,
              afriMsisdn: payerMsisdn || foodOrder.afriMsisdn,
            }
          : method === "ORANGE_MONEY"
          ? {
              omOrderId: omOrderId || foodOrder.omOrderId,
              omPayToken: omPayToken || foodOrder.omPayToken,
              omTxnId: omTxnId || txnId || foodOrder.omTxnId,
              omMsisdn: payerMsisdn || foodOrder.omMsisdn,
            }
          : {
              flotOrderId: flotOrderId || foodOrder.flotOrderId,
              flotRequestId: nextFlotRequestId,
            }),
        paidAt: now,
      },
    })

    if (transitioned.count > 0) {
      if (wasCancelled && foodOrder.couponId) {
        const existingUsage = await prisma.couponUsage.findFirst({
          where: { foodOrderId: foodOrder.id },
        }).catch(() => null)
        if (!existingUsage) {
          await prisma.couponUsage.create({
            data: {
              couponId: foodOrder.couponId,
              userId: foodOrder.customerId,
              foodOrderId: foodOrder.id,
            },
          }).catch(() => null)
        }
      }
      await notifyFoodOrderConfirmed(foodOrder.id)

      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: foodOrder.id,
        entityRef: foodOrder.orderNumber,
        foodOrderId: foodOrder.id,
        userId: foodOrder.customerId,
        gateway: method,
        merchantWallet:
          method === "AFRIMONEY"
            ? foodOrder.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
            : method === "ORANGE_MONEY"
            ? foodOrder.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN")
            : null,
        accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
        eventType: wasCancelled ? "LATE_RECOVERY" : "COMPLETED",
        status: "COMPLETED",
        previousStatus: foodOrder.paymentStatus,
        source: input.sourceLabel,
        channel: input.channel || null,
        amount: Number(input.amount) || foodOrder.totalAmount,
        payerPhone: payerMsisdn || foodOrder.afriMsisdn || foodOrder.omMsisdn,
        gatewayTxnId:
          method === "ORANGE_MONEY"
            ? omTxnId || txnId || foodOrder.omTxnId
            : txnId || foodOrder.afriTxnId,
        gatewayFtxnId: ftxnId || foodOrder.afriFtxnId,
        flotOrderId: flotOrderId || foodOrder.flotOrderId,
        flotRequestId: nextFlotRequestId,
        omOrderId: omOrderId || foodOrder.omOrderId,
        omPayToken: omPayToken || foodOrder.omPayToken,
        omTxnId: omTxnId || txnId || foodOrder.omTxnId,
        gatewayStatusCode: input.gatewayStatusCode || null,
        durationMs: input.durationMs ?? null,
        message:
          input.message ||
          (wasCancelled
            ? `Late payment confirmation recovered cancelled food order ${foodOrder.orderNumber}`
            : `Food order ${foodOrder.orderNumber} payment completed via ${method}`),
        responsePayload: input.rawMetadata,
      })
    }

    return {
      success: true,
      paymentStatus: "COMPLETED",
      status: nextStatus,
      paidAt: now,
      afriTxnId: txnId || foodOrder.afriTxnId,
      flotOrderId: foodOrder.flotOrderId,
      omOrderId: omOrderId || foodOrder.omOrderId,
      omTxnId: omTxnId || txnId || foodOrder.omTxnId,
      paymentMethod: method,
    }
  }

  const transitionedFail = await prisma.foodOrder.updateMany({
    where: { id: foodOrder.id, paymentStatus: "PENDING" },
    data: {
      paymentStatus: "FAILED",
      status: "CANCELLED",
      settlementStatus: "CANCELLED",
      ...(method === "AFRIMONEY"
        ? {
            paymentMethod: method,
            afriTxnId: txnId || foodOrder.afriTxnId,
            afriFtxnId: ftxnId || foodOrder.afriFtxnId,
            afriMsisdn: payerMsisdn || foodOrder.afriMsisdn,
          }
        : method === "ORANGE_MONEY"
        ? {
            paymentMethod: method,
            omOrderId: omOrderId || foodOrder.omOrderId,
            omPayToken: omPayToken || foodOrder.omPayToken,
            omTxnId: omTxnId || txnId || foodOrder.omTxnId,
          }
        : {}),
    },
  })

  if (transitionedFail.count > 0) {
    await prisma.couponUsage.deleteMany({
      where: { foodOrderId: foodOrder.id },
    }).catch(() => null)

    await notifyPaymentFailed({
      userId: foodOrder.customerId,
      entityType: "FOOD_ORDER",
      reference: foodOrder.orderNumber,
      entityId: foodOrder.id,
      amount: foodOrder.totalAmount,
    })

    await logPaymentEvent({
      paymentSection: "FOOD_ORDER",
      entityId: foodOrder.id,
      entityRef: foodOrder.orderNumber,
      foodOrderId: foodOrder.id,
      userId: foodOrder.customerId,
      gateway: method,
      merchantWallet:
        method === "AFRIMONEY"
          ? foodOrder.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
          : null,
      accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
      eventType: "FAILED",
      status: "FAILED",
      previousStatus: foodOrder.paymentStatus,
      source: input.sourceLabel,
      channel: input.channel || null,
      amount: Number(input.amount) || foodOrder.totalAmount,
      payerPhone: payerMsisdn || foodOrder.afriMsisdn,
      gatewayTxnId: txnId || foodOrder.afriTxnId,
      gatewayFtxnId: ftxnId || foodOrder.afriFtxnId,
      flotOrderId: flotOrderId || foodOrder.flotOrderId,
      flotRequestId: flotRequestId ?? foodOrder.flotRequestId,
      gatewayStatusCode: input.gatewayStatusCode || null,
      durationMs: input.durationMs ?? null,
      message:
        input.message ||
        `Food order ${foodOrder.orderNumber} payment failed via ${method}`,
      errorReason: input.errorReason || null,
      responsePayload: input.rawMetadata,
    })
  }

  return {
    success: false,
    paymentStatus: "FAILED",
    status: "CANCELLED",
  }
}

/**
 * Applies a COMPLETED or FAILED payment transition for a HotelBooking idempotently.
 */
export async function reconcileHotelBookingPayment(
  bookingId: string,
  input: ReconcileGatewayPaymentInput
) {
  const booking = await prisma.hotelBooking.findUnique({
    where: { id: bookingId },
  })
  if (!booking) return null

  const { outcome, method, txnId, ftxnId, flotOrderId, flotRequestId, omOrderId, omPayToken, omTxnId, payerMsisdn } = input

  if (outcome === "COMPLETED") {
    const wasCancelled = booking.status === "CANCELLED"
    const now = booking.paidAt || new Date()
    const nextFlotRequestId =
      flotRequestId !== undefined
        ? flotRequestId
        : booking.flotRequestId?.startsWith("FAIL:")
        ? null
        : booking.flotRequestId

    const transitioned = await prisma.hotelBooking.updateMany({
      where: { id: booking.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        status: "CONFIRMED",
        paymentStatus: "COMPLETED",
        paymentMethod: method,
        settlementStatus: "ESCROW_HELD",
        ...(method === "AFRIMONEY"
          ? {
              afriTxnId: txnId || booking.afriTxnId,
              afriFtxnId: ftxnId || booking.afriFtxnId,
              afriMsisdn: payerMsisdn || booking.afriMsisdn,
            }
          : method === "ORANGE_MONEY"
          ? {
              omOrderId: omOrderId || booking.omOrderId,
              omPayToken: omPayToken || booking.omPayToken,
              omTxnId: omTxnId || txnId || booking.omTxnId,
              omMsisdn: payerMsisdn || booking.omMsisdn,
            }
          : {
              flotOrderId: flotOrderId || booking.flotOrderId,
              flotRequestId: nextFlotRequestId,
            }),
        paidAt: now,
      },
    })

    if (transitioned.count > 0) {
      if (wasCancelled) {
        await prisma.roomAvailability.updateMany({
          where: {
            roomId: booking.roomId,
            date: { gte: booking.checkIn, lt: booking.checkOut },
          },
          data: { bookedCount: { increment: booking.numberOfRooms } },
        }).catch(() => null)

        if (booking.couponId) {
          const existingUsage = await prisma.couponUsage.findFirst({
            where: { hotelBookingId: booking.id },
          }).catch(() => null)
          if (!existingUsage) {
            await prisma.couponUsage.create({
              data: {
                couponId: booking.couponId,
                userId: booking.userId,
                hotelBookingId: booking.id,
              },
            }).catch(() => null)
          }
        }
      }

      await creditHotelSellerForBooking(prisma, booking.id).catch((err) =>
        console.error("Error crediting hotel seller:", err)
      )
      await notifyHotelBookingConfirmed(booking.id)

      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        hotelBookingId: booking.id,
        userId: booking.userId,
        gateway: method,
        merchantWallet:
          method === "AFRIMONEY"
            ? booking.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
            : method === "ORANGE_MONEY"
            ? booking.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN")
            : null,
        accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
        eventType: wasCancelled ? "LATE_RECOVERY" : "COMPLETED",
        status: "COMPLETED",
        previousStatus: booking.paymentStatus,
        source: input.sourceLabel,
        channel: input.channel || null,
        amount: Number(input.amount) || booking.totalPrice,
        payerPhone: payerMsisdn || booking.afriMsisdn || booking.omMsisdn,
        gatewayTxnId:
          method === "ORANGE_MONEY"
            ? omTxnId || txnId || booking.omTxnId
            : txnId || booking.afriTxnId,
        gatewayFtxnId: ftxnId || booking.afriFtxnId,
        flotOrderId: flotOrderId || booking.flotOrderId,
        flotRequestId: nextFlotRequestId,
        omOrderId: omOrderId || booking.omOrderId,
        omPayToken: omPayToken || booking.omPayToken,
        omTxnId: omTxnId || txnId || booking.omTxnId,
        gatewayStatusCode: input.gatewayStatusCode || null,
        durationMs: input.durationMs ?? null,
        message:
          input.message ||
          (wasCancelled
            ? `Late payment confirmation recovered cancelled hotel booking ${booking.id}`
            : `Hotel booking ${booking.id} payment completed via ${method}`),
        responsePayload: input.rawMetadata,
      })
    }

    const updatedBooking =
      (await prisma.hotelBooking.findUnique({
        where: { id: booking.id },
        include: {
          hotel: {
            include: { hotelSeller: true },
          },
        },
      })) ?? booking

    return {
      success: true,
      paymentStatus: "COMPLETED",
      status: "CONFIRMED",
      paidAt: updatedBooking.paidAt,
      afriTxnId: txnId || updatedBooking.afriTxnId,
      flotOrderId: updatedBooking.flotOrderId,
      omOrderId: omOrderId || updatedBooking.omOrderId,
      omTxnId: omTxnId || txnId || updatedBooking.omTxnId,
      paymentMethod: method,
      data: updatedBooking,
    }
  }

  const transitionedFail = await prisma.hotelBooking.updateMany({
    where: { id: booking.id, paymentStatus: "PENDING" },
    data: {
      status: "CANCELLED",
      paymentStatus: "FAILED",
      settlementStatus: "CANCELLED",
      ...(method === "AFRIMONEY"
        ? {
            paymentMethod: method,
            afriTxnId: txnId || booking.afriTxnId,
            afriFtxnId: ftxnId || booking.afriFtxnId,
            afriMsisdn: payerMsisdn || booking.afriMsisdn,
          }
        : method === "ORANGE_MONEY"
        ? {
            paymentMethod: method,
            omOrderId: omOrderId || booking.omOrderId,
            omPayToken: omPayToken || booking.omPayToken,
            omTxnId: omTxnId || txnId || booking.omTxnId,
          }
        : {}),
    },
  })

  if (transitionedFail.count > 0) {
    await prisma.roomAvailability.updateMany({
      where: {
        roomId: booking.roomId,
        date: { gte: booking.checkIn, lt: booking.checkOut },
      },
      data: { bookedCount: { decrement: booking.numberOfRooms } },
    }).catch(() => null)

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

    await logPaymentEvent({
      paymentSection: "HOTEL_BOOKING",
      entityId: booking.id,
      entityRef: booking.id,
      hotelBookingId: booking.id,
      userId: booking.userId,
      gateway: method,
      merchantWallet:
        method === "AFRIMONEY"
          ? booking.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN")
          : null,
      accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
      eventType: "FAILED",
      status: "FAILED",
      previousStatus: booking.paymentStatus,
      source: input.sourceLabel,
      channel: input.channel || null,
      amount: Number(input.amount) || booking.totalPrice,
      payerPhone: payerMsisdn || booking.afriMsisdn,
      gatewayTxnId: txnId || booking.afriTxnId,
      gatewayFtxnId: ftxnId || booking.afriFtxnId,
      flotOrderId: flotOrderId || booking.flotOrderId,
      flotRequestId: flotRequestId ?? booking.flotRequestId,
      gatewayStatusCode: input.gatewayStatusCode || null,
      durationMs: input.durationMs ?? null,
      message: input.message || `Hotel booking ${booking.id} payment failed via ${method}`,
      errorReason: input.errorReason || null,
      responsePayload: input.rawMetadata,
    })
  }

  return {
    success: false,
    paymentStatus: "FAILED",
    status: "CANCELLED",
  }
}

/**
 * Determines whether a verify-payment poll should invoke AfriMoney FTXNENQ/TRANSREQ:
 * - Always true on explicit recheck (`allowRecheck`) or once a genuine `MP...` ID exists.
 * - During silent polling without `MP...`, avoids hammering the first 35s and allows
 *   at most one throttled backup enquiry every 45s to recover dropped callbacks.
 */
export async function shouldRunAfriMoneyVerifyPollEnquiry(params: {
  entityId: string
  afriTxnId?: string | null
  afriFtxnId?: string | null
  allowRecheck?: boolean
  initiatedAt?: Date | null
}): Promise<boolean> {
  if (
    shouldRunAfriMoneyGatewayEnquiry(
      { afriTxnId: params.afriTxnId, afriFtxnId: params.afriFtxnId },
      Boolean(params.allowRecheck)
    )
  ) {
    return true
  }
  if (!params.afriFtxnId && !params.afriTxnId) return false

  const now = Date.now()
  if (params.initiatedAt && now - params.initiatedAt.getTime() < 35_000) {
    return false
  }

  const recentPoll = await prisma.paymentLog
    .findFirst({
      where: {
        entityId: params.entityId,
        gateway: "AFRIMONEY",
        eventType: "POLL_CHECK",
        createdAt: { gte: new Date(now - 45_000) },
      },
      select: { id: true },
    })
    .catch(() => null)

  return !recentPoll
}

async function queryAfriMoneyOutcome(refs: {
  afriFtxnId?: string | null
  afriTxnId?: string | null
  afriMerchantWallet?: string | null
}) {
  const startedAt = Date.now()
  const config = getAfriMoneyConfig(refs.afriMerchantWallet || "MAIN")
  const result = await queryAfriMoneyPaymentStatus(
    {
      afriFtxnId: refs.afriFtxnId,
      afriTxnId: refs.afriTxnId,
      preferTxnId: hasRealAfriMoneyReceiptId(refs.afriTxnId, refs.afriFtxnId),
    },
    config
  )
  return {
    enqRes: result.raw,
    parsed: result.parsed,
    durationMs: Date.now() - startedAt,
  }
}

/**
 * Shared customer Order verify-payment logic used by both Web and Mobile API routes.
 */
export async function verifyCustomerOrderPayment(
  orderId: string,
  customerId: string,
  options: VerifyPaymentOptions = {}
) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, customerId },
    select: {
      id: true,
      orderNumber: true,
      customerId: true,
      totalAmount: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      paidAt: true,
      afriTxnId: true,
      afriFtxnId: true,
      afriMsisdn: true,
      afriMerchantWallet: true,
      accountBucket: true,
      flotOrderId: true,
      flotInternalOrderId: true,
      flotRequestId: true,
      omOrderId: true,
      omPayToken: true,
      omTxnId: true,
      omMerchantWallet: true,
      omAmountSent: true,
      updatedAt: true,
    },
  })

  if (!order) return null

  const channel = options.isMobile ? "MOBILE" : "WEB"
  const sourceLabel = options.isMobile ? "Mobile Verify Payment Poll" : "Verify Payment Poll"

  if (
    order.paymentStatus === "COMPLETED" ||
    (order.paymentStatus === "FAILED" && !options.allowRecheckFailed)
  ) {
    if (order.paymentStatus === "COMPLETED") {
      await prisma.cartItem.deleteMany({
        where: { userId: order.customerId },
      }).catch(() => null)
    }
    return {
      success: order.paymentStatus === "COMPLETED",
      paymentStatus: order.paymentStatus,
      status: order.status,
      paidAt: order.paidAt,
      afriTxnId: order.afriTxnId,
      flotOrderId: order.flotOrderId,
      paymentMethod: order.paymentMethod,
    }
  }

  if (
    await shouldRunAfriMoneyVerifyPollEnquiry({
      entityId: order.id,
      afriFtxnId: order.afriFtxnId,
      afriTxnId: order.afriTxnId,
      allowRecheck: options.allowRecheckFailed,
      initiatedAt: order.updatedAt,
    })
  ) {
    try {
      const { enqRes, parsed, durationMs } = await queryAfriMoneyOutcome({
        afriFtxnId: order.afriFtxnId,
        afriTxnId: order.afriTxnId,
        afriMerchantWallet: order.afriMerchantWallet,
      })
      if (parsed.outcome === "COMPLETED") {
        const res = await reconcileOrderPayment(order.id, {
          outcome: "COMPLETED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || order.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          amount: parsed.amount,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          rawMetadata: enqRes,
        })
        if (res) return res
      } else if (parsed.outcome === "FAILED" && order.paymentStatus === "PENDING") {
        const res = await reconcileOrderPayment(order.id, {
          outcome: "FAILED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || order.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          errorReason: parsed.apiMessage || "AfriMoney transaction reported failed",
          rawMetadata: enqRes,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: order.customerId,
          gateway: "AFRIMONEY",
          merchantWallet: order.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
          accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: parsed.outcome === "FAILED" ? "FAILED" : "PENDING",
          previousStatus: order.paymentStatus,
          source: sourceLabel,
          channel,
          amount: order.totalAmount,
          payerPhone: parsed.payerMsisdn || order.afriMsisdn,
          gatewayTxnId: parsed.txnId || order.afriTxnId,
          gatewayFtxnId: parsed.ftxnId || order.afriFtxnId,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          durationMs,
          message: parsed.apiMessage || `AfriMoney enquiry status: ${parsed.outcome}`,
          responsePayload: enqRes,
        })
      }
    } catch (queryErr: any) {
      console.warn(`[${sourceLabel}] AfriMoney transaction query error:`, queryErr)
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: order.customerId,
        gateway: "AFRIMONEY",
        merchantWallet: order.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
        accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: order.paymentStatus,
        source: sourceLabel,
        channel,
        amount: order.totalAmount,
        payerPhone: order.afriMsisdn,
        gatewayTxnId: order.afriTxnId,
        gatewayFtxnId: order.afriFtxnId,
        errorReason: queryErr?.message || "AfriMoney status enquiry error",
      })
    }
  }

  if (order.flotOrderId && order.flotInternalOrderId) {
    const flotStartedAt = Date.now()
    try {
      const attempt = await verifyFlotPaymentAttempt({
        externalOrderId: order.flotOrderId,
        internalOrderId: order.flotInternalOrderId,
      })
      const durationMs = Date.now() - flotStartedAt

      if (attempt?.status === "completed") {
        const res = await reconcileOrderPayment(order.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: attempt.status,
          rawMetadata: attempt,
        })
        if (res) return res
      } else if (attempt?.status === "failed") {
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: order.customerId,
          gateway: "FLOAT",
          accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: order.paymentStatus,
          source: sourceLabel,
          channel,
          amount: order.totalAmount,
          flotOrderId: order.flotOrderId,
          flotInternalOrderId: order.flotInternalOrderId,
          flotRequestId: attempt.externalId || order.flotRequestId,
          gatewayStatusCode: attempt.status,
          durationMs,
          errorReason: "Float card payment attempt failed",
          responsePayload: attempt,
        })
        return {
          success: false,
          paymentStatus: "FAILED",
          status: order.status,
          message:
            "Float card payment attempt was unsuccessful. You may retry or choose another payment method.",
        }
      } else {
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: order.customerId,
          gateway: "FLOAT",
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: order.paymentStatus,
          source: sourceLabel,
          channel,
          amount: order.totalAmount,
          flotOrderId: order.flotOrderId,
          flotInternalOrderId: order.flotInternalOrderId,
          flotRequestId: attempt?.externalId || order.flotRequestId,
          gatewayStatusCode: attempt?.status || "pending",
          durationMs,
          message: `Float verification returned ${attempt?.status || "no attempt status"}`,
          responsePayload: attempt,
        })
      }
    } catch (flotQueryErr: any) {
      console.warn(`[${sourceLabel}] Float attempt query error:`, flotQueryErr)
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: order.customerId,
        gateway: "FLOAT",
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: order.paymentStatus,
        source: sourceLabel,
        channel,
        amount: order.totalAmount,
        flotOrderId: order.flotOrderId,
        flotInternalOrderId: order.flotInternalOrderId,
        durationMs: Date.now() - flotStartedAt,
        errorReason: flotQueryErr?.message || "Float attempt query error",
      })
    }
  }

  if (order.paymentMethod === "ORANGE_MONEY" && order.omOrderId && order.omPayToken) {
    const omConfig = getOrangeMoneyConfig(order.accountBucket || order.omMerchantWallet || "MAIN")
    const recentPoll = !options.allowRecheckFailed
      ? await prisma.paymentLog.findFirst({
          where: {
            correlationKey: `ORDER:${order.id}`,
            gateway: "ORANGE_MONEY",
            eventType: "POLL_CHECK",
            createdAt: { gte: new Date(Date.now() - 8000) },
          },
          select: { id: true },
        })
      : null

    if (!recentPoll) {
      const omAmount = order.omAmountSent ?? order.totalAmount
      const omStatus = await queryOrangeMoneyTransactionStatus(
        { orderId: order.omOrderId, amount: omAmount, payToken: order.omPayToken },
        omConfig
      )
      if (omStatus.outcome === "COMPLETED") {
        const res = await reconcileOrderPayment(order.id, {
          outcome: "COMPLETED",
          method: "ORANGE_MONEY",
          omOrderId: order.omOrderId,
          omPayToken: order.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else if (omStatus.outcome === "FAILED" && order.paymentStatus === "PENDING") {
        const res = await reconcileOrderPayment(order.id, {
          outcome: "FAILED",
          method: "ORANGE_MONEY",
          omOrderId: order.omOrderId,
          omPayToken: order.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          errorReason: `Orange Money reported ${omStatus.rawStatus}`,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: order.customerId,
          gateway: "ORANGE_MONEY",
          merchantWallet: order.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
          accountBucket: order.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: order.paymentStatus,
          source: sourceLabel,
          channel,
          amount: omAmount,
          currency: omConfig.currency,
          omOrderId: order.omOrderId,
          omPayToken: order.omPayToken,
          omTxnId: omStatus.txnId,
          httpStatus: omStatus.httpStatus,
          gatewayStatusCode: omStatus.rawStatus,
          durationMs: omStatus.durationMs,
          message: `Orange Money verification returned ${omStatus.rawStatus}`,
          responsePayload: omStatus.raw,
        })
      }
    }
  }

  return {
    success: false,
    paymentStatus: order.paymentStatus,
    status: order.status,
    ...(options.isMobile ? { requiresVerification: true } : {}),
  }
}

/**
 * Shared customer FoodOrder verify-payment logic used by both Web and Mobile API routes.
 */
export async function verifyCustomerFoodOrderPayment(
  foodOrderId: string,
  customerId: string,
  options: VerifyPaymentOptions = {}
) {
  const foodOrder = await prisma.foodOrder.findFirst({
    where: { id: foodOrderId, customerId },
    select: {
      id: true,
      orderNumber: true,
      customerId: true,
      totalAmount: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      paidAt: true,
      afriTxnId: true,
      afriFtxnId: true,
      afriMsisdn: true,
      afriMerchantWallet: true,
      accountBucket: true,
      flotOrderId: true,
      flotInternalOrderId: true,
      flotRequestId: true,
      omOrderId: true,
      omPayToken: true,
      omTxnId: true,
      omMerchantWallet: true,
      omAmountSent: true,
      updatedAt: true,
    },
  })

  if (!foodOrder) return null

  const channel = options.isMobile ? "MOBILE" : "WEB"
  const sourceLabel = options.isMobile
    ? "Mobile Food Verify Payment"
    : "Food Verify Payment"

  if (
    foodOrder.paymentStatus === "COMPLETED" ||
    (foodOrder.paymentStatus === "FAILED" && !options.allowRecheckFailed)
  ) {
    return {
      success: foodOrder.paymentStatus === "COMPLETED",
      paymentStatus: foodOrder.paymentStatus,
      status: foodOrder.status,
      paidAt: foodOrder.paidAt,
      afriTxnId: foodOrder.afriTxnId,
      flotOrderId: foodOrder.flotOrderId,
      paymentMethod: foodOrder.paymentMethod,
    }
  }

  if (
    await shouldRunAfriMoneyVerifyPollEnquiry({
      entityId: foodOrder.id,
      afriFtxnId: foodOrder.afriFtxnId,
      afriTxnId: foodOrder.afriTxnId,
      allowRecheck: options.allowRecheckFailed,
      initiatedAt: foodOrder.updatedAt,
    })
  ) {
    try {
      const { enqRes, parsed, durationMs } = await queryAfriMoneyOutcome({
        afriFtxnId: foodOrder.afriFtxnId,
        afriTxnId: foodOrder.afriTxnId,
        afriMerchantWallet: foodOrder.afriMerchantWallet,
      })
      if (parsed.outcome === "COMPLETED") {
        const res = await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "COMPLETED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || foodOrder.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          amount: parsed.amount,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          rawMetadata: enqRes,
        })
        if (res) return res
      } else if (parsed.outcome === "FAILED" && foodOrder.paymentStatus === "PENDING") {
        const res = await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "FAILED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || foodOrder.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          errorReason: parsed.apiMessage || "AfriMoney transaction reported failed",
          rawMetadata: enqRes,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: foodOrder.id,
          entityRef: foodOrder.orderNumber,
          foodOrderId: foodOrder.id,
          userId: foodOrder.customerId,
          gateway: "AFRIMONEY",
          merchantWallet: foodOrder.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
          accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: parsed.outcome === "FAILED" ? "FAILED" : "PENDING",
          previousStatus: foodOrder.paymentStatus,
          source: sourceLabel,
          channel,
          amount: foodOrder.totalAmount,
          payerPhone: parsed.payerMsisdn || foodOrder.afriMsisdn,
          gatewayTxnId: parsed.txnId || foodOrder.afriTxnId,
          gatewayFtxnId: parsed.ftxnId || foodOrder.afriFtxnId,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          durationMs,
          message: parsed.apiMessage || `AfriMoney enquiry status: ${parsed.outcome}`,
          responsePayload: enqRes,
        })
      }
    } catch (queryErr: any) {
      console.warn(`[${sourceLabel}] AfriMoney transaction query error:`, queryErr)
      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: foodOrder.id,
        entityRef: foodOrder.orderNumber,
        foodOrderId: foodOrder.id,
        userId: foodOrder.customerId,
        gateway: "AFRIMONEY",
        merchantWallet: foodOrder.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
        accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: foodOrder.paymentStatus,
        source: sourceLabel,
        channel,
        amount: foodOrder.totalAmount,
        payerPhone: foodOrder.afriMsisdn,
        gatewayTxnId: foodOrder.afriTxnId,
        gatewayFtxnId: foodOrder.afriFtxnId,
        errorReason: queryErr?.message || "AfriMoney status enquiry error",
      })
    }
  }

  if (foodOrder.flotOrderId && foodOrder.flotInternalOrderId) {
    const flotStartedAt = Date.now()
    try {
      const attempt = await verifyFlotPaymentAttempt({
        externalOrderId: foodOrder.flotOrderId,
        internalOrderId: foodOrder.flotInternalOrderId,
      })
      const durationMs = Date.now() - flotStartedAt

      if (attempt?.status === "completed") {
        const res = await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: attempt.status,
          rawMetadata: attempt,
        })
        if (res) return res
      } else if (attempt?.status === "failed") {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: foodOrder.id,
          entityRef: foodOrder.orderNumber,
          foodOrderId: foodOrder.id,
          userId: foodOrder.customerId,
          gateway: "FLOAT",
          accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: foodOrder.paymentStatus,
          source: sourceLabel,
          channel,
          amount: foodOrder.totalAmount,
          flotOrderId: foodOrder.flotOrderId,
          flotInternalOrderId: foodOrder.flotInternalOrderId,
          flotRequestId: attempt.externalId || foodOrder.flotRequestId,
          gatewayStatusCode: attempt.status,
          durationMs,
          errorReason: "Float card payment attempt failed",
          responsePayload: attempt,
        })
        return {
          success: false,
          paymentStatus: "FAILED",
          status: foodOrder.status,
          message:
            "Float card payment attempt was unsuccessful. You may retry or choose another payment method.",
        }
      } else {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: foodOrder.id,
          entityRef: foodOrder.orderNumber,
          foodOrderId: foodOrder.id,
          userId: foodOrder.customerId,
          gateway: "FLOAT",
          accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: foodOrder.paymentStatus,
          source: sourceLabel,
          channel,
          amount: foodOrder.totalAmount,
          flotOrderId: foodOrder.flotOrderId,
          flotInternalOrderId: foodOrder.flotInternalOrderId,
          flotRequestId: attempt?.externalId || foodOrder.flotRequestId,
          gatewayStatusCode: attempt?.status || "pending",
          durationMs,
          message: `Float verification returned ${attempt?.status || "no attempt status"}`,
          responsePayload: attempt,
        })
      }
    } catch (flotQueryErr: any) {
      console.warn(`[${sourceLabel}] Float attempt query error:`, flotQueryErr)
      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: foodOrder.id,
        entityRef: foodOrder.orderNumber,
        foodOrderId: foodOrder.id,
        userId: foodOrder.customerId,
        gateway: "FLOAT",
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: foodOrder.paymentStatus,
        source: sourceLabel,
        channel,
        amount: foodOrder.totalAmount,
        flotOrderId: foodOrder.flotOrderId,
        flotInternalOrderId: foodOrder.flotInternalOrderId,
        durationMs: Date.now() - flotStartedAt,
        errorReason: flotQueryErr?.message || "Float attempt query error",
      })
    }
  }

  if (foodOrder.paymentMethod === "ORANGE_MONEY" && foodOrder.omOrderId && foodOrder.omPayToken) {
    const omConfig = getOrangeMoneyConfig(foodOrder.accountBucket || foodOrder.omMerchantWallet || "MAIN")
    const recentPoll = !options.allowRecheckFailed
      ? await prisma.paymentLog.findFirst({
          where: {
            correlationKey: `FOOD_ORDER:${foodOrder.id}`,
            gateway: "ORANGE_MONEY",
            eventType: "POLL_CHECK",
            createdAt: { gte: new Date(Date.now() - 8000) },
          },
          select: { id: true },
        })
      : null

    if (!recentPoll) {
      const omAmount = foodOrder.omAmountSent ?? foodOrder.totalAmount
      const omStatus = await queryOrangeMoneyTransactionStatus(
        { orderId: foodOrder.omOrderId, amount: omAmount, payToken: foodOrder.omPayToken },
        omConfig
      )
      if (omStatus.outcome === "COMPLETED") {
        const res = await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "COMPLETED",
          method: "ORANGE_MONEY",
          omOrderId: foodOrder.omOrderId,
          omPayToken: foodOrder.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else if (omStatus.outcome === "FAILED" && foodOrder.paymentStatus === "PENDING") {
        const res = await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "FAILED",
          method: "ORANGE_MONEY",
          omOrderId: foodOrder.omOrderId,
          omPayToken: foodOrder.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          errorReason: `Orange Money reported ${omStatus.rawStatus}`,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: foodOrder.id,
          entityRef: foodOrder.orderNumber,
          foodOrderId: foodOrder.id,
          userId: foodOrder.customerId,
          gateway: "ORANGE_MONEY",
          merchantWallet: foodOrder.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
          accountBucket: foodOrder.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: foodOrder.paymentStatus,
          source: sourceLabel,
          channel,
          amount: omAmount,
          currency: omConfig.currency,
          omOrderId: foodOrder.omOrderId,
          omPayToken: foodOrder.omPayToken,
          omTxnId: omStatus.txnId,
          httpStatus: omStatus.httpStatus,
          gatewayStatusCode: omStatus.rawStatus,
          durationMs: omStatus.durationMs,
          message: `Orange Money verification returned ${omStatus.rawStatus}`,
          responsePayload: omStatus.raw,
        })
      }
    }
  }

  return {
    success: false,
    paymentStatus: foodOrder.paymentStatus,
    status: foodOrder.status,
  }
}

/**
 * Shared customer HotelBooking verify-payment logic used by both Web and Mobile API routes.
 */
export async function verifyCustomerHotelBookingPayment(
  bookingId: string,
  userId: string,
  options: VerifyPaymentOptions = {}
) {
  const booking = await prisma.hotelBooking.findFirst({
    where: { id: bookingId, userId },
    include: {
      hotel: {
        include: { hotelSeller: true },
      },
    },
  })

  if (!booking) return null

  const channel = options.isMobile ? "MOBILE" : "WEB"
  const sourceLabel = options.isMobile
    ? "Mobile Hotel Verify Payment"
    : "Hotel Verify Payment"

  if (
    booking.paymentStatus === "COMPLETED" ||
    (booking.paymentStatus === "FAILED" && !options.allowRecheckFailed)
  ) {
    return {
      success: booking.paymentStatus === "COMPLETED",
      paymentStatus: booking.paymentStatus,
      status: booking.status,
      paidAt: booking.paidAt,
      afriTxnId: booking.afriTxnId,
      flotOrderId: booking.flotOrderId,
      paymentMethod: booking.paymentMethod,
      data: booking,
    }
  }

  if (
    await shouldRunAfriMoneyVerifyPollEnquiry({
      entityId: booking.id,
      afriFtxnId: booking.afriFtxnId,
      afriTxnId: booking.afriTxnId,
      allowRecheck: options.allowRecheckFailed,
      initiatedAt: booking.updatedAt,
    })
  ) {
    try {
      const { enqRes, parsed, durationMs } = await queryAfriMoneyOutcome({
        afriFtxnId: booking.afriFtxnId,
        afriTxnId: booking.afriTxnId,
        afriMerchantWallet: booking.afriMerchantWallet,
      })
      if (parsed.outcome === "COMPLETED") {
        const res = await reconcileHotelBookingPayment(booking.id, {
          outcome: "COMPLETED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || booking.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          amount: parsed.amount,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          rawMetadata: enqRes,
        })
        if (res) return res
      } else if (parsed.outcome === "FAILED" && booking.paymentStatus === "PENDING") {
        const res = await reconcileHotelBookingPayment(booking.id, {
          outcome: "FAILED",
          method: "AFRIMONEY",
          txnId: parsed.txnId,
          ftxnId: parsed.ftxnId || booking.afriFtxnId,
          payerMsisdn: parsed.payerMsisdn,
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          errorReason: parsed.apiMessage || "AfriMoney transaction reported failed",
          rawMetadata: enqRes,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: booking.userId,
          gateway: "AFRIMONEY",
          merchantWallet: booking.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
          accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: parsed.outcome === "FAILED" ? "FAILED" : "PENDING",
          previousStatus: booking.paymentStatus,
          source: sourceLabel,
          channel,
          amount: booking.totalPrice,
          payerPhone: parsed.payerMsisdn || booking.afriMsisdn,
          gatewayTxnId: parsed.txnId || booking.afriTxnId,
          gatewayFtxnId: parsed.ftxnId || booking.afriFtxnId,
          gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
          durationMs,
          message: parsed.apiMessage || `AfriMoney enquiry status: ${parsed.outcome}`,
          responsePayload: enqRes,
        })
      }
    } catch (queryErr: any) {
      console.warn(`[${sourceLabel}] AfriMoney transaction query error:`, queryErr)
      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        hotelBookingId: booking.id,
        userId: booking.userId,
        gateway: "AFRIMONEY",
        merchantWallet: booking.afriMerchantWallet || getAfriMoneyBucketMsisdn("MAIN"),
        accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: booking.paymentStatus,
        source: sourceLabel,
        channel,
        amount: booking.totalPrice,
        payerPhone: booking.afriMsisdn,
        gatewayTxnId: booking.afriTxnId,
        gatewayFtxnId: booking.afriFtxnId,
        errorReason: queryErr?.message || "AfriMoney status enquiry error",
      })
    }
  }

  if (booking.flotOrderId && booking.flotInternalOrderId) {
    const flotStartedAt = Date.now()
    try {
      const attempt = await verifyFlotPaymentAttempt({
        externalOrderId: booking.flotOrderId,
        internalOrderId: booking.flotInternalOrderId,
      })
      const durationMs = Date.now() - flotStartedAt

      if (attempt?.status === "completed") {
        const res = await reconcileHotelBookingPayment(booking.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          sourceLabel,
          channel,
          durationMs,
          gatewayStatusCode: attempt.status,
          rawMetadata: attempt,
        })
        if (res) return res
      } else if (attempt?.status === "failed") {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: booking.userId,
          gateway: "FLOAT",
          accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: booking.paymentStatus,
          source: sourceLabel,
          channel,
          amount: booking.totalPrice,
          flotOrderId: booking.flotOrderId,
          flotInternalOrderId: booking.flotInternalOrderId,
          flotRequestId: attempt.externalId || booking.flotRequestId,
          gatewayStatusCode: attempt.status,
          durationMs,
          errorReason: "Float card payment attempt failed",
          responsePayload: attempt,
        })
        return {
          success: false,
          paymentStatus: "FAILED",
          status: booking.status,
          flotOrderId: booking.flotOrderId,
          paymentMethod: "FLOAT",
          message:
            "Float card payment attempt was unsuccessful. You may retry or choose another payment method.",
        }
      } else {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: booking.userId,
          gateway: "FLOAT",
          accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: booking.paymentStatus,
          source: sourceLabel,
          channel,
          amount: booking.totalPrice,
          flotOrderId: booking.flotOrderId,
          flotInternalOrderId: booking.flotInternalOrderId,
          flotRequestId: attempt?.externalId || booking.flotRequestId,
          gatewayStatusCode: attempt?.status || "pending",
          durationMs,
          message: `Float verification returned ${attempt?.status || "no attempt status"}`,
          responsePayload: attempt,
        })
      }
    } catch (flotQueryErr: any) {
      console.warn(`[${sourceLabel}] Float attempt query error:`, flotQueryErr)
      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        hotelBookingId: booking.id,
        userId: booking.userId,
        gateway: "FLOAT",
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: booking.paymentStatus,
        source: sourceLabel,
        channel,
        amount: booking.totalPrice,
        flotOrderId: booking.flotOrderId,
        flotInternalOrderId: booking.flotInternalOrderId,
        durationMs: Date.now() - flotStartedAt,
        errorReason: flotQueryErr?.message || "Float attempt query error",
      })
    }
  }

  if (booking.paymentMethod === "ORANGE_MONEY" && booking.omOrderId && booking.omPayToken) {
    const omConfig = getOrangeMoneyConfig(booking.accountBucket || booking.omMerchantWallet || "MAIN")
    const recentPoll = !options.allowRecheckFailed
      ? await prisma.paymentLog.findFirst({
          where: {
            correlationKey: `HOTEL_BOOKING:${booking.id}`,
            gateway: "ORANGE_MONEY",
            eventType: "POLL_CHECK",
            createdAt: { gte: new Date(Date.now() - 8000) },
          },
          select: { id: true },
        })
      : null

    if (!recentPoll) {
      const omAmount = booking.omAmountSent ?? booking.totalPrice
      const omStatus = await queryOrangeMoneyTransactionStatus(
        { orderId: booking.omOrderId, amount: omAmount, payToken: booking.omPayToken },
        omConfig
      )
      if (omStatus.outcome === "COMPLETED") {
        const res = await reconcileHotelBookingPayment(booking.id, {
          outcome: "COMPLETED",
          method: "ORANGE_MONEY",
          omOrderId: booking.omOrderId,
          omPayToken: booking.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else if (omStatus.outcome === "FAILED" && booking.paymentStatus === "PENDING") {
        const res = await reconcileHotelBookingPayment(booking.id, {
          outcome: "FAILED",
          method: "ORANGE_MONEY",
          omOrderId: booking.omOrderId,
          omPayToken: booking.omPayToken,
          omTxnId: omStatus.txnId,
          amount: omAmount,
          sourceLabel,
          channel,
          durationMs: omStatus.durationMs,
          gatewayStatusCode: omStatus.rawStatus,
          errorReason: `Orange Money reported ${omStatus.rawStatus}`,
          rawMetadata: omStatus.raw,
        })
        if (res) return res
      } else {
        await logPaymentEvent({
          paymentSection: "HOTEL_BOOKING",
          entityId: booking.id,
          entityRef: booking.id,
          hotelBookingId: booking.id,
          userId: booking.userId,
          gateway: "ORANGE_MONEY",
          merchantWallet: booking.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
          accountBucket: booking.accountBucket || PlatformAccountBucket.MAIN,
          eventType: "POLL_CHECK",
          status: "PENDING",
          previousStatus: booking.paymentStatus,
          source: sourceLabel,
          channel,
          amount: omAmount,
          currency: omConfig.currency,
          omOrderId: booking.omOrderId,
          omPayToken: booking.omPayToken,
          omTxnId: omStatus.txnId,
          httpStatus: omStatus.httpStatus,
          gatewayStatusCode: omStatus.rawStatus,
          durationMs: omStatus.durationMs,
          message: `Orange Money verification returned ${omStatus.rawStatus}`,
          responsePayload: omStatus.raw,
        })
      }
    }
  }

  return {
    success: false,
    paymentStatus: booking.paymentStatus,
    status: booking.status,
  }
}
