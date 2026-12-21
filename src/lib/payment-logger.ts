import {
  PaymentGateway,
  PaymentLogEventType,
  PaymentSection,
  PlatformAccountBucket,
  Prisma,
} from "@prisma/client"
import { prisma } from "@/lib/prisma"

const SENSITIVE_KEY_PATTERN =
  /pin|password|secret|apikey|api_key|bridgekey|bridge_key|authorization|privatekey|private_key|token|cvv|cvc|cardnumber|card_number|jwsrepresentation|jws|partnerpin|x-partnerpin|notif_token|notiftoken|merchant_key|merchantkey|pay_token|ompaytoken|omnotiftoken/i

const MAX_JSON_DEPTH = 6
const MAX_STRING_LENGTH = 4000
const DEFAULT_POLL_THROTTLE_MS = 30_000

/**
 * Builds a deterministic correlation key linking all 1..N logs of one payment attempt/entity.
 */
export function buildPaymentCorrelationKey(
  section: PaymentSection,
  entityId: string | null | undefined,
  fallbackRef?: string | null
): string {
  const cleanEntityId = (entityId || "").trim()
  if (cleanEntityId) {
    return `${section}:${cleanEntityId}`
  }
  const cleanFallback = (fallbackRef || "").trim()
  return cleanFallback ? `UNMATCHED:${cleanFallback}` : `UNMATCHED:${Date.now()}`
}

/**
 * Normalizes gateway / method strings from across checkout, ads, subscriptions, and payouts.
 */
export function normalizePaymentGateway(method?: string | null): PaymentGateway {
  const upper = (method || "").trim().toUpperCase()
  if (upper === "AFRIMONEY" || upper === "AFRI_MONEY") return PaymentGateway.AFRIMONEY
  if (upper === "ORANGE_MONEY" || upper === "ORANGEMONEY" || upper === "OM") {
    return PaymentGateway.ORANGE_MONEY
  }
  if (upper === "FLOAT" || upper === "FLOT") return PaymentGateway.FLOAT
  if (upper === "COD" || upper === "CASH_ON_DELIVERY") return PaymentGateway.COD
  if (upper === "STRIPE") return PaymentGateway.STRIPE
  if (upper === "APPLE_IAP" || upper === "APPLE") return PaymentGateway.APPLE_IAP
  if (upper.includes("COUPON")) return PaymentGateway.COUPON
  if (upper === "WALLET") return PaymentGateway.WALLET
  if (
    upper === "ADMIN_GRANT" ||
    upper === "FREE_TRIAL" ||
    upper === "GO_LIVE_FREE_PERIOD" ||
    upper === "FREE"
  ) {
    return PaymentGateway.ADMIN_GRANT
  }
  if (upper.includes("BANK") || upper.includes("PAYOUT") || upper === "DISBURSE") {
    return PaymentGateway.BANK_PAYOUT
  }
  return PaymentGateway.AFRIMONEY
}

/**
 * Deeply redacts sensitive credentials/secrets and truncates oversized strings before persisting JSON payloads.
 */
export function sanitizePaymentPayload(
  value: unknown,
  depth = 0
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (value === undefined) return undefined
  if (value === null) return Prisma.JsonNull
  if (depth >= MAX_JSON_DEPTH) return "[TRUNCATED_DEPTH]"

  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`
      : value
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return Number.isFinite(value) || typeof value === "boolean" ? value : String(value)
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => {
      const sanitized = sanitizePaymentPayload(item, depth + 1)
      return sanitized === undefined ? null : sanitized
    }) as Prisma.InputJsonValue
  }
  if (typeof value === "object") {
    const out: Record<string, Prisma.InputJsonValue | null> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "***REDACTED***"
        continue
      }
      const sanitized = sanitizePaymentPayload(val, depth + 1)
      if (sanitized !== undefined) {
        out[key] = sanitized === Prisma.JsonNull ? null : (sanitized as Prisma.InputJsonValue)
      }
    }
    return out as Prisma.InputJsonValue
  }
  return String(value)
}

/**
 * Extracts sanitized client IP and User-Agent from a Request/NextRequest when available.
 */
export function extractPaymentRequestMeta(request?: Request | null): {
  ipAddress: string | null
  userAgent: string | null
} {
  if (!request) return { ipAddress: null, userAgent: null }
  try {
    const forwarded = request.headers.get("x-forwarded-for")
    const realIp = request.headers.get("x-real-ip")
    const ipAddress = (forwarded ? forwarded.split(",")[0] : realIp)?.trim() || null
    const userAgent = request.headers.get("user-agent")?.trim() || null
    return { ipAddress, userAgent }
  } catch {
    return { ipAddress: null, userAgent: null }
  }
}

export interface LogPaymentEventInput {
  paymentSection: PaymentSection
  correlationKey?: string
  entityId?: string | null
  entityRef?: string | null

  orderId?: string | null
  foodOrderId?: string | null
  hotelBookingId?: string | null
  sellerAdId?: string | null
  subscriptionPurchaseId?: string | null
  payoutRequestId?: string | null
  userId?: string | null

  gateway?: PaymentGateway | string | null
  subMethod?: string | null
  eventType: PaymentLogEventType
  status: string
  previousStatus?: string | null
  source: string
  channel?: string | null

  amount?: number | null
  currency?: string | null
  payerPhone?: string | null
  payerEmail?: string | null

  gatewayTxnId?: string | null
  gatewayFtxnId?: string | null
  merchantWallet?: string | null
  accountBucket?: PlatformAccountBucket | null
  flotOrderId?: string | null
  flotInternalOrderId?: string | null
  flotRequestId?: string | null
  omOrderId?: string | null
  omPayToken?: string | null
  omTxnId?: string | null

  httpStatus?: number | null
  gatewayStatusCode?: string | number | null
  durationMs?: number | null
  message?: string | null
  errorReason?: string | null
  requestPayload?: unknown
  responsePayload?: unknown

  request?: Request | null
  ipAddress?: string | null
  userAgent?: string | null
  throttlePendingMs?: number
}

function resolveSectionFkFields(
  section: PaymentSection,
  entityId: string | null | undefined,
  input: LogPaymentEventInput
) {
  return {
    orderId: input.orderId ?? (section === PaymentSection.ORDER ? entityId || null : null),
    foodOrderId:
      input.foodOrderId ?? (section === PaymentSection.FOOD_ORDER ? entityId || null : null),
    hotelBookingId:
      input.hotelBookingId ??
      (section === PaymentSection.HOTEL_BOOKING ? entityId || null : null),
    sellerAdId:
      input.sellerAdId ?? (section === PaymentSection.SELLER_AD ? entityId || null : null),
    subscriptionPurchaseId: input.subscriptionPurchaseId ?? null,
    payoutRequestId:
      input.payoutRequestId ?? (section === PaymentSection.PAYOUT ? entityId || null : null),
  }
}

/**
 * Appends a single chronological payment audit log entry.
 * Fails silently with console.warn so logging never interrupts checkout or webhook responses.
 */
export async function logPaymentEvent(input: LogPaymentEventInput): Promise<void> {
  try {
    const gateway =
      !input.gateway || typeof input.gateway === "string"
        ? normalizePaymentGateway(input.gateway)
        : input.gateway
    const normalizedGatewayStatusCode =
      input.gatewayStatusCode !== undefined && input.gatewayStatusCode !== null
        ? String(input.gatewayStatusCode).trim() || null
        : null

    const correlationKey =
      input.correlationKey?.trim() ||
      buildPaymentCorrelationKey(
        input.paymentSection,
        input.entityId,
        input.gatewayFtxnId || input.flotOrderId || input.omOrderId || input.gatewayTxnId
      )

    const fkFields = resolveSectionFkFields(input.paymentSection, input.entityId, input)
    const reqMeta = extractPaymentRequestMeta(input.request)
    const ipAddress = input.ipAddress ?? reqMeta.ipAddress
    const userAgent = input.userAgent ?? reqMeta.userAgent

    const latestLog = await prisma.paymentLog.findFirst({
      where: { correlationKey },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        eventType: true,
        status: true,
        gatewayStatusCode: true,
        gatewayTxnId: true,
        errorReason: true,
        createdAt: true,
      },
    })

    // Throttle repetitive unchanged PENDING/HOLD poll logs (default 30s) while keeping all transitions & errors
    if (
      input.eventType === PaymentLogEventType.POLL_CHECK &&
      (input.status === "PENDING" || input.status === "HOLD") &&
      latestLog &&
      (latestLog.eventType === PaymentLogEventType.POLL_CHECK ||
        latestLog.eventType === PaymentLogEventType.HOLD_PENDING) &&
      latestLog.status === input.status &&
      (latestLog.gatewayStatusCode || null) === normalizedGatewayStatusCode &&
      (latestLog.gatewayTxnId || null) === (input.gatewayTxnId || null) &&
      (latestLog.errorReason || null) === (input.errorReason || null)
    ) {
      const throttleWindow = input.throttlePendingMs ?? DEFAULT_POLL_THROTTLE_MS
      if (Date.now() - latestLog.createdAt.getTime() < throttleWindow) {
        return
      }
    }

    const previousStatus = input.previousStatus ?? latestLog?.status ?? null

    const baseData = {
      paymentSection: input.paymentSection,
      correlationKey,
      entityId: input.entityId || null,
      entityRef: input.entityRef || null,

      orderId: fkFields.orderId,
      foodOrderId: fkFields.foodOrderId,
      hotelBookingId: fkFields.hotelBookingId,
      sellerAdId: fkFields.sellerAdId,
      subscriptionPurchaseId: fkFields.subscriptionPurchaseId,
      payoutRequestId: fkFields.payoutRequestId,
      userId: input.userId || null,

      gateway,
      subMethod: input.subMethod || null,
      eventType: input.eventType,
      status: input.status,
      previousStatus,
      source: input.source,
      channel: input.channel || null,

      amount:
        input.amount !== undefined && input.amount !== null && Number.isFinite(Number(input.amount))
          ? Number(input.amount)
          : null,
      currency: input.currency || "SLE",
      payerPhone: input.payerPhone || null,
      payerEmail: input.payerEmail || null,

      gatewayTxnId: input.gatewayTxnId || null,
      gatewayFtxnId: input.gatewayFtxnId || null,
      merchantWallet: input.merchantWallet || null,
      accountBucket: input.accountBucket || null,
      flotOrderId: input.flotOrderId || null,
      flotInternalOrderId: input.flotInternalOrderId || null,
      flotRequestId: input.flotRequestId || null,
      omOrderId: input.omOrderId || null,
      omPayToken: input.omPayToken || null,
      omTxnId: input.omTxnId || null,

      httpStatus: input.httpStatus ?? null,
      gatewayStatusCode: normalizedGatewayStatusCode,
      durationMs: input.durationMs ?? null,
      message: input.message || null,
      errorReason: input.errorReason || null,
      requestPayload: sanitizePaymentPayload(input.requestPayload),
      responsePayload: sanitizePaymentPayload(input.responsePayload),
      ipAddress,
      userAgent,
    }

    try {
      await prisma.paymentLog.create({ data: baseData })
    } catch (createErr: any) {
      if (createErr?.code === "P2003") {
        await prisma.paymentLog.create({
          data: {
            ...baseData,
            orderId: null,
            foodOrderId: null,
            hotelBookingId: null,
            sellerAdId: null,
            subscriptionPurchaseId: null,
            payoutRequestId: null,
            userId: null,
          },
        })
      } else {
        throw createErr
      }
    }
  } catch (err) {
    console.warn("[PaymentLogger] Failed to persist payment log:", err)
  }
}

/**
 * Fetches all chronological payment logs connected to a payment entity or correlation key.
 */
export async function getPaymentLogsForEntity(params: {
  paymentSection?: PaymentSection
  entityId?: string | null
  correlationKey?: string | null
  gatewayTxnId?: string | null
  gatewayFtxnId?: string | null
  merchantWallet?: string | null
  accountBucket?: PlatformAccountBucket | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
}) {
  const orConditions: Prisma.PaymentLogWhereInput[] = []

  if (params.correlationKey) {
    orConditions.push({ correlationKey: params.correlationKey })
  }
  if (params.entityId && params.paymentSection) {
    orConditions.push({ entityId: params.entityId, paymentSection: params.paymentSection })
    if (params.paymentSection === PaymentSection.ORDER) orConditions.push({ orderId: params.entityId })
    if (params.paymentSection === PaymentSection.FOOD_ORDER)
      orConditions.push({ foodOrderId: params.entityId })
    if (params.paymentSection === PaymentSection.HOTEL_BOOKING)
      orConditions.push({ hotelBookingId: params.entityId })
    if (params.paymentSection === PaymentSection.SELLER_AD)
      orConditions.push({ sellerAdId: params.entityId })
    if (params.paymentSection === PaymentSection.SUBSCRIPTION)
      orConditions.push({ subscriptionPurchaseId: params.entityId })
    if (params.paymentSection === PaymentSection.PAYOUT)
      orConditions.push({ payoutRequestId: params.entityId })
  } else if (params.entityId) {
    orConditions.push({ entityId: params.entityId })
  }

  if (params.gatewayTxnId) {
    orConditions.push({ gatewayTxnId: params.gatewayTxnId })
  }
  if (params.gatewayFtxnId) {
    orConditions.push({ gatewayFtxnId: params.gatewayFtxnId })
  }
  if (params.flotOrderId) {
    orConditions.push({ flotOrderId: params.flotOrderId })
  }
  if (params.omOrderId) {
    orConditions.push({ omOrderId: params.omOrderId })
  }
  if (params.omTxnId) {
    orConditions.push({ omTxnId: params.omTxnId })
  }

  if (orConditions.length === 0) return []

  return prisma.paymentLog.findMany({
    where: { OR: orConditions },
    orderBy: { createdAt: "asc" },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
        },
      },
    },
  })
}
