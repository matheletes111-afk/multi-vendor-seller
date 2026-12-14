import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { verifyFlotWebhookBasicAuth } from "@/lib/flot"
import { activateOrQueuePurchase } from "@/lib/subscriptions"
import {
  reconcileFoodOrderPayment,
  reconcileHotelBookingPayment,
  reconcileOrderPayment,
} from "@/lib/afrimoney-reconcile"
import { PlanType, PlatformAccountBucket } from "@prisma/client"
import {
  notifyPaymentFailed,
  notifySellerAdEvent,
  notifySubscriptionPaymentFailed,
} from "@/lib/notifications"
import { logPaymentEvent } from "@/lib/payment-logger"
import { recordSellerAdSplitTx } from "@/lib/platform-split-ledger"

export const dynamic = "force-dynamic"

/**
 * Flot Payment Gateway Universal Webhook Handler
 * Authenticated via HTTP Basic Authentication.
 * Processes notifications idempotently for Ads, Subscriptions, Product/Service Orders,
 * Food Orders, and Hotel Bookings.
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization")

  if (!verifyFlotWebhookBasicAuth(authHeader)) {
    console.warn("[Flot Webhook] Unauthorized webhook attempt")
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: "UNMATCHED:FLOAT:UNAUTHORIZED",
      gateway: "FLOAT",
      eventType: "WEBHOOK_RECEIVED",
      status: "FAILED",
      source: "Flot Webhook Auth",
      channel: "WEBHOOK",
      httpStatus: 401,
      errorReason: "Invalid HTTP Basic Auth on Flot webhook",
      request,
    })
    return new NextResponse("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Flot Webhook"' },
    })
  }

  let body: any
  try {
    body = await request.json()
  } catch (err) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const orderId = (body?.orderId || body?.order_id || body?.externalOrderId || "") as string
  const flotRequestId = (body?.flotRequestId || body?.flot_request_id || body?.requestId || body?.request_id || null) as string | null
  const rawStatus = String(body?.status || body?.paymentStatus || body?.state || "").toLowerCase()
  const status = rawStatus === "completed" || rawStatus === "success" || rawStatus === "successful" ? "completed" : rawStatus

  if (!orderId || !status) {
    return NextResponse.json(
      { error: "orderId and status are required" },
      { status: 400 }
    )
  }

  console.log(`[Flot Webhook] Received notification for orderId=${orderId}, status=${status}, flotRequestId=${flotRequestId}`)

  try {
    // 1. Check SellerAd
    const ad = await prisma.sellerAd.findFirst({
      where: {
        OR: [
          { flotOrderId: orderId },
          { flotInternalOrderId: orderId },
          ...(flotRequestId ? [{ flotRequestId }] : []),
          ...(orderId.startsWith("AD_") ? [{ id: orderId.replace(/^AD_([a-zA-Z0-9]+_)?/, "") }] : []),
          { id: orderId },
        ],
      },
    })

    if (ad) {
      const adAmount = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : status.toUpperCase(),
        previousStatus: ad.paymentStatus,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: adAmount,
        flotOrderId: orderId || ad.flotOrderId,
        flotInternalOrderId: ad.flotInternalOrderId,
        flotRequestId: flotRequestId || ad.flotRequestId,
        gatewayStatusCode: rawStatus || null,
        message: `Flot webhook received for SellerAd ${ad.id} (${status})`,
        responsePayload: body,
        request,
      })
      if (status === "completed") {
        const transitioned = await prisma.sellerAd.updateMany({
          where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
          data: {
            paymentStatus: "COMPLETED",
            paymentMethod: "FLOAT",
            flotRequestId: flotRequestId || ad.flotRequestId,
            paidAt: ad.paidAt || new Date(),
          },
        })
        if (transitioned.count > 0) {
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
          await recordSellerAdSplitTx(prisma, {
            sellerAdId: ad.id,
            title: ad.title,
            paymentMethod: "FLOAT",
            payableAmount: adAmount,
            sellerId: ad.sellerId,
            hotelSellerId: ad.hotelSellerId,
            restaurantSellerId: ad.restaurantSellerId,
          }).catch((splitErr) => console.warn("[Flot Webhook Ad Split] Error:", splitErr))
          await logPaymentEvent({
            paymentSection: "SELLER_AD",
            entityId: ad.id,
            entityRef: ad.title || ad.id,
            sellerAdId: ad.id,
            userId: ad.customerUserId || null,
            gateway: "FLOAT",
            accountBucket: PlatformAccountBucket.GENERAL,
            eventType: "COMPLETED",
            status: "COMPLETED",
            previousStatus: ad.paymentStatus,
            source: "Flot Webhook",
            channel: "WEBHOOK",
            amount: adAmount,
            flotOrderId: orderId || ad.flotOrderId,
            flotInternalOrderId: ad.flotInternalOrderId,
            flotRequestId: flotRequestId || ad.flotRequestId,
            gatewayStatusCode: rawStatus || null,
            message: `SellerAd ${ad.id} marked COMPLETED via Float webhook`,
            responsePayload: body,
            request,
          })
        }
        console.log(`[Flot Webhook] SellerAd ${ad.id} marked COMPLETED`)
      } else if (status === "failed") {
        if (ad.paymentStatus !== "COMPLETED") {
          const transitionedFail = await prisma.sellerAd.updateMany({
            where: { id: ad.id, paymentStatus: "PENDING" },
            data: {
              paymentStatus: "FAILED",
              flotRequestId: flotRequestId || ad.flotRequestId,
            },
          })
          if (transitionedFail.count > 0) {
            await prisma.couponUsage.deleteMany({ where: { sellerAdId: ad.id } }).catch(() => null)
            await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
            await logPaymentEvent({
              paymentSection: "SELLER_AD",
              entityId: ad.id,
              entityRef: ad.title || ad.id,
              sellerAdId: ad.id,
              userId: ad.customerUserId || null,
              gateway: "FLOAT",
              accountBucket: PlatformAccountBucket.GENERAL,
              eventType: "FAILED",
              status: "FAILED",
              previousStatus: ad.paymentStatus,
              source: "Flot Webhook",
              channel: "WEBHOOK",
              amount: adAmount,
              flotOrderId: orderId || ad.flotOrderId,
              flotInternalOrderId: ad.flotInternalOrderId,
              flotRequestId: flotRequestId || ad.flotRequestId,
              gatewayStatusCode: rawStatus || null,
              errorReason: `Float webhook reported failure (${rawStatus || "failed"})`,
              responsePayload: body,
              request,
            })
          }
          console.log(`[Flot Webhook] SellerAd ${ad.id} marked FAILED`)
        }
      }
      return NextResponse.json({ success: true, type: "ad" })
    }

    // 2. Check universal SubscriptionPurchase ledger
    const purchase = await prisma.subscriptionPurchase.findFirst({
      where: {
        OR: [
          { flotOrderId: orderId },
          { flotInternalOrderId: orderId },
          ...(flotRequestId ? [{ flotRequestId }] : []),
          ...(orderId.startsWith("SUB_") ? [{ id: orderId.replace(/^SUB_([a-zA-Z0-9]+_)?/, "") }] : []),
          { id: orderId },
        ],
      },
      include: { plan: true },
    })

    if (purchase) {
      await logPaymentEvent({
        paymentSection: "SUBSCRIPTION",
        entityId: purchase.id,
        entityRef: purchase.plan?.name || purchase.id,
        subscriptionPurchaseId: purchase.id,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : status.toUpperCase(),
        previousStatus: purchase.status,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: purchase.paidPrice ?? purchase.price,
        flotOrderId: orderId || purchase.flotOrderId,
        flotInternalOrderId: purchase.flotInternalOrderId,
        flotRequestId: flotRequestId || purchase.flotRequestId,
        gatewayStatusCode: rawStatus || null,
        message: `Flot webhook received for SubscriptionPurchase ${purchase.id} (${status})`,
        responsePayload: body,
        request,
      })
      if (status === "completed") {
        await activateOrQueuePurchase({
          purchaseId: purchase.id,
          sellerType: purchase.sellerType,
          sellerId: purchase.sellerId,
          hotelSellerId: purchase.hotelSellerId,
          restaurantSellerId: purchase.restaurantSellerId,
          planId: purchase.planId,
          price: purchase.price,
          paidPrice: purchase.paidPrice,
          discountAmount: purchase.discountAmount,
          couponCode: purchase.couponCode,
          durationDays: purchase.durationDays,
          paymentMethod: "FLOAT",
          flotOrderId: orderId,
          paidAt: new Date(),
        })
        console.log(`[Flot Webhook] SubscriptionPurchase ${purchase.id} activated/queued via Float`)
      } else if (status === "failed") {
        const transitionedFail = await prisma.subscriptionPurchase.updateMany({
          where: { id: purchase.id, status: "PENDING_PAYMENT" },
          data: { status: "FAILED" },
        })
        if (transitionedFail.count > 0) {
          await notifySubscriptionPaymentFailed(purchase.id)
          await logPaymentEvent({
            paymentSection: "SUBSCRIPTION",
            entityId: purchase.id,
            entityRef: purchase.plan?.name || purchase.id,
            subscriptionPurchaseId: purchase.id,
            gateway: "FLOAT",
            eventType: "FAILED",
            status: "FAILED",
            previousStatus: purchase.status,
            source: "Flot Webhook",
            channel: "WEBHOOK",
            amount: purchase.paidPrice ?? purchase.price,
            flotOrderId: orderId || purchase.flotOrderId,
            flotRequestId: flotRequestId || purchase.flotRequestId,
            gatewayStatusCode: rawStatus || null,
            errorReason: `Float webhook reported subscription failure (${rawStatus || "failed"})`,
            responsePayload: body,
            request,
          })
        }
        console.log(`[Flot Webhook] SubscriptionPurchase ${purchase.id} marked FAILED (active subscription untouched)`)
      }
      return NextResponse.json({ success: true, type: "subscription_purchase" })
    }

    // 3. Fallback check legacy subscription cache tables
    const [sub, hotelSub, restSub] = await Promise.all([
      prisma.subscription.findFirst({ where: { flotOrderId: orderId }, include: { plan: true } }),
      prisma.hotelSubscription.findFirst({ where: { flotOrderId: orderId }, include: { plan: true } }),
      prisma.restaurantSubscription.findFirst({ where: { flotOrderId: orderId }, include: { plan: true } }),
    ])

    const legacyMatches = [
      sub && {
        sellerType: PlanType.PRODUCT_SERVICE,
        responseType: "subscription",
        ownerKey: "sellerId" as const,
        ownerId: sub.sellerId,
        logLabel: `Subscription ${sub.id}`,
        record: sub,
      },
      hotelSub && {
        sellerType: PlanType.HOTEL,
        responseType: "hotel_subscription",
        ownerKey: "hotelSellerId" as const,
        ownerId: hotelSub.hotelSellerId,
        logLabel: `HotelSubscription ${hotelSub.id}`,
        record: hotelSub,
      },
      restSub && {
        sellerType: PlanType.RESTAURANT,
        responseType: "restaurant_subscription",
        ownerKey: "restaurantSellerId" as const,
        ownerId: restSub.restaurantSellerId,
        logLabel: `RestaurantSubscription ${restSub.id}`,
        record: restSub,
      },
    ].filter(Boolean) as Array<{
      sellerType: PlanType
      responseType: string
      ownerKey: "sellerId" | "hotelSellerId" | "restaurantSellerId"
      ownerId: string
      logLabel: string
      record: NonNullable<typeof sub> | NonNullable<typeof hotelSub> | NonNullable<typeof restSub>
    }>

    if (legacyMatches.length > 0) {
      const legacy = legacyMatches[0]
      const { record, sellerType, ownerKey, ownerId, responseType, logLabel } = legacy
      const legacyMeta = {
        legacySubscriptionTable: sellerType,
        sellerOwnerId: ownerId,
        planId: record.planId,
      }

      await logPaymentEvent({
        paymentSection: "SUBSCRIPTION",
        entityId: record.id,
        entityRef: record.plan.name || record.id,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: rawStatus || status || "PENDING",
        previousStatus: record.status,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: record.plan.price,
        flotOrderId: orderId || record.flotOrderId,
        flotRequestId: flotRequestId || null,
        gatewayStatusCode: rawStatus || null,
        requestPayload: legacyMeta,
        responsePayload: body,
        request,
      })

      if (status === "completed") {
        await activateOrQueuePurchase({
          sellerType,
          [ownerKey]: ownerId,
          planId: record.planId,
          price: record.plan.price,
          paidPrice: record.plan.price,
          durationDays: record.plan.duration || 30,
          paymentMethod: "FLOAT",
          flotOrderId: orderId,
          paidAt: new Date(),
        })
        await logPaymentEvent({
          paymentSection: "SUBSCRIPTION",
          entityId: record.id,
          entityRef: record.plan.name || record.id,
          gateway: "FLOAT",
          eventType: "COMPLETED",
          status: "COMPLETED",
          previousStatus: record.status,
          source: "Flot Webhook",
          channel: "WEBHOOK",
          amount: record.plan.price,
          flotOrderId: orderId || record.flotOrderId,
          flotRequestId: flotRequestId || null,
          gatewayStatusCode: rawStatus || null,
          message: `Legacy ${logLabel} activated/queued via Float`,
          requestPayload: legacyMeta,
          responsePayload: body,
          request,
        })
        console.log(`[Flot Webhook] ${logLabel} activated/queued via Float`)
      } else if (status === "failed") {
        await logPaymentEvent({
          paymentSection: "SUBSCRIPTION",
          entityId: record.id,
          entityRef: record.plan.name || record.id,
          gateway: "FLOAT",
          eventType: "FAILED",
          status: "FAILED",
          previousStatus: record.status,
          source: "Flot Webhook",
          channel: "WEBHOOK",
          amount: record.plan.price,
          flotOrderId: orderId || record.flotOrderId,
          flotRequestId: flotRequestId || null,
          gatewayStatusCode: rawStatus || null,
          errorReason: `Float webhook reported legacy subscription failure (${rawStatus || "failed"})`,
          requestPayload: legacyMeta,
          responsePayload: body,
          request,
        })
      }
      return NextResponse.json({ success: true, type: responseType })
    }

    // 4. Check Product / Service Order (`ORD_` or flotOrderId or id)
    const productOrder = await prisma.order.findFirst({
      where: {
        OR: [
          { flotOrderId: orderId },
          { flotInternalOrderId: orderId },
          ...(flotRequestId ? [{ flotRequestId }] : []),
          ...(orderId.startsWith("ORD_") ? [{ id: orderId.replace(/^ORD_/, "") }] : []),
          { orderNumber: orderId },
          { id: orderId },
        ],
      },
    })

    if (productOrder) {
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: productOrder.id,
        entityRef: productOrder.orderNumber,
        orderId: productOrder.id,
        userId: productOrder.customerId,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : status.toUpperCase(),
        previousStatus: productOrder.paymentStatus,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: productOrder.totalAmount,
        flotOrderId: orderId || productOrder.flotOrderId,
        flotInternalOrderId: productOrder.flotInternalOrderId,
        flotRequestId: flotRequestId || productOrder.flotRequestId,
        gatewayStatusCode: rawStatus || null,
        message: `Flot webhook received for Order ${productOrder.orderNumber} (${status})`,
        responsePayload: body,
        request,
      })
      if (status === "completed") {
        await reconcileOrderPayment(productOrder.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          flotOrderId: orderId,
          flotRequestId:
            flotRequestId ||
            (productOrder.flotRequestId?.startsWith("FAIL:") ? null : productOrder.flotRequestId),
          sourceLabel: "Flot Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus || null,
          rawMetadata: body,
        })

        console.log(`[Flot Webhook] Product/Service Order ${productOrder.id} marked COMPLETED`)
      } else if (status === "failed") {
        if (productOrder.paymentStatus !== "COMPLETED") {
          const failMarker = flotRequestId ? `FAIL:${flotRequestId}` : `FAIL:${orderId}`
          const transitionedFail = await prisma.order.updateMany({
            where: {
              id: productOrder.id,
              paymentStatus: { not: "COMPLETED" },
              OR: [{ flotRequestId: null }, { flotRequestId: { not: failMarker } }],
            },
            data: { flotRequestId: failMarker },
          })
          console.log(`[Flot Webhook] Product/Service Order ${productOrder.id} payment attempt failed; left in pending state for customer retry`)
          if (transitionedFail.count > 0) {
            await notifyPaymentFailed({
              userId: productOrder.customerId,
              entityType: "ORDER",
              reference: productOrder.orderNumber,
              entityId: productOrder.id,
              amount: productOrder.totalAmount,
            })
            await logPaymentEvent({
              paymentSection: "ORDER",
              entityId: productOrder.id,
              entityRef: productOrder.orderNumber,
              orderId: productOrder.id,
              userId: productOrder.customerId,
              gateway: "FLOAT",
              eventType: "GATEWAY_REJECTED",
              status: "FAILED",
              previousStatus: productOrder.paymentStatus,
              source: "Flot Webhook",
              channel: "WEBHOOK",
              amount: productOrder.totalAmount,
              flotOrderId: orderId || productOrder.flotOrderId,
              flotRequestId: failMarker,
              gatewayStatusCode: rawStatus || null,
              errorReason: "Float payment attempt failed; order left pending for customer retry",
              responsePayload: body,
              request,
            })
          }
        }
      }
      return NextResponse.json({ success: true, type: "order" })
    }

    // 5. Check Restaurant FoodOrder (`FOOD_` or flotOrderId or id)
    const foodOrder = await prisma.foodOrder.findFirst({
      where: {
        OR: [
          { flotOrderId: orderId },
          { flotInternalOrderId: orderId },
          ...(flotRequestId ? [{ flotRequestId }] : []),
          ...(orderId.startsWith("FOOD_") ? [{ id: orderId.replace(/^FOOD_/, "") }] : []),
          { orderNumber: orderId },
          { id: orderId },
        ],
      },
    })

    if (foodOrder) {
      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: foodOrder.id,
        entityRef: foodOrder.orderNumber,
        foodOrderId: foodOrder.id,
        userId: foodOrder.customerId,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : status.toUpperCase(),
        previousStatus: foodOrder.paymentStatus,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: foodOrder.totalAmount,
        flotOrderId: orderId || foodOrder.flotOrderId,
        flotInternalOrderId: foodOrder.flotInternalOrderId,
        flotRequestId: flotRequestId || foodOrder.flotRequestId,
        gatewayStatusCode: rawStatus || null,
        message: `Flot webhook received for FoodOrder ${foodOrder.orderNumber} (${status})`,
        responsePayload: body,
        request,
      })
      if (status === "completed") {
        await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          flotOrderId: orderId,
          flotRequestId:
            flotRequestId ||
            (foodOrder.flotRequestId?.startsWith("FAIL:") ? null : foodOrder.flotRequestId),
          sourceLabel: "Flot Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus || null,
          rawMetadata: body,
        })
        console.log(`[Flot Webhook] FoodOrder ${foodOrder.id} marked COMPLETED`)
      } else if (status === "failed") {
        if (foodOrder.paymentStatus !== "COMPLETED") {
          const failMarker = flotRequestId ? `FAIL:${flotRequestId}` : `FAIL:${orderId}`
          const transitionedFail = await prisma.foodOrder.updateMany({
            where: {
              id: foodOrder.id,
              paymentStatus: { not: "COMPLETED" },
              OR: [{ flotRequestId: null }, { flotRequestId: { not: failMarker } }],
            },
            data: { flotRequestId: failMarker },
          })
          console.log(`[Flot Webhook] FoodOrder ${foodOrder.id} payment attempt failed; left in pending state for customer retry`)
          if (transitionedFail.count > 0) {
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
              gateway: "FLOAT",
              eventType: "GATEWAY_REJECTED",
              status: "FAILED",
              previousStatus: foodOrder.paymentStatus,
              source: "Flot Webhook",
              channel: "WEBHOOK",
              amount: foodOrder.totalAmount,
              flotOrderId: orderId || foodOrder.flotOrderId,
              flotRequestId: failMarker,
              gatewayStatusCode: rawStatus || null,
              errorReason: "Float payment attempt failed; food order left pending for customer retry",
              responsePayload: body,
              request,
            })
          }
        }
      }
      return NextResponse.json({ success: true, type: "food_order" })
    }

    // 6. Check HotelBooking (`HOTEL_` or flotOrderId or id)
    const hotelBooking = await prisma.hotelBooking.findFirst({
      where: {
        OR: [
          { flotOrderId: orderId },
          { flotInternalOrderId: orderId },
          ...(flotRequestId ? [{ flotRequestId }] : []),
          ...(orderId.startsWith("HOTEL_") ? [{ id: orderId.replace(/^HOTEL_/, "") }] : []),
          { id: orderId },
        ],
      },
    })

    if (hotelBooking) {
      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: hotelBooking.id,
        entityRef: hotelBooking.id,
        hotelBookingId: hotelBooking.id,
        userId: hotelBooking.userId,
        gateway: "FLOAT",
        eventType: "WEBHOOK_RECEIVED",
        status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : status.toUpperCase(),
        previousStatus: hotelBooking.paymentStatus,
        source: "Flot Webhook",
        channel: "WEBHOOK",
        amount: hotelBooking.totalPrice,
        flotOrderId: orderId || hotelBooking.flotOrderId,
        flotInternalOrderId: hotelBooking.flotInternalOrderId,
        flotRequestId: flotRequestId || hotelBooking.flotRequestId,
        gatewayStatusCode: rawStatus || null,
        message: `Flot webhook received for HotelBooking ${hotelBooking.id} (${status})`,
        responsePayload: body,
        request,
      })
      if (status === "completed") {
        await reconcileHotelBookingPayment(hotelBooking.id, {
          outcome: "COMPLETED",
          method: "FLOAT",
          flotOrderId: orderId,
          flotRequestId:
            flotRequestId ||
            (hotelBooking.flotRequestId?.startsWith("FAIL:") ? null : hotelBooking.flotRequestId),
          sourceLabel: "Flot Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus || null,
          rawMetadata: body,
        })
        console.log(`[Flot Webhook] HotelBooking ${hotelBooking.id} marked COMPLETED`)
      } else if (status === "failed") {
        if (hotelBooking.paymentStatus !== "COMPLETED") {
          const failMarker = flotRequestId ? `FAIL:${flotRequestId}` : `FAIL:${orderId}`
          const transitionedFail = await prisma.hotelBooking.updateMany({
            where: {
              id: hotelBooking.id,
              paymentStatus: { not: "COMPLETED" },
              OR: [{ flotRequestId: null }, { flotRequestId: { not: failMarker } }],
            },
            data: { flotRequestId: failMarker },
          })
          console.log(`[Flot Webhook] HotelBooking ${hotelBooking.id} payment attempt failed; left in pending state for customer retry`)
          if (transitionedFail.count > 0) {
            await notifyPaymentFailed({
              userId: hotelBooking.userId,
              entityType: "HOTEL_BOOKING",
              reference: hotelBooking.id,
              entityId: hotelBooking.id,
              amount: hotelBooking.totalPrice,
            })
            await logPaymentEvent({
              paymentSection: "HOTEL_BOOKING",
              entityId: hotelBooking.id,
              entityRef: hotelBooking.id,
              hotelBookingId: hotelBooking.id,
              userId: hotelBooking.userId,
              gateway: "FLOAT",
              eventType: "GATEWAY_REJECTED",
              status: "FAILED",
              previousStatus: hotelBooking.paymentStatus,
              source: "Flot Webhook",
              channel: "WEBHOOK",
              amount: hotelBooking.totalPrice,
              flotOrderId: orderId || hotelBooking.flotOrderId,
              flotRequestId: failMarker,
              gatewayStatusCode: rawStatus || null,
              errorReason: "Float payment attempt failed; hotel booking left pending for customer retry",
              responsePayload: body,
              request,
            })
          }
        }
      }
      return NextResponse.json({ success: true, type: "hotel_booking" })
    }

    console.warn(`[Flot Webhook] No matching entity found with flotOrderId / prefix: ${orderId}`)
    await logPaymentEvent({
      paymentSection: orderId.startsWith("FOOD_")
        ? "FOOD_ORDER"
        : orderId.startsWith("HOTEL_")
        ? "HOTEL_BOOKING"
        : orderId.startsWith("AD_")
        ? "SELLER_AD"
        : orderId.startsWith("SUB_")
        ? "SUBSCRIPTION"
        : "ORDER",
      correlationKey: `UNMATCHED:FLOAT:${orderId}`,
      entityRef: orderId,
      gateway: "FLOAT",
      eventType: "UNMATCHED_CALLBACK",
      status: status === "completed" ? "COMPLETED" : status === "failed" ? "FAILED" : "UNMATCHED",
      source: "Flot Webhook",
      channel: "WEBHOOK",
      flotOrderId: orderId,
      flotRequestId,
      gatewayStatusCode: rawStatus || null,
      message: `No matching payment entity found for Float orderId=${orderId}`,
      responsePayload: body,
      request,
    })
    return NextResponse.json({ success: true, note: "Order not found" })
  } catch (error: any) {
    console.error("[Flot Webhook] Error processing webhook:", error)
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 })
  }
}
