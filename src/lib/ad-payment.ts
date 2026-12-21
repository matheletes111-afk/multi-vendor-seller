import { prisma } from "@/lib/prisma"
import {
  createFlotPaymentLink,
  verifyFlotPaymentAttempt,
  normalizeFlotPaymentType,
  type FlotPaymentType,
} from "@/lib/flot"
import { validateSellerCoupon, recordSellerCouponUsage } from "@/lib/coupons"
import {
  AFRIMONEY_POLLING_CONFIG,
  buildAfriMoneyExternalRef,
  getAfriMoneyConfig,
  hasRealAfriMoneyReceiptId,
  initiateAfriMoneyPushUssd,
  queryAfriMoneyPaymentStatus,
} from "@/lib/afrimoney"
import { shouldRunAfriMoneyVerifyPollEnquiry } from "@/lib/afrimoney-reconcile"
import {
  ORANGEMONEY_WEBPAY_REUSE_WINDOW_MS,
  buildOrangeMoneyOrderId,
  buildOrangeMoneyUrls,
  createOrangeMoneyWebPayment,
  getOrangeMoneyConfig,
  isOrangeWebPayTokenExpired,
} from "@/lib/orangemoney"
import { reconcileOrangeMoneyAdPayment } from "@/lib/orangemoney-reconcile"
import { notifySellerAdEvent } from "@/lib/notifications"
import { logPaymentEvent } from "@/lib/payment-logger"
import { recordSellerAdSplitTx } from "@/lib/platform-split-ledger"

export interface InitiateAdPaymentParams {
  adId: string
  totalBudget: number
  couponCode?: string | null
  userId: string
  paymentType?: FlotPaymentType
}

export interface InitiateAdPaymentResult {
  success: boolean
  requiresPayment: boolean
  paymentUrl: string | null
  paymentCode?: string | null
  paymentType?: FlotPaymentType
  orderId: string | null
  payableAmount: number
  couponDiscount: number
  error?: string
}

/**
 * Initialize ad payment workflow:
 * - Computes discount if coupon is supplied.
 * - If payable amount <= 0, automatically marks paymentStatus as COMPLETED.
 * - Otherwise generates a Float Payment Link, links order ID, and returns paymentUrl.
 */
export async function initiateAdPayment(
  params: InitiateAdPaymentParams
): Promise<InitiateAdPaymentResult> {
  const { adId, totalBudget, couponCode, userId } = params
  const paymentType = normalizeFlotPaymentType(params.paymentType, "card")

  let payableAmount = totalBudget
  let couponDiscount = 0
  let appliedCoupon: any = null

  // 1. Process Coupon if provided
  if (couponCode && couponCode.trim()) {
    const couponVal = await validateSellerCoupon({
      code: couponCode.trim(),
      amount: totalBudget,
      userId,
    })

    if (!couponVal.valid) {
      return {
        success: false,
        requiresPayment: true,
        paymentUrl: null,
        orderId: null,
        payableAmount: totalBudget,
        couponDiscount: 0,
        error: couponVal.error || "Invalid coupon code",
      }
    }

    couponDiscount = couponVal.discountAmount || 0
    payableAmount = couponVal.finalAmount != null ? couponVal.finalAmount : Math.max(0, totalBudget - couponDiscount)
    appliedCoupon = couponVal.coupon
  }

  // 2. Handle 100% discount / Zero payable amount
  if (payableAmount <= 0) {
    await prisma.sellerAd.update({
      where: { id: adId },
      data: {
        paymentStatus: "COMPLETED",
        paymentMethod: "COUPON_100_PERCENT",
        payableAmount: 0,
        paidAt: new Date(),
      },
    })

    // Coupon usage is reserved when Float link is created; released automatically if ad fails.
    if (appliedCoupon) {
      await recordSellerCouponUsage({
        couponId: appliedCoupon.id,
        userId,
        sellerAdId: adId,
      }).catch((e) => console.warn("[AdPayment] Error recording coupon usage:", e))
    }

    await notifySellerAdEvent({ adId, event: "PAYMENT_COMPLETED" })

    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: adId,
      entityRef: adId,
      sellerAdId: adId,
      userId,
      gateway: "COUPON_100",
      eventType: "COMPLETED",
      status: "COMPLETED",
      source: "Ad Payment Initiation",
      amount: 0,
      message: "Ad paid 100% via coupon discount",
      requestPayload: { couponCode, totalBudget, couponDiscount },
    })

    return {
      success: true,
      requiresPayment: false,
      paymentUrl: null,
      orderId: null,
      payableAmount: 0,
      couponDiscount,
    }
  }

  // 3. Initiate Float Hosted Payment
  const flotOrderId = `AD_${adId.slice(-8)}_${Date.now()}`
  const startedAt = Date.now()

  try {
    const flotRes = await createFlotPaymentLink({
      orderId: flotOrderId,
      amount: payableAmount,
      currency: "SLE",
      type: paymentType,
    })
    const durationMs = Date.now() - startedAt

    await prisma.sellerAd.update({
      where: { id: adId },
      data: {
        paymentStatus: "PENDING",
        paymentMethod: "FLOAT",
        payableAmount,
        accountBucket: "GENERAL",
        flotOrderId,
        flotInternalOrderId: flotRes.id,
        flotPaymentLink: flotRes.link || flotRes.code || null,
      },
    })

    // Coupon usage is reserved when Float link is created; released automatically if ad fails.
    if (appliedCoupon) {
      await recordSellerCouponUsage({
        couponId: appliedCoupon.id,
        userId,
        sellerAdId: adId,
      }).catch((e) => console.warn("[AdPayment] Error recording coupon usage:", e))
    }

    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: adId,
      entityRef: adId,
      sellerAdId: adId,
      userId,
      gateway: "FLOAT",
      subMethod: paymentType,
      eventType: "HOLD_PENDING",
      status: "PENDING",
      source: "Ad Payment Initiation",
      amount: payableAmount,
      accountBucket: "GENERAL",
      flotOrderId,
      flotInternalOrderId: flotRes.id,
      durationMs,
      message: "Float payment link generated for SellerAd",
      requestPayload: { orderId: flotOrderId, amount: payableAmount, currency: "SLE", type: paymentType },
      responsePayload: flotRes,
    })

    return {
      success: true,
      requiresPayment: true,
      paymentUrl: flotRes.link,
      paymentCode: flotRes.code || null,
      paymentType,
      orderId: flotOrderId,
      payableAmount,
      couponDiscount,
    }
  } catch (error: any) {
    console.error("[AdPayment] Error creating Float payment link:", error)
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: adId,
      entityRef: adId,
      sellerAdId: adId,
      userId,
      gateway: "FLOAT",
      subMethod: paymentType,
      eventType: "GATEWAY_REJECTED",
      status: "FAILED",
      source: "Ad Payment Initiation",
      amount: payableAmount,
      flotOrderId,
      durationMs: Date.now() - startedAt,
      errorReason: error?.message || "Failed to initialize Float payment gateway",
      requestPayload: { orderId: flotOrderId, amount: payableAmount, currency: "SLE", type: paymentType },
    })
    return {
      success: false,
      requiresPayment: true,
      paymentUrl: null,
      orderId: flotOrderId,
      payableAmount,
      couponDiscount,
      error: error?.message || "Failed to initialize Float payment gateway",
    }
  }
}

/**
 * Reconcile / Verify payment status with Float or AfriMoney gateway.
 * Idempotently updates the database when status changes.
 */
export async function reconcileAdPayment(identifier: {
  adId?: string
  orderId?: string
  omOrderId?: string
  allowRecheckFailed?: boolean
}) {
  const where = identifier.adId
    ? { id: identifier.adId }
    : identifier.orderId
    ? { flotOrderId: identifier.orderId }
    : identifier.omOrderId
    ? { omOrderId: identifier.omOrderId }
    : null

  if (!where) {
    return { success: false, error: "Missing ad identifier" }
  }

  const ad = await prisma.sellerAd.findFirst({
    where,
  })

  if (!ad) {
    return { success: false, error: "Ad not found" }
  }

  // If already marked completed, return current state
  if (ad.paymentStatus === "COMPLETED") {
    return {
      success: true,
      status: "COMPLETED",
      ad,
    }
  }

  // Reconcile Orange Money WebPay via /transactionstatus (throttled every 8s, immediate on ?recheck=true)
  if (
    (ad.paymentMethod === "ORANGE_MONEY" || Boolean(ad.omOrderId && ad.omPayToken)) &&
    ad.omOrderId &&
    ad.omPayToken
  ) {
    return await reconcileOrangeMoneyAdPayment(ad.id, {
      allowRecheckFailed: identifier.allowRecheckFailed,
    })
  }

  // Reconcile AfriMoney Push USSD via live TRANSREQ/FTXNENQ only on manual recheck (`?recheck=true`)
  // or when a genuine Mobiquity receipt ID (MP...) is stored; silent polls read DB state updated by callback.
  const canQueryAfriMoney =
    (ad.paymentMethod === "AFRIMONEY" || Boolean(ad.afriFtxnId || ad.afriTxnId)) &&
    (ad.paymentStatus === "PENDING" ||
      (ad.paymentStatus === "FAILED" && Boolean(identifier.allowRecheckFailed))) &&
    (await shouldRunAfriMoneyVerifyPollEnquiry({
      entityId: ad.id,
      afriTxnId: ad.afriTxnId,
      afriFtxnId: ad.afriFtxnId,
      allowRecheck: Boolean(identifier.allowRecheckFailed),
      initiatedAt: ad.updatedAt,
    }))

  if (canQueryAfriMoney) {
    const ftxnRef = ad.afriFtxnId || buildAfriMoneyExternalRef("AD", ad.id)
    const adAmount = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
    const adAfriConfig = getAfriMoneyConfig(ad.afriMerchantWallet || "GENERAL")
    const startedAt = Date.now()
    try {
      const { parsed, raw } = await queryAfriMoneyPaymentStatus(
        {
          afriFtxnId: ftxnRef,
          afriTxnId: ad.afriTxnId,
          preferTxnId: hasRealAfriMoneyReceiptId(ad.afriTxnId, ftxnRef),
        },
        adAfriConfig
      )
      const durationMs = Date.now() - startedAt

      if (parsed.outcome === "COMPLETED") {
        const transitioned = await prisma.sellerAd.updateMany({
          where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
          data: {
            paymentStatus: "COMPLETED",
            paymentMethod: "AFRIMONEY",
            paidAt: ad.paidAt || new Date(),
            afriTxnId: parsed.txnId || ad.afriTxnId,
            afriFtxnId: parsed.ftxnId || ftxnRef,
            afriMsisdn: parsed.payerMsisdn || ad.afriMsisdn,
            afriMerchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
            accountBucket: ad.accountBucket || "GENERAL",
          },
        })
        const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
        if (transitioned.count > 0) {
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
          await recordSellerAdSplitTx(prisma, {
            sellerAdId: ad.id,
            title: ad.title,
            paymentMethod: "AFRIMONEY",
            payableAmount: parsed.amount ?? adAmount,
            sellerId: ad.sellerId,
            hotelSellerId: ad.hotelSellerId,
            restaurantSellerId: ad.restaurantSellerId,
          }).catch((splitErr) => console.warn("[Ad Split] Error recording AfriMoney Ad split:", splitErr))
          await logPaymentEvent({
            paymentSection: "SELLER_AD",
            entityId: ad.id,
            entityRef: ad.title || ad.id,
            sellerAdId: ad.id,
            userId: ad.customerUserId || null,
            gateway: "AFRIMONEY",
            merchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
            accountBucket: "GENERAL",
            eventType: "COMPLETED",
            status: "COMPLETED",
            previousStatus: ad.paymentStatus,
            source: "Ad Payment Verify Poll",
            amount: adAmount,
            payerPhone: parsed.payerMsisdn || ad.afriMsisdn,
            gatewayTxnId: parsed.txnId || ad.afriTxnId,
            gatewayFtxnId: parsed.ftxnId || ftxnRef,
            gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
            durationMs,
            message: `SellerAd ${ad.id} payment verified COMPLETED via AfriMoney`,
            responsePayload: raw,
          })
        }
        return {
          success: true,
          status: "COMPLETED",
          ad: updated ?? ad,
        }
      }

      if (parsed.outcome === "FAILED" && ad.paymentStatus === "PENDING") {
        const transitionedFail = await prisma.sellerAd.updateMany({
          where: { id: ad.id, paymentStatus: "PENDING" },
          data: {
            paymentStatus: "FAILED",
            afriTxnId: parsed.txnId || ad.afriTxnId,
            afriFtxnId: ftxnRef,
            afriMerchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
            accountBucket: ad.accountBucket || "GENERAL",
          },
        })
        const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
        if (transitionedFail.count > 0) {
          await prisma.couponUsage.deleteMany({ where: { sellerAdId: ad.id } }).catch(() => null)
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
          await logPaymentEvent({
            paymentSection: "SELLER_AD",
            entityId: ad.id,
            entityRef: ad.title || ad.id,
            sellerAdId: ad.id,
            userId: ad.customerUserId || null,
            gateway: "AFRIMONEY",
            merchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
            accountBucket: "GENERAL",
            eventType: "FAILED",
            status: "FAILED",
            previousStatus: ad.paymentStatus,
            source: "Ad Payment Verify Poll",
            amount: adAmount,
            payerPhone: parsed.payerMsisdn || ad.afriMsisdn,
            gatewayTxnId: parsed.txnId || ad.afriTxnId,
            gatewayFtxnId: parsed.ftxnId || ftxnRef,
            gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
            durationMs,
            errorReason: parsed.apiMessage || "AfriMoney transaction reported failed for ad",
            responsePayload: raw,
          })
        }
        return {
          success: true,
          status: "FAILED",
          ad: updated ?? ad,
        }
      }

      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: ad.customerUserId || null,
        gateway: "AFRIMONEY",
        merchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
        accountBucket: "GENERAL",
        eventType: "POLL_CHECK",
        status: parsed.outcome === "FAILED" ? "FAILED" : "PENDING",
        previousStatus: ad.paymentStatus,
        source: "Ad Payment Verify Poll",
        amount: adAmount,
        payerPhone: parsed.payerMsisdn || ad.afriMsisdn,
        gatewayTxnId: parsed.txnId || ad.afriTxnId,
        gatewayFtxnId: parsed.ftxnId || ftxnRef,
        gatewayStatusCode: parsed.apiTxnStatus || parsed.rawStatus || null,
        durationMs,
        message: parsed.apiMessage || `AfriMoney enquiry status: ${parsed.outcome}`,
        responsePayload: raw,
      })
    } catch (afriErr: any) {
      console.warn("[AdPayment] AfriMoney FTXNENQ error:", afriErr)
      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: ad.customerUserId || null,
        gateway: "AFRIMONEY",
        merchantWallet: ad.afriMerchantWallet || adAfriConfig.merchantMsisdn || null,
        accountBucket: "GENERAL",
        eventType: "POLL_CHECK",
        status: "ERROR",
        previousStatus: ad.paymentStatus,
        source: "Ad Payment Verify Poll",
        amount: adAmount,
        payerPhone: ad.afriMsisdn,
        gatewayTxnId: ad.afriTxnId,
        gatewayFtxnId: ftxnRef,
        durationMs: Date.now() - startedAt,
        errorReason: afriErr?.message || "AfriMoney FTXNENQ error",
      })
    }
  }

  // Check if we have Float identifiers to query
  if (!ad.flotOrderId || !ad.flotInternalOrderId) {
    return {
      success: true,
      status: ad.paymentStatus,
      ad,
    }
  }

  // Call Float Attempt Status API
  const flotAmount = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
  const flotStartedAt = Date.now()
  const attempt = await verifyFlotPaymentAttempt({
    externalOrderId: ad.flotOrderId,
    internalOrderId: ad.flotInternalOrderId,
  })
  const flotDurationMs = Date.now() - flotStartedAt

  if (!attempt) {
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title || ad.id,
      sellerAdId: ad.id,
      gateway: "FLOAT",
      eventType: "POLL_CHECK",
      status: "PENDING",
      previousStatus: ad.paymentStatus,
      source: "Ad Payment Verify Poll",
      amount: flotAmount,
      flotOrderId: ad.flotOrderId,
      flotInternalOrderId: ad.flotInternalOrderId,
      durationMs: flotDurationMs,
      message: "No update from Float",
    })
    return {
      success: true,
      status: ad.paymentStatus,
      ad,
      note: "No update from Float",
    }
  }

  if (attempt.status === "completed") {
    const transitioned = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        paidAt: new Date(),
        accountBucket: ad.accountBucket || "GENERAL",
      },
    })
    const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
    if (transitioned.count > 0) {
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
      await recordSellerAdSplitTx(prisma, {
        sellerAdId: ad.id,
        title: ad.title,
        paymentMethod: "FLOAT",
        payableAmount: flotAmount,
        sellerId: ad.sellerId,
        hotelSellerId: ad.hotelSellerId,
        restaurantSellerId: ad.restaurantSellerId,
      }).catch((splitErr) => console.warn("[Ad Split] Error recording Float Ad split:", splitErr))
      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: ad.customerUserId || null,
        gateway: "FLOAT",
        accountBucket: "GENERAL",
        eventType: "COMPLETED",
        status: "COMPLETED",
        previousStatus: ad.paymentStatus,
        source: "Ad Payment Verify Poll",
        amount: flotAmount,
        flotOrderId: ad.flotOrderId,
        flotInternalOrderId: ad.flotInternalOrderId,
        flotRequestId: attempt.externalId || ad.flotRequestId,
        gatewayStatusCode: attempt.status,
        durationMs: flotDurationMs,
        message: `SellerAd ${ad.id} payment verified COMPLETED via Float`,
        responsePayload: attempt,
      })
    }
    return {
      success: true,
      status: "COMPLETED",
      ad: updated ?? ad,
    }
  }

  if (attempt.status === "failed" && ad.paymentStatus !== "FAILED") {
    const transitionedFail = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: "PENDING" },
      data: {
        paymentStatus: "FAILED",
      },
    })
    const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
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
        accountBucket: "GENERAL",
        eventType: "FAILED",
        status: "FAILED",
        previousStatus: ad.paymentStatus,
        source: "Ad Payment Verify Poll",
        amount: flotAmount,
        flotOrderId: ad.flotOrderId,
        flotInternalOrderId: ad.flotInternalOrderId,
        flotRequestId: attempt.externalId || ad.flotRequestId,
        gatewayStatusCode: attempt.status,
        durationMs: flotDurationMs,
        errorReason: "Float card attempt failed for SellerAd",
        responsePayload: attempt,
      })
    }
    return {
      success: true,
      status: "FAILED",
      ad: updated ?? ad,
    }
  }

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    gateway: "FLOAT",
    eventType: "POLL_CHECK",
    status: "PENDING",
    previousStatus: ad.paymentStatus,
    source: "Ad Payment Verify Poll",
    amount: flotAmount,
    flotOrderId: ad.flotOrderId,
    flotInternalOrderId: ad.flotInternalOrderId,
    flotRequestId: attempt.externalId || ad.flotRequestId,
    gatewayStatusCode: attempt.status || "pending",
    durationMs: flotDurationMs,
    message: `Float ad verification status: ${attempt.status}`,
    responsePayload: attempt,
  })

  return {
    success: true,
    status: ad.paymentStatus,
    ad,
  }
}

/**
 * Refresh or generate a new Float payment link for an unpaid or failed ad.
 */
export async function refreshAdPaymentLink(adId: string, rawPaymentType?: unknown) {
  const ad = await prisma.sellerAd.findUnique({
    where: { id: adId },
  })

  if (!ad) {
    return { success: false, error: "Ad not found" }
  }

  if (ad.paymentStatus === "COMPLETED") {
    return { success: false, error: "Ad is already paid" }
  }

  const paymentType = normalizeFlotPaymentType(rawPaymentType, "card")
  const payableAmount = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
  const newOrderId = `AD_${ad.id.slice(-8)}_${Date.now()}`
  const startedAt = Date.now()

  const flotRes = await createFlotPaymentLink({
    orderId: newOrderId,
    amount: payableAmount,
    currency: "SLE",
    type: paymentType,
  }).catch(async (err: any) => {
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title || ad.id,
      sellerAdId: ad.id,
      gateway: "FLOAT",
      subMethod: paymentType,
      accountBucket: "GENERAL",
      eventType: "GATEWAY_REJECTED",
      status: "FAILED",
      previousStatus: ad.paymentStatus,
      source: "Ad Refresh Payment Link",
      amount: payableAmount,
      flotOrderId: newOrderId,
      durationMs: Date.now() - startedAt,
      errorReason: err?.message || "Failed to refresh Float link for SellerAd",
    })
    throw err
  })

  const updated = await prisma.sellerAd.update({
    where: { id: ad.id },
    data: {
      flotOrderId: newOrderId,
      flotInternalOrderId: flotRes.id,
      flotPaymentLink: flotRes.link,
      paymentStatus: "PENDING",
      accountBucket: "GENERAL",
    },
  })

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    gateway: "FLOAT",
    subMethod: paymentType,
    accountBucket: "GENERAL",
    eventType: "HOLD_PENDING",
    status: "PENDING",
    previousStatus: ad.paymentStatus,
    source: "Ad Refresh Payment Link",
    amount: payableAmount,
    flotOrderId: newOrderId,
    flotInternalOrderId: flotRes.id,
    durationMs: Date.now() - startedAt,
    message: "Refreshed Float payment link for SellerAd",
    responsePayload: flotRes,
  })

  return {
    success: true,
    paymentUrl: flotRes.link,
    paymentCode: flotRes.code || null,
    paymentType,
    orderId: newOrderId,
    ad: updated,
  }
}

export interface InitiateAfriMoneyAdPaymentParams {
  adId: string
  payerMsisdn: string
  userId?: string
}

export interface InitiateAfriMoneyAdPaymentResult {
  success: boolean
  txnId?: string
  ftxnId?: string
  payableAmount: number
  paymentStatus: string
  pollingTimeoutSeconds?: number
  pollingIntervalMs?: number
  message: string
  error?: string
}

/**
 * Initiate an AfriMoney Push USSD payment for any Seller Ad (Product, Hotel, Restaurant, Service, etc.)
 * Fully reusable across all seller dashboards.
 */
export async function initiateAfriMoneyAdPayment(
  params: InitiateAfriMoneyAdPaymentParams
): Promise<InitiateAfriMoneyAdPaymentResult> {
  const { adId, payerMsisdn } = params

  const ad = await prisma.sellerAd.findUnique({
    where: { id: adId },
  })

  if (!ad) {
    return {
      success: false,
      payableAmount: 0,
      paymentStatus: "NOT_FOUND",
      message: "Ad not found",
      error: "Ad not found",
    }
  }

  if (ad.paymentStatus === "COMPLETED") {
    return {
      success: true,
      payableAmount: 0,
      paymentStatus: "COMPLETED",
      message: "Ad is already paid",
    }
  }

  const payableAmount =
    ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)

  if (payableAmount <= 0) {
    const transitioned = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        paymentMethod: "AFRIMONEY",
        paidAt: new Date(),
      },
    })
    if (transitioned.count > 0) {
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: params.userId || null,
        gateway: "AFRIMONEY",
        eventType: "COMPLETED",
        status: "COMPLETED",
        previousStatus: ad.paymentStatus,
        source: "Ad AfriMoney Payment",
        amount: 0,
        payerPhone: payerMsisdn || null,
        message: "Ad budget is zero; marked completed",
      })
    }
    return {
      success: true,
      payableAmount: 0,
      paymentStatus: "COMPLETED",
      message: "Ad budget is zero, marked completed.",
    }
  }

  // Prefix AD (<=20 alphanumeric chars) guarantees zero collision & complies with Mobiquity FTXNID(20).
  // Append a short nonce when re-initiating so retries use a fresh FTXNID.
  const generalConfig = getAfriMoneyConfig("GENERAL")
  const isRetry = Boolean(ad.afriFtxnId || ad.afriTxnId)
  const externalReferenceId = buildAfriMoneyExternalRef("AD", ad.id, isRetry)

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    userId: params.userId || null,
    gateway: "AFRIMONEY",
    eventType: "INITIATED",
    status: "INITIATED",
    previousStatus: ad.paymentStatus,
    source: isRetry ? "Ad AfriMoney Retry" : "Ad AfriMoney Payment",
    amount: payableAmount,
    payerPhone: payerMsisdn || null,
    gatewayFtxnId: externalReferenceId,
    merchantWallet: generalConfig.merchantMsisdn || null,
    accountBucket: "GENERAL",
    message: `Initiating AfriMoney USSD payment for ad "${ad.title}"`,
    requestPayload: { amount: payableAmount, payerMsisdn, externalReferenceId, isRetry },
  })

  const startedAt = Date.now()
  let result
  try {
    result = await initiateAfriMoneyPushUssd(
      {
        amount: payableAmount,
        payerMsisdn,
        externalReferenceId,
        remarks: `MEEEM Ad: ${ad.title.slice(0, 20)}`,
      },
      generalConfig
    )
  } catch (err: any) {
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title || ad.id,
      sellerAdId: ad.id,
      userId: params.userId || null,
      gateway: "AFRIMONEY",
      eventType: "GATEWAY_REJECTED",
      status: "FAILED",
      previousStatus: ad.paymentStatus,
      source: isRetry ? "Ad AfriMoney Retry" : "Ad AfriMoney Payment",
      amount: payableAmount,
      payerPhone: payerMsisdn || null,
      gatewayFtxnId: externalReferenceId,
      durationMs: Date.now() - startedAt,
      errorReason: err?.message || "AfriMoney Push USSD exception",
      requestPayload: { amount: payableAmount, payerMsisdn, externalReferenceId },
    })
    throw err
  }
  const durationMs = Date.now() - startedAt

  if (!result.success) {
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title || ad.id,
      sellerAdId: ad.id,
      userId: params.userId || null,
      gateway: "AFRIMONEY",
      eventType: "GATEWAY_REJECTED",
      status: "FAILED",
      previousStatus: ad.paymentStatus,
      source: isRetry ? "Ad AfriMoney Retry" : "Ad AfriMoney Payment",
      amount: payableAmount,
      payerPhone: payerMsisdn || null,
      gatewayTxnId: result.txnId || null,
      gatewayFtxnId: externalReferenceId,
      gatewayStatusCode: result.status || null,
      durationMs,
      errorReason: result.message || "Failed to initiate AfriMoney Push USSD",
      responsePayload: result.raw ?? result.data ?? result,
    })
    return {
      success: false,
      payableAmount,
      paymentStatus: ad.paymentStatus,
      message: result.message || "Failed to initiate AfriMoney Push USSD",
      error: result.message || "Failed to initiate AfriMoney Push USSD",
    }
  }

  await prisma.sellerAd.update({
    where: { id: ad.id },
    data: {
      paymentStatus: "PENDING",
      paymentMethod: "AFRIMONEY",
      payableAmount,
      afriFtxnId: externalReferenceId,
      afriTxnId: result.txnId || null,
      afriMsisdn: payerMsisdn || null,
      afriMerchantWallet: generalConfig.merchantMsisdn || null,
      accountBucket: "GENERAL",
    },
  })

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    userId: params.userId || null,
    gateway: "AFRIMONEY",
    eventType: "HOLD_PENDING",
    status: "PENDING",
    previousStatus: "INITIATED",
    source: isRetry ? "Ad AfriMoney Retry" : "Ad AfriMoney Payment",
    amount: payableAmount,
    payerPhone: payerMsisdn || null,
    gatewayTxnId: result.txnId || null,
    gatewayFtxnId: externalReferenceId,
    merchantWallet: generalConfig.merchantMsisdn || null,
    accountBucket: "GENERAL",
    gatewayStatusCode: result.status || null,
    durationMs,
    message: result.message || "USSD payment prompt sent for SellerAd",
    responsePayload: result.raw ?? result.data ?? result,
  })

  return {
    success: true,
    txnId: result.txnId,
    ftxnId: externalReferenceId,
    payableAmount,
    paymentStatus: "PENDING",
    pollingTimeoutSeconds: AFRIMONEY_POLLING_CONFIG.timeoutSeconds,
    pollingIntervalMs: AFRIMONEY_POLLING_CONFIG.intervalMs,
    message: "USSD payment prompt sent to your phone! Please enter your PIN to approve.",
  }
}

export interface InitiateOrangeMoneyAdPaymentParams {
  adId: string
  userId?: string
  forceNewToken?: boolean
}

export interface InitiateOrangeMoneyAdPaymentResult {
  success: boolean
  adId?: string
  omOrderId?: string
  omPayToken?: string
  omPaymentUrl?: string
  currency?: string
  reused?: boolean
  payableAmount: number
  paymentStatus: string
  message: string
  error?: string
}

/**
 * Initiate an Orange Money WebPay payment for any Seller/Customer Ad (GENERAL bucket).
 */
export async function initiateOrangeMoneyAdPayment(
  params: InitiateOrangeMoneyAdPaymentParams
): Promise<InitiateOrangeMoneyAdPaymentResult> {
  const { adId, forceNewToken } = params

  const ad = await prisma.sellerAd.findUnique({ where: { id: adId } })
  if (!ad) {
    return {
      success: false,
      payableAmount: 0,
      paymentStatus: "NOT_FOUND",
      message: "Ad not found",
      error: "Ad not found",
    }
  }

  if (ad.paymentStatus === "COMPLETED") {
    return {
      success: true,
      adId: ad.id,
      payableAmount: 0,
      paymentStatus: "COMPLETED",
      message: "Ad is already paid",
    }
  }

  const payableAmount =
    ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)

  if (payableAmount <= 0) {
    const transitioned = await prisma.sellerAd.updateMany({
      where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
      data: {
        paymentStatus: "COMPLETED",
        paymentMethod: "ORANGE_MONEY",
        paidAt: new Date(),
      },
    })
    if (transitioned.count > 0) {
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
      await logPaymentEvent({
        paymentSection: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        sellerAdId: ad.id,
        userId: params.userId || ad.customerUserId || null,
        gateway: "ORANGE_MONEY",
        eventType: "COMPLETED",
        status: "COMPLETED",
        previousStatus: ad.paymentStatus,
        source: "Ad Orange Money Payment",
        amount: 0,
        message: "Ad budget is zero; marked completed",
      })
    }
    return {
      success: true,
      adId: ad.id,
      payableAmount: 0,
      paymentStatus: "COMPLETED",
      message: "Ad budget is zero, marked completed.",
    }
  }

  const generalConfig = getOrangeMoneyConfig("GENERAL")

  // Reuse active WebPay session within 9-minute window (G18)
  if (
    !forceNewToken &&
    ad.paymentMethod === "ORANGE_MONEY" &&
    ad.paymentStatus === "PENDING" &&
    ad.omOrderId &&
    ad.omPayToken &&
    ad.omPaymentUrl &&
    Date.now() - ad.updatedAt.getTime() < ORANGEMONEY_WEBPAY_REUSE_WINDOW_MS &&
    !isOrangeWebPayTokenExpired(ad.updatedAt) &&
    (ad.omAmountSent == null || Math.abs(Number(ad.omAmountSent) - payableAmount) < 0.01)
  ) {
    return {
      success: true,
      adId: ad.id,
      omOrderId: ad.omOrderId,
      omPayToken: ad.omPayToken,
      omPaymentUrl: ad.omPaymentUrl,
      currency: generalConfig.currency,
      reused: true,
      payableAmount,
      paymentStatus: "PENDING",
      message: "Reusing your active Orange Money WebPay link.",
    }
  }

  const isRetry = Boolean(ad.omOrderId || ad.omPayToken)
  const omOrderId = buildOrangeMoneyOrderId(isRetry ? "ADR" : "AD", ad.id)
  const urls = buildOrangeMoneyUrls({ type: "ad", entityId: ad.id })

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    userId: params.userId || ad.customerUserId || null,
    gateway: "ORANGE_MONEY",
    eventType: "INITIATED",
    status: "INITIATED",
    previousStatus: ad.paymentStatus,
    source: isRetry ? "Ad Orange Money Retry" : "Ad Orange Money Payment",
    amount: payableAmount,
    currency: generalConfig.currency,
    omOrderId,
    merchantWallet: generalConfig.channelMsisdn || null,
    accountBucket: "GENERAL",
    message: `Initiating Orange Money WebPay payment for ad "${ad.title}"`,
    requestPayload: {
      adId: ad.id,
      amount: payableAmount,
      order_id: omOrderId,
      return_url: urls.returnUrl,
      cancel_url: urls.cancelUrl,
      notif_url: urls.notifUrl,
    },
  })

  const webPayRes = await createOrangeMoneyWebPayment(
    {
      orderId: omOrderId,
      amount: payableAmount,
      returnUrl: urls.returnUrl,
      cancelUrl: urls.cancelUrl,
      notifUrl: urls.notifUrl,
      reference: `MEEEM Ad ${ad.title || ad.id}`,
      lang: "en",
    },
    generalConfig
  )

  if (!webPayRes.success || !webPayRes.payToken || !webPayRes.paymentUrl) {
    await logPaymentEvent({
      paymentSection: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title || ad.id,
      sellerAdId: ad.id,
      userId: params.userId || ad.customerUserId || null,
      gateway: "ORANGE_MONEY",
      eventType: "GATEWAY_REJECTED",
      status: "FAILED",
      previousStatus: "INITIATED",
      source: isRetry ? "Ad Orange Money Retry" : "Ad Orange Money Payment",
      amount: payableAmount,
      currency: generalConfig.currency,
      omOrderId,
      httpStatus: webPayRes.httpStatus,
      gatewayStatusCode: webPayRes.errorCode || String(webPayRes.httpStatus),
      durationMs: webPayRes.durationMs,
      errorReason: webPayRes.errorMessage || "Failed to initialize Orange Money WebPay for ad",
      responsePayload: webPayRes.raw,
    })
    return {
      success: false,
      adId: ad.id,
      omOrderId,
      payableAmount,
      paymentStatus: ad.paymentStatus,
      message: webPayRes.errorMessage || "Failed to initialize Orange Money WebPay for ad",
      error: webPayRes.errorMessage || "Failed to initialize Orange Money WebPay for ad",
    }
  }

  await prisma.sellerAd.update({
    where: { id: ad.id },
    data: {
      paymentStatus: "PENDING",
      paymentMethod: "ORANGE_MONEY",
      payableAmount,
      omOrderId: webPayRes.orderId,
      omPayToken: webPayRes.payToken,
      omNotifToken: webPayRes.notifToken,
      omPaymentUrl: webPayRes.paymentUrl,
      omMerchantWallet: generalConfig.channelMsisdn || null,
      omAmountSent: webPayRes.amountSent,
      accountBucket: "GENERAL",
    },
  })

  await logPaymentEvent({
    paymentSection: "SELLER_AD",
    entityId: ad.id,
    entityRef: ad.title || ad.id,
    sellerAdId: ad.id,
    userId: params.userId || ad.customerUserId || null,
    gateway: "ORANGE_MONEY",
    eventType: "HOLD_PENDING",
    status: "PENDING",
    previousStatus: "INITIATED",
    source: isRetry ? "Ad Orange Money Retry" : "Ad Orange Money Payment",
    amount: payableAmount,
    currency: generalConfig.currency,
    omOrderId: webPayRes.orderId,
    omPayToken: webPayRes.payToken,
    merchantWallet: generalConfig.channelMsisdn || null,
    accountBucket: "GENERAL",
    httpStatus: webPayRes.httpStatus,
    gatewayStatusCode: String(webPayRes.httpStatus),
    durationMs: webPayRes.durationMs,
    message: "Orange Money WebPay checkout link generated for SellerAd",
    responsePayload: { ...webPayRes.raw, notif_token: undefined },
  })

  return {
    success: true,
    adId: ad.id,
    omOrderId: webPayRes.orderId,
    omPayToken: webPayRes.payToken,
    omPaymentUrl: webPayRes.paymentUrl,
    currency: webPayRes.currency,
    reused: false,
    payableAmount,
    paymentStatus: "PENDING",
    message: "Orange Money WebPay link ready. Complete payment on Orange Money.",
  }
}
