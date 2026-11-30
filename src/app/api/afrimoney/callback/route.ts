import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activateOrQueuePurchase } from "@/lib/subscriptions"
import { creditHotelSellerForBooking } from "@/lib/hotel-ledger"
import { PlanType } from "@prisma/client"
import {
  notifyFoodOrderConfirmed,
  notifyHotelBookingConfirmed,
  notifyPaymentFailed,
  notifyProductServiceOrderConfirmed,
  notifySellerAdEvent,
  notifySubscriptionActivated,
  notifySubscriptionPaymentFailed,
} from "@/lib/notifications"

export const dynamic = "force-dynamic"

/**
 * AfriMoney Payment Webhook Callback Endpoint
 *
 * Configured URL: https://www.meeemsl.com/api/afrimoney/callback
 * Method: POST
 * Content-Type: application/json
 *
 * Fully covers ALL 4 seller types & customer checkout categories:
 * 1. "FOOD_" or "F-"   ➔ Food / Restaurant Orders (FoodOrder)
 * 2. "HOTEL_"          ➔ Hotel Room Bookings (HotelBooking)
 * 3. "AD_"             ➔ Seller Ads (Product, Hotel, Restaurant, Service via SellerAd)
 * 4. "SUB_"            ➔ All 4 Seller Subscriptions:
 *                         - Product & Service Sellers (Subscription)
 *                         - Hotel Sellers (HotelSubscription)
 *                         - Restaurant Sellers (RestaurantSubscription)
 * 5. "ORD_" or "meeem" ➔ Product & Service Orders (Order & OrderItem)
 * 6. (Raw / No prefix) ➔ Safe sequential fallback matching
 */
export async function POST(request: NextRequest) {
  let body: any
  try {
    body = await request.json()
  } catch (err) {
    console.warn("[AfriMoney Callback] Received non-JSON or empty payload")
    return NextResponse.json(
      { status: 400, message: "Invalid JSON payload" },
      { status: 400 }
    )
  }

  console.log("[AfriMoney Callback] Received payload:", JSON.stringify(body))

  const ftxnId = (
    body.ftxn_id ||
    body.ftxnId ||
    body.external_reference_id ||
    body.externalReferenceId ||
    body.reference_id ||
    ""
  ).toString().trim()

  const transactionId = (
    body.transaction_id ||
    body.MMTransactionID ||
    body.txnID ||
    body.transactionId ||
    ""
  ).toString().trim()

  const rawStatus = (
    body.txn_status ||
    body.txnStatus ||
    body.status ||
    ""
  ).toString().trim()

  const amount = body.amount || body.Amount || null
  const payerMsisdn = body.payer_msisdn || body.SenderMSISDN || body.senderMSISDN || ""

  const normalizedStatus = rawStatus.toUpperCase()
  const isSuccess =
    normalizedStatus === "TS" ||
    normalizedStatus === "SUCCESS" ||
    normalizedStatus === "SUCCEEDED" ||
    normalizedStatus === "200"

  const isFailed =
    normalizedStatus === "TF" ||
    normalizedStatus.includes("FAIL") ||
    normalizedStatus.includes("CANCEL") ||
    normalizedStatus.includes("TIMEOUT")

  // Determine explicit target category from reference prefix to eliminate any cross-collision
  let targetCategory:
    | "PRODUCT_SERVICE"
    | "FOOD"
    | "HOTEL"
    | "AD"
    | "SUBSCRIPTION"
    | "AUTO" = "AUTO"
  let cleanId = ftxnId

  if (ftxnId.startsWith("FOOD_") || ftxnId.startsWith("F-")) {
    targetCategory = "FOOD"
    cleanId = ftxnId.replace(/^FOOD_/, "")
  } else if (ftxnId.startsWith("HOTEL_")) {
    targetCategory = "HOTEL"
    cleanId = ftxnId.replace(/^HOTEL_/, "")
  } else if (ftxnId.startsWith("AD_")) {
    targetCategory = "AD"
    cleanId = ftxnId.replace(/^AD_/, "")
  } else if (
    ftxnId.startsWith("SUB_") ||
    ftxnId.startsWith("SUB_HOTEL_") ||
    ftxnId.startsWith("SUB_REST_") ||
    ftxnId.startsWith("SUB_PROD_")
  ) {
    targetCategory = "SUBSCRIPTION"
    cleanId = ftxnId
      .replace(/^SUB_HOTEL_/, "")
      .replace(/^SUB_REST_/, "")
      .replace(/^SUB_PROD_/, "")
      .replace(/^SUB_SERV_/, "")
      .replace(/^SUB_/, "")
  } else if (ftxnId.startsWith("ORD_") || ftxnId.startsWith("meeem")) {
    targetCategory = "PRODUCT_SERVICE"
    cleanId = ftxnId.replace(/^ORD_/, "")
  }

  let matchedCategory: string | null = null

  try {
    if (ftxnId) {
      // ──────────────────────────────────────────────────────────────────────────
      // 1. FOOD / RESTAURANT ORDERS (If FOOD_ prefix or AUTO)
      // ──────────────────────────────────────────────────────────────────────────
      if (targetCategory === "FOOD" || targetCategory === "AUTO") {
        const foodOrder = await prisma.foodOrder.findFirst({
          where: {
            OR: [{ id: cleanId }, { orderNumber: cleanId }, { orderNumber: ftxnId }, { afriFtxnId: ftxnId }],
          },
          include: { items: true },
        })

        if (foodOrder) {
          matchedCategory = "FOOD_ORDER"
          console.log(`[AfriMoney Callback] Matched Food Order ${foodOrder.orderNumber} (id: ${foodOrder.id})`)
          const wasPending = foodOrder.paymentStatus === "PENDING"

          if (isSuccess) {
            const transitioned = await prisma.foodOrder.updateMany({
              where: { id: foodOrder.id, paymentStatus: { not: "COMPLETED" } },
              data: {
                status: "CONFIRMED",
                paymentStatus: "COMPLETED",
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || foodOrder.afriTxnId,
                afriFtxnId: ftxnId || foodOrder.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || foodOrder.afriMsisdn,
                paidAt: foodOrder.paidAt || new Date(),
                settlementStatus: "ESCROW_HELD",
              },
            })
            if (transitioned.count > 0) {
              await notifyFoodOrderConfirmed(foodOrder.id)
            }
          } else if (isFailed) {
            const transitionedFail = await prisma.foodOrder.updateMany({
              where: { id: foodOrder.id, paymentStatus: "PENDING" },
              data: {
                status: "CANCELLED",
                paymentStatus: "FAILED",
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || foodOrder.afriTxnId,
                afriFtxnId: ftxnId || foodOrder.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || foodOrder.afriMsisdn,
                settlementStatus: "CANCELLED",
              },
            })
            if (transitionedFail.count > 0 && wasPending) {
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
            }
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 2. SELLER ADS (Product, Hotel, Restaurant, Service Sellers via SellerAd)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "AD" || targetCategory === "AUTO")) {
        const adConditions: any[] = [];
        if (cleanId) {
          adConditions.push({ id: cleanId });
          adConditions.push({ afriTxnId: cleanId });
          adConditions.push({ afriFtxnId: cleanId });
          adConditions.push({ flotOrderId: cleanId });
        }
        if (ftxnId) {
          adConditions.push({ afriFtxnId: ftxnId });
          adConditions.push({ flotOrderId: ftxnId });
        }
        if (transactionId) {
          adConditions.push({ afriTxnId: transactionId });
        }

        const ad = adConditions.length > 0
          ? await prisma.sellerAd.findFirst({ where: { OR: adConditions } }).catch(() => null)
          : null;

        if (ad) {
          matchedCategory = "SELLER_AD";
          console.log(`[AfriMoney Callback] Matched SellerAd ${ad.id} (sellerId: ${ad.sellerId || ad.hotelSellerId || ad.restaurantSellerId || "customer"}, ftxnId: ${ftxnId})`);

          if (isSuccess) {
            const transitioned = await prisma.sellerAd.updateMany({
              where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
              data: {
                paymentStatus: "COMPLETED",
                paymentMethod: "AFRIMONEY",
                paidAt: ad.paidAt || new Date(),
                afriTxnId: transactionId || ad.afriTxnId,
                afriFtxnId: ftxnId || transactionId || ad.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || ad.afriMsisdn,
              },
            })
            if (transitioned.count > 0) {
              await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
            }
          } else if (isFailed) {
            const transitionedFail = await prisma.sellerAd.updateMany({
              where: { id: ad.id, paymentStatus: "PENDING" },
              data: {
                paymentStatus: "FAILED",
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || ad.afriTxnId,
                afriFtxnId: ftxnId || transactionId || ad.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || ad.afriMsisdn,
              },
            })
            if (transitionedFail.count > 0) {
              await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
            }
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 3. HOTEL ROOM BOOKINGS (If HOTEL_ prefix or AUTO)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "HOTEL" || targetCategory === "AUTO")) {
        const booking = await prisma.hotelBooking
          .findFirst({
            where: {
              OR: [{ id: cleanId }, { id: ftxnId }, { afriFtxnId: ftxnId }],
            },
          })
          .catch(() => null)

        if (booking) {
          matchedCategory = "HOTEL_BOOKING"
          console.log(`[AfriMoney Callback] Matched Hotel Booking (id: ${booking.id})`)
          const wasPending = booking.paymentStatus === "PENDING"

          if (isSuccess) {
            const transitioned = await prisma.hotelBooking.updateMany({
              where: { id: booking.id, paymentStatus: { not: "COMPLETED" } },
              data: {
                status: "CONFIRMED",
                paymentStatus: "COMPLETED",
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || booking.afriTxnId,
                afriFtxnId: ftxnId || booking.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || booking.afriMsisdn,
                paidAt: booking.paidAt || new Date(),
                settlementStatus: "ESCROW_HELD",
              },
            })

            await creditHotelSellerForBooking(prisma, booking.id).catch((err) =>
              console.error("[AfriMoney Callback] creditHotelSellerForBooking error:", err)
            )
            if (transitioned.count > 0) {
              await notifyHotelBookingConfirmed(booking.id)
            }
          } else if (isFailed) {
            const transitionedFail = await prisma.hotelBooking.updateMany({
              where: { id: booking.id, paymentStatus: "PENDING" },
              data: {
                status: "CANCELLED",
                paymentStatus: "FAILED",
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || booking.afriTxnId,
                afriFtxnId: ftxnId || booking.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || booking.afriMsisdn,
                settlementStatus: "CANCELLED",
              },
            })

            if (transitionedFail.count > 0 && wasPending) {
              // Rollback room availability only if it was pending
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
                console.warn("[AfriMoney Callback] Could not release room availability:", availErr)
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
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 4. SELLER SUBSCRIPTIONS (Cross-checked across ALL 4 Sellers)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "SUBSCRIPTION" || targetCategory === "AUTO")) {
        // 4A. Priority 1: Check modern SubscriptionPurchase ledger
        const purchaseConditions: any[] = []
        if (cleanId) {
          purchaseConditions.push({ id: cleanId })
          purchaseConditions.push({ afriFtxnId: cleanId })
        }
        if (ftxnId) {
          purchaseConditions.push({ id: ftxnId })
          purchaseConditions.push({ afriFtxnId: ftxnId })
        }
        if (transactionId) {
          purchaseConditions.push({ afriTxnId: transactionId })
        }

        const purchase = purchaseConditions.length > 0
          ? await prisma.subscriptionPurchase.findFirst({
              where: { OR: purchaseConditions },
              include: { plan: true },
            }).catch(() => null)
          : null

        if (purchase) {
          matchedCategory = "SELLER_SUBSCRIPTION_PURCHASE"
          console.log(`[AfriMoney Callback] Matched SubscriptionPurchase ${purchase.id} (sellerType: ${purchase.sellerType}, ftxnId: ${ftxnId})`)

          if (isSuccess) {
            await activateOrQueuePurchase({
              purchaseId: purchase.id,
              sellerType: purchase.sellerType,
              sellerId: purchase.sellerId,
              hotelSellerId: purchase.hotelSellerId,
              restaurantSellerId: purchase.restaurantSellerId,
              planId: purchase.planId,
              durationDays: purchase.durationDays,
              price: purchase.price,
              paidPrice: amount ? Number(amount) : purchase.paidPrice,
              discountAmount: purchase.discountAmount,
              couponCode: purchase.couponCode,
              paymentMethod: "AFRIMONEY",
              afriTxnId: transactionId || purchase.afriTxnId,
              afriFtxnId: ftxnId || purchase.afriFtxnId,
              afriMsisdn: payerMsisdn || body.msisdn || purchase.afriMsisdn,
              paidAt: new Date(),
            })
          } else if (isFailed) {
            // Safe failure update: Only update the pending purchase ledger, never cancel active subscriptions
            const transitionedFail = await prisma.subscriptionPurchase.updateMany({
              where: { id: purchase.id, status: "PENDING_PAYMENT" },
              data: {
                status: "FAILED",
                afriTxnId: transactionId || purchase.afriTxnId,
                afriFtxnId: ftxnId || purchase.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || purchase.afriMsisdn,
              },
            })
            if (transitionedFail.count > 0) {
              await notifySubscriptionPaymentFailed(purchase.id)
            }
          }
        }

        // 4B. Legacy Product & Service Sellers (Subscription table fallback)
        if (!matchedCategory) {
          const subConditions: any[] = []
          if (cleanId) {
            subConditions.push({ id: cleanId })
            subConditions.push({ sellerId: cleanId })
            subConditions.push({ afriFtxnId: cleanId })
          }
          if (ftxnId) {
            subConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            subConditions.push({ afriTxnId: transactionId })
          }

          const sub = subConditions.length > 0
            ? await prisma.subscription.findFirst({ where: { OR: subConditions } }).catch(() => null)
            : null

          if (sub) {
            matchedCategory = "PRODUCT_OR_SERVICE_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Product/Service Subscription (id: ${sub.id})`)

            const now = new Date()
            const periodEnd = sub.currentPeriodEnd && sub.currentPeriodEnd > now
              ? new Date(sub.currentPeriodEnd.getTime() + 30 * 24 * 60 * 60 * 1000)
              : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

            const alreadyNotified = Boolean(
              isSuccess && sub.status === "ACTIVE" && transactionId && sub.afriTxnId === transactionId
            )

            await prisma.subscription.update({
              where: { id: sub.id },
              data: {
                status: isSuccess ? "ACTIVE" : sub.status,
                provider: "afrimoney",
                paymentMethod: "AFRIMONEY",
                latestTransactionId: transactionId || sub.latestTransactionId,
                afriTxnId: transactionId || sub.afriTxnId,
                afriFtxnId: ftxnId || sub.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || sub.afriMsisdn,
                paidPrice: amount ? Number(amount) : sub.paidPrice,
                paidAt: isSuccess ? (sub.paidAt || now) : sub.paidAt,
                currentPeriodStart: isSuccess ? (sub.currentPeriodStart || now) : sub.currentPeriodStart,
                currentPeriodEnd: isSuccess ? periodEnd : sub.currentPeriodEnd,
              },
            })

            if (isSuccess && !alreadyNotified) {
              const plan = await prisma.plan
                .findUnique({ where: { id: sub.planId }, select: { name: true, displayName: true } })
                .catch(() => null)
              await notifySubscriptionActivated({
                sellerType: PlanType.PRODUCT_SERVICE,
                sellerId: sub.sellerId,
                planName: plan?.displayName || plan?.name || "Subscription",
                status: "ACTIVE",
                periodEnd,
                paymentMethod: "AFRIMONEY",
              })
            }
          }
        }

        // 4C. Legacy Hotel Sellers (HotelSubscription table fallback)
        if (!matchedCategory) {
          const hotelConditions: any[] = []
          if (cleanId) {
            hotelConditions.push({ id: cleanId })
            hotelConditions.push({ hotelSellerId: cleanId })
            hotelConditions.push({ afriFtxnId: cleanId })
          }
          if (ftxnId) {
            hotelConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            hotelConditions.push({ afriTxnId: transactionId })
          }

          const hotelSub = hotelConditions.length > 0
            ? await prisma.hotelSubscription.findFirst({ where: { OR: hotelConditions } }).catch(() => null)
            : null

          if (hotelSub) {
            matchedCategory = "HOTEL_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Hotel Subscription (id: ${hotelSub.id})`)

            const now = new Date()
            const periodEnd = hotelSub.currentPeriodEnd && hotelSub.currentPeriodEnd > now
              ? new Date(hotelSub.currentPeriodEnd.getTime() + 30 * 24 * 60 * 60 * 1000)
              : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

            const alreadyNotified = Boolean(
              isSuccess && hotelSub.status === "ACTIVE" && transactionId && hotelSub.afriTxnId === transactionId
            )

            await prisma.hotelSubscription.update({
              where: { id: hotelSub.id },
              data: {
                status: isSuccess ? "ACTIVE" : hotelSub.status,
                provider: "afrimoney",
                paymentMethod: "AFRIMONEY",
                latestTransactionId: transactionId || hotelSub.latestTransactionId,
                afriTxnId: transactionId || hotelSub.afriTxnId,
                afriFtxnId: ftxnId || hotelSub.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || hotelSub.afriMsisdn,
                paidPrice: amount ? Number(amount) : hotelSub.paidPrice,
                paidAt: isSuccess ? (hotelSub.paidAt || now) : hotelSub.paidAt,
                currentPeriodStart: isSuccess ? (hotelSub.currentPeriodStart || now) : hotelSub.currentPeriodStart,
                currentPeriodEnd: isSuccess ? periodEnd : hotelSub.currentPeriodEnd,
              },
            })

            if (isSuccess && !alreadyNotified) {
              const plan = await prisma.plan
                .findUnique({ where: { id: hotelSub.planId }, select: { name: true, displayName: true } })
                .catch(() => null)
              await notifySubscriptionActivated({
                sellerType: PlanType.HOTEL,
                sellerId: hotelSub.hotelSellerId,
                planName: plan?.displayName || plan?.name || "Subscription",
                status: "ACTIVE",
                periodEnd,
                paymentMethod: "AFRIMONEY",
              })
            }
          }
        }

        // 4D. Legacy Restaurant Sellers (RestaurantSubscription table fallback)
        if (!matchedCategory) {
          const restConditions: any[] = []
          if (cleanId) {
            restConditions.push({ id: cleanId })
            restConditions.push({ restaurantSellerId: cleanId })
            restConditions.push({ afriFtxnId: cleanId })
          }
          if (ftxnId) {
            restConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            restConditions.push({ afriTxnId: transactionId })
          }

          const restSub = restConditions.length > 0
            ? await prisma.restaurantSubscription.findFirst({ where: { OR: restConditions } }).catch(() => null)
            : null

          if (restSub) {
            matchedCategory = "RESTAURANT_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Restaurant Subscription (id: ${restSub.id})`)

            const now = new Date()
            const periodEnd = restSub.currentPeriodEnd && restSub.currentPeriodEnd > now
              ? new Date(restSub.currentPeriodEnd.getTime() + 30 * 24 * 60 * 60 * 1000)
              : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

            const alreadyNotified = Boolean(
              isSuccess && restSub.status === "ACTIVE" && transactionId && restSub.afriTxnId === transactionId
            )

            await prisma.restaurantSubscription.update({
              where: { id: restSub.id },
              data: {
                status: isSuccess ? "ACTIVE" : restSub.status,
                provider: "afrimoney",
                paymentMethod: "AFRIMONEY",
                latestTransactionId: transactionId || restSub.latestTransactionId,
                afriTxnId: transactionId || restSub.afriTxnId,
                afriFtxnId: ftxnId || restSub.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || restSub.afriMsisdn,
                paidPrice: amount ? Number(amount) : restSub.paidPrice,
                paidAt: isSuccess ? (restSub.paidAt || now) : restSub.paidAt,
                currentPeriodStart: isSuccess ? (restSub.currentPeriodStart || now) : restSub.currentPeriodStart,
                currentPeriodEnd: isSuccess ? periodEnd : restSub.currentPeriodEnd,
              },
            })

            if (isSuccess && !alreadyNotified) {
              const plan = await prisma.plan
                .findUnique({ where: { id: restSub.planId }, select: { name: true, displayName: true } })
                .catch(() => null)
              await notifySubscriptionActivated({
                sellerType: PlanType.RESTAURANT,
                sellerId: restSub.restaurantSellerId,
                planName: plan?.displayName || plan?.name || "Subscription",
                status: "ACTIVE",
                periodEnd,
                paymentMethod: "AFRIMONEY",
              })
            }
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 5. PRODUCT & SERVICE ORDERS (Order & OrderItem)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "PRODUCT_SERVICE" || targetCategory === "AUTO")) {
        const order = await prisma.order.findFirst({
          where: {
            OR: [
              { id: cleanId },
              { orderNumber: cleanId },
              { orderNumber: ftxnId },
              { afriFtxnId: ftxnId },
            ],
          },
          include: { items: true },
        })

        if (order) {
          matchedCategory = "PRODUCT_OR_SERVICE_ORDER"
          console.log(`[AfriMoney Callback] Matched Product/Service Order ${order.orderNumber} (id: ${order.id})`)
          const wasPending = order.paymentStatus === "PENDING"

          let transitionedSuccess = false
          let transitionedFail = false

          if (isSuccess) {
            const res = await prisma.order.updateMany({
              where: { id: order.id, paymentStatus: { not: "COMPLETED" } },
              data: {
                paymentStatus: "COMPLETED",
                status: order.status === "PENDING" ? "CONFIRMED" : order.status,
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || order.afriTxnId,
                afriFtxnId: ftxnId || order.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || order.afriMsisdn,
                paidAt: order.paidAt || new Date(),
              },
            })
            transitionedSuccess = res.count > 0
          } else if (isFailed) {
            const res = await prisma.order.updateMany({
              where: { id: order.id, paymentStatus: "PENDING" },
              data: {
                paymentStatus: "FAILED",
                status: order.status === "PENDING" ? "CANCELLED" : order.status,
                paymentMethod: "AFRIMONEY",
                afriTxnId: transactionId || order.afriTxnId,
                afriFtxnId: ftxnId || order.afriFtxnId,
                afriMsisdn: payerMsisdn || body.msisdn || order.afriMsisdn,
              },
            })
            transitionedFail = res.count > 0
          }

          if (isSuccess && transitionedSuccess) {
            // Clear cart for customer upon verified payment
            await prisma.cartItem.deleteMany({
              where: { userId: order.customerId },
            }).catch(() => null)

            // Update items to CONFIRMED and settlementStatus to ESCROW_HELD
            await prisma.orderItem.updateMany({
              where: { orderId: order.id, itemStatus: "PENDING" },
              data: {
                itemStatus: "CONFIRMED",
                settlementStatus: "ESCROW_HELD",
              },
            })

            await prisma.orderItem.updateMany({
              where: { orderId: order.id, settlementStatus: "PENDING" },
              data: { settlementStatus: "ESCROW_HELD" },
            })

            // Record CONFIRMED status history for all items
            const orderLineItems = await prisma.orderItem.findMany({
              where: { orderId: order.id },
              select: { id: true },
            })
            if (orderLineItems.length > 0) {
              await prisma.orderItemStatusHistory.createMany({
                data: orderLineItems.map((item) => ({
                  orderItemId: item.id,
                  status: "CONFIRMED",
                  note: `AfriMoney payment verified: ${transactionId || "SUCCESS"}`,
                  location: "AfriMoney Webhook",
                })),
              }).catch(() => null)
            }

            await notifyProductServiceOrderConfirmed(order.id)
          } else if (isFailed && wasPending && transitionedFail) {
            // Update items to CANCELLED
            await prisma.orderItem.updateMany({
              where: { orderId: order.id, itemStatus: "PENDING" },
              data: {
                itemStatus: "CANCELLED",
                settlementStatus: "CANCELLED",
              },
            })

            // Rollback inventory for variants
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

            // Rollback coupon if any
            await prisma.couponUsage.deleteMany({
              where: { orderId: order.id },
            }).catch(() => null)

            await notifyPaymentFailed({
              userId: order.customerId,
              entityType: "ORDER",
              reference: order.orderNumber,
              entityId: order.id,
              amount: order.totalAmount,
            })
          }

          // Upsert Payment table record
          const existingPayment = await prisma.payment.findFirst({
            where: { orderId: order.id },
            orderBy: { createdAt: "desc" },
          })

          if (existingPayment) {
            await prisma.payment.update({
              where: { id: existingPayment.id },
              data: {
                status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : existingPayment.status,
                method: "AFRIMONEY",
                gatewayReferenceId: transactionId || existingPayment.gatewayReferenceId,
                metadata: body,
              },
            })
          } else {
            await prisma.payment.create({
              data: {
                orderId: order.id,
                amount: Number(amount) || order.totalAmount,
                status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : "PENDING",
                method: "AFRIMONEY",
                gatewayReferenceId: transactionId || null,
                metadata: body,
              },
            })
          }
        }
      }
    } else {
      console.warn("[AfriMoney Callback] Payload did not contain ftxn_id / external reference id")
    }

    // Always acknowledge with status code 200 as required by AfriMoney specification
    return NextResponse.json(
      {
        status: 200,
        message: "Callback received and processed successfully",
        data: {
          ftxn_id: ftxnId || null,
          targetCategory,
          matchedCategory: matchedCategory || "UNKNOWN_OR_UNMATCHED",
          transaction_id: transactionId || null,
          status: isSuccess ? "SUCCESS" : isFailed ? "FAILED" : rawStatus,
          payer_msisdn: payerMsisdn,
        },
      },
      { status: 200 }
    )
  } catch (error: any) {
    console.error("[AfriMoney Callback] Internal processing error:", error)
    // Return 200 so AfriMoney does not retry indefinitely, but report warning in body
    return NextResponse.json(
      {
        status: 200,
        message: "Callback received but encountered internal error",
        error: error?.message || String(error),
      },
      { status: 200 }
    )
  }
}

/**
 * Health check for browser or manual testing of callback endpoint
 */
export async function GET() {
  return NextResponse.json({
    status: 200,
    service: "AfriMoney Webhook Callback",
    state: "ACTIVE",
    endpoint: "https://www.meeemsl.com/api/afrimoney/callback",
    supportedPrefixes: {
      "FOOD_ or F-": "Food / Restaurant Orders (FoodOrder)",
      "HOTEL_": "Hotel Room Bookings (HotelBooking)",
      "AD_": "Seller Ads (SellerAd: Product, Hotel, Restaurant, Service)",
      "SUB_": "Product & Service Seller Subscriptions (Subscription)",
      "SUB_HOTEL_": "Hotel Seller Subscriptions (HotelSubscription)",
      "SUB_REST_": "Restaurant Seller Subscriptions (RestaurantSubscription)",
      "ORD_ or meeem...": "Product & Service Orders (Order)",
    },
    supportedMethods: ["POST"],
    timestamp: new Date().toISOString(),
  })
}
