import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activateOrQueuePurchase } from "@/lib/subscriptions"
import { PlanType } from "@prisma/client"
import { parseAfriMoneyCallbackPayload } from "@/lib/afrimoney"
import {
  reconcileFoodOrderPayment,
  reconcileHotelBookingPayment,
  reconcileOrderPayment,
} from "@/lib/afrimoney-reconcile"
import {
  notifySellerAdEvent,
  notifySubscriptionActivated,
  notifySubscriptionPaymentFailed,
} from "@/lib/notifications"

export const dynamic = "force-dynamic"

async function extractCallbackBody(request: NextRequest): Promise<any | null> {
  const rawText = await request.text().catch(() => "")
  if (rawText.trim()) {
    try {
      return JSON.parse(rawText)
    } catch {
      const contentType = request.headers.get("content-type") || ""
      if (contentType.includes("application/x-www-form-urlencoded") || rawText.includes("=")) {
        const params = new URLSearchParams(rawText)
        const obj: Record<string, string> = {}
        params.forEach((value, key) => {
          obj[key] = value
        })
        if (Object.keys(obj).length > 0) return obj
      }
      return null
    }
  }

  // Fallback to URL query params if gateway sends an empty body with query params
  const { searchParams } = new URL(request.url)
  const queryObj: Record<string, string> = {}
  searchParams.forEach((value, key) => {
    queryObj[key] = value
  })
  return Object.keys(queryObj).length > 0 ? queryObj : null
}

/**
 * AfriMoney Payment Webhook Callback Endpoint
 *
 * Configured URL: https://www.meeemsl.com/api/afrimoney/callback
 * Method: POST
 *
 * Covers ALL 4 seller types & customer checkout categories:
 * 1. "FOOD_" or "F-"   ➔ Food / Restaurant Orders (FoodOrder)
 * 2. "HOTEL_"          ➔ Hotel Room Bookings (HotelBooking)
 * 3. "AD_"             ➔ Seller Ads (Product, Hotel, Restaurant, Service via SellerAd)
 * 4. "SUB_"            ➔ All 4 Seller Subscriptions (SubscriptionPurchase + legacy fallback)
 * 5. "ORD_" or "meeem" ➔ Product & Service Orders (Order & OrderItem)
 * 6. (No prefix / MMTransactionID-only Mobiquity callback) ➔ Sequential fallback via afriTxnId / ID
 */
export async function POST(request: NextRequest) {
  const body = await extractCallbackBody(request)
  if (!body || typeof body !== "object") {
    console.warn("[AfriMoney Callback] Received non-JSON or empty payload")
    return NextResponse.json(
      { status: 400, message: "Invalid payload" },
      { status: 400 }
    )
  }

  console.log("[AfriMoney Callback] Received payload:", JSON.stringify(body))

  const parsed = parseAfriMoneyCallbackPayload(body)
  const ftxnId = parsed.ftxnId || ""
  const transactionId = parsed.txnId || ""
  const rawStatus = parsed.rawStatus
  const isSuccess = parsed.outcome === "COMPLETED"
  const isFailed = parsed.outcome === "FAILED"
  const amount = parsed.amount
  const payerMsisdn = parsed.payerMsisdn || ""

  // Determine explicit target category from reference prefix to eliminate any cross-collision.
  // Skip prefix classification for UUID-shaped ftxn_id values (e.g. Push USSD data.txnID UUIDs).
  let targetCategory:
    | "PRODUCT_SERVICE"
    | "FOOD"
    | "HOTEL"
    | "AD"
    | "SUBSCRIPTION"
    | "AUTO" = "AUTO"
  let cleanId = ftxnId
  const isUuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ftxnId)

  if (!isUuidLike) {
    if (ftxnId.startsWith("FOOD_") || ftxnId.startsWith("F-") || /^FOOD[A-Za-z0-9]+$/.test(ftxnId)) {
      targetCategory = "FOOD"
      cleanId = ftxnId.replace(/^FOOD_?/, "")
    } else if (ftxnId.startsWith("HOTEL_") || /^HTL[A-Za-z0-9]+$/.test(ftxnId)) {
      targetCategory = "HOTEL"
      cleanId = ftxnId.replace(/^(?:HOTEL_|HTL)/, "")
    } else if (ftxnId.startsWith("AD_") || /^AD[A-Za-z0-9]+$/.test(ftxnId)) {
      targetCategory = "AD"
      cleanId = ftxnId.replace(/^AD_?/, "")
    } else if (
      ftxnId.startsWith("SUB_") ||
      ftxnId.startsWith("SUB_HOTEL_") ||
      ftxnId.startsWith("SUB_REST_") ||
      ftxnId.startsWith("SUB_PROD_") ||
      /^SUB[PHR][A-Za-z0-9]+$/.test(ftxnId)
    ) {
      targetCategory = "SUBSCRIPTION"
      cleanId = ftxnId
        .replace(/^SUB_HOTEL_/, "")
        .replace(/^SUB_REST_/, "")
        .replace(/^SUB_PROD_/, "")
        .replace(/^SUB_SERV_/, "")
        .replace(/^SUB(?:_?|[PHR])/, "")
    } else if (
      ftxnId.startsWith("ORD_") ||
      /^ORD[A-Za-z0-9]+$/.test(ftxnId) ||
      ftxnId.startsWith("meeem")
    ) {
      targetCategory = "PRODUCT_SERVICE"
      cleanId = ftxnId.replace(/^ORD_?/, "")
    }
  }

  let matchedCategory: string | null = null

  try {
    if (ftxnId || transactionId) {
      // ──────────────────────────────────────────────────────────────────────────
      // 1. FOOD / RESTAURANT ORDERS
      // ──────────────────────────────────────────────────────────────────────────
      if (targetCategory === "FOOD" || targetCategory === "AUTO") {
        const foodConditions: any[] = []
        if (cleanId) {
          foodConditions.push({ id: cleanId }, { orderNumber: cleanId })
        }
        if (ftxnId) {
          foodConditions.push({ orderNumber: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        }
        if (transactionId) {
          foodConditions.push({ afriTxnId: transactionId })
        }

        const foodOrder =
          foodConditions.length > 0
            ? await prisma.foodOrder.findFirst({ where: { OR: foodConditions } })
            : null

        if (foodOrder) {
          matchedCategory = "FOOD_ORDER"
          console.log(`[AfriMoney Callback] Matched Food Order ${foodOrder.orderNumber} (id: ${foodOrder.id})`)
          if (isSuccess || isFailed) {
            await reconcileFoodOrderPayment(foodOrder.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              rawMetadata: body,
            })
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 2. SELLER ADS (Product, Hotel, Restaurant, Service & Customer Ads)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "AD" || targetCategory === "AUTO")) {
        const adConditions: any[] = []
        if (cleanId) {
          const baseAdId = cleanId.split("_")[0]
          adConditions.push({ id: cleanId }, { afriTxnId: cleanId }, { flotOrderId: cleanId })
          if (baseAdId && baseAdId !== cleanId) {
            adConditions.push({ id: baseAdId })
          }
        }
        if (ftxnId) {
          adConditions.push({ afriFtxnId: ftxnId }, { afriTxnId: ftxnId }, { flotOrderId: ftxnId })
        }
        if (transactionId) {
          adConditions.push({ afriTxnId: transactionId })
        }

        const ad =
          adConditions.length > 0
            ? await prisma.sellerAd.findFirst({ where: { OR: adConditions } }).catch(() => null)
            : null

        if (ad) {
          matchedCategory = "SELLER_AD"
          console.log(
            `[AfriMoney Callback] Matched SellerAd ${ad.id} (sellerId: ${ad.sellerId || ad.hotelSellerId || ad.restaurantSellerId || "customer"}, ftxnId: ${ftxnId || transactionId})`
          )

          if (isSuccess) {
            const transitioned = await prisma.sellerAd.updateMany({
              where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
              data: {
                paymentStatus: "COMPLETED",
                paymentMethod: "AFRIMONEY",
                paidAt: ad.paidAt || new Date(),
                afriTxnId: transactionId || ad.afriTxnId,
                afriFtxnId: ftxnId || ad.afriFtxnId,
                afriMsisdn: payerMsisdn || ad.afriMsisdn,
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
                afriFtxnId: ftxnId || ad.afriFtxnId,
                afriMsisdn: payerMsisdn || ad.afriMsisdn,
              },
            })
            if (transitionedFail.count > 0) {
              await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
            }
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 3. HOTEL ROOM BOOKINGS
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "HOTEL" || targetCategory === "AUTO")) {
        const hotelConditions: any[] = []
        if (cleanId) {
          hotelConditions.push({ id: cleanId })
        }
        if (ftxnId) {
          hotelConditions.push({ id: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        }
        if (transactionId) {
          hotelConditions.push({ afriTxnId: transactionId })
        }

        const booking =
          hotelConditions.length > 0
            ? await prisma.hotelBooking
                .findFirst({ where: { OR: hotelConditions } })
                .catch(() => null)
            : null

        if (booking) {
          matchedCategory = "HOTEL_BOOKING"
          console.log(`[AfriMoney Callback] Matched Hotel Booking (id: ${booking.id})`)
          if (isSuccess || isFailed) {
            await reconcileHotelBookingPayment(booking.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              rawMetadata: body,
            })
          }
        }
      }

      // ──────────────────────────────────────────────────────────────────────────
      // 4. SELLER SUBSCRIPTIONS (Cross-checked across ALL 4 Sellers)
      // ──────────────────────────────────────────────────────────────────────────
      if (!matchedCategory && (targetCategory === "SUBSCRIPTION" || targetCategory === "AUTO")) {
        const purchaseConditions: any[] = []
        if (cleanId) {
          const basePurchaseId = cleanId.split("_")[0]
          purchaseConditions.push({ id: cleanId }, { afriFtxnId: cleanId })
          if (basePurchaseId && basePurchaseId !== cleanId) {
            purchaseConditions.push({ id: basePurchaseId })
          }
        }
        if (ftxnId) {
          purchaseConditions.push({ id: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        }
        if (transactionId) {
          purchaseConditions.push({ afriTxnId: transactionId })
        }

        const purchase =
          purchaseConditions.length > 0
            ? await prisma.subscriptionPurchase
                .findFirst({
                  where: { OR: purchaseConditions },
                  include: { plan: true },
                })
                .catch(() => null)
            : null

        if (purchase) {
          matchedCategory = "SELLER_SUBSCRIPTION_PURCHASE"
          console.log(
            `[AfriMoney Callback] Matched SubscriptionPurchase ${purchase.id} (sellerType: ${purchase.sellerType}, ftxnId: ${ftxnId || transactionId})`
          )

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
              paidPrice: amount ?? purchase.paidPrice,
              discountAmount: purchase.discountAmount,
              couponCode: purchase.couponCode,
              paymentMethod: "AFRIMONEY",
              afriTxnId: transactionId || purchase.afriTxnId,
              afriFtxnId: ftxnId || purchase.afriFtxnId,
              afriMsisdn: payerMsisdn || purchase.afriMsisdn,
              paidAt: new Date(),
            })
          } else if (isFailed) {
            const transitionedFail = await prisma.subscriptionPurchase.updateMany({
              where: { id: purchase.id, status: "PENDING_PAYMENT" },
              data: {
                status: "FAILED",
                afriTxnId: transactionId || purchase.afriTxnId,
                afriFtxnId: ftxnId || purchase.afriFtxnId,
                afriMsisdn: payerMsisdn || purchase.afriMsisdn,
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
            subConditions.push({ id: cleanId }, { sellerId: cleanId }, { afriFtxnId: cleanId })
          }
          if (ftxnId) {
            subConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            subConditions.push({ afriTxnId: transactionId })
          }

          const sub =
            subConditions.length > 0
              ? await prisma.subscription.findFirst({ where: { OR: subConditions } }).catch(() => null)
              : null

          if (sub) {
            matchedCategory = "PRODUCT_OR_SERVICE_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Product/Service Subscription (id: ${sub.id})`)

            const now = new Date()
            const periodEnd =
              sub.currentPeriodEnd && sub.currentPeriodEnd > now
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
                afriMsisdn: payerMsisdn || sub.afriMsisdn,
                paidPrice: amount ?? sub.paidPrice,
                paidAt: isSuccess ? sub.paidAt || now : sub.paidAt,
                currentPeriodStart: isSuccess ? sub.currentPeriodStart || now : sub.currentPeriodStart,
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
            hotelConditions.push({ id: cleanId }, { hotelSellerId: cleanId }, { afriFtxnId: cleanId })
          }
          if (ftxnId) {
            hotelConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            hotelConditions.push({ afriTxnId: transactionId })
          }

          const hotelSub =
            hotelConditions.length > 0
              ? await prisma.hotelSubscription.findFirst({ where: { OR: hotelConditions } }).catch(() => null)
              : null

          if (hotelSub) {
            matchedCategory = "HOTEL_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Hotel Subscription (id: ${hotelSub.id})`)

            const now = new Date()
            const periodEnd =
              hotelSub.currentPeriodEnd && hotelSub.currentPeriodEnd > now
                ? new Date(hotelSub.currentPeriodEnd.getTime() + 30 * 24 * 60 * 60 * 1000)
                : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

            const alreadyNotified = Boolean(
              isSuccess &&
                hotelSub.status === "ACTIVE" &&
                transactionId &&
                hotelSub.afriTxnId === transactionId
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
                afriMsisdn: payerMsisdn || hotelSub.afriMsisdn,
                paidPrice: amount ?? hotelSub.paidPrice,
                paidAt: isSuccess ? hotelSub.paidAt || now : hotelSub.paidAt,
                currentPeriodStart: isSuccess
                  ? hotelSub.currentPeriodStart || now
                  : hotelSub.currentPeriodStart,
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
            restConditions.push(
              { id: cleanId },
              { restaurantSellerId: cleanId },
              { afriFtxnId: cleanId }
            )
          }
          if (ftxnId) {
            restConditions.push({ afriFtxnId: ftxnId })
          }
          if (transactionId) {
            restConditions.push({ afriTxnId: transactionId })
          }

          const restSub =
            restConditions.length > 0
              ? await prisma.restaurantSubscription.findFirst({ where: { OR: restConditions } }).catch(() => null)
              : null

          if (restSub) {
            matchedCategory = "RESTAURANT_SELLER_SUBSCRIPTION"
            console.log(`[AfriMoney Callback] Matched Legacy Restaurant Subscription (id: ${restSub.id})`)

            const now = new Date()
            const periodEnd =
              restSub.currentPeriodEnd && restSub.currentPeriodEnd > now
                ? new Date(restSub.currentPeriodEnd.getTime() + 30 * 24 * 60 * 60 * 1000)
                : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

            const alreadyNotified = Boolean(
              isSuccess &&
                restSub.status === "ACTIVE" &&
                transactionId &&
                restSub.afriTxnId === transactionId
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
                afriMsisdn: payerMsisdn || restSub.afriMsisdn,
                paidPrice: amount ?? restSub.paidPrice,
                paidAt: isSuccess ? restSub.paidAt || now : restSub.paidAt,
                currentPeriodStart: isSuccess ? restSub.currentPeriodStart || now : restSub.currentPeriodStart,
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
        const orderConditions: any[] = []
        if (cleanId) {
          orderConditions.push({ id: cleanId }, { orderNumber: cleanId })
        }
        if (ftxnId) {
          orderConditions.push({ orderNumber: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        }
        if (transactionId) {
          orderConditions.push({ afriTxnId: transactionId })
        }

        const order =
          orderConditions.length > 0
            ? await prisma.order.findFirst({ where: { OR: orderConditions } })
            : null

        if (order) {
          matchedCategory = "PRODUCT_OR_SERVICE_ORDER"
          console.log(`[AfriMoney Callback] Matched Product/Service Order ${order.orderNumber} (id: ${order.id})`)
          if (isSuccess || isFailed) {
            await reconcileOrderPayment(order.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              rawMetadata: body,
            })
          }
        }
      }
    } else {
      console.warn("[AfriMoney Callback] Payload did not contain ftxn_id or transaction_id")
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
      "FOOD / FOOD_ / F-": "Food / Restaurant Orders (FoodOrder)",
      "HTL / HOTEL_": "Hotel Room Bookings (HotelBooking)",
      "AD / AD_": "Seller & Customer Ads (SellerAd)",
      "SUBP / SUBH / SUBR / SUB_": "All Seller Subscriptions (SubscriptionPurchase / legacy tables)",
      "ORD / ORD_ / meeem...": "Product & Service Orders (Order)",
      "UUID / MP...": "Auto-matched via afriTxnId across all categories",
    },
    supportedMethods: ["POST"],
    timestamp: new Date().toISOString(),
  })
}
