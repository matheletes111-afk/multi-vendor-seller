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
import { logPaymentEvent } from "@/lib/payment-logger"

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

async function handleLegacySubscriptionFallback(params: {
  sellerType: PlanType
  cleanId: string
  ftxnId: string
  transactionId: string
  payerMsisdn: string
  amount: number | null
  isSuccess: boolean
  isFailed: boolean
  rawStatus?: string | null
  body?: unknown
  request?: Request
}): Promise<string | null> {
  const {
    sellerType,
    cleanId,
    ftxnId,
    transactionId,
    payerMsisdn,
    amount,
    isSuccess,
    isFailed,
    rawStatus,
    body,
    request,
  } = params
  const conds: any[] = []
  const ownerField =
    sellerType === PlanType.PRODUCT_SERVICE
      ? "sellerId"
      : sellerType === PlanType.HOTEL
      ? "hotelSellerId"
      : "restaurantSellerId"

  if (cleanId) {
    conds.push({ id: cleanId }, { [ownerField]: cleanId }, { afriFtxnId: cleanId })
  }
  if (ftxnId) {
    conds.push({ afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
  }
  if (transactionId) {
    conds.push({ afriTxnId: transactionId })
  }
  if (conds.length === 0) return null

  const findSub = async () => {
    if (sellerType === PlanType.PRODUCT_SERVICE) {
      return prisma.subscription.findFirst({ where: { OR: conds } }).catch(() => null)
    }
    if (sellerType === PlanType.HOTEL) {
      return prisma.hotelSubscription.findFirst({ where: { OR: conds } }).catch(() => null)
    }
    return prisma.restaurantSubscription.findFirst({ where: { OR: conds } }).catch(() => null)
  }

  const sub: any = await findSub()
  if (!sub) return null

  const categoryLabel =
    sellerType === PlanType.PRODUCT_SERVICE
      ? "PRODUCT_OR_SERVICE_SELLER_SUBSCRIPTION"
      : sellerType === PlanType.HOTEL
      ? "HOTEL_SELLER_SUBSCRIPTION"
      : "RESTAURANT_SELLER_SUBSCRIPTION"

  console.log(`[AfriMoney Callback] Matched Legacy ${sellerType} Subscription (id: ${sub.id})`)

  const updateSub = async (data: any) => {
    if (sellerType === PlanType.PRODUCT_SERVICE) {
      await prisma.subscription.update({ where: { id: sub.id }, data })
    } else if (sellerType === PlanType.HOTEL) {
      await prisma.hotelSubscription.update({ where: { id: sub.id }, data })
    } else {
      await prisma.restaurantSubscription.update({ where: { id: sub.id }, data })
    }
  }

  if (isSuccess) {
    // Idempotency: ignore duplicate success callbacks for the same transaction
    const alreadyActivatedSameTxn = Boolean(
      sub.status === "ACTIVE" &&
        ((transactionId && sub.afriTxnId === transactionId) ||
          (ftxnId && sub.afriFtxnId === ftxnId))
    )
    if (alreadyActivatedSameTxn) {
      await logPaymentEvent({
        paymentSection: "SUBSCRIPTION",
        entityId: sub.id,
        entityRef: sub.planId || sub.id,
        gateway: "AFRIMONEY",
        eventType: "CALLBACK_RECEIVED",
        status: "COMPLETED",
        previousStatus: sub.status,
        source: "AfriMoney Webhook",
        channel: "CALLBACK",
        amount: amount ?? sub.paidPrice,
        payerPhone: payerMsisdn || sub.afriMsisdn,
        gatewayTxnId: transactionId || sub.afriTxnId,
        gatewayFtxnId: ftxnId || sub.afriFtxnId,
        gatewayStatusCode: rawStatus || null,
        message: "Duplicate legacy AfriMoney subscription success callback ignored",
        requestPayload: {
          legacySubscriptionTable: sellerType,
          sellerOwnerId: sub[ownerField],
          duplicate: true,
        },
        responsePayload: body,
        request,
      })
      return categoryLabel
    }

    const plan = await prisma.plan
      .findUnique({ where: { id: sub.planId }, select: { name: true, displayName: true, duration: true } })
      .catch(() => null)
    const durationDays = plan?.duration || 30
    const now = new Date()
    const periodEnd =
      sub.currentPeriodEnd && sub.currentPeriodEnd > now
        ? new Date(sub.currentPeriodEnd.getTime() + durationDays * 24 * 60 * 60 * 1000)
        : new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000)

    await updateSub({
      status: "ACTIVE",
      provider: "afrimoney",
      paymentMethod: "AFRIMONEY",
      latestTransactionId: transactionId || sub.latestTransactionId,
      afriTxnId: transactionId || sub.afriTxnId,
      afriFtxnId: ftxnId || sub.afriFtxnId,
      afriMsisdn: payerMsisdn || sub.afriMsisdn,
      paidPrice: amount ?? sub.paidPrice,
      paidAt: sub.paidAt || now,
      currentPeriodStart: sub.currentPeriodStart || now,
      currentPeriodEnd: periodEnd,
    })

    await notifySubscriptionActivated({
      sellerType,
      sellerId: sub[ownerField],
      planName: plan?.displayName || plan?.name || "Subscription",
      status: "ACTIVE",
      periodEnd,
      paymentMethod: "AFRIMONEY",
    })

    const legacyMeta = {
      legacySubscriptionTable: sellerType,
      sellerOwnerId: sub[ownerField],
      planId: sub.planId,
    }
    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: plan?.displayName || plan?.name || sub.id,
      gateway: "AFRIMONEY",
      eventType: "CALLBACK_RECEIVED",
      status: rawStatus || "SUCCESS",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: amount ?? sub.paidPrice,
      payerPhone: payerMsisdn || sub.afriMsisdn,
      gatewayTxnId: transactionId || sub.afriTxnId,
      gatewayFtxnId: ftxnId || sub.afriFtxnId,
      gatewayStatusCode: rawStatus || null,
      requestPayload: legacyMeta,
      responsePayload: body,
      request,
    })
    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: plan?.displayName || plan?.name || sub.id,
      gateway: "AFRIMONEY",
      eventType: "COMPLETED",
      status: "COMPLETED",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: amount ?? sub.paidPrice,
      payerPhone: payerMsisdn || sub.afriMsisdn,
      gatewayTxnId: transactionId || sub.afriTxnId,
      gatewayFtxnId: ftxnId || sub.afriFtxnId,
      gatewayStatusCode: rawStatus || null,
      message: "Legacy subscription activated via AfriMoney callback",
      requestPayload: legacyMeta,
      responsePayload: body,
      request,
    })
  } else if (isFailed) {
    if (sub.status !== "ACTIVE") {
      await updateSub({
        afriTxnId: transactionId || sub.afriTxnId,
        afriFtxnId: ftxnId || sub.afriFtxnId,
        afriMsisdn: payerMsisdn || sub.afriMsisdn,
      })
    }
    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: sub.planId || sub.id,
      gateway: "AFRIMONEY",
      eventType: sub.status === "ACTIVE" ? "CALLBACK_RECEIVED" : "FAILED",
      status: sub.status === "ACTIVE" ? "COMPLETED" : "FAILED",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: amount ?? sub.paidPrice,
      payerPhone: payerMsisdn || sub.afriMsisdn,
      gatewayTxnId: transactionId || sub.afriTxnId,
      gatewayFtxnId: ftxnId || sub.afriFtxnId,
      gatewayStatusCode: rawStatus || null,
      errorReason: `AfriMoney callback reported legacy subscription payment failure (${rawStatus || "FAILED"})`,
      requestPayload: {
        legacySubscriptionTable: sellerType,
        sellerOwnerId: sub[ownerField],
        ignoredBecauseAlreadyActive: sub.status === "ACTIVE",
      },
      responsePayload: body,
      request,
    })
  } else {
    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: sub.planId || sub.id,
      gateway: "AFRIMONEY",
      eventType: "CALLBACK_RECEIVED",
      status: rawStatus || "PENDING",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: amount ?? sub.paidPrice,
      payerPhone: payerMsisdn || sub.afriMsisdn,
      gatewayTxnId: transactionId || sub.afriTxnId,
      gatewayFtxnId: ftxnId || sub.afriFtxnId,
      gatewayStatusCode: rawStatus || null,
      requestPayload: {
        legacySubscriptionTable: sellerType,
        sellerOwnerId: sub[ownerField],
      },
      responsePayload: body,
      request,
    })
  }

  return categoryLabel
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
  // Optional strict bridge/webhook secret check when enabled in environment
  const requireBridgeKey = process.env.AFRIMONEY_REQUIRE_CALLBACK_KEY === "true"
  const expectedCallbackSecret =
    process.env.AFRIMONEY_CALLBACK_SECRET?.trim() ||
    (requireBridgeKey ? process.env.AFRIMONEY_BRIDGE_KEY?.trim() : "")
  if (expectedCallbackSecret) {
    const providedSecret =
      request.headers.get("x-bridge-key")?.trim() ||
      request.headers.get("x-callback-secret")?.trim() ||
      new URL(request.url).searchParams.get("secret")?.trim() ||
      ""
    if (providedSecret !== expectedCallbackSecret) {
      console.warn("[AfriMoney Callback] Rejected request with missing or invalid callback secret")
      await logPaymentEvent({
        paymentSection: "ORDER",
        correlationKey: "UNMATCHED:AFRIMONEY:UNAUTHORIZED",
        gateway: "AFRIMONEY",
        eventType: "CALLBACK_RECEIVED",
        status: "FAILED",
        source: "AfriMoney Callback Auth",
        channel: "CALLBACK",
        httpStatus: 401,
        errorReason: "Missing or invalid AfriMoney callback secret",
        request,
      })
      return NextResponse.json({ status: 401, message: "Unauthorized" }, { status: 401 })
    }
  }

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
          await logPaymentEvent({
            paymentSection: "FOOD_ORDER",
            entityId: foodOrder.id,
            entityRef: foodOrder.orderNumber,
            foodOrderId: foodOrder.id,
            userId: foodOrder.customerId,
            gateway: "AFRIMONEY",
            eventType: "CALLBACK_RECEIVED",
            status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
            previousStatus: foodOrder.paymentStatus,
            source: "AfriMoney Callback",
            channel: "CALLBACK",
            amount: amount ?? foodOrder.totalAmount,
            payerPhone: payerMsisdn || foodOrder.afriMsisdn,
            gatewayTxnId: transactionId || foodOrder.afriTxnId,
            gatewayFtxnId: ftxnId || foodOrder.afriFtxnId,
            gatewayStatusCode: rawStatus || null,
            message: `AfriMoney callback received for FoodOrder ${foodOrder.orderNumber} (${rawStatus || "unknown"})`,
            responsePayload: body,
            request,
          })
          if (isSuccess || isFailed) {
            await reconcileFoodOrderPayment(foodOrder.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              channel: "CALLBACK",
              gatewayStatusCode: rawStatus || null,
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
          const adAmount = amount ?? (ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget))
          await logPaymentEvent({
            paymentSection: "SELLER_AD",
            entityId: ad.id,
            entityRef: ad.title || ad.id,
            sellerAdId: ad.id,
            gateway: "AFRIMONEY",
            eventType: "CALLBACK_RECEIVED",
            status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
            previousStatus: ad.paymentStatus,
            source: "AfriMoney Callback",
            channel: "CALLBACK",
            amount: adAmount,
            payerPhone: payerMsisdn || ad.afriMsisdn,
            gatewayTxnId: transactionId || ad.afriTxnId,
            gatewayFtxnId: ftxnId || ad.afriFtxnId,
            gatewayStatusCode: rawStatus || null,
            message: `AfriMoney callback received for Ad ${ad.id} (${rawStatus || "unknown"})`,
            responsePayload: body,
            request,
          })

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
              await logPaymentEvent({
                paymentSection: "SELLER_AD",
                entityId: ad.id,
                entityRef: ad.title || ad.id,
                sellerAdId: ad.id,
                gateway: "AFRIMONEY",
                eventType: "COMPLETED",
                status: "COMPLETED",
                previousStatus: ad.paymentStatus,
                source: "AfriMoney Webhook",
                channel: "CALLBACK",
                amount: adAmount,
                payerPhone: payerMsisdn || ad.afriMsisdn,
                gatewayTxnId: transactionId || ad.afriTxnId,
                gatewayFtxnId: ftxnId || ad.afriFtxnId,
                gatewayStatusCode: rawStatus || null,
                message: `SellerAd ${ad.id} payment completed via AfriMoney callback`,
                responsePayload: body,
                request,
              })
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
              await logPaymentEvent({
                paymentSection: "SELLER_AD",
                entityId: ad.id,
                entityRef: ad.title || ad.id,
                sellerAdId: ad.id,
                gateway: "AFRIMONEY",
                eventType: "FAILED",
                status: "FAILED",
                previousStatus: ad.paymentStatus,
                source: "AfriMoney Webhook",
                channel: "CALLBACK",
                amount: adAmount,
                payerPhone: payerMsisdn || ad.afriMsisdn,
                gatewayTxnId: transactionId || ad.afriTxnId,
                gatewayFtxnId: ftxnId || ad.afriFtxnId,
                gatewayStatusCode: rawStatus || null,
                errorReason: `AfriMoney callback reported failure (${rawStatus || "FAILED"})`,
                responsePayload: body,
                request,
              })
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
          await logPaymentEvent({
            paymentSection: "HOTEL_BOOKING",
            entityId: booking.id,
            entityRef: booking.id,
            hotelBookingId: booking.id,
            userId: booking.userId,
            gateway: "AFRIMONEY",
            eventType: "CALLBACK_RECEIVED",
            status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
            previousStatus: booking.paymentStatus,
            source: "AfriMoney Callback",
            channel: "CALLBACK",
            amount: amount ?? booking.totalPrice,
            payerPhone: payerMsisdn || booking.afriMsisdn,
            gatewayTxnId: transactionId || booking.afriTxnId,
            gatewayFtxnId: ftxnId || booking.afriFtxnId,
            gatewayStatusCode: rawStatus || null,
            message: `AfriMoney callback received for HotelBooking ${booking.id} (${rawStatus || "unknown"})`,
            responsePayload: body,
            request,
          })
          if (isSuccess || isFailed) {
            await reconcileHotelBookingPayment(booking.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              channel: "CALLBACK",
              gatewayStatusCode: rawStatus || null,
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
          await logPaymentEvent({
            paymentSection: "SUBSCRIPTION",
            entityId: purchase.id,
            entityRef: purchase.plan?.name || purchase.id,
            subscriptionPurchaseId: purchase.id,
            gateway: "AFRIMONEY",
            eventType: "CALLBACK_RECEIVED",
            status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
            previousStatus: purchase.status,
            source: "AfriMoney Callback",
            channel: "CALLBACK",
            amount: amount ?? purchase.paidPrice ?? purchase.price,
            payerPhone: payerMsisdn || purchase.afriMsisdn,
            gatewayTxnId: transactionId || purchase.afriTxnId,
            gatewayFtxnId: ftxnId || purchase.afriFtxnId,
            gatewayStatusCode: rawStatus || null,
            message: `AfriMoney callback received for SubscriptionPurchase ${purchase.id}`,
            responsePayload: body,
            request,
          })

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
              await logPaymentEvent({
                paymentSection: "SUBSCRIPTION",
                entityId: purchase.id,
                entityRef: purchase.plan?.name || purchase.id,
                subscriptionPurchaseId: purchase.id,
                gateway: "AFRIMONEY",
                eventType: "FAILED",
                status: "FAILED",
                previousStatus: purchase.status,
                source: "AfriMoney Webhook",
                channel: "CALLBACK",
                amount: amount ?? purchase.paidPrice ?? purchase.price,
                payerPhone: payerMsisdn || purchase.afriMsisdn,
                gatewayTxnId: transactionId || purchase.afriTxnId,
                gatewayFtxnId: ftxnId || purchase.afriFtxnId,
                gatewayStatusCode: rawStatus || null,
                errorReason: `AfriMoney callback reported subscription payment failure (${rawStatus || "FAILED"})`,
                responsePayload: body,
                request,
              })
            }
          }
        }

        // 4B/4C/4D. Legacy Seller Subscriptions (Subscription / HotelSubscription / RestaurantSubscription fallbacks)
        for (const legacyType of [PlanType.PRODUCT_SERVICE, PlanType.HOTEL, PlanType.RESTAURANT]) {
          if (matchedCategory) break
          matchedCategory = await handleLegacySubscriptionFallback({
            sellerType: legacyType,
            cleanId,
            ftxnId,
            transactionId,
            payerMsisdn,
            amount,
            isSuccess,
            isFailed,
            rawStatus,
            body,
            request,
          })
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
          await logPaymentEvent({
            paymentSection: "ORDER",
            entityId: order.id,
            entityRef: order.orderNumber,
            orderId: order.id,
            userId: order.customerId,
            gateway: "AFRIMONEY",
            eventType: "CALLBACK_RECEIVED",
            status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
            previousStatus: order.paymentStatus,
            source: "AfriMoney Callback",
            channel: "CALLBACK",
            amount: amount ?? order.totalAmount,
            payerPhone: payerMsisdn || order.afriMsisdn,
            gatewayTxnId: transactionId || order.afriTxnId,
            gatewayFtxnId: ftxnId || order.afriFtxnId,
            gatewayStatusCode: rawStatus || null,
            message: `AfriMoney callback received for Order ${order.orderNumber} (${rawStatus || "unknown"})`,
            responsePayload: body,
            request,
          })
          if (isSuccess || isFailed) {
            await reconcileOrderPayment(order.id, {
              outcome: isSuccess ? "COMPLETED" : "FAILED",
              method: "AFRIMONEY",
              txnId: transactionId || null,
              ftxnId: ftxnId || null,
              payerMsisdn: payerMsisdn || null,
              amount,
              sourceLabel: "AfriMoney Webhook",
              channel: "CALLBACK",
              gatewayStatusCode: rawStatus || null,
              rawMetadata: body,
            })
          }
        }
      }

      if (!matchedCategory) {
        await logPaymentEvent({
          paymentSection:
            targetCategory === "FOOD"
              ? "FOOD_ORDER"
              : targetCategory === "HOTEL"
              ? "HOTEL_BOOKING"
              : targetCategory === "AD"
              ? "SELLER_AD"
              : targetCategory === "SUBSCRIPTION"
              ? "SUBSCRIPTION"
              : "ORDER",
          correlationKey: `UNMATCHED:AFRIMONEY:${ftxnId || transactionId || Date.now()}`,
          entityRef: ftxnId || transactionId || null,
          gateway: "AFRIMONEY",
          eventType: "UNMATCHED_CALLBACK",
          status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "UNMATCHED",
          source: "AfriMoney Callback",
          channel: "CALLBACK",
          amount,
          payerPhone: payerMsisdn || null,
          gatewayTxnId: transactionId || null,
          gatewayFtxnId: ftxnId || null,
          gatewayStatusCode: rawStatus || null,
          message: `Unmatched AfriMoney callback for category ${targetCategory} (ftxnId=${ftxnId || "none"}, txnId=${transactionId || "none"})`,
          responsePayload: body,
          request,
        })
      }
    } else {
      console.warn("[AfriMoney Callback] Payload did not contain ftxn_id or transaction_id")
      await logPaymentEvent({
        paymentSection: "ORDER",
        correlationKey: `UNMATCHED:AFRIMONEY:NO_REF:${Date.now()}`,
        gateway: "AFRIMONEY",
        eventType: "UNMATCHED_CALLBACK",
        status: rawStatus || "UNMATCHED",
        source: "AfriMoney Callback",
        channel: "CALLBACK",
        payerPhone: payerMsisdn || null,
        gatewayStatusCode: rawStatus || null,
        errorReason: "Callback payload missing ftxn_id and transaction_id",
        responsePayload: body,
        request,
      })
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
