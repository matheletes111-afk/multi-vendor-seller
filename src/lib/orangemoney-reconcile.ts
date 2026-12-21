import { PlatformAccountBucket } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import {
  getOrangeMoneyBucketMsisdn,
  getOrangeMoneyConfig,
  queryOrangeMoneyTransactionStatus,
} from "@/lib/orangemoney"
import {
  notifySellerAdEvent,
  notifySubscriptionPaymentFailed,
} from "@/lib/notifications"
import { logPaymentEvent } from "@/lib/payment-logger"
import { recordSellerAdSplitTx } from "@/lib/platform-split-ledger"
import { activateOrQueuePurchase } from "@/lib/subscriptions"

export async function shouldRunOrangeMoneyPoll(params: {
  correlationKey: string
  forceRecheck?: boolean
  throttleMs?: number
}): Promise<boolean> {
  if (params.forceRecheck) return true
  const throttle = params.throttleMs ?? 8000
  const recent = await prisma.paymentLog.findFirst({
    where: {
      correlationKey: params.correlationKey,
      gateway: "ORANGE_MONEY",
      eventType: "POLL_CHECK",
      createdAt: { gte: new Date(Date.now() - throttle) },
    },
    select: { id: true },
  })
  return !recent
}

/**
 * Reconciles a SellerAd paid via Orange Money WebPay (GENERAL bucket).
 */
export async function reconcileOrangeMoneyAdPayment(
  adId: string,
  options: {
    allowRecheckFailed?: boolean
    sourceLabel?: string
    channel?: "WEB" | "MOBILE" | "WEBHOOK" | "SYSTEM"
    overrideOutcome?: "COMPLETED" | "FAILED"
    overrideTxnId?: string | null
    rawMetadata?: any
  } = {}
) {
  const ad = await prisma.sellerAd.findUnique({ where: { id: adId } })
  if (!ad) return { success: false, error: "Ad not found" }

  if (ad.paymentStatus === "COMPLETED") {
    return { success: true, status: "COMPLETED", paymentStatus: "COMPLETED", ad }
  }

  if (ad.paymentStatus === "FAILED" && !options.allowRecheckFailed && !options.overrideOutcome) {
    return { success: false, status: "FAILED", paymentStatus: "FAILED", ad }
  }

  if (!ad.omOrderId || !ad.omPayToken) {
    return { success: false, status: ad.paymentStatus, paymentStatus: ad.paymentStatus, ad }
  }

  const sourceLabel = options.sourceLabel || "Orange Money Ad Verify"
  const channel = options.channel || "WEB"
  const omConfig = getOrangeMoneyConfig(ad.accountBucket || "GENERAL")
  const adAmount =
    ad.omAmountSent ??
    (ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget))

  let outcome: "COMPLETED" | "PENDING" | "FAILED" = options.overrideOutcome || "PENDING"
  let txnId: string | null = options.overrideTxnId || null
  let rawStatus = outcome === "COMPLETED" ? "SUCCESS" : outcome === "FAILED" ? "FAILED" : "INITIATED"
  let httpStatus = 200
  let durationMs = 0
  let rawMeta: any = options.rawMetadata

  if (!options.overrideOutcome) {
    const canPoll = await shouldRunOrangeMoneyPoll({
      correlationKey: `SELLER_AD:${ad.id}`,
      forceRecheck: options.allowRecheckFailed,
    })
    if (!canPoll) {
      return { success: false, status: ad.paymentStatus, paymentStatus: ad.paymentStatus, ad }
    }
    const statusRes = await queryOrangeMoneyTransactionStatus(
      { orderId: ad.omOrderId, amount: adAmount, payToken: ad.omPayToken },
      omConfig
    )
    outcome = statusRes.outcome
    txnId = statusRes.txnId
    rawStatus = statusRes.rawStatus
    httpStatus = statusRes.httpStatus
    durationMs = statusRes.durationMs
    rawMeta = statusRes.raw
  }

  if (outcome === "COMPLETED") {
    const wasFailedOrCancelled = ad.paymentStatus !== "PENDING"
    const transitioned = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        paymentMethod: "ORANGE_MONEY",
        accountBucket: PlatformAccountBucket.GENERAL,
        omTxnId: txnId || ad.omTxnId,
        paidAt: ad.paidAt || new Date(),
      },
    })

    if (transitioned.count > 0) {
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
      await recordSellerAdSplitTx(prisma, {
        sellerAdId: ad.id,
        title: ad.title,
        paymentMethod: "ORANGE_MONEY",
        payableAmount: adAmount,
        sellerId: ad.sellerId,
        hotelSellerId: ad.hotelSellerId,
        restaurantSellerId: ad.restaurantSellerId,
      }).catch((e) => console.warn("[OrangeMoney Ad Split] Error:", e))

      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: ad.customerUserId || null,
        gateway: "ORANGE_MONEY",
        merchantWallet: ad.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
        accountBucket: PlatformAccountBucket.GENERAL,
        eventType: wasFailedOrCancelled ? "LATE_RECOVERY" : "COMPLETED",
        status: "COMPLETED",
        previousStatus: ad.paymentStatus,
        source: sourceLabel,
        channel,
        amount: adAmount,
        currency: omConfig.currency,
        gatewayTxnId: txnId || ad.omTxnId,
        omOrderId: ad.omOrderId,
        omPayToken: ad.omPayToken,
        omTxnId: txnId || ad.omTxnId,
        httpStatus,
        gatewayStatusCode: rawStatus,
        durationMs,
        message: `SellerAd ${ad.id} paid via Orange Money (${txnId || ad.omOrderId})`,
        responsePayload: rawMeta,
      })
    }

    const updatedAd = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
    return { success: true, status: "COMPLETED", paymentStatus: "COMPLETED", ad: updatedAd || ad }
  }

  if (outcome === "FAILED") {
    const transitionedFail = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: "PENDING" },
      data: {
        paymentStatus: "FAILED",
        omTxnId: txnId || ad.omTxnId,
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
        gateway: "ORANGE_MONEY",
        merchantWallet: ad.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
        accountBucket: PlatformAccountBucket.GENERAL,
        eventType: "FAILED",
        status: "FAILED",
        previousStatus: ad.paymentStatus,
        source: sourceLabel,
        channel,
        amount: adAmount,
        currency: omConfig.currency,
        omOrderId: ad.omOrderId,
        omPayToken: ad.omPayToken,
        omTxnId: txnId || ad.omTxnId,
        httpStatus,
        gatewayStatusCode: rawStatus,
        durationMs,
        errorReason: `Orange Money ad payment reported ${rawStatus}`,
        responsePayload: rawMeta,
      })
    }
    const updatedAd = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
    return { success: false, status: "FAILED", paymentStatus: "FAILED", ad: updatedAd || ad }
  }

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    userId: ad.customerUserId || null,
    gateway: "ORANGE_MONEY",
    merchantWallet: ad.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
    accountBucket: PlatformAccountBucket.GENERAL,
    eventType: "POLL_CHECK",
    status: "PENDING",
    previousStatus: ad.paymentStatus,
    source: sourceLabel,
    channel,
    amount: adAmount,
    currency: omConfig.currency,
    omOrderId: ad.omOrderId,
    omPayToken: ad.omPayToken,
    httpStatus,
    gatewayStatusCode: rawStatus,
    durationMs,
    message: `Orange Money ad status: ${rawStatus}`,
    responsePayload: rawMeta,
  })

  return { success: false, status: ad.paymentStatus, paymentStatus: ad.paymentStatus, ad }
}

/**
 * Reconciles a SubscriptionPurchase paid via Orange Money WebPay (GENERAL bucket).
 */
export async function reconcileOrangeMoneySubscriptionPurchase(
  purchaseId: string,
  options: {
    allowRecheckFailed?: boolean
    sourceLabel?: string
    channel?: "WEB" | "MOBILE" | "WEBHOOK" | "SYSTEM"
    overrideOutcome?: "COMPLETED" | "FAILED"
    overrideTxnId?: string | null
    rawMetadata?: any
  } = {}
) {
  const purchase = await prisma.subscriptionPurchase.findUnique({
    where: { id: purchaseId },
    include: { plan: true },
  })
  if (!purchase) return { success: false, error: "Subscription purchase not found" }

  if (purchase.status === "ACTIVE" || purchase.status === "QUEUED") {
    return { success: true, status: purchase.status, purchase }
  }

  if (purchase.status === "FAILED" && !options.allowRecheckFailed && !options.overrideOutcome) {
    return { success: false, status: "FAILED", purchase }
  }

  if (!purchase.omOrderId || !purchase.omPayToken) {
    return { success: false, status: purchase.status, purchase }
  }

  const sourceLabel = options.sourceLabel || "Orange Money Subscription Verify"
  const channel = options.channel || "WEB"
  const omConfig = getOrangeMoneyConfig(purchase.accountBucket || "GENERAL")
  const amount = purchase.omAmountSent ?? purchase.paidPrice ?? purchase.price

  let outcome: "COMPLETED" | "PENDING" | "FAILED" = options.overrideOutcome || "PENDING"
  let txnId: string | null = options.overrideTxnId || null
  let rawStatus = outcome === "COMPLETED" ? "SUCCESS" : outcome === "FAILED" ? "FAILED" : "INITIATED"
  let httpStatus = 200
  let durationMs = 0
  let rawMeta: any = options.rawMetadata

  if (!options.overrideOutcome) {
    const canPoll = await shouldRunOrangeMoneyPoll({
      correlationKey: `SUBSCRIPTION:${purchase.id}`,
      forceRecheck: options.allowRecheckFailed,
    })
    if (!canPoll) {
      return { success: false, status: purchase.status, purchase }
    }
    const statusRes = await queryOrangeMoneyTransactionStatus(
      { orderId: purchase.omOrderId, amount, payToken: purchase.omPayToken },
      omConfig
    )
    outcome = statusRes.outcome
    txnId = statusRes.txnId
    rawStatus = statusRes.rawStatus
    httpStatus = statusRes.httpStatus
    durationMs = statusRes.durationMs
    rawMeta = statusRes.raw
  }

  if (outcome === "COMPLETED") {
    const wasFailedOrCancelled = purchase.status === "FAILED" || purchase.status === "CANCELLED"
    const activation = await activateOrQueuePurchase({
      purchaseId: purchase.id,
      sellerType: purchase.sellerType,
      sellerId: purchase.sellerId,
      hotelSellerId: purchase.hotelSellerId,
      restaurantSellerId: purchase.restaurantSellerId,
      planId: purchase.planId,
      durationDays: purchase.durationDays,
      price: purchase.price,
      paidPrice: purchase.paidPrice,
      discountAmount: purchase.discountAmount,
      couponCode: purchase.couponCode,
      paymentMethod: "ORANGE_MONEY",
      omOrderId: purchase.omOrderId,
      omPayToken: purchase.omPayToken,
      omTxnId: txnId || purchase.omTxnId,
      omPaymentUrl: purchase.omPaymentUrl,
      paidAt: new Date(),
    })

    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: purchase.id,
      entityRef: purchase.plan?.displayName || purchase.plan?.name || purchase.id,
      subscriptionPurchaseId: purchase.id,
      gateway: "ORANGE_MONEY",
      merchantWallet: purchase.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
      accountBucket: PlatformAccountBucket.GENERAL,
      eventType: wasFailedOrCancelled ? "LATE_RECOVERY" : "COMPLETED",
      status: "COMPLETED",
      previousStatus: purchase.status,
      source: sourceLabel,
      channel,
      amount,
      currency: omConfig.currency,
      gatewayTxnId: txnId || purchase.omTxnId,
      omOrderId: purchase.omOrderId,
      omPayToken: purchase.omPayToken,
      omTxnId: txnId || purchase.omTxnId,
      httpStatus,
      gatewayStatusCode: rawStatus,
      durationMs,
      message: `Subscription ${purchase.id} activated/queued (${activation.status}) via Orange Money`,
      responsePayload: rawMeta,
    })

    return { success: true, status: activation.status, purchase: activation.purchase }
  }

  if (outcome === "FAILED") {
    const transitionedFail = await prisma.subscriptionPurchase.updateMany({
      where: { id: purchase.id, status: "PENDING_PAYMENT" },
      data: {
        status: "FAILED",
        omTxnId: txnId || purchase.omTxnId,
      },
    })
    if (transitionedFail.count > 0) {
      await notifySubscriptionPaymentFailed(purchase.id).catch(() => null)
      await logPaymentEvent({
        paymentSection: "SUBSCRIPTION",
        entityId: purchase.id,
        entityRef: purchase.plan?.displayName || purchase.plan?.name || purchase.id,
        subscriptionPurchaseId: purchase.id,
        gateway: "ORANGE_MONEY",
        merchantWallet: purchase.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
        accountBucket: PlatformAccountBucket.GENERAL,
        eventType: "FAILED",
        status: "FAILED",
        previousStatus: purchase.status,
        source: sourceLabel,
        channel,
        amount,
        currency: omConfig.currency,
        omOrderId: purchase.omOrderId,
        omPayToken: purchase.omPayToken,
        omTxnId: txnId || purchase.omTxnId,
        httpStatus,
        gatewayStatusCode: rawStatus,
        durationMs,
        errorReason: `Orange Money subscription payment reported ${rawStatus}`,
        responsePayload: rawMeta,
      })
    }
    return { success: false, status: "FAILED", purchase }
  }

  await logPaymentEvent({
    paymentSection: "SUBSCRIPTION",
    entityId: purchase.id,
    entityRef: purchase.plan?.displayName || purchase.plan?.name || purchase.id,
    subscriptionPurchaseId: purchase.id,
    gateway: "ORANGE_MONEY",
    merchantWallet: purchase.omMerchantWallet || getOrangeMoneyBucketMsisdn("GENERAL"),
    accountBucket: PlatformAccountBucket.GENERAL,
    eventType: "POLL_CHECK",
    status: "PENDING",
    previousStatus: purchase.status,
    source: sourceLabel,
    channel,
    amount,
    currency: omConfig.currency,
    omOrderId: purchase.omOrderId,
    omPayToken: purchase.omPayToken,
    httpStatus,
    gatewayStatusCode: rawStatus,
    durationMs,
    message: `Orange Money subscription status: ${rawStatus}`,
    responsePayload: rawMeta,
  })

  return { success: false, status: purchase.status, purchase }
}
