import { timingSafeEqual } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activateOrQueuePurchase } from "@/lib/subscriptions"
import { PlanType, PlatformAccountBucket } from "@prisma/client"
import {
  getAfriMoneyBucketMsisdn,
  getAfriMoneyConfig,
  parseAfriMoneyCallbackPayload,
  queryAfriMoneyPaymentStatus,
  resolveAfriMoneyWalletRole,
  type AfriMoneyOutcome,
  type AfriMoneyWalletRole,
} from "@/lib/afrimoney"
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
import {
  recordSellerAdSplitTx,
  recordSubscriptionRevenueSplitTx,
} from "@/lib/platform-split-ledger"

export const dynamic = "force-dynamic"

const RESERVED_CALLBACK_QUERY_KEYS = new Set(["wallet", "secret", "token"])

function normalizeConfiguredSecret(raw?: string | null): string {
  const trimmed = (raw || "").trim()
  if (!trimmed) return ""
  if (
    (trimmed.startsWith("<") && trimmed.endsWith(">")) ||
    trimmed.startsWith("change_this_to_")
  ) {
    return ""
  }
  return trimmed
}

function safeSecretEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false
  const providedBuf = Buffer.from(provided, "utf8")
  const expectedBuf = Buffer.from(expected, "utf8")
  if (providedBuf.length !== expectedBuf.length) return false
  return timingSafeEqual(providedBuf, expectedBuf)
}

function extractDirectCallbackSecret(request: NextRequest): string[] {
  const candidates: string[] = []
  const customHeaderName = process.env.AFRIMONEY_CALLBACK_HEADER_NAME?.trim()
  if (customHeaderName) {
    const val = request.headers.get(customHeaderName)?.trim()
    if (val) candidates.push(val)
  }

  const defaultHeader = request.headers.get("x-callback-secret")?.trim()
  if (defaultHeader) candidates.push(defaultHeader)

  const callbackSecretHeader = request.headers.get("callback-secret")?.trim()
  if (callbackSecretHeader) candidates.push(callbackSecretHeader)

  const authHeader = request.headers.get("authorization")?.trim()
  if (authHeader) {
    candidates.push(authHeader.replace(/^Bearer\s+/i, "").trim())
  }

  return candidates
}

async function extractCallbackBody(
  request: NextRequest
): Promise<{ body: any | null; rawPreview: string | null }> {
  const rawText = await request.text().catch(() => "")
  const trimmed = rawText.trim()
  if (trimmed) {
    try {
      return { body: JSON.parse(trimmed), rawPreview: null }
    } catch {
      const contentType = request.headers.get("content-type") || ""
      if (contentType.includes("application/x-www-form-urlencoded") || trimmed.includes("=")) {
        const params = new URLSearchParams(trimmed)
        const obj: Record<string, string> = {}
        params.forEach((value, key) => {
          if (!RESERVED_CALLBACK_QUERY_KEYS.has(key.toLowerCase())) {
            obj[key] = value
          }
        })
        if (Object.keys(obj).length > 0) return { body: obj, rawPreview: null }
      }
      return {
        body: null,
        rawPreview: trimmed
          .replace(/(secret|token|password|mpin)=([^&\s]+)/gi, "$1=[REDACTED]")
          .slice(0, 200),
      }
    }
  }

  // Fallback to URL query params only if gateway sends actual payload params (ignore wallet/secret)
  const { searchParams } = new URL(request.url)
  const queryObj: Record<string, string> = {}
  searchParams.forEach((value, key) => {
    if (!RESERVED_CALLBACK_QUERY_KEYS.has(key.toLowerCase())) {
      queryObj[key] = value
    }
  })
  return {
    body: Object.keys(queryObj).length > 0 ? queryObj : null,
    rawPreview: null,
  }
}

function normalizePhoneTail(phone?: string | null): string {
  const digits = (phone || "").replace(/\D/g, "")
  return digits.length >= 8 ? digits.slice(-8) : digits
}

function toAccountBucket(role: AfriMoneyWalletRole): PlatformAccountBucket {
  return role === "GENERAL"
    ? PlatformAccountBucket.GENERAL
    : role === "PRIVATE"
    ? PlatformAccountBucket.PRIVATE
    : role === "DELIVERY"
    ? PlatformAccountBucket.DELIVERY
    : PlatformAccountBucket.MAIN
}

async function verifyCallbackWithStatusApi(params: {
  transactionId: string
  ftxnId: string
  callbackOutcome: AfriMoneyOutcome
  walletRole: AfriMoneyWalletRole
  section: "ORDER" | "FOOD_ORDER" | "HOTEL_BOOKING" | "SELLER_AD" | "SUBSCRIPTION"
  entityId: string
  entityRef: string | null
  userId?: string | null
  fallbackAmount?: number | null
  fallbackPhone?: string | null
}): Promise<{
  verifiedOutcome: AfriMoneyOutcome
  resolvedTxnId: string | null
  resolvedFtxnId: string | null
  resolvedAmount: number | null
  resolvedPhone: string | null
  rawStatus: string | null
  deferred: boolean
  enquiryPayload?: any
}> {
  const shouldVerify = process.env.AFRIMONEY_CALLBACK_VERIFY_STATUS !== "false"
  const strictVerify = process.env.AFRIMONEY_CALLBACK_STRICT_VERIFY !== "false"

  if (!shouldVerify || (!params.transactionId && !params.ftxnId)) {
    return {
      verifiedOutcome: params.callbackOutcome,
      resolvedTxnId: params.transactionId || null,
      resolvedFtxnId: params.ftxnId || null,
      resolvedAmount: params.fallbackAmount ?? null,
      resolvedPhone: params.fallbackPhone ?? null,
      rawStatus: null,
      deferred: false,
    }
  }

  const walletConfig = getAfriMoneyConfig(params.walletRole)
  const bucket = toAccountBucket(params.walletRole)
  const merchantWallet = getAfriMoneyBucketMsisdn(params.walletRole)
  const startedAt = Date.now()

  try {
    let enquiry = await queryAfriMoneyPaymentStatus(
      {
        afriTxnId: params.transactionId || null,
        afriFtxnId: params.ftxnId || null,
        preferTxnId: Boolean(params.transactionId),
      },
      walletConfig
    )

    if (!enquiry.parsed.hasTransactionRecord && params.transactionId) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      enquiry = await queryAfriMoneyPaymentStatus(
        {
          afriTxnId: params.transactionId,
          afriFtxnId: params.ftxnId || null,
          preferTxnId: true,
        },
        walletConfig
      )
    }

    const durationMs = Date.now() - startedAt
    const parsedEnq = enquiry.parsed

    await logPaymentEvent({
      paymentSection: params.section,
      entityId: params.entityId,
      entityRef: params.entityRef,
      orderId: params.section === "ORDER" ? params.entityId : undefined,
      foodOrderId: params.section === "FOOD_ORDER" ? params.entityId : undefined,
      hotelBookingId: params.section === "HOTEL_BOOKING" ? params.entityId : undefined,
      sellerAdId: params.section === "SELLER_AD" ? params.entityId : undefined,
      subscriptionPurchaseId: params.section === "SUBSCRIPTION" ? params.entityId : undefined,
      userId: params.userId || null,
      gateway: "AFRIMONEY",
      merchantWallet,
      accountBucket: bucket,
      eventType: "POLL_CHECK",
      status: parsedEnq.hasTransactionRecord ? parsedEnq.outcome : "UNCONFIRMED",
      source: "AfriMoney Callback Status Check",
      channel: "CALLBACK",
      amount: parsedEnq.amount ?? params.fallbackAmount ?? null,
      payerPhone: parsedEnq.payerMsisdn || params.fallbackPhone || null,
      gatewayTxnId: parsedEnq.txnId || params.transactionId || null,
      gatewayFtxnId: parsedEnq.ftxnId || params.ftxnId || null,
      gatewayStatusCode: parsedEnq.apiTxnStatus || parsedEnq.rawStatus || null,
      durationMs,
      message: parsedEnq.hasTransactionRecord
        ? `Status API confirmed callback via ${enquiry.matchedBy}: ${parsedEnq.outcome}`
        : `Status API did not return a record (${parsedEnq.apiMessage || "888803/empty"})`,
      responsePayload: enquiry.raw,
    })

    if (parsedEnq.hasTransactionRecord) {
      return {
        verifiedOutcome: parsedEnq.outcome,
        resolvedTxnId: parsedEnq.txnId || params.transactionId || null,
        resolvedFtxnId: parsedEnq.ftxnId || params.ftxnId || null,
        resolvedAmount: parsedEnq.amount ?? params.fallbackAmount ?? null,
        resolvedPhone: parsedEnq.payerMsisdn || params.fallbackPhone || null,
        rawStatus: parsedEnq.apiTxnStatus || parsedEnq.rawStatus || null,
        deferred: parsedEnq.outcome === "PENDING" && params.callbackOutcome !== "PENDING",
        enquiryPayload: enquiry.raw,
      }
    }

    if (strictVerify && (params.callbackOutcome === "COMPLETED" || params.callbackOutcome === "FAILED")) {
      return {
        verifiedOutcome: "PENDING",
        resolvedTxnId: params.transactionId || null,
        resolvedFtxnId: params.ftxnId || null,
        resolvedAmount: params.fallbackAmount ?? null,
        resolvedPhone: params.fallbackPhone ?? null,
        rawStatus: parsedEnq.apiTxnStatus || parsedEnq.rawStatus || null,
        deferred: true,
        enquiryPayload: enquiry.raw,
      }
    }

    return {
      verifiedOutcome: params.callbackOutcome,
      resolvedTxnId: params.transactionId || null,
      resolvedFtxnId: params.ftxnId || null,
      resolvedAmount: params.fallbackAmount ?? null,
      resolvedPhone: params.fallbackPhone ?? null,
      rawStatus: null,
      deferred: false,
      enquiryPayload: enquiry.raw,
    }
  } catch (err: any) {
    await logPaymentEvent({
      paymentSection: params.section,
      entityId: params.entityId,
      entityRef: params.entityRef,
      orderId: params.section === "ORDER" ? params.entityId : undefined,
      foodOrderId: params.section === "FOOD_ORDER" ? params.entityId : undefined,
      hotelBookingId: params.section === "HOTEL_BOOKING" ? params.entityId : undefined,
      sellerAdId: params.section === "SELLER_AD" ? params.entityId : undefined,
      subscriptionPurchaseId: params.section === "SUBSCRIPTION" ? params.entityId : undefined,
      userId: params.userId || null,
      gateway: "AFRIMONEY",
      merchantWallet,
      accountBucket: bucket,
      eventType: "POLL_CHECK",
      status: "ERROR",
      source: "AfriMoney Callback Status Check",
      channel: "CALLBACK",
      amount: params.fallbackAmount ?? null,
      payerPhone: params.fallbackPhone || null,
      gatewayTxnId: params.transactionId || null,
      gatewayFtxnId: params.ftxnId || null,
      durationMs: Date.now() - startedAt,
      errorReason: err?.message || "Callback status API verification failed",
    })

    if (strictVerify && (params.callbackOutcome === "COMPLETED" || params.callbackOutcome === "FAILED")) {
      return {
        verifiedOutcome: "PENDING",
        resolvedTxnId: params.transactionId || null,
        resolvedFtxnId: params.ftxnId || null,
        resolvedAmount: params.fallbackAmount ?? null,
        resolvedPhone: params.fallbackPhone ?? null,
        rawStatus: null,
        deferred: true,
      }
    }

    return {
      verifiedOutcome: params.callbackOutcome,
      resolvedTxnId: params.transactionId || null,
      resolvedFtxnId: params.ftxnId || null,
      resolvedAmount: params.fallbackAmount ?? null,
      resolvedPhone: params.fallbackPhone ?? null,
      rawStatus: null,
      deferred: false,
    }
  }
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
  onDeferred?: () => void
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
    onDeferred,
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

  const generalWallet = getAfriMoneyBucketMsisdn("GENERAL")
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

  const legacyMeta = {
    legacySubscriptionTable: sellerType,
    sellerOwnerId: sub[ownerField],
    planId: sub.planId,
  }

  await logPaymentEvent({
    paymentSection: "SUBSCRIPTION",
    entityId: sub.id,
    entityRef: sub.planId || sub.id,
    gateway: "AFRIMONEY",
    merchantWallet: generalWallet,
    accountBucket: PlatformAccountBucket.GENERAL,
    eventType: "CALLBACK_RECEIVED",
    status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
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

  if (!isSuccess && !isFailed) {
    return categoryLabel
  }

  const verified = await verifyCallbackWithStatusApi({
    transactionId,
    ftxnId: ftxnId || sub.afriFtxnId || "",
    callbackOutcome: isSuccess ? "COMPLETED" : "FAILED",
    walletRole: "GENERAL",
    section: "SUBSCRIPTION",
    entityId: sub.id,
    entityRef: sub.planId || sub.id,
    fallbackAmount: amount ?? sub.paidPrice,
    fallbackPhone: payerMsisdn || sub.afriMsisdn,
  })

  if (verified.deferred || verified.verifiedOutcome === "PENDING") {
    onDeferred?.()
    if (transactionId) {
      await updateSub({
        afriTxnId: transactionId || sub.afriTxnId,
        afriFtxnId: ftxnId || sub.afriFtxnId,
        afriMsisdn: payerMsisdn || sub.afriMsisdn,
      }).catch(() => null)
    }
    return categoryLabel
  }

  const finalTxn = verified.resolvedTxnId || transactionId || sub.afriTxnId
  const finalFtxn = verified.resolvedFtxnId || ftxnId || sub.afriFtxnId
  const finalPhone = verified.resolvedPhone || payerMsisdn || sub.afriMsisdn
  const finalAmount = verified.resolvedAmount ?? amount ?? sub.paidPrice
  const finalRawStatus = verified.rawStatus || rawStatus || null

  if (verified.verifiedOutcome === "COMPLETED") {
    const alreadyActivatedSameTxn = Boolean(
      sub.status === "ACTIVE" &&
        ((finalTxn && sub.afriTxnId === finalTxn) ||
          (finalFtxn && sub.afriFtxnId === finalFtxn))
    )
    if (alreadyActivatedSameTxn) {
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
      latestTransactionId: finalTxn || sub.latestTransactionId,
      afriTxnId: finalTxn,
      afriFtxnId: finalFtxn,
      afriMsisdn: finalPhone,
      paidPrice: finalAmount,
      paidAt: sub.paidAt || now,
      currentPeriodStart: sub.currentPeriodStart || now,
      currentPeriodEnd: periodEnd,
    })

    if ((finalAmount || 0) > 0) {
      await recordSubscriptionRevenueSplitTx(prisma, {
        purchaseId: `LEGACY_SUB_${sellerType}_${sub.id}_${finalTxn || finalFtxn || now.getTime()}`,
        subscriptionPurchaseId: null,
        planName: plan?.displayName || plan?.name || sub.id,
        paymentMethod: "AFRIMONEY",
        paidAmount: Number(finalAmount),
        sellerId: sellerType === PlanType.PRODUCT_SERVICE ? sub[ownerField] : null,
        hotelSellerId: sellerType === PlanType.HOTEL ? sub[ownerField] : null,
        restaurantSellerId: sellerType === PlanType.RESTAURANT ? sub[ownerField] : null,
      }).catch((err) => console.warn("[Legacy Sub Split] Error:", err))
    }

    await notifySubscriptionActivated({
      sellerType,
      sellerId: sub[ownerField],
      planName: plan?.displayName || plan?.name || "Subscription",
      status: "ACTIVE",
      periodEnd,
      paymentMethod: "AFRIMONEY",
    })

    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: plan?.displayName || plan?.name || sub.id,
      gateway: "AFRIMONEY",
      merchantWallet: generalWallet,
      accountBucket: PlatformAccountBucket.GENERAL,
      eventType: "COMPLETED",
      status: "COMPLETED",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: finalAmount,
      payerPhone: finalPhone,
      gatewayTxnId: finalTxn,
      gatewayFtxnId: finalFtxn,
      gatewayStatusCode: finalRawStatus,
      message: "Legacy subscription activated via verified AfriMoney callback",
      requestPayload: legacyMeta,
      responsePayload: verified.enquiryPayload || body,
      request,
    })
  } else if (verified.verifiedOutcome === "FAILED") {
    if (sub.status !== "ACTIVE") {
      await updateSub({
        afriTxnId: finalTxn,
        afriFtxnId: finalFtxn,
        afriMsisdn: finalPhone,
      })
    }
    await logPaymentEvent({
      paymentSection: "SUBSCRIPTION",
      entityId: sub.id,
      entityRef: sub.planId || sub.id,
      gateway: "AFRIMONEY",
      merchantWallet: generalWallet,
      accountBucket: PlatformAccountBucket.GENERAL,
      eventType: sub.status === "ACTIVE" ? "CALLBACK_RECEIVED" : "FAILED",
      status: sub.status === "ACTIVE" ? "COMPLETED" : "FAILED",
      previousStatus: sub.status,
      source: "AfriMoney Webhook",
      channel: "CALLBACK",
      amount: finalAmount,
      payerPhone: finalPhone,
      gatewayTxnId: finalTxn,
      gatewayFtxnId: finalFtxn,
      gatewayStatusCode: finalRawStatus,
      errorReason: `AfriMoney callback reported legacy subscription payment failure (${finalRawStatus || "FAILED"})`,
      requestPayload: {
        ...legacyMeta,
        ignoredBecauseAlreadyActive: sub.status === "ACTIVE",
      },
      responsePayload: verified.enquiryPayload || body,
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
  // Callback validation: authenticate either via Nginx-injected X-Bridge-Callback
  // OR directly via AfriMoney's static callback header (X-Callback-Secret / custom header / Bearer).
  // Never require X-Bridge-Key here — X-Bridge-Key only protects outbound requests to AfriMoney.
  const { searchParams } = new URL(request.url)
  const expectedBridgeCallbackSecret = normalizeConfiguredSecret(
    process.env.AFRIMONEY_BRIDGE_CALLBACK_SECRET
  )
  const expectedCallbackSecret = normalizeConfiguredSecret(
    process.env.AFRIMONEY_CALLBACK_SECRET
  )
  const providedBridgeCallbackHeader = request.headers.get("x-bridge-callback")?.trim() || ""
  const directCallbackCandidates = extractDirectCallbackSecret(request)

  const authConfigured = Boolean(expectedBridgeCallbackSecret || expectedCallbackSecret)
  const allowUnauthenticated = process.env.AFRIMONEY_ALLOW_UNAUTHENTICATED_CALLBACKS === "true"
  const authMatched =
    (Boolean(expectedBridgeCallbackSecret) &&
      safeSecretEquals(providedBridgeCallbackHeader, expectedBridgeCallbackSecret)) ||
    (Boolean(expectedCallbackSecret) &&
      directCallbackCandidates.some((candidate) =>
        safeSecretEquals(candidate, expectedCallbackSecret)
      ))

  if ((!authConfigured && !allowUnauthenticated) || (authConfigured && !authMatched)) {
    console.warn("[AfriMoney Callback] Rejected request due to missing or invalid callback secret")
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: "UNMATCHED:AFRIMONEY:UNAUTHORIZED",
      gateway: "AFRIMONEY",
      eventType: "CALLBACK_RECEIVED",
      status: "FAILED",
      source: "AfriMoney Callback Auth",
      channel: "CALLBACK",
      httpStatus: 401,
      errorReason: !authConfigured
        ? "Server callback secret not configured (fail-closed)"
        : "Missing or invalid X-Bridge-Callback / callback secret",
      request,
    })
    return NextResponse.json({ status: 401, message: "Unauthorized" }, { status: 401 })
  }

  const { body, rawPreview } = await extractCallbackBody(request)
  if (!body || typeof body !== "object") {
    console.warn("[AfriMoney Callback] Received non-JSON or empty payload")
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: `UNMATCHED:AFRIMONEY:INVALID_BODY:${Date.now()}`,
      gateway: "AFRIMONEY",
      eventType: "UNMATCHED_CALLBACK",
      status: "FAILED",
      source: "AfriMoney Callback",
      channel: "CALLBACK",
      httpStatus: 400,
      errorReason: "Non-JSON or empty callback payload",
      message: rawPreview ? `Raw preview (redacted): ${rawPreview}` : "Empty request body",
      request,
    })
    return NextResponse.json(
      { status: 400, message: "Invalid payload" },
      { status: 400 }
    )
  }

  const parsed = parseAfriMoneyCallbackPayload(body)
  const ftxnId = parsed.ftxnId || ""
  const transactionId = parsed.txnId || ""
  const rawStatus = parsed.rawStatus
  const callbackOutcome = parsed.outcome
  const isSuccess = callbackOutcome === "COMPLETED"
  const isFailed = callbackOutcome === "FAILED"
  const amount = parsed.amount
  const payerMsisdn = parsed.payerMsisdn || ""

  const queryWalletRaw = searchParams.get("wallet")
  const hintWalletRole = queryWalletRaw ? resolveAfriMoneyWalletRole(queryWalletRaw) : null

  console.log(
    `[AfriMoney Callback] Received notification (ftxnId=${ftxnId || "none"}, txnId=${transactionId || "none"}, outcome=${callbackOutcome}, walletHint=${hintWalletRole || "none"})`
  )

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
  let wasDeferred = false
  let resolvedWalletRole: AfriMoneyWalletRole =
    hintWalletRole ||
    (targetCategory === "AD" || targetCategory === "SUBSCRIPTION" ? "GENERAL" : "MAIN")

  try {
    // Idempotency keyed on transaction_id before doing any status enquiry or state transition
    if (transactionId && (isSuccess || isFailed)) {
      const existingTerminalLog = await prisma.paymentLog
        .findFirst({
          where: {
            gateway: "AFRIMONEY",
            gatewayTxnId: transactionId,
            eventType: isSuccess ? { in: ["COMPLETED", "LATE_RECOVERY"] } : "FAILED",
          },
          select: { id: true, paymentSection: true, entityId: true, entityRef: true },
        })
        .catch(() => null)

      if (existingTerminalLog) {
        return NextResponse.json(
          {
            status: 200,
            message: "Duplicate callback ignored (idempotent)",
            duplicate: true,
            data: {
              ftxn_id: ftxnId || null,
              matchedCategory: existingTerminalLog.paymentSection,
              transaction_id: transactionId,
              status: isSuccess ? "SUCCESS" : "FAILED",
            },
          },
          { status: 200 }
        )
      }
    }

    const prepareVerification = async (opts: {
      section: "ORDER" | "FOOD_ORDER" | "HOTEL_BOOKING" | "SELLER_AD" | "SUBSCRIPTION"
      entityId: string
      entityRef: string | null
      userId?: string | null
      previousStatus: string
      defaultRole: AfriMoneyWalletRole
      storedWallet?: string | null
      fallbackAmount: number
      fallbackPhone?: string | null
      storedTxnId?: string | null
      storedFtxnId?: string | null
    }) => {
      const role = resolveAfriMoneyWalletRole(opts.storedWallet || hintWalletRole || opts.defaultRole)
      resolvedWalletRole = role
      const bucket = toAccountBucket(role)
      const merchantWallet = getAfriMoneyBucketMsisdn(role)

      await logPaymentEvent({
        paymentSection: opts.section,
        entityId: opts.entityId,
        entityRef: opts.entityRef,
        orderId: opts.section === "ORDER" ? opts.entityId : undefined,
        foodOrderId: opts.section === "FOOD_ORDER" ? opts.entityId : undefined,
        hotelBookingId: opts.section === "HOTEL_BOOKING" ? opts.entityId : undefined,
        sellerAdId: opts.section === "SELLER_AD" ? opts.entityId : undefined,
        subscriptionPurchaseId: opts.section === "SUBSCRIPTION" ? opts.entityId : undefined,
        userId: opts.userId || null,
        gateway: "AFRIMONEY",
        merchantWallet,
        accountBucket: bucket,
        eventType: "CALLBACK_RECEIVED",
        status: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : rawStatus || "RECEIVED",
        previousStatus: opts.previousStatus,
        source: "AfriMoney Callback",
        channel: "CALLBACK",
        amount: amount ?? opts.fallbackAmount,
        payerPhone: payerMsisdn || opts.fallbackPhone || null,
        gatewayTxnId: transactionId || opts.storedTxnId || null,
        gatewayFtxnId: ftxnId || opts.storedFtxnId || null,
        gatewayStatusCode: rawStatus || null,
        message: `AfriMoney callback received for ${opts.section} ${opts.entityRef || opts.entityId} (${rawStatus || "unknown"})`,
        responsePayload: body,
        request,
      })

      if (!isSuccess && !isFailed) {
        return { action: "NONE" as const, role, bucket, merchantWallet }
      }

      const verified = await verifyCallbackWithStatusApi({
        transactionId,
        ftxnId: ftxnId || opts.storedFtxnId || "",
        callbackOutcome,
        walletRole: role,
        section: opts.section,
        entityId: opts.entityId,
        entityRef: opts.entityRef,
        userId: opts.userId,
        fallbackAmount: amount ?? opts.fallbackAmount,
        fallbackPhone: payerMsisdn || opts.fallbackPhone || null,
      })

      return {
        action:
          verified.deferred || verified.verifiedOutcome === "PENDING"
            ? ("DEFER" as const)
            : (verified.verifiedOutcome as "COMPLETED" | "FAILED"),
        verified,
        role,
        bucket,
        merchantWallet,
      }
    }

    const processFoodOrderMatch = async (foodOrder: any) => {
      matchedCategory = "FOOD_ORDER"
      console.log(`[AfriMoney Callback] Matched Food Order ${foodOrder.orderNumber} (id: ${foodOrder.id})`)
      const prep = await prepareVerification({
        section: "FOOD_ORDER",
        entityId: foodOrder.id,
        entityRef: foodOrder.orderNumber,
        userId: foodOrder.customerId,
        previousStatus: foodOrder.paymentStatus,
        defaultRole: "MAIN",
        storedWallet: foodOrder.afriMerchantWallet,
        fallbackAmount: foodOrder.totalAmount,
        fallbackPhone: foodOrder.afriMsisdn,
        storedTxnId: foodOrder.afriTxnId,
        storedFtxnId: foodOrder.afriFtxnId,
      })
      if (prep.action === "DEFER") {
        wasDeferred = true
        if (transactionId || !foodOrder.afriMerchantWallet) {
          await prisma.foodOrder.update({
            where: { id: foodOrder.id },
            data: {
              afriTxnId: transactionId || foodOrder.afriTxnId,
              afriMerchantWallet: foodOrder.afriMerchantWallet || prep.merchantWallet,
              accountBucket: foodOrder.accountBucket || prep.bucket,
            },
          }).catch(() => null)
        }
      } else if (prep.action === "COMPLETED" || prep.action === "FAILED") {
        await reconcileFoodOrderPayment(foodOrder.id, {
          outcome: prep.action,
          method: "AFRIMONEY",
          txnId: prep.verified.resolvedTxnId || null,
          ftxnId: prep.verified.resolvedFtxnId || null,
          payerMsisdn: prep.verified.resolvedPhone || null,
          amount: prep.verified.resolvedAmount,
          sourceLabel: "AfriMoney Webhook",
          channel: "CALLBACK",
          gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
          rawMetadata: prep.verified.enquiryPayload || body,
        })
      }
    }

    const processAdMatch = async (ad: any) => {
      matchedCategory = "SELLER_AD"
      console.log(`[AfriMoney Callback] Matched SellerAd ${ad.id}`)
      const adAmount = amount ?? (ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget))
      const prep = await prepareVerification({
        section: "SELLER_AD",
        entityId: ad.id,
        entityRef: ad.title || ad.id,
        userId: ad.customerUserId || null,
        previousStatus: ad.paymentStatus,
        defaultRole: "GENERAL",
        storedWallet: ad.afriMerchantWallet,
        fallbackAmount: adAmount,
        fallbackPhone: ad.afriMsisdn,
        storedTxnId: ad.afriTxnId,
        storedFtxnId: ad.afriFtxnId,
      })
      if (prep.action === "DEFER") {
        wasDeferred = true
        if (transactionId || !ad.afriMerchantWallet) {
          await prisma.sellerAd.update({
            where: { id: ad.id },
            data: {
              afriTxnId: transactionId || ad.afriTxnId,
              afriMerchantWallet: ad.afriMerchantWallet || prep.merchantWallet,
              accountBucket: ad.accountBucket || prep.bucket,
            },
          }).catch(() => null)
        }
      } else if (prep.action === "COMPLETED") {
        const finalTxn = prep.verified.resolvedTxnId || ad.afriTxnId
        const finalFtxn = prep.verified.resolvedFtxnId || ad.afriFtxnId
        const finalPhone = prep.verified.resolvedPhone || ad.afriMsisdn
        const transitioned = await prisma.sellerAd.updateMany({
          where: { id: ad.id, paymentStatus: { not: "COMPLETED" } },
          data: {
            paymentStatus: "COMPLETED",
            paymentMethod: "AFRIMONEY",
            paidAt: ad.paidAt || new Date(),
            afriTxnId: finalTxn,
            afriFtxnId: finalFtxn,
            afriMsisdn: finalPhone,
            afriMerchantWallet: ad.afriMerchantWallet || prep.merchantWallet,
            accountBucket: ad.accountBucket || prep.bucket,
          },
        })
        if (transitioned.count > 0) {
          await notifySellerAdEvent({ adId: ad.id, event: "PAYMENT_COMPLETED" })
          await recordSellerAdSplitTx(prisma, {
            sellerAdId: ad.id,
            title: ad.title,
            paymentMethod: "AFRIMONEY",
            payableAmount: prep.verified.resolvedAmount ?? adAmount,
            sellerId: ad.sellerId,
            hotelSellerId: ad.hotelSellerId,
            restaurantSellerId: ad.restaurantSellerId,
          }).catch((splitErr) => console.warn("[Callback Ad Split] Error:", splitErr))
          await logPaymentEvent({
            paymentSection: "SELLER_AD",
            entityId: ad.id,
            entityRef: ad.title || ad.id,
            sellerAdId: ad.id,
            userId: ad.customerUserId || null,
            gateway: "AFRIMONEY",
            merchantWallet: prep.merchantWallet,
            accountBucket: prep.bucket,
            eventType: "COMPLETED",
            status: "COMPLETED",
            previousStatus: ad.paymentStatus,
            source: "AfriMoney Webhook",
            channel: "CALLBACK",
            amount: prep.verified.resolvedAmount ?? adAmount,
            payerPhone: finalPhone,
            gatewayTxnId: finalTxn,
            gatewayFtxnId: finalFtxn,
            gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
            message: `SellerAd ${ad.id} payment completed via verified AfriMoney callback`,
            responsePayload: prep.verified.enquiryPayload || body,
            request,
          })
        }
      } else if (prep.action === "FAILED") {
        const finalTxn = prep.verified.resolvedTxnId || ad.afriTxnId
        const finalFtxn = prep.verified.resolvedFtxnId || ad.afriFtxnId
        const finalPhone = prep.verified.resolvedPhone || ad.afriMsisdn
        const transitionedFail = await prisma.sellerAd.updateMany({
          where: { id: ad.id, paymentStatus: "PENDING" },
          data: {
            paymentStatus: "FAILED",
            paymentMethod: "AFRIMONEY",
            afriTxnId: finalTxn,
            afriFtxnId: finalFtxn,
            afriMsisdn: finalPhone,
            afriMerchantWallet: ad.afriMerchantWallet || prep.merchantWallet,
            accountBucket: ad.accountBucket || prep.bucket,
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
            gateway: "AFRIMONEY",
            merchantWallet: prep.merchantWallet,
            accountBucket: prep.bucket,
            eventType: "FAILED",
            status: "FAILED",
            previousStatus: ad.paymentStatus,
            source: "AfriMoney Webhook",
            channel: "CALLBACK",
            amount: prep.verified.resolvedAmount ?? adAmount,
            payerPhone: finalPhone,
            gatewayTxnId: finalTxn,
            gatewayFtxnId: finalFtxn,
            gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
            errorReason: `AfriMoney callback reported failure (${rawStatus || "FAILED"})`,
            responsePayload: prep.verified.enquiryPayload || body,
            request,
          })
        }
      }
    }

    const processHotelMatch = async (booking: any) => {
      matchedCategory = "HOTEL_BOOKING"
      console.log(`[AfriMoney Callback] Matched Hotel Booking (id: ${booking.id})`)
      const prep = await prepareVerification({
        section: "HOTEL_BOOKING",
        entityId: booking.id,
        entityRef: booking.id,
        userId: booking.userId,
        previousStatus: booking.paymentStatus,
        defaultRole: "MAIN",
        storedWallet: booking.afriMerchantWallet,
        fallbackAmount: booking.totalPrice,
        fallbackPhone: booking.afriMsisdn,
        storedTxnId: booking.afriTxnId,
        storedFtxnId: booking.afriFtxnId,
      })
      if (prep.action === "DEFER") {
        wasDeferred = true
        if (transactionId || !booking.afriMerchantWallet) {
          await prisma.hotelBooking.update({
            where: { id: booking.id },
            data: {
              afriTxnId: transactionId || booking.afriTxnId,
              afriMerchantWallet: booking.afriMerchantWallet || prep.merchantWallet,
              accountBucket: booking.accountBucket || prep.bucket,
            },
          }).catch(() => null)
        }
      } else if (prep.action === "COMPLETED" || prep.action === "FAILED") {
        await reconcileHotelBookingPayment(booking.id, {
          outcome: prep.action,
          method: "AFRIMONEY",
          txnId: prep.verified.resolvedTxnId || null,
          ftxnId: prep.verified.resolvedFtxnId || null,
          payerMsisdn: prep.verified.resolvedPhone || null,
          amount: prep.verified.resolvedAmount,
          sourceLabel: "AfriMoney Webhook",
          channel: "CALLBACK",
          gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
          rawMetadata: prep.verified.enquiryPayload || body,
        })
      }
    }

    const processSubscriptionMatch = async (purchase: any) => {
      matchedCategory = "SELLER_SUBSCRIPTION_PURCHASE"
      console.log(`[AfriMoney Callback] Matched SubscriptionPurchase ${purchase.id}`)
      const prep = await prepareVerification({
        section: "SUBSCRIPTION",
        entityId: purchase.id,
        entityRef: purchase.plan?.name || purchase.id,
        previousStatus: purchase.status,
        defaultRole: "GENERAL",
        storedWallet: purchase.afriMerchantWallet,
        fallbackAmount: purchase.paidPrice ?? purchase.price,
        fallbackPhone: purchase.afriMsisdn,
        storedTxnId: purchase.afriTxnId,
        storedFtxnId: purchase.afriFtxnId,
      })
      if (prep.action === "DEFER") {
        wasDeferred = true
        if (transactionId || !purchase.afriMerchantWallet) {
          await prisma.subscriptionPurchase.update({
            where: { id: purchase.id },
            data: {
              afriTxnId: transactionId || purchase.afriTxnId,
              afriMerchantWallet: purchase.afriMerchantWallet || prep.merchantWallet,
              accountBucket: purchase.accountBucket || prep.bucket,
            },
          }).catch(() => null)
        }
      } else if (prep.action === "COMPLETED") {
        const finalTxn = prep.verified.resolvedTxnId || purchase.afriTxnId
        const finalFtxn = prep.verified.resolvedFtxnId || purchase.afriFtxnId
        const finalPhone = prep.verified.resolvedPhone || purchase.afriMsisdn
        await activateOrQueuePurchase({
          purchaseId: purchase.id,
          sellerType: purchase.sellerType,
          sellerId: purchase.sellerId,
          hotelSellerId: purchase.hotelSellerId,
          restaurantSellerId: purchase.restaurantSellerId,
          planId: purchase.planId,
          durationDays: purchase.durationDays,
          price: purchase.price,
          paidPrice: prep.verified.resolvedAmount ?? purchase.paidPrice,
          discountAmount: purchase.discountAmount,
          couponCode: purchase.couponCode,
          paymentMethod: "AFRIMONEY",
          afriTxnId: finalTxn,
          afriFtxnId: finalFtxn,
          afriMsisdn: finalPhone,
          paidAt: new Date(),
        })
      } else if (prep.action === "FAILED") {
        const finalTxn = prep.verified.resolvedTxnId || purchase.afriTxnId
        const finalFtxn = prep.verified.resolvedFtxnId || purchase.afriFtxnId
        const finalPhone = prep.verified.resolvedPhone || purchase.afriMsisdn
        const transitionedFail = await prisma.subscriptionPurchase.updateMany({
          where: { id: purchase.id, status: "PENDING_PAYMENT" },
          data: {
            status: "FAILED",
            afriTxnId: finalTxn,
            afriFtxnId: finalFtxn,
            afriMsisdn: finalPhone,
            afriMerchantWallet: purchase.afriMerchantWallet || prep.merchantWallet,
            accountBucket: purchase.accountBucket || prep.bucket,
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
            merchantWallet: prep.merchantWallet,
            accountBucket: prep.bucket,
            eventType: "FAILED",
            status: "FAILED",
            previousStatus: purchase.status,
            source: "AfriMoney Webhook",
            channel: "CALLBACK",
            amount: prep.verified.resolvedAmount ?? purchase.paidPrice ?? purchase.price,
            payerPhone: finalPhone,
            gatewayTxnId: finalTxn,
            gatewayFtxnId: finalFtxn,
            gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
            errorReason: `AfriMoney callback reported subscription payment failure (${rawStatus || "FAILED"})`,
            responsePayload: prep.verified.enquiryPayload || body,
            request,
          })
        }
      }
    }

    const processOrderMatch = async (order: any) => {
      matchedCategory = "PRODUCT_OR_SERVICE_ORDER"
      console.log(`[AfriMoney Callback] Matched Product/Service Order ${order.orderNumber} (id: ${order.id})`)
      const prep = await prepareVerification({
        section: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        userId: order.customerId,
        previousStatus: order.paymentStatus,
        defaultRole: "MAIN",
        storedWallet: order.afriMerchantWallet,
        fallbackAmount: order.totalAmount,
        fallbackPhone: order.afriMsisdn,
        storedTxnId: order.afriTxnId,
        storedFtxnId: order.afriFtxnId,
      })
      if (prep.action === "DEFER") {
        wasDeferred = true
        if (transactionId || !order.afriMerchantWallet) {
          await prisma.order.update({
            where: { id: order.id },
            data: {
              afriTxnId: transactionId || order.afriTxnId,
              afriMerchantWallet: order.afriMerchantWallet || prep.merchantWallet,
              accountBucket: order.accountBucket || prep.bucket,
            },
          }).catch(() => null)
        }
      } else if (prep.action === "COMPLETED" || prep.action === "FAILED") {
        await reconcileOrderPayment(order.id, {
          outcome: prep.action,
          method: "AFRIMONEY",
          txnId: prep.verified.resolvedTxnId || null,
          ftxnId: prep.verified.resolvedFtxnId || null,
          payerMsisdn: prep.verified.resolvedPhone || null,
          amount: prep.verified.resolvedAmount,
          sourceLabel: "AfriMoney Webhook",
          channel: "CALLBACK",
          gatewayStatusCode: prep.verified.rawStatus || rawStatus || null,
          rawMetadata: prep.verified.enquiryPayload || body,
        })
      }
    }

    if (ftxnId || transactionId) {
      // 1. FOOD / RESTAURANT ORDERS
      if (targetCategory === "FOOD" || targetCategory === "AUTO") {
        const foodConditions: any[] = []
        if (cleanId) foodConditions.push({ id: cleanId }, { orderNumber: cleanId })
        if (ftxnId) foodConditions.push({ orderNumber: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        if (transactionId) foodConditions.push({ afriTxnId: transactionId })

        const foodOrder =
          foodConditions.length > 0
            ? await prisma.foodOrder.findFirst({ where: { OR: foodConditions } })
            : null
        if (foodOrder) await processFoodOrderMatch(foodOrder)
      }

      // 2. SELLER ADS
      if (!matchedCategory && (targetCategory === "AD" || targetCategory === "AUTO")) {
        const adConditions: any[] = []
        if (cleanId) {
          const baseAdId = cleanId.split("_")[0]
          adConditions.push({ id: cleanId }, { afriTxnId: cleanId }, { flotOrderId: cleanId })
          if (baseAdId && baseAdId !== cleanId) adConditions.push({ id: baseAdId })
        }
        if (ftxnId) adConditions.push({ afriFtxnId: ftxnId }, { afriTxnId: ftxnId }, { flotOrderId: ftxnId })
        if (transactionId) adConditions.push({ afriTxnId: transactionId })

        const ad =
          adConditions.length > 0
            ? await prisma.sellerAd.findFirst({ where: { OR: adConditions } }).catch(() => null)
            : null
        if (ad) await processAdMatch(ad)
      }

      // 3. HOTEL ROOM BOOKINGS
      if (!matchedCategory && (targetCategory === "HOTEL" || targetCategory === "AUTO")) {
        const hotelConditions: any[] = []
        if (cleanId) hotelConditions.push({ id: cleanId })
        if (ftxnId) hotelConditions.push({ id: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        if (transactionId) hotelConditions.push({ afriTxnId: transactionId })

        const booking =
          hotelConditions.length > 0
            ? await prisma.hotelBooking.findFirst({ where: { OR: hotelConditions } }).catch(() => null)
            : null
        if (booking) await processHotelMatch(booking)
      }

      // 4. SELLER SUBSCRIPTIONS
      if (!matchedCategory && (targetCategory === "SUBSCRIPTION" || targetCategory === "AUTO")) {
        const purchaseConditions: any[] = []
        if (cleanId) {
          const basePurchaseId = cleanId.split("_")[0]
          purchaseConditions.push({ id: cleanId }, { afriFtxnId: cleanId })
          if (basePurchaseId && basePurchaseId !== cleanId) purchaseConditions.push({ id: basePurchaseId })
        }
        if (ftxnId) purchaseConditions.push({ id: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        if (transactionId) purchaseConditions.push({ afriTxnId: transactionId })

        const purchase =
          purchaseConditions.length > 0
            ? await prisma.subscriptionPurchase
                .findFirst({ where: { OR: purchaseConditions }, include: { plan: true } })
                .catch(() => null)
            : null
        if (purchase) await processSubscriptionMatch(purchase)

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
            onDeferred: () => {
              wasDeferred = true
            },
          })
        }
      }

      // 5. PRODUCT & SERVICE ORDERS
      if (!matchedCategory && (targetCategory === "PRODUCT_SERVICE" || targetCategory === "AUTO")) {
        const orderConditions: any[] = []
        if (cleanId) orderConditions.push({ id: cleanId }, { orderNumber: cleanId })
        if (ftxnId) orderConditions.push({ orderNumber: ftxnId }, { afriFtxnId: ftxnId }, { afriTxnId: ftxnId })
        if (transactionId) orderConditions.push({ afriTxnId: transactionId })

        const order =
          orderConditions.length > 0
            ? await prisma.order.findFirst({ where: { OR: orderConditions } })
            : null
        if (order) await processOrderMatch(order)
      }

      // 6. SCOPED FORMAT B FALLBACK (MMTransactionID + SenderMSISDN + Amount in last 30 mins)
      if (!matchedCategory && payerMsisdn && amount != null) {
        const tail = normalizePhoneTail(payerMsisdn)
        if (tail.length >= 7) {
          const recentCutoff = new Date(Date.now() - 30 * 60 * 1000)
          const candidates: Array<{ kind: string; record: any }> = []

          if (hintWalletRole !== "GENERAL") {
            const [orders, foods, hotels] = await Promise.all([
              prisma.order.findMany({
                where: { paymentMethod: "AFRIMONEY", paymentStatus: "PENDING", createdAt: { gte: recentCutoff } },
                take: 25,
              }),
              prisma.foodOrder.findMany({
                where: { paymentMethod: "AFRIMONEY", paymentStatus: "PENDING", createdAt: { gte: recentCutoff } },
                take: 25,
              }),
              prisma.hotelBooking.findMany({
                where: { paymentMethod: "AFRIMONEY", paymentStatus: "PENDING", createdAt: { gte: recentCutoff } },
                take: 25,
              }),
            ])
            for (const o of orders) {
              if (normalizePhoneTail(o.afriMsisdn) === tail && Math.abs(o.totalAmount - amount) <= 0.01) {
                candidates.push({ kind: "ORDER", record: o })
              }
            }
            for (const f of foods) {
              if (normalizePhoneTail(f.afriMsisdn) === tail && Math.abs(f.totalAmount - amount) <= 0.01) {
                candidates.push({ kind: "FOOD", record: f })
              }
            }
            for (const h of hotels) {
              if (normalizePhoneTail(h.afriMsisdn) === tail && Math.abs(h.totalPrice - amount) <= 0.01) {
                candidates.push({ kind: "HOTEL", record: h })
              }
            }
          }

          if (hintWalletRole !== "MAIN") {
            const [ads, subs] = await Promise.all([
              prisma.sellerAd.findMany({
                where: { paymentMethod: "AFRIMONEY", paymentStatus: "PENDING", createdAt: { gte: recentCutoff } },
                take: 25,
              }),
              prisma.subscriptionPurchase.findMany({
                where: { paymentMethod: "AFRIMONEY", status: "PENDING_PAYMENT", createdAt: { gte: recentCutoff } },
                include: { plan: true },
                take: 25,
              }),
            ])
            for (const a of ads) {
              const adAmt = a.payableAmount != null ? Number(a.payableAmount) : Number(a.totalBudget)
              if (normalizePhoneTail(a.afriMsisdn) === tail && Math.abs(adAmt - amount) <= 0.01) {
                candidates.push({ kind: "AD", record: a })
              }
            }
            for (const s of subs) {
              const subAmt = s.paidPrice ?? s.price
              if (normalizePhoneTail(s.afriMsisdn) === tail && Math.abs(subAmt - amount) <= 0.01) {
                candidates.push({ kind: "SUB", record: s })
              }
            }
          }

          if (candidates.length === 1) {
            const single = candidates[0]
            if (single.kind === "ORDER") await processOrderMatch(single.record)
            else if (single.kind === "FOOD") await processFoodOrderMatch(single.record)
            else if (single.kind === "HOTEL") await processHotelMatch(single.record)
            else if (single.kind === "AD") await processAdMatch(single.record)
            else if (single.kind === "SUB") await processSubscriptionMatch(single.record)
          } else if (candidates.length > 1) {
            console.warn(
              `[AfriMoney Callback] Format B fallback found ${candidates.length} ambiguous pending candidates; skipping auto-credit`
            )
          }
        }
      }

      if (!matchedCategory) {
        const unmatchedWallet = getAfriMoneyBucketMsisdn(resolvedWalletRole)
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
          merchantWallet: unmatchedWallet,
          accountBucket: toAccountBucket(resolvedWalletRole),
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
          status: wasDeferred
            ? "PENDING_VERIFICATION"
            : isSuccess
            ? "SUCCESS"
            : isFailed
            ? "FAILED"
            : rawStatus,
          payer_msisdn: payerMsisdn,
        },
      },
      { status: 200 }
    )
  } catch (error: any) {
    console.error("[AfriMoney Callback] Internal processing error:", error)
    // Return 500 on unexpected transient DB/network errors so AfriMoney/bridge can retry delivery
    return NextResponse.json(
      {
        status: 500,
        message: "Callback encountered internal error; please retry",
        error: error?.message || String(error),
      },
      { status: 500 }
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
