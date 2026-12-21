import crypto from "crypto"
import { NextRequest, NextResponse } from "next/server"
import { PlatformAccountBucket } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import {
  getOrangeMoneyBucketMsisdn,
  getOrangeMoneyConfig,
  mapOrangeWebPayStatusToOutcome,
  queryOrangeMoneyTransactionStatus,
} from "@/lib/orangemoney"
import {
  reconcileFoodOrderPayment,
  reconcileHotelBookingPayment,
  reconcileOrderPayment,
} from "@/lib/afrimoney-reconcile"
import {
  reconcileOrangeMoneyAdPayment,
  reconcileOrangeMoneySubscriptionPurchase,
} from "@/lib/orangemoney-reconcile"
import { logPaymentEvent } from "@/lib/payment-logger"

export const dynamic = "force-dynamic"

function timingSafeMatch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Orange Money WebPay Notification Webhook (`notif_url`).
 * Gap G15: Orange sends `{ status, notif_token, txnid }` (NO `order_id` in body),
 * so we match strictly by `omNotifToken` (indexed) with optional `?t=&id=` hint,
 * validate `notif_token` timing-safely, and double-verify via `POST /transactionstatus`.
 */
export async function POST(request: NextRequest) {
  let body: any
  try {
    body = await request.json()
  } catch {
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: `UNMATCHED:OM:BAD_JSON:${Date.now()}`,
      gateway: "ORANGE_MONEY",
      eventType: "UNMATCHED_CALLBACK",
      status: "ERROR",
      source: "Orange Money Webhook",
      channel: "WEBHOOK",
      httpStatus: 400,
      errorReason: "Invalid JSON body received on Orange Money webhook",
      request,
    })
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const notifToken = typeof body?.notif_token === "string" ? body.notif_token.trim() : ""
  const rawStatus = typeof body?.status === "string" ? body.status.trim().toUpperCase() : ""
  const txnId = typeof body?.txnid === "string" ? body.txnid.trim() : null

  if (!notifToken || !rawStatus) {
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: `UNMATCHED:OM:MISSING_FIELDS:${Date.now()}`,
      gateway: "ORANGE_MONEY",
      eventType: "UNMATCHED_CALLBACK",
      status: "ERROR",
      source: "Orange Money Webhook",
      channel: "WEBHOOK",
      httpStatus: 400,
      errorReason: "notif_token and status are required",
      responsePayload: body,
      request,
    })
    return NextResponse.json({ error: "notif_token and status are required" }, { status: 400 })
  }

  const { searchParams } = new URL(request.url)
  const hintType = (searchParams.get("t") || "").toLowerCase()
  const hintId = (searchParams.get("id") || "").trim()

  try {
    // Match across all 5 transactional entities via indexed `omNotifToken` (never exposed to client)
    const [orderMatch, foodMatch, hotelMatch, adMatch, subMatch] = await Promise.all([
      prisma.order.findFirst({
        where: {
          omNotifToken: notifToken,
          ...(hintType === "ord" && hintId ? { id: hintId } : {}),
        },
        select: {
          id: true,
          orderNumber: true,
          customerId: true,
          totalAmount: true,
          paymentStatus: true,
          omOrderId: true,
          omPayToken: true,
          omNotifToken: true,
          omMerchantWallet: true,
          omAmountSent: true,
          accountBucket: true,
        },
      }),
      prisma.foodOrder.findFirst({
        where: {
          omNotifToken: notifToken,
          ...(hintType === "food" && hintId ? { id: hintId } : {}),
        },
        select: {
          id: true,
          orderNumber: true,
          customerId: true,
          totalAmount: true,
          paymentStatus: true,
          omOrderId: true,
          omPayToken: true,
          omNotifToken: true,
          omMerchantWallet: true,
          omAmountSent: true,
          accountBucket: true,
        },
      }),
      prisma.hotelBooking.findFirst({
        where: {
          omNotifToken: notifToken,
          ...(hintType === "htl" && hintId ? { id: hintId } : {}),
        },
        select: {
          id: true,
          userId: true,
          totalPrice: true,
          paymentStatus: true,
          omOrderId: true,
          omPayToken: true,
          omNotifToken: true,
          omMerchantWallet: true,
          omAmountSent: true,
          accountBucket: true,
        },
      }),
      prisma.sellerAd.findFirst({
        where: {
          omNotifToken: notifToken,
          ...(hintType === "ad" && hintId ? { id: hintId } : {}),
        },
        select: {
          id: true,
          title: true,
          customerUserId: true,
          payableAmount: true,
          totalBudget: true,
          paymentStatus: true,
          omOrderId: true,
          omPayToken: true,
          omNotifToken: true,
          omMerchantWallet: true,
          omAmountSent: true,
          accountBucket: true,
        },
      }),
      prisma.subscriptionPurchase.findFirst({
        where: {
          omNotifToken: notifToken,
          ...(hintType === "sub" && hintId ? { id: hintId } : {}),
        },
        select: {
          id: true,
          status: true,
          paidPrice: true,
          price: true,
          omOrderId: true,
          omPayToken: true,
          omNotifToken: true,
          omMerchantWallet: true,
          omAmountSent: true,
          accountBucket: true,
          plan: { select: { name: true, displayName: true } },
        },
      }),
    ])

    const notifOutcome = mapOrangeWebPayStatusToOutcome(rawStatus)

    if (orderMatch && timingSafeMatch(orderMatch.omNotifToken, notifToken)) {
      const omConfig = getOrangeMoneyConfig(orderMatch.accountBucket || orderMatch.omMerchantWallet || "MAIN")
      const amountSent = orderMatch.omAmountSent ?? orderMatch.totalAmount

      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: orderMatch.id,
        entityRef: orderMatch.orderNumber,
        orderId: orderMatch.id,
        userId: orderMatch.customerId,
        gateway: "ORANGE_MONEY",
        merchantWallet: orderMatch.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
        accountBucket: orderMatch.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "WEBHOOK_RECEIVED",
        status: notifOutcome,
        previousStatus: orderMatch.paymentStatus,
        source: "Orange Money Webhook",
        channel: "WEBHOOK",
        amount: amountSent,
        currency: omConfig.currency,
        omOrderId: orderMatch.omOrderId,
        omPayToken: orderMatch.omPayToken,
        omTxnId: txnId,
        gatewayStatusCode: rawStatus,
        message: `Orange Money webhook received for Order ${orderMatch.orderNumber} (${rawStatus})`,
        responsePayload: body,
        request,
      })

      let verifiedOutcome = notifOutcome
      let verifiedTxnId = txnId
      if (orderMatch.omOrderId && orderMatch.omPayToken) {
        const statusCheck = await queryOrangeMoneyTransactionStatus(
          { orderId: orderMatch.omOrderId, amount: amountSent, payToken: orderMatch.omPayToken },
          omConfig
        )
        if (statusCheck.ok && !statusCheck.isNotFound && statusCheck.outcome !== "PENDING") {
          verifiedOutcome = statusCheck.outcome
          verifiedTxnId = statusCheck.txnId || txnId
        }
      }

      if (verifiedOutcome === "COMPLETED" || verifiedOutcome === "FAILED") {
        await reconcileOrderPayment(orderMatch.id, {
          outcome: verifiedOutcome,
          method: "ORANGE_MONEY",
          omOrderId: orderMatch.omOrderId,
          omPayToken: orderMatch.omPayToken,
          omTxnId: verifiedTxnId,
          amount: amountSent,
          sourceLabel: "Orange Money Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus,
          rawMetadata: body,
        })
      }
      return NextResponse.json({ success: true, type: "order" })
    }

    if (foodMatch && timingSafeMatch(foodMatch.omNotifToken, notifToken)) {
      const omConfig = getOrangeMoneyConfig(foodMatch.accountBucket || foodMatch.omMerchantWallet || "MAIN")
      const amountSent = foodMatch.omAmountSent ?? foodMatch.totalAmount

      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: foodMatch.id,
        entityRef: foodMatch.orderNumber,
        foodOrderId: foodMatch.id,
        userId: foodMatch.customerId,
        gateway: "ORANGE_MONEY",
        merchantWallet: foodMatch.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
        accountBucket: foodMatch.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "WEBHOOK_RECEIVED",
        status: notifOutcome,
        previousStatus: foodMatch.paymentStatus,
        source: "Orange Money Webhook",
        channel: "WEBHOOK",
        amount: amountSent,
        currency: omConfig.currency,
        omOrderId: foodMatch.omOrderId,
        omPayToken: foodMatch.omPayToken,
        omTxnId: txnId,
        gatewayStatusCode: rawStatus,
        message: `Orange Money webhook received for FoodOrder ${foodMatch.orderNumber} (${rawStatus})`,
        responsePayload: body,
        request,
      })

      let verifiedOutcome = notifOutcome
      let verifiedTxnId = txnId
      if (foodMatch.omOrderId && foodMatch.omPayToken) {
        const statusCheck = await queryOrangeMoneyTransactionStatus(
          { orderId: foodMatch.omOrderId, amount: amountSent, payToken: foodMatch.omPayToken },
          omConfig
        )
        if (statusCheck.ok && !statusCheck.isNotFound && statusCheck.outcome !== "PENDING") {
          verifiedOutcome = statusCheck.outcome
          verifiedTxnId = statusCheck.txnId || txnId
        }
      }

      if (verifiedOutcome === "COMPLETED" || verifiedOutcome === "FAILED") {
        await reconcileFoodOrderPayment(foodMatch.id, {
          outcome: verifiedOutcome,
          method: "ORANGE_MONEY",
          omOrderId: foodMatch.omOrderId,
          omPayToken: foodMatch.omPayToken,
          omTxnId: verifiedTxnId,
          amount: amountSent,
          sourceLabel: "Orange Money Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus,
          rawMetadata: body,
        })
      }
      return NextResponse.json({ success: true, type: "food_order" })
    }

    if (hotelMatch && timingSafeMatch(hotelMatch.omNotifToken, notifToken)) {
      const omConfig = getOrangeMoneyConfig(hotelMatch.accountBucket || hotelMatch.omMerchantWallet || "MAIN")
      const amountSent = hotelMatch.omAmountSent ?? hotelMatch.totalPrice

      await logPaymentEvent({
        paymentSection: "HOTEL_BOOKING",
        entityId: hotelMatch.id,
        entityRef: hotelMatch.id,
        hotelBookingId: hotelMatch.id,
        userId: hotelMatch.userId,
        gateway: "ORANGE_MONEY",
        merchantWallet: hotelMatch.omMerchantWallet || getOrangeMoneyBucketMsisdn("MAIN"),
        accountBucket: hotelMatch.accountBucket || PlatformAccountBucket.MAIN,
        eventType: "WEBHOOK_RECEIVED",
        status: notifOutcome,
        previousStatus: hotelMatch.paymentStatus,
        source: "Orange Money Webhook",
        channel: "WEBHOOK",
        amount: amountSent,
        currency: omConfig.currency,
        omOrderId: hotelMatch.omOrderId,
        omPayToken: hotelMatch.omPayToken,
        omTxnId: txnId,
        gatewayStatusCode: rawStatus,
        message: `Orange Money webhook received for HotelBooking ${hotelMatch.id} (${rawStatus})`,
        responsePayload: body,
        request,
      })

      let verifiedOutcome = notifOutcome
      let verifiedTxnId = txnId
      if (hotelMatch.omOrderId && hotelMatch.omPayToken) {
        const statusCheck = await queryOrangeMoneyTransactionStatus(
          { orderId: hotelMatch.omOrderId, amount: amountSent, payToken: hotelMatch.omPayToken },
          omConfig
        )
        if (statusCheck.ok && !statusCheck.isNotFound && statusCheck.outcome !== "PENDING") {
          verifiedOutcome = statusCheck.outcome
          verifiedTxnId = statusCheck.txnId || txnId
        }
      }

      if (verifiedOutcome === "COMPLETED" || verifiedOutcome === "FAILED") {
        await reconcileHotelBookingPayment(hotelMatch.id, {
          outcome: verifiedOutcome,
          method: "ORANGE_MONEY",
          omOrderId: hotelMatch.omOrderId,
          omPayToken: hotelMatch.omPayToken,
          omTxnId: verifiedTxnId,
          amount: amountSent,
          sourceLabel: "Orange Money Webhook",
          channel: "WEBHOOK",
          gatewayStatusCode: rawStatus,
          rawMetadata: body,
        })
      }
      return NextResponse.json({ success: true, type: "hotel_booking" })
    }

    if (adMatch && timingSafeMatch(adMatch.omNotifToken, notifToken)) {
      const omConfig = getOrangeMoneyConfig(adMatch.accountBucket || "GENERAL")
      const amountSent =
        adMatch.omAmountSent ??
        (adMatch.payableAmount != null ? Number(adMatch.payableAmount) : Number(adMatch.totalBudget))

      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: adMatch.id,
        entityRef: adMatch.title || adMatch.id,
        sellerAdId: adMatch.id,
        userId: adMatch.customerUserId || null,
        gateway: "ORANGE_MONEY",
        merchantWallet: adMatch.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
        accountBucket: PlatformAccountBucket.GENERAL,
        eventType: "WEBHOOK_RECEIVED",
        status: notifOutcome,
        previousStatus: adMatch.paymentStatus,
        source: "Orange Money Webhook",
        channel: "WEBHOOK",
        amount: amountSent,
        currency: omConfig.currency,
        omOrderId: adMatch.omOrderId,
        omPayToken: adMatch.omPayToken,
        omTxnId: txnId,
        gatewayStatusCode: rawStatus,
        message: `Orange Money webhook received for SellerAd ${adMatch.id} (${rawStatus})`,
        responsePayload: body,
        request,
      })

      let verifiedOutcome = notifOutcome
      let verifiedTxnId = txnId
      if (adMatch.omOrderId && adMatch.omPayToken) {
        const statusCheck = await queryOrangeMoneyTransactionStatus(
          { orderId: adMatch.omOrderId, amount: amountSent, payToken: adMatch.omPayToken },
          omConfig
        )
        if (statusCheck.ok && !statusCheck.isNotFound && statusCheck.outcome !== "PENDING") {
          verifiedOutcome = statusCheck.outcome
          verifiedTxnId = statusCheck.txnId || txnId
        }
      }

      if (verifiedOutcome === "COMPLETED" || verifiedOutcome === "FAILED") {
        await reconcileOrangeMoneyAdPayment(adMatch.id, {
          allowRecheckFailed: true,
          sourceLabel: "Orange Money Webhook",
          channel: "WEBHOOK",
          overrideOutcome: verifiedOutcome,
          overrideTxnId: verifiedTxnId,
          rawMetadata: body,
        })
      }
      return NextResponse.json({ success: true, type: "seller_ad" })
    }

    if (subMatch && timingSafeMatch(subMatch.omNotifToken, notifToken)) {
      const omConfig = getOrangeMoneyConfig(subMatch.accountBucket || "GENERAL")
      const amountSent = subMatch.omAmountSent ?? subMatch.paidPrice ?? subMatch.price

      await logPaymentEvent({
        paymentSection: "SUBSCRIPTION",
        entityId: subMatch.id,
        entityRef: subMatch.plan?.displayName || subMatch.plan?.name || subMatch.id,
        subscriptionPurchaseId: subMatch.id,
        gateway: "ORANGE_MONEY",
        merchantWallet: subMatch.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
        accountBucket: PlatformAccountBucket.GENERAL,
        eventType: "WEBHOOK_RECEIVED",
        status: notifOutcome,
        previousStatus: subMatch.status,
        source: "Orange Money Webhook",
        channel: "WEBHOOK",
        amount: amountSent,
        currency: omConfig.currency,
        omOrderId: subMatch.omOrderId,
        omPayToken: subMatch.omPayToken,
        omTxnId: txnId,
        gatewayStatusCode: rawStatus,
        message: `Orange Money webhook received for SubscriptionPurchase ${subMatch.id} (${rawStatus})`,
        responsePayload: body,
        request,
      })

      let verifiedOutcome = notifOutcome
      let verifiedTxnId = txnId
      if (subMatch.omOrderId && subMatch.omPayToken) {
        const statusCheck = await queryOrangeMoneyTransactionStatus(
          { orderId: subMatch.omOrderId, amount: amountSent, payToken: subMatch.omPayToken },
          omConfig
        )
        if (statusCheck.ok && !statusCheck.isNotFound && statusCheck.outcome !== "PENDING") {
          verifiedOutcome = statusCheck.outcome
          verifiedTxnId = statusCheck.txnId || txnId
        }
      }

      if (verifiedOutcome === "COMPLETED" || verifiedOutcome === "FAILED") {
        await reconcileOrangeMoneySubscriptionPurchase(subMatch.id, {
          allowRecheckFailed: true,
          sourceLabel: "Orange Money Webhook",
          channel: "WEBHOOK",
          overrideOutcome: verifiedOutcome,
          overrideTxnId: verifiedTxnId,
          rawMetadata: body,
        })
      }
      return NextResponse.json({ success: true, type: "subscription_purchase" })
    }

    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: `UNMATCHED:OM:${hintId || Date.now()}`,
      gateway: "ORANGE_MONEY",
      eventType: "UNMATCHED_CALLBACK",
      status: "UNMATCHED",
      source: "Orange Money Webhook",
      channel: "WEBHOOK",
      omTxnId: txnId,
      gatewayStatusCode: rawStatus,
      message: "No matching Orange Money record found for notif_token",
      responsePayload: body,
      request,
    })

    return NextResponse.json({ received: true, matched: false })
  } catch (err: any) {
    console.error("[OrangeMoney Webhook] Error:", err)
    return NextResponse.json(
      { error: err?.message || "Webhook processing failed" },
      { status: 500 }
    )
  }
}
