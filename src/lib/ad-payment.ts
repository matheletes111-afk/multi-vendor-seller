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
  initiateAfriMoneyPushUssd,
  queryAfriMoneyPaymentStatus,
} from "@/lib/afrimoney"
import { notifySellerAdEvent } from "@/lib/notifications"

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

    if (appliedCoupon) {
      await recordSellerCouponUsage({
        couponId: appliedCoupon.id,
        userId,
        sellerAdId: adId,
      }).catch((e) => console.warn("[AdPayment] Error recording coupon usage:", e))
    }

    await notifySellerAdEvent({ adId, event: "PAYMENT_COMPLETED" })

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

  try {
    const flotRes = await createFlotPaymentLink({
      orderId: flotOrderId,
      amount: payableAmount,
      currency: "SLE",
      type: paymentType,
    })

    await prisma.sellerAd.update({
      where: { id: adId },
      data: {
        paymentStatus: "PENDING",
        paymentMethod: "FLOAT",
        payableAmount,
        flotOrderId,
        flotInternalOrderId: flotRes.id,
        flotPaymentLink: flotRes.link || flotRes.code || null,
      },
    })

    if (appliedCoupon) {
      await recordSellerCouponUsage({
        couponId: appliedCoupon.id,
        userId,
        sellerAdId: adId,
      }).catch((e) => console.warn("[AdPayment] Error recording coupon usage:", e))
    }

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
  allowRecheckFailed?: boolean
}) {
  const where = identifier.adId
    ? { id: identifier.adId }
    : identifier.orderId
    ? { flotOrderId: identifier.orderId }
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

  // Reconcile AfriMoney Push USSD via live FTXNENQ/TRANSREQ when pending (or manual recheck)
  const canQueryAfriMoney =
    (ad.paymentMethod === "AFRIMONEY" || Boolean(ad.afriFtxnId || ad.afriTxnId)) &&
    (ad.paymentStatus === "PENDING" ||
      (ad.paymentStatus === "FAILED" && Boolean(identifier.allowRecheckFailed)))

  if (canQueryAfriMoney) {
    const ftxnRef = ad.afriFtxnId || buildAfriMoneyExternalRef("AD", ad.id)
    try {
      const { parsed } = await queryAfriMoneyPaymentStatus({
        afriFtxnId: ftxnRef,
        afriTxnId: ad.afriTxnId,
      })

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
          },
        })
        const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
        if (transitioned.count > 0) {
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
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
          },
        })
        const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
        if (transitionedFail.count > 0) {
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
        }
        return {
          success: true,
          status: "FAILED",
          ad: updated ?? ad,
        }
      }
    } catch (afriErr) {
      console.warn("[AdPayment] AfriMoney FTXNENQ error:", afriErr)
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
  const attempt = await verifyFlotPaymentAttempt({
    externalOrderId: ad.flotOrderId,
    internalOrderId: ad.flotInternalOrderId,
  })

  if (!attempt) {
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
      },
    })
    const updated = await prisma.sellerAd.findUnique({ where: { id: ad.id } })
    if (transitioned.count > 0) {
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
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
      await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_FAILED" })
    }
    return {
      success: true,
      status: "FAILED",
      ad: updated ?? ad,
    }
  }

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

  const flotRes = await createFlotPaymentLink({
    orderId: newOrderId,
    amount: payableAmount,
    currency: "SLE",
    type: paymentType,
  })

  const updated = await prisma.sellerAd.update({
    where: { id: ad.id },
    data: {
      flotOrderId: newOrderId,
      flotInternalOrderId: flotRes.id,
      flotPaymentLink: flotRes.link,
      paymentStatus: "PENDING",
    },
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
  const isRetry = Boolean(ad.afriFtxnId || ad.afriTxnId)
  const externalReferenceId = buildAfriMoneyExternalRef("AD", ad.id, isRetry)

  const result = await initiateAfriMoneyPushUssd({
    amount: payableAmount,
    payerMsisdn,
    externalReferenceId,
    remarks: `MEEEM Ad: ${ad.title.slice(0, 20)}`,
  })

  if (!result.success) {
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
    },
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
