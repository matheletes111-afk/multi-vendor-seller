import {
  PaymentGateway,
  PlatformAccountBucket,
  PlatformSplitSettlementState,
  PlatformSplitSourceType,
  Prisma,
} from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getAfriMoneyBucketMsisdn } from "@/lib/afrimoney"
import { getOrangeMoneyBucketMsisdn } from "@/lib/orangemoney"

export type SplitDbClient = Prisma.TransactionClient | typeof prisma

const EPS = 0.005

export function roundMoney2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function isPrepaidGatewayMethod(rawMethod?: string | null): boolean {
  const upper = (rawMethod || "").trim().toUpperCase()
  return (
    upper === "AFRIMONEY" ||
    upper === "AFRI_MONEY" ||
    upper === "FLOAT" ||
    upper === "FLOT" ||
    upper === "ORANGE_MONEY" ||
    upper === "ORANGEMONEY" ||
    upper === "OM" ||
    upper === "STRIPE"
  )
}

export function normalizeSplitGateway(rawMethod?: string | null): PaymentGateway {
  const upper = (rawMethod || "").trim().toUpperCase()
  if (upper === "AFRIMONEY" || upper === "AFRI_MONEY") return PaymentGateway.AFRIMONEY
  if (upper === "ORANGE_MONEY" || upper === "ORANGEMONEY" || upper === "OM") {
    return PaymentGateway.ORANGE_MONEY
  }
  if (upper === "FLOAT" || upper === "FLOT") return PaymentGateway.FLOAT
  if (upper === "COD" || upper === "PAY_ON_ARRIVAL" || upper === "CASH") return PaymentGateway.COD
  if (upper === "APPLE_IAP" || upper === "APPLE") return PaymentGateway.APPLE_IAP
  if (upper === "STRIPE") return PaymentGateway.STRIPE
  if (upper === "WALLET") return PaymentGateway.WALLET
  if (upper === "COUPON") return PaymentGateway.COUPON
  if (upper === "ADMIN_GRANT") return PaymentGateway.ADMIN_GRANT
  if (upper === "BANK_PAYOUT") return PaymentGateway.BANK_PAYOUT
  return PaymentGateway.AFRIMONEY
}

export function resolveWalletAccountNumberForSplit(
  bucket: PlatformAccountBucket,
  gateway: PaymentGateway
): string {
  if (gateway === PaymentGateway.AFRIMONEY) {
    return getAfriMoneyBucketMsisdn(bucket)
  }
  if (gateway === PaymentGateway.ORANGE_MONEY) {
    return getOrangeMoneyBucketMsisdn(bucket)
  }
  if (gateway === PaymentGateway.FLOAT) {
    return process.env.FLOT_MERCHANT_ID?.trim() || "FLOAT_SINGLE"
  }
  if (gateway === PaymentGateway.COD) {
    return "COD_TEST_ONLY"
  }
  if (gateway === PaymentGateway.APPLE_IAP) {
    return "APPLE_IAP"
  }
  return String(gateway)
}

export function resolveDefaultSettlementState(params: {
  bucket: PlatformAccountBucket
  gateway: PaymentGateway
}): PlatformSplitSettlementState {
  if (params.gateway === PaymentGateway.COD) {
    return PlatformSplitSettlementState.COD_TEST_ONLY
  }
  if (params.bucket === PlatformAccountBucket.GENERAL) {
    return PlatformSplitSettlementState.DIRECT_REVENUE
  }
  if (
    (params.gateway === PaymentGateway.AFRIMONEY ||
      params.gateway === PaymentGateway.ORANGE_MONEY) &&
    (params.bucket === PlatformAccountBucket.PRIVATE ||
      params.bucket === PlatformAccountBucket.DELIVERY)
  ) {
    return PlatformSplitSettlementState.READY_FOR_SWEEP
  }
  return PlatformSplitSettlementState.ALLOCATED
}

export interface CreateSplitEntryInput {
  idempotencyKey: string
  bucket: PlatformAccountBucket
  gateway: PaymentGateway
  sourceType: PlatformSplitSourceType
  entityId: string
  entityRef?: string | null
  orderId?: string | null
  orderItemId?: string | null
  foodOrderId?: string | null
  hotelBookingId?: string | null
  sellerAdId?: string | null
  subscriptionPurchaseId?: string | null
  payoutRequestId?: string | null
  sellerId?: string | null
  hotelSellerId?: string | null
  restaurantSellerId?: string | null
  riderId?: string | null
  grossAmount: number
  splitAmount: number
  commissionRateSnapshot?: number | null
  isAdjustment?: boolean
  settlementState?: PlatformSplitSettlementState
  payoutChannel?: string | null
  transferRef?: string | null
  disbursedAt?: Date | null
  note?: string | null
}

/**
 * Idempotently writes split ledger rows inside the caller's DB transaction or Prisma client.
 * Never mutates already-swept or disbursed rows; optionally backfills `riderId` if previously null.
 */
export async function upsertSplitEntriesTx(
  db: SplitDbClient,
  inputs: CreateSplitEntryInput[]
): Promise<number> {
  let createdOrKept = 0

  for (const input of inputs) {
    const roundedSplit = roundMoney2(input.splitAmount)
    if (Math.abs(roundedSplit) < EPS && !input.isAdjustment) {
      continue
    }

    const settlementState =
      input.settlementState ??
      resolveDefaultSettlementState({ bucket: input.bucket, gateway: input.gateway })
    const walletAccountNumber = resolveWalletAccountNumberForSplit(input.bucket, input.gateway)

    await db.platformSplitLedger.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      create: {
        idempotencyKey: input.idempotencyKey,
        bucket: input.bucket,
        gateway: input.gateway,
        sourceType: input.sourceType,
        entityId: input.entityId,
        entityRef: input.entityRef ?? null,
        orderId: input.orderId ?? null,
        orderItemId: input.orderItemId ?? null,
        foodOrderId: input.foodOrderId ?? null,
        hotelBookingId: input.hotelBookingId ?? null,
        sellerAdId: input.sellerAdId ?? null,
        subscriptionPurchaseId: input.subscriptionPurchaseId ?? null,
        payoutRequestId: input.payoutRequestId ?? null,
        sellerId: input.sellerId ?? null,
        hotelSellerId: input.hotelSellerId ?? null,
        restaurantSellerId: input.restaurantSellerId ?? null,
        riderId: input.riderId ?? null,
        grossAmount: new Prisma.Decimal(roundMoney2(input.grossAmount).toFixed(2)),
        splitAmount: new Prisma.Decimal(roundedSplit.toFixed(2)),
        commissionRateSnapshot: input.commissionRateSnapshot ?? null,
        isAdjustment: Boolean(input.isAdjustment),
        walletAccountNumber,
        settlementState,
        payoutChannel: input.payoutChannel ?? null,
        transferRef: input.transferRef ?? null,
        disbursedAt: input.disbursedAt ?? null,
        note: input.note ?? null,
      },
      update: input.riderId
        ? {
            riderId: input.riderId,
          }
        : {},
    })
    createdOrKept += 1
  }

  return createdOrKept
}

export function allocateOrderItemCouponShare(params: {
  orderCouponDiscount: number
  currentItemId: string
  originalItems: Array<{ id: string; lineGross: number }>
}): number {
  const coupon = Math.max(0, roundMoney2(params.orderCouponDiscount))
  if (coupon < EPS || params.originalItems.length === 0) return 0

  const sorted = [...params.originalItems].sort((a, b) => a.id.localeCompare(b.id))
  const totalGross = roundMoney2(sorted.reduce((sum, item) => sum + Math.max(0, item.lineGross), 0))
  if (totalGross <= EPS) return 0

  let allocatedSoFar = 0
  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i]
    const share =
      i === sorted.length - 1
        ? Math.max(0, roundMoney2(coupon - allocatedSoFar))
        : Math.max(0, roundMoney2(coupon * (Math.max(0, row.lineGross) / totalGross)))
    allocatedSoFar = roundMoney2(allocatedSoFar + share)
    if (row.id === params.currentItemId) {
      return share
    }
  }
  return 0
}

export interface SplitDisbursedOverride {
  isPaidOut?: boolean
  payoutChannel?: string | null
  transferRef?: string | null
  disbursedAt?: Date | null
}

/**
 * Records the 4-bucket splits for a fulfilled Product / Service OrderItem (plus order-level
 * shipping/coupon splits idempotently once delivered).
 */
export async function recordOrderItemDeliveredSplitTx(
  db: SplitDbClient,
  params: {
    orderId: string
    orderNumber?: string | null
    orderItemId: string
    paymentMethod?: string | null
    sellerId?: string | null
    riderId?: string | null
    lineGrossInclGst: number
    commissionAmount: number
    commissionRateSnapshot?: number | null
    shippingAmount: number
    isSelfDelivery: boolean
    isProduct: boolean
    orderCouponDiscount?: number | null
    itemCouponDiscount?: number | null
    sellerDisbursed?: SplitDisbursedOverride
    deliveryDisbursed?: SplitDisbursedOverride
  }
): Promise<void> {
  const gateway = normalizeSplitGateway(params.paymentMethod)
  const lineGross = roundMoney2(params.lineGrossInclGst)
  const comm = Math.max(0, roundMoney2(params.commissionAmount))
  const shippingFee = params.isProduct ? Math.max(0, roundMoney2(params.shippingAmount)) : 0

  // For self-delivery products, seller collects delivery fee inside MAIN net payout.
  // For platform rider products, shipping fee belongs to DELIVERY (123000261).
  const sellerNet = params.isSelfDelivery
    ? Math.max(0, roundMoney2(lineGross + shippingFee - comm))
    : Math.max(0, roundMoney2(lineGross - comm))

  const entries: CreateSplitEntryInput[] = []

  if (sellerNet >= EPS && params.sellerId) {
    const sellerPaidOut = Boolean(params.sellerDisbursed?.isPaidOut)
    entries.push({
      idempotencyKey: `ORDER_ITEM:${params.orderItemId}:MAIN_SELLER`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.ORDER_ITEM,
      entityId: params.orderItemId,
      entityRef: params.orderNumber ?? params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId,
      sellerId: params.sellerId,
      grossAmount: lineGross,
      splitAmount: sellerNet,
      commissionRateSnapshot: params.commissionRateSnapshot ?? null,
      settlementState:
        gateway !== PaymentGateway.COD && sellerPaidOut
          ? PlatformSplitSettlementState.DISBURSED
          : undefined,
      payoutChannel: sellerPaidOut ? params.sellerDisbursed?.payoutChannel ?? null : null,
      transferRef: sellerPaidOut ? params.sellerDisbursed?.transferRef ?? null : null,
      disbursedAt: sellerPaidOut ? params.sellerDisbursed?.disbursedAt ?? new Date() : null,
      note: params.isSelfDelivery
        ? "Seller net + self-delivery fee allocated in MAIN"
        : "Seller net allocated in MAIN",
    })
  }

  if (comm >= EPS) {
    entries.push({
      idempotencyKey: `ORDER_ITEM:${params.orderItemId}:PRIVATE_COMM`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.ORDER_ITEM,
      entityId: params.orderItemId,
      entityRef: params.orderNumber ?? params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId,
      sellerId: params.sellerId ?? null,
      grossAmount: lineGross,
      splitAmount: comm,
      commissionRateSnapshot: params.commissionRateSnapshot ?? null,
      note: "Platform commission allocated to PRIVATE",
    })
  }

  if (!params.isSelfDelivery && shippingFee >= EPS) {
    const deliveryPaidOut = Boolean(params.deliveryDisbursed?.isPaidOut)
    entries.push({
      idempotencyKey: `ORDER_ITEM:${params.orderItemId}:DELIVERY_FEE`,
      bucket: PlatformAccountBucket.DELIVERY,
      gateway,
      sourceType: PlatformSplitSourceType.ORDER_ITEM,
      entityId: params.orderItemId,
      entityRef: params.orderNumber ?? params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId,
      sellerId: params.sellerId ?? null,
      riderId: params.riderId ?? null,
      grossAmount: shippingFee,
      splitAmount: shippingFee,
      settlementState:
        gateway !== PaymentGateway.COD && deliveryPaidOut
          ? PlatformSplitSettlementState.DISBURSED
          : undefined,
      payoutChannel: deliveryPaidOut ? params.deliveryDisbursed?.payoutChannel ?? null : null,
      transferRef: deliveryPaidOut ? params.deliveryDisbursed?.transferRef ?? null : null,
      disbursedAt: deliveryPaidOut ? params.deliveryDisbursed?.disbursedAt ?? new Date() : null,
      note: "Product shipping fee allocated to DELIVERY",
    })
  }

  const couponShare =
    params.itemCouponDiscount !== undefined && params.itemCouponDiscount !== null
      ? Math.max(0, roundMoney2(params.itemCouponDiscount))
      : Math.max(0, roundMoney2(params.orderCouponDiscount || 0))
  if (couponShare >= EPS) {
    entries.push({
      idempotencyKey: `ORDER_ITEM:${params.orderItemId}:COUPON_ABSORB`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.ORDER_ITEM,
      entityId: params.orderItemId,
      entityRef: params.orderNumber ?? params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId,
      sellerId: params.sellerId ?? null,
      grossAmount: couponShare,
      splitAmount: -couponShare,
      isAdjustment: true,
      note: "Platform coupon discount absorbed by PRIVATE commission bucket (D1)",
    })
  }

  await upsertSplitEntriesTx(db, entries)
}

/**
 * Fallback/Order-level shipping split when Order.shipping > 0 was stored at Order header
 * rather than summed across non-self-delivery items, or when riderId attaches on delivery.
 */
export async function recordOrderHeaderShippingFallbackTx(
  db: SplitDbClient,
  params: {
    orderId: string
    orderNumber?: string | null
    paymentMethod?: string | null
    orderShipping: number
    alreadyAllocatedShipping: number
    riderId?: string | null
    sellerId?: string | null
    sellerCount?: number
  }
): Promise<void> {
  const unallocated = roundMoney2(params.orderShipping - params.alreadyAllocatedShipping)
  if (unallocated < EPS) return

  const gateway = normalizeSplitGateway(params.paymentMethod)
  const sellerCount = params.sellerCount && params.sellerCount > 1 ? params.sellerCount : 1

  if (sellerCount > 1 && params.sellerId) {
    const legacyRow = await db.platformSplitLedger
      .findUnique({
        where: { idempotencyKey: `ORDER:${params.orderId}:HEADER_DELIVERY_FEE` },
        select: { id: true },
      })
      .catch(() => null)
    if (legacyRow) return

    const share = roundMoney2(unallocated / sellerCount)
    if (share < EPS) return
    await upsertSplitEntriesTx(db, [
      {
        idempotencyKey: `ORDER:${params.orderId}:HEADER_DELIVERY:${params.sellerId}`,
        bucket: PlatformAccountBucket.DELIVERY,
        gateway,
        sourceType: PlatformSplitSourceType.ORDER_ITEM,
        entityId: `${params.orderId}:${params.sellerId}`,
        entityRef: params.orderNumber ?? params.orderId,
        orderId: params.orderId,
        sellerId: params.sellerId,
        riderId: params.riderId ?? null,
        grossAmount: share,
        splitAmount: share,
        note: "Pro-rata order-level shipping fee routed to DELIVERY",
      },
    ])
    return
  }

  await upsertSplitEntriesTx(db, [
    {
      idempotencyKey: `ORDER:${params.orderId}:HEADER_DELIVERY_FEE`,
      bucket: PlatformAccountBucket.DELIVERY,
      gateway,
      sourceType: PlatformSplitSourceType.ORDER_ITEM,
      entityId: params.orderId,
      entityRef: params.orderNumber ?? params.orderId,
      orderId: params.orderId,
      sellerId: params.sellerId ?? null,
      riderId: params.riderId ?? null,
      grossAmount: unallocated,
      splitAmount: unallocated,
      note: "Unallocated order-level shipping fee routed to DELIVERY",
    },
  ])
}

/**
 * Records 4-bucket splits for a delivered FoodOrder.
 * Per D2: if deliveryFee > 0, deliveryFee goes to DELIVERY (123000261),
 * restaurant net goes to MAIN (123000258), commission goes to PRIVATE (123000259),
 * and couponDiscount (D1) is absorbed by PRIVATE.
 */
export async function recordFoodOrderDeliveredSplitTx(
  db: SplitDbClient,
  params: {
    foodOrderId: string
    orderNumber: string
    paymentMethod?: string | null
    restaurantSellerId: string
    riderId?: string | null
    grossSubtotal: number
    deliveryFee: number
    couponDiscount?: number | null
    commissionAmount: number
    commissionRate: number
    sellerNetAmount: number
    sellerDisbursed?: SplitDisbursedOverride
  }
): Promise<void> {
  const gateway = normalizeSplitGateway(params.paymentMethod)
  const gross = roundMoney2(params.grossSubtotal)
  const comm = Math.max(0, roundMoney2(params.commissionAmount))
  const sellerNet = Math.max(0, roundMoney2(params.sellerNetAmount))
  const deliveryFee = Math.max(0, roundMoney2(params.deliveryFee))
  const couponDiscount = Math.max(0, roundMoney2(params.couponDiscount || 0))

  const entries: CreateSplitEntryInput[] = []

  if (sellerNet >= EPS) {
    const sellerPaidOut = Boolean(params.sellerDisbursed?.isPaidOut)
    entries.push({
      idempotencyKey: `FOOD_ORDER:${params.foodOrderId}:MAIN_SELLER`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.FOOD_ORDER,
      entityId: params.foodOrderId,
      entityRef: params.orderNumber,
      foodOrderId: params.foodOrderId,
      restaurantSellerId: params.restaurantSellerId,
      grossAmount: gross,
      splitAmount: sellerNet,
      commissionRateSnapshot: params.commissionRate,
      settlementState:
        gateway !== PaymentGateway.COD && sellerPaidOut
          ? PlatformSplitSettlementState.DISBURSED
          : undefined,
      payoutChannel: sellerPaidOut ? params.sellerDisbursed?.payoutChannel ?? null : null,
      transferRef: sellerPaidOut ? params.sellerDisbursed?.transferRef ?? null : null,
      disbursedAt: sellerPaidOut ? params.sellerDisbursed?.disbursedAt ?? new Date() : null,
      note: "Restaurant net payout allocated in MAIN",
    })
  }

  if (comm >= EPS) {
    entries.push({
      idempotencyKey: `FOOD_ORDER:${params.foodOrderId}:PRIVATE_COMM`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.FOOD_ORDER,
      entityId: params.foodOrderId,
      entityRef: params.orderNumber,
      foodOrderId: params.foodOrderId,
      restaurantSellerId: params.restaurantSellerId,
      grossAmount: gross,
      splitAmount: comm,
      commissionRateSnapshot: params.commissionRate,
      note: "Restaurant platform commission allocated to PRIVATE",
    })
  }

  // Decision D2: Food deliveryFee > 0 routes to DELIVERY bucket
  if (deliveryFee >= EPS) {
    entries.push({
      idempotencyKey: `FOOD_ORDER:${params.foodOrderId}:DELIVERY_FEE`,
      bucket: PlatformAccountBucket.DELIVERY,
      gateway,
      sourceType: PlatformSplitSourceType.FOOD_ORDER,
      entityId: params.foodOrderId,
      entityRef: params.orderNumber,
      foodOrderId: params.foodOrderId,
      restaurantSellerId: params.restaurantSellerId,
      riderId: params.riderId ?? null,
      grossAmount: deliveryFee,
      splitAmount: deliveryFee,
      note: "Food delivery fee allocated to DELIVERY pool (D2)",
    })
  }

  if (couponDiscount >= EPS) {
    entries.push({
      idempotencyKey: `FOOD_ORDER:${params.foodOrderId}:COUPON_ABSORB`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.FOOD_ORDER,
      entityId: params.foodOrderId,
      entityRef: params.orderNumber,
      foodOrderId: params.foodOrderId,
      restaurantSellerId: params.restaurantSellerId,
      grossAmount: couponDiscount,
      splitAmount: -couponDiscount,
      isAdjustment: true,
      note: "Food coupon discount absorbed by PRIVATE commission bucket (D1)",
    })
  }

  await upsertSplitEntriesTx(db, entries)
}

/**
 * Records splits for a confirmed HotelBooking (`MAIN` seller net + `PRIVATE` commission - coupon).
 */
export async function recordHotelBookingConfirmedSplitTx(
  db: SplitDbClient,
  params: {
    bookingId: string
    paymentMethod?: string | null
    hotelSellerId: string
    grossSubtotal: number
    couponDiscount?: number | null
    commissionAmount: number
    commissionRate: number
    sellerNetAmount: number
    checkInDate?: Date | null
    sellerDisbursed?: SplitDisbursedOverride
  }
): Promise<void> {
  const gateway = normalizeSplitGateway(params.paymentMethod)
  const gross = roundMoney2(params.grossSubtotal)
  const comm = Math.max(0, roundMoney2(params.commissionAmount))
  const sellerNet = Math.max(0, roundMoney2(params.sellerNetAmount))
  const couponDiscount = Math.max(0, roundMoney2(params.couponDiscount || 0))

  // Hold hotel PRIVATE commission in ALLOCATED escrow until check-in begins so
  // pre-stay cancellations don't reverse already-swept commission batches.
  const isFutureStay = Boolean(params.checkInDate && params.checkInDate.getTime() > Date.now())
  const hotelPrivateState =
    (gateway === PaymentGateway.AFRIMONEY || gateway === PaymentGateway.ORANGE_MONEY) &&
    isFutureStay
      ? PlatformSplitSettlementState.ALLOCATED
      : undefined

  const entries: CreateSplitEntryInput[] = []

  if (sellerNet >= EPS) {
    const sellerPaidOut = Boolean(params.sellerDisbursed?.isPaidOut)
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:MAIN_SELLER`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: gross,
      splitAmount: sellerNet,
      commissionRateSnapshot: params.commissionRate,
      settlementState:
        gateway !== PaymentGateway.COD && sellerPaidOut
          ? PlatformSplitSettlementState.DISBURSED
          : undefined,
      payoutChannel: sellerPaidOut ? params.sellerDisbursed?.payoutChannel ?? null : null,
      transferRef: sellerPaidOut ? params.sellerDisbursed?.transferRef ?? null : null,
      disbursedAt: sellerPaidOut ? params.sellerDisbursed?.disbursedAt ?? new Date() : null,
      note: "Hotel seller net payout allocated in MAIN",
    })
  }

  if (comm >= EPS) {
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:PRIVATE_COMM`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: gross,
      splitAmount: comm,
      commissionRateSnapshot: params.commissionRate,
      settlementState: hotelPrivateState,
      note: isFutureStay
        ? "Hotel platform commission held in MAIN escrow until check-in"
        : "Hotel platform commission allocated to PRIVATE",
    })
  }

  if (couponDiscount >= EPS) {
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:COUPON_ABSORB`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: couponDiscount,
      splitAmount: -couponDiscount,
      isAdjustment: true,
      settlementState: hotelPrivateState,
      note: "Hotel coupon discount absorbed by PRIVATE commission bucket (D1)",
    })
  }

  await upsertSplitEntriesTx(db, entries)
}

/**
 * Reverses previously recorded splits when a confirmed HotelBooking is cancelled.
 */
export async function recordHotelBookingCancellationSplitReversalTx(
  db: SplitDbClient,
  params: {
    bookingId: string
    paymentMethod?: string | null
    hotelSellerId: string
    sellerNetAmount: number
    commissionAmount: number
    couponDiscount?: number | null
  }
): Promise<void> {
  const gateway = normalizeSplitGateway(params.paymentMethod)
  const sellerNet = Math.max(0, roundMoney2(params.sellerNetAmount))
  const comm = Math.max(0, roundMoney2(params.commissionAmount))
  const couponDiscount = Math.max(0, roundMoney2(params.couponDiscount || 0))

  const entries: CreateSplitEntryInput[] = []
  if (sellerNet >= EPS) {
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:CANCEL_MAIN`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.RETURN_REVERSAL,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: sellerNet,
      splitAmount: -sellerNet,
      isAdjustment: true,
      note: "Hotel booking cancellation reversal (MAIN seller debit)",
    })
  }
  if (comm >= EPS) {
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:CANCEL_PRIVATE`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.RETURN_REVERSAL,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: comm,
      splitAmount: -comm,
      isAdjustment: true,
      note: "Hotel booking cancellation reversal (PRIVATE commission)",
    })
  }
  if (couponDiscount >= EPS) {
    entries.push({
      idempotencyKey: `HOTEL_BOOKING:${params.bookingId}:CANCEL_COUPON`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.RETURN_REVERSAL,
      entityId: params.bookingId,
      entityRef: params.bookingId,
      hotelBookingId: params.bookingId,
      hotelSellerId: params.hotelSellerId,
      grossAmount: couponDiscount,
      splitAmount: couponDiscount,
      isAdjustment: true,
      note: "Hotel booking cancellation restored coupon absorption in PRIVATE",
    })
  }

  await upsertSplitEntriesTx(db, entries)
}

/**
 * Records direct GENERAL revenue (123000260) for completed SellerAd payments.
 */
export async function recordSellerAdSplitTx(
  db: SplitDbClient,
  params: {
    sellerAdId: string
    title?: string | null
    paymentMethod?: string | null
    payableAmount: number
    sellerId?: string | null
    hotelSellerId?: string | null
    restaurantSellerId?: string | null
  }
): Promise<void> {
  const paid = Math.max(0, roundMoney2(params.payableAmount))
  if (paid < EPS) return

  const gateway = normalizeSplitGateway(params.paymentMethod)
  await upsertSplitEntriesTx(db, [
    {
      idempotencyKey: `SELLER_AD:${params.sellerAdId}:GENERAL`,
      bucket: PlatformAccountBucket.GENERAL,
      gateway,
      sourceType: PlatformSplitSourceType.SELLER_AD,
      entityId: params.sellerAdId,
      entityRef: params.title || params.sellerAdId,
      sellerAdId: params.sellerAdId,
      sellerId: params.sellerId ?? null,
      hotelSellerId: params.hotelSellerId ?? null,
      restaurantSellerId: params.restaurantSellerId ?? null,
      grossAmount: paid,
      splitAmount: paid,
      note: "Seller Ad direct revenue routed to GENERAL wallet (123000260)",
    },
  ])
}

/**
 * Records direct GENERAL revenue (123000260) for paid SubscriptionPurchase (or Apple IAP).
 */
export async function recordSubscriptionRevenueSplitTx(
  db: SplitDbClient,
  params: {
    purchaseId: string
    subscriptionPurchaseId?: string | null
    planName?: string | null
    paymentMethod?: string | null
    paidAmount: number
    sellerId?: string | null
    hotelSellerId?: string | null
    restaurantSellerId?: string | null
  }
): Promise<void> {
  const paid = Math.max(0, roundMoney2(params.paidAmount))
  if (paid < EPS) return

  const gateway = normalizeSplitGateway(params.paymentMethod)
  const fkId =
    params.subscriptionPurchaseId !== undefined
      ? params.subscriptionPurchaseId
      : params.purchaseId
  await upsertSplitEntriesTx(db, [
    {
      idempotencyKey: `SUBSCRIPTION_PURCHASE:${params.purchaseId}:GENERAL`,
      bucket: PlatformAccountBucket.GENERAL,
      gateway,
      sourceType: PlatformSplitSourceType.SUBSCRIPTION_PURCHASE,
      entityId: params.purchaseId,
      entityRef: params.planName || params.purchaseId,
      subscriptionPurchaseId: fkId,
      sellerId: params.sellerId ?? null,
      hotelSellerId: params.hotelSellerId ?? null,
      restaurantSellerId: params.restaurantSellerId ?? null,
      grossAmount: paid,
      splitAmount: paid,
      note: "Subscription direct revenue routed to GENERAL wallet (123000260)",
    },
  ])
}

export async function recordExchangeTopUpSplitTx(
  db: SplitDbClient,
  params: {
    returnRequestId: string
    orderId: string
    orderItemId?: string | null
    sellerId: string
    amount: number
    paymentMethod?: string | null
  }
): Promise<void> {
  const topUp = Math.max(0, roundMoney2(params.amount))
  if (topUp < EPS) return

  const gateway = normalizeSplitGateway(params.paymentMethod || "COD")

  await upsertSplitEntriesTx(db, [
    {
      idempotencyKey: `RETURN:${params.returnRequestId}:EXCHANGE_TOP_UP`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.EXCHANGE_TOP_UP,
      entityId: params.returnRequestId,
      entityRef: params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId ?? null,
      sellerId: params.sellerId,
      grossAmount: topUp,
      splitAmount: topUp,
      isAdjustment: true,
      note:
        gateway === PaymentGateway.COD
          ? "Exchange price upgrade top-up collected (COD/seller bookkeeping)"
          : `Exchange price upgrade top-up collected (${gateway})`,
    },
  ])
}

/**
 * Records MAIN adjustment when a return refund or cheaper exchange price-difference credits customer wallet.
 */
export async function recordReturnOrExchangeSplitAdjustmentTx(
  db: SplitDbClient,
  params: {
    returnRequestId: string
    orderId: string
    orderItemId?: string | null
    sellerId: string
    paymentMethod?: string | null
    sellerDebitAmount: number
    commissionReversalAmount?: number | null
    reason: "RETURN_REFUND" | "EXCHANGE_PRICE_DIFFERENCE"
  }
): Promise<void> {
  const gateway = normalizeSplitGateway(params.paymentMethod)
  const sellerDebit = Math.max(0, roundMoney2(params.sellerDebitAmount))
  const commReversal = Math.max(0, roundMoney2(params.commissionReversalAmount || 0))

  const entries: CreateSplitEntryInput[] = []
  if (sellerDebit >= EPS) {
    entries.push({
      idempotencyKey: `RETURN:${params.returnRequestId}:${params.reason}:MAIN`,
      bucket: PlatformAccountBucket.MAIN,
      gateway,
      sourceType: PlatformSplitSourceType.RETURN_REVERSAL,
      entityId: params.returnRequestId,
      entityRef: params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId ?? null,
      sellerId: params.sellerId,
      grossAmount: sellerDebit,
      splitAmount: -sellerDebit,
      isAdjustment: true,
      note:
        params.reason === "RETURN_REFUND"
          ? "Return refund wallet credit debited from seller MAIN share"
          : "Cheaper exchange difference debited from seller MAIN share",
    })
  }
  if (commReversal >= EPS) {
    entries.push({
      idempotencyKey: `RETURN:${params.returnRequestId}:${params.reason}:PRIVATE`,
      bucket: PlatformAccountBucket.PRIVATE,
      gateway,
      sourceType: PlatformSplitSourceType.RETURN_REVERSAL,
      entityId: params.returnRequestId,
      entityRef: params.orderId,
      orderId: params.orderId,
      orderItemId: params.orderItemId ?? null,
      sellerId: params.sellerId,
      grossAmount: commReversal,
      splitAmount: -commReversal,
      isAdjustment: true,
      note: "Commission reversed for refunded return item",
    })
  }

  await upsertSplitEntriesTx(db, entries)
}

export function resolveAllowedGatewaysForPayoutChannel(
  payoutChannel?: string | null
): PaymentGateway[] | undefined {
  if (payoutChannel === "AFRIMONEY_CASHIN" || payoutChannel === "AFRIMONEY_MANUAL") {
    return [PaymentGateway.AFRIMONEY]
  }
  if (payoutChannel === "FLOAT_MANUAL") {
    return [PaymentGateway.FLOAT]
  }
  if (
    payoutChannel === "ORANGE_MONEY" ||
    payoutChannel === "ORANGE_MONEY_P2P" ||
    payoutChannel === "ORANGE_MONEY_MANUAL"
  ) {
    return [PaymentGateway.ORANGE_MONEY]
  }
  if (payoutChannel) {
    return [PaymentGateway.ORANGE_MONEY, PaymentGateway.AFRIMONEY, PaymentGateway.FLOAT]
  }
  return undefined
}

export interface UnsettledGatewayBreakdown {
  afrimoney: number
  orangeMoney: number
  floatAmount: number
  codAmount: number
  total: number
}

/**
 * Rebalances raw per-gateway split sums (which may contain negative refund adjustments)
 * so each bucket is non-negative and their sum never exceeds the true net settled/payable total.
 */
export function rebalanceGatewayTotals(
  rawAfri: number,
  rawOrange: number,
  rawFloat: number,
  maxCap?: number
): { afrimoney: number; orangeMoney: number; floatAmount: number; total: number } {
  const netRaw = Math.max(0, roundMoney2(rawAfri + rawOrange + rawFloat))
  const targetTotal =
    typeof maxCap === "number" ? Math.min(netRaw, Math.max(0, roundMoney2(maxCap))) : netRaw

  const buckets = [
    { key: 0, val: Math.max(0, roundMoney2(rawAfri)) },
    { key: 1, val: Math.max(0, roundMoney2(rawOrange)) },
    { key: 2, val: Math.max(0, roundMoney2(rawFloat)) },
  ]
  const posSum = roundMoney2(buckets.reduce((s, b) => s + b.val, 0))
  let excess = roundMoney2(posSum - targetTotal)
  if (excess > 0.001) {
    const sorted = [...buckets].sort((a, b) => b.val - a.val)
    for (const item of sorted) {
      if (excess <= 0.001) break
      const deduct = Math.min(item.val, excess)
      item.val = roundMoney2(item.val - deduct)
      excess = roundMoney2(excess - deduct)
    }
  }

  const afrimoney = buckets[0].val
  const orangeMoney = buckets[1].val
  const floatAmount = buckets[2].val
  return {
    afrimoney,
    orangeMoney,
    floatAmount,
    total: roundMoney2(afrimoney + orangeMoney + floatAmount),
  }
}

/**
 * Computes unsettled gateway-by-gateway payable amounts from PlatformSplitLedger
 * for a given seller or rider.
 */
export async function computeUnsettledGatewayBreakdownTx(
  db: SplitDbClient,
  params: {
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
  }
): Promise<UnsettledGatewayBreakdown> {
  const bucket =
    params.sellerSector === "RIDER" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.MAIN
  const ownerWhere: Prisma.PlatformSplitLedgerWhereInput =
    params.sellerSector === "HOTEL"
      ? { hotelSellerId: params.sellerId }
      : params.sellerSector === "RESTAURANT"
      ? { restaurantSellerId: params.sellerId }
      : params.sellerSector === "RIDER"
      ? { riderId: params.sellerId }
      : { sellerId: params.sellerId }

  const rows = await db.platformSplitLedger.findMany({
    where: {
      ...ownerWhere,
      bucket,
      payoutRequestId: null,
      settlementState: {
        in:
          bucket === PlatformAccountBucket.DELIVERY
            ? [
                PlatformSplitSettlementState.ALLOCATED,
                PlatformSplitSettlementState.SWEPT,
                PlatformSplitSettlementState.READY_FOR_SWEEP,
              ]
            : [PlatformSplitSettlementState.ALLOCATED],
      },
    },
    select: { gateway: true, splitAmount: true },
  })

  let afriRaw = 0
  let orangeRaw = 0
  let floatRaw = 0
  let codRaw = 0
  for (const r of rows) {
    const amt = Number(r.splitAmount)
    if (r.gateway === PaymentGateway.AFRIMONEY) afriRaw += amt
    else if (r.gateway === PaymentGateway.ORANGE_MONEY) orangeRaw += amt
    else if (r.gateway === PaymentGateway.FLOAT) floatRaw += amt
    else codRaw += amt
  }

  const balanced = rebalanceGatewayTotals(afriRaw, orangeRaw, floatRaw)
  const codAmount = Math.max(0, roundMoney2(codRaw))

  return {
    afrimoney: balanced.afrimoney,
    orangeMoney: balanced.orangeMoney,
    floatAmount: balanced.floatAmount,
    codAmount,
    total: balanced.total,
  }
}

export async function computeUnsettledNonAfriSplitLiabilityTx(
  db: SplitDbClient,
  params: {
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
  }
): Promise<{ total: number; floatAmount: number; orangeMoneyAmount: number }> {
  const b = await computeUnsettledGatewayBreakdownTx(db, params)
  return {
    total: roundMoney2(b.floatAmount + b.orangeMoney),
    floatAmount: b.floatAmount,
    orangeMoneyAmount: b.orangeMoney,
  }
}

export async function computeUnsettledNonOrangeSplitLiabilityTx(
  db: SplitDbClient,
  params: {
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
  }
): Promise<{ total: number; floatAmount: number; afrimoneyAmount: number }> {
  const b = await computeUnsettledGatewayBreakdownTx(db, params)
  return {
    total: roundMoney2(b.floatAmount + b.afrimoney),
    floatAmount: b.floatAmount,
    afrimoneyAmount: b.afrimoney,
  }
}

export async function computeUnsettledFloatSplitLiabilityTx(
  db: SplitDbClient,
  params: {
    sellerSector: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
    sellerId: string
  }
): Promise<number> {
  const bucket =
    params.sellerSector === "RIDER" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.MAIN
  const ownerWhere: Prisma.PlatformSplitLedgerWhereInput =
    params.sellerSector === "HOTEL"
      ? { hotelSellerId: params.sellerId }
      : params.sellerSector === "RESTAURANT"
      ? { restaurantSellerId: params.sellerId }
      : params.sellerSector === "RIDER"
      ? { riderId: params.sellerId }
      : { sellerId: params.sellerId }

  const rows = await db.platformSplitLedger.findMany({
    where: {
      ...ownerWhere,
      bucket,
      gateway: PaymentGateway.FLOAT,
      payoutRequestId: null,
      settlementState: {
        in:
          bucket === PlatformAccountBucket.DELIVERY
            ? [
                PlatformSplitSettlementState.ALLOCATED,
                PlatformSplitSettlementState.SWEPT,
                PlatformSplitSettlementState.READY_FOR_SWEEP,
              ]
            : [PlatformSplitSettlementState.ALLOCATED],
      },
    },
    select: { splitAmount: true },
  })
  return Math.max(
    0,
    roundMoney2(rows.reduce((sum, r) => sum + Number(r.splitAmount), 0))
  )
}

async function markBucketSplitsPassTx(
  db: SplitDbClient,
  params: {
    whereOwner: Prisma.PlatformSplitLedgerWhereInput
    bucket: PlatformAccountBucket
    allowedStates: PlatformSplitSettlementState[]
    allowedGateways?: PaymentGateway[]
    payoutRequestId: string
    payoutChannel: string
    transferRef?: string | null
    disbursedAmount: number
  }
): Promise<{ updatedCount: number; settledAmount: number }> {
  const candidates = await db.platformSplitLedger.findMany({
    where: {
      ...params.whereOwner,
      bucket: params.bucket,
      settlementState: { in: params.allowedStates },
      ...(params.allowedGateways?.length ? { gateway: { in: params.allowedGateways } } : {}),
      payoutRequestId: null,
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      idempotencyKey: true,
      bucket: true,
      gateway: true,
      sourceType: true,
      entityId: true,
      entityRef: true,
      orderId: true,
      orderItemId: true,
      foodOrderId: true,
      hotelBookingId: true,
      sellerAdId: true,
      subscriptionPurchaseId: true,
      sweepBatchId: true,
      sellerId: true,
      hotelSellerId: true,
      restaurantSellerId: true,
      riderId: true,
      grossAmount: true,
      splitAmount: true,
      commissionRateSnapshot: true,
      isAdjustment: true,
      walletAccountNumber: true,
      settlementState: true,
      note: true,
    },
  })

  if (candidates.length === 0) return { updatedCount: 0, settledAmount: 0 }

  const now = new Date()
  const totalNet = roundMoney2(
    candidates.reduce((sum, row) => sum + Number(row.splitAmount), 0)
  )

  let matchedIds: string[] = []
  let partialSplitRow: (typeof candidates)[number] | null = null
  let partialDisburseAmount = 0
  let settledAmount = 0

  if (totalNet <= params.disbursedAmount + 0.01) {
    matchedIds = candidates.map((c) => c.id)
    settledAmount = Math.max(0, totalNet)
  } else {
    // Consume all unsettled negative adjustments first so net payable stays conserved.
    const negRows = candidates.filter((c) => Number(c.splitAmount) < 0)
    const posRows = candidates.filter((c) => Number(c.splitAmount) > 0)
    const negSum = roundMoney2(negRows.reduce((sum, r) => sum + Number(r.splitAmount), 0))
    let neededPositive = roundMoney2(params.disbursedAmount - negSum)

    if (neededPositive <= EPS) {
      return { updatedCount: 0, settledAmount: 0 }
    }

    matchedIds.push(...negRows.map((r) => r.id))
    let posSettled = 0
    for (const row of posRows) {
      if (neededPositive <= EPS) break
      const amt = roundMoney2(Number(row.splitAmount))
      if (amt <= neededPositive + 0.01) {
        matchedIds.push(row.id)
        posSettled = roundMoney2(posSettled + amt)
        neededPositive = roundMoney2(neededPositive - amt)
      } else {
        partialSplitRow = row
        partialDisburseAmount = neededPositive
        posSettled = roundMoney2(posSettled + neededPositive)
        neededPositive = 0
        break
      }
    }
    settledAmount = roundMoney2(Math.max(0, posSettled + negSum))
  }

  let updatedCount = 0
  const stateById = new Map(candidates.map((c) => [c.id, c.settlementState]))
  const matchedStandardIds = matchedIds.filter(
    (id) => stateById.get(id) !== PlatformSplitSettlementState.READY_FOR_SWEEP
  )
  const matchedReadyForSweepIds = matchedIds.filter(
    (id) => stateById.get(id) === PlatformSplitSettlementState.READY_FOR_SWEEP
  )

  if (matchedStandardIds.length > 0) {
    const res = await db.platformSplitLedger.updateMany({
      where: { id: { in: matchedStandardIds } },
      data: {
        settlementState: PlatformSplitSettlementState.DISBURSED,
        payoutRequestId: params.payoutRequestId,
        payoutChannel: params.payoutChannel,
        transferRef: params.transferRef ?? null,
        disbursedAt: now,
      },
    })
    updatedCount += res.count
  }

  if (matchedReadyForSweepIds.length > 0) {
    // Keep READY_FOR_SWEEP until MAIN -> DELIVERY C2C sweep reimburses DELIVERY;
    // finalizeSweepBatchCompleted then transitions rows with payoutRequestId != null straight to DISBURSED.
    const res = await db.platformSplitLedger.updateMany({
      where: { id: { in: matchedReadyForSweepIds } },
      data: {
        payoutRequestId: params.payoutRequestId,
        payoutChannel: params.payoutChannel,
        transferRef: params.transferRef ?? null,
        disbursedAt: now,
      },
    })
    updatedCount += res.count
  }

  if (partialSplitRow && partialDisburseAmount > EPS) {
    const originalAmt = roundMoney2(Number(partialSplitRow.splitAmount))
    const carryAmount = roundMoney2(originalAmt - partialDisburseAmount)
    const nextPaidState =
      partialSplitRow.settlementState === PlatformSplitSettlementState.READY_FOR_SWEEP
        ? PlatformSplitSettlementState.READY_FOR_SWEEP
        : PlatformSplitSettlementState.DISBURSED
    await db.platformSplitLedger.update({
      where: { id: partialSplitRow.id },
      data: {
        splitAmount: new Prisma.Decimal(partialDisburseAmount.toFixed(2)),
        settlementState: nextPaidState,
        payoutRequestId: params.payoutRequestId,
        payoutChannel: params.payoutChannel,
        transferRef: params.transferRef ?? null,
        disbursedAt: now,
      },
    })
    updatedCount += 1

    if (carryAmount > EPS) {
      await db.platformSplitLedger.create({
        data: {
          idempotencyKey: `${partialSplitRow.idempotencyKey}:CARRY:${params.payoutRequestId}`,
          bucket: partialSplitRow.bucket,
          gateway: partialSplitRow.gateway,
          sourceType: partialSplitRow.sourceType,
          entityId: partialSplitRow.entityId,
          entityRef: partialSplitRow.entityRef,
          orderId: partialSplitRow.orderId,
          orderItemId: partialSplitRow.orderItemId,
          foodOrderId: partialSplitRow.foodOrderId,
          hotelBookingId: partialSplitRow.hotelBookingId,
          sellerAdId: partialSplitRow.sellerAdId,
          subscriptionPurchaseId: partialSplitRow.subscriptionPurchaseId,
          sweepBatchId: partialSplitRow.sweepBatchId ?? null,
          sellerId: partialSplitRow.sellerId,
          hotelSellerId: partialSplitRow.hotelSellerId,
          restaurantSellerId: partialSplitRow.restaurantSellerId,
          riderId: partialSplitRow.riderId,
          grossAmount: partialSplitRow.grossAmount,
          splitAmount: new Prisma.Decimal(carryAmount.toFixed(2)),
          commissionRateSnapshot: partialSplitRow.commissionRateSnapshot,
          isAdjustment: partialSplitRow.isAdjustment,
          walletAccountNumber: partialSplitRow.walletAccountNumber,
          settlementState: partialSplitRow.settlementState,
          note: `${partialSplitRow.note || "Split"} (remaining carryover after partial payout ${params.payoutRequestId})`,
        },
      })
    }
  }

  return { updatedCount, settledAmount }
}

async function markBucketSplitsDisbursedTx(
  db: SplitDbClient,
  params: {
    whereOwner: Prisma.PlatformSplitLedgerWhereInput
    bucket: PlatformAccountBucket
    allowedStates: PlatformSplitSettlementState[]
    allowedGateways?: PaymentGateway[]
    allowCrossGatewayFallback?: boolean
    payoutRequestId: string
    payoutChannel: string
    transferRef?: string | null
    disbursedAmount: number
  }
): Promise<number> {
  const firstPass = await markBucketSplitsPassTx(db, params)
  let totalUpdated = firstPass.updatedCount
  const remaining = roundMoney2(params.disbursedAmount - firstPass.settledAmount)

  if (
    params.allowCrossGatewayFallback &&
    params.allowedGateways?.length &&
    remaining > 0.01
  ) {
    const secondPass = await markBucketSplitsPassTx(db, {
      whereOwner: params.whereOwner,
      bucket: params.bucket,
      allowedStates: params.allowedStates,
      allowedGateways: [
        PaymentGateway.ORANGE_MONEY,
        PaymentGateway.AFRIMONEY,
        PaymentGateway.FLOAT,
      ],
      payoutRequestId: params.payoutRequestId,
      payoutChannel: params.payoutChannel,
      transferRef: params.transferRef,
      disbursedAmount: remaining,
    })
    totalUpdated += secondPass.updatedCount
  }

  return totalUpdated
}

/**
 * Marks eligible MAIN split ledger rows (including negative adjustments & partial payouts)
 * for a seller as DISBURSED on admin payout.
 */
export async function markMainSplitsDisbursedForPayoutTx(
  db: SplitDbClient,
  params: {
    sellerType: "PRODUCT" | "HOTEL" | "RESTAURANT"
    sellerRecordId: string
    payoutRequestId: string
    payoutChannel: string
    allowCrossGatewayFallback?: boolean
    transferRef?: string | null
    disbursedAmount: number
  }
): Promise<number> {
  const ownerWhere: Prisma.PlatformSplitLedgerWhereInput =
    params.sellerType === "HOTEL"
      ? { hotelSellerId: params.sellerRecordId }
      : params.sellerType === "RESTAURANT"
      ? { restaurantSellerId: params.sellerRecordId }
      : { sellerId: params.sellerRecordId }

  return markBucketSplitsDisbursedTx(db, {
    whereOwner: ownerWhere,
    bucket: PlatformAccountBucket.MAIN,
    allowedStates: [PlatformSplitSettlementState.ALLOCATED],
    payoutRequestId: params.payoutRequestId,
    payoutChannel: params.payoutChannel,
    allowedGateways: resolveAllowedGatewaysForPayoutChannel(params.payoutChannel),
    allowCrossGatewayFallback: params.allowCrossGatewayFallback,
    transferRef: params.transferRef,
    disbursedAmount: params.disbursedAmount,
  })
}

export function resolvePayoutChannelAndSource(
  sellerSector: string,
  payoutMethod?: string | null
): {
  payoutChannel: string
  sourceBucket: PlatformAccountBucket
  sourceWallet: string
} {
  const lower = (payoutMethod || "").toLowerCase()
  let payoutChannel = "BANK_MANUAL"
  if (lower.includes("afri")) payoutChannel = "AFRIMONEY_MANUAL"
  else if (lower.includes("orange")) payoutChannel = "ORANGE_MONEY"
  else if (lower.includes("float") || lower.includes("flot")) payoutChannel = "FLOAT_MANUAL"

  const sourceBucket =
    sellerSector === "RIDER" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.MAIN
  const sourceWallet =
    payoutChannel === "AFRIMONEY_MANUAL"
      ? getAfriMoneyBucketMsisdn(sourceBucket)
      : payoutChannel === "ORANGE_MONEY"
      ? getOrangeMoneyBucketMsisdn(sourceBucket)
      : payoutChannel === "FLOAT_MANUAL"
      ? process.env.FLOT_MERCHANT_ID?.trim() || "FLOAT_SINGLE"
      : payoutChannel

  return { payoutChannel, sourceBucket, sourceWallet }
}

/**
 * Marks eligible DELIVERY split ledger rows for a rider as DISBURSED on admin payout.
 */
export async function markDeliverySplitsDisbursedForRiderTx(
  db: SplitDbClient,
  params: {
    riderId: string
    payoutRequestId: string
    payoutChannel: string
    allowCrossGatewayFallback?: boolean
    transferRef?: string | null
    disbursedAmount: number
  }
): Promise<number> {
  return markBucketSplitsDisbursedTx(db, {
    whereOwner: { riderId: params.riderId },
    bucket: PlatformAccountBucket.DELIVERY,
    allowedStates: [
      PlatformSplitSettlementState.ALLOCATED,
      PlatformSplitSettlementState.SWEPT,
      PlatformSplitSettlementState.READY_FOR_SWEEP,
    ],
    allowedGateways: resolveAllowedGatewaysForPayoutChannel(params.payoutChannel),
    allowCrossGatewayFallback: params.allowCrossGatewayFallback,
    payoutRequestId: params.payoutRequestId,
    payoutChannel: params.payoutChannel,
    transferRef: params.transferRef,
    disbursedAmount: params.disbursedAmount,
  })
}
