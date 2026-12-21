import {
  PlatformAccountBucket,
  Prisma,
} from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getAfriMoneyBucketMsisdn } from "@/lib/afrimoney"
import { roundMoney2 } from "@/lib/platform-split-ledger"

export type StatementCategory =
  | "CUSTOMER_ORDER"
  | "CUSTOMER_FOOD"
  | "CUSTOMER_HOTEL"
  | "AD_PAYMENT"
  | "SUBSCRIPTION"
  | "C2C_SWEEP"
  | "C2C_TEST"
  | "CASHIN_PAYOUT"
  | "DIRECT_TEST_RECEIPT"

export type StatementCategoryFilter =
  | "ALL"
  | "CHECKOUT"
  | "AD"
  | "SUBSCRIPTION"
  | "C2C"
  | "CASHIN"
  | "DIRECT_RECEIPT"

export type StatementDirection = "IN" | "OUT" | "INTERNAL"

export interface WalletStatementRow {
  id: string
  category: StatementCategory
  categoryLabel: string
  direction: StatementDirection
  bucket: PlatformAccountBucket
  targetBucket?: PlatformAccountBucket | null
  walletMsisdn: string
  targetWalletMsisdn?: string | null
  /** Signed impact on the viewed wallet (or combined 4-wallet net when viewing ALL). */
  signedAmount: number
  /** Unsigned absolute movement amount shown for the transaction. */
  amount: number
  ref: string
  afriTxnId: string | null
  afriFtxnId: string | null
  phone: string | null
  partyLabel: string
  subLabel: string | null
  orderOrPayoutStatus: string | null
  triggerLabel: string | null
  entitySection: "ORDER" | "FOOD_ORDER" | "HOTEL_BOOKING" | "SELLER_AD" | "SUBSCRIPTION" | "PAYOUT"
  entityId: string
  correlationKey: string | null
  timestamp: string
}

export interface WalletBucketReconciliation {
  bucket: PlatformAccountBucket
  walletMsisdn: string
  inflowCount: number
  inflowTotal: number
  externalInflowTotal: number
  c2cInflowTotal: number
  outflowCount: number
  outflowTotal: number
  c2cOutflowTotal: number
  cashInOutflowTotal: number
  netCalculatedBalance: number
}

export interface WalletStatementParams {
  bucketFilter?: string
  categoryFilter?: string
  directionFilter?: string
  search?: string
  dateGte?: Date | null
  dateLte?: Date | null
  page?: number
  limit?: number
}

export interface WalletStatementResponse {
  reconciliation: WalletBucketReconciliation[]
  combinedReconciliation: {
    externalInflowTotal: number
    cashInOutflowTotal: number
    internalC2CTotal: number
    netCombinedBalance: number
  }
  filteredSummary: {
    count: number
    inflowTotal: number
    outflowTotal: number
    internalTotal: number
    netTotal: number
  }
  entries: WalletStatementRow[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
}

const BUCKETS: PlatformAccountBucket[] = [
  PlatformAccountBucket.MAIN,
  PlatformAccountBucket.PRIVATE,
  PlatformAccountBucket.GENERAL,
  PlatformAccountBucket.DELIVERY,
]

function buildWalletLookupMap(): Map<string, PlatformAccountBucket> {
  const map = new Map<string, PlatformAccountBucket>()
  for (const b of BUCKETS) {
    const msisdn = getAfriMoneyBucketMsisdn(b).trim()
    if (msisdn) {
      map.set(msisdn, b)
    }
  }
  return map
}

function resolveAfriBucket(params: {
  explicitBucket: PlatformAccountBucket | null | undefined
  merchantWallet: string | null | undefined
  fallbackBucket: PlatformAccountBucket
  walletMap: Map<string, PlatformAccountBucket>
}): PlatformAccountBucket | null {
  const cleanWallet = (params.merchantWallet || "").trim()
  if (cleanWallet) {
    const mapped = params.walletMap.get(cleanWallet)
    if (mapped) return mapped
    // Non-empty wallet that does NOT belong to any of the 4 production wallets (e.g. old UAT MSISDN)
    if (params.walletMap.size > 0) return null
  }
  if (params.explicitBucket && BUCKETS.includes(params.explicitBucket)) {
    return params.explicitBucket
  }
  return params.fallbackBucket
}

function formatCategoryLabel(category: StatementCategory): string {
  switch (category) {
    case "CUSTOMER_ORDER":
      return "Checkout (Order)"
    case "CUSTOMER_FOOD":
      return "Checkout (Food)"
    case "CUSTOMER_HOTEL":
      return "Checkout (Hotel)"
    case "AD_PAYMENT":
      return "Ad Payment"
    case "SUBSCRIPTION":
      return "Subscription"
    case "C2C_SWEEP":
      return "C2C Transfer"
    case "C2C_TEST":
      return "C2C Transfer (Test)"
    case "CASHIN_PAYOUT":
      return "CashIn Payout"
    case "DIRECT_TEST_RECEIPT":
      return "Direct / Test Push USSD"
  }
}

function matchesCategoryFilter(cat: StatementCategory, filter: string): boolean {
  switch (filter) {
    case "CHECKOUT":
      return cat === "CUSTOMER_ORDER" || cat === "CUSTOMER_FOOD" || cat === "CUSTOMER_HOTEL"
    case "AD":
      return cat === "AD_PAYMENT"
    case "SUBSCRIPTION":
      return cat === "SUBSCRIPTION"
    case "C2C":
      return cat === "C2C_SWEEP" || cat === "C2C_TEST"
    case "CASHIN":
      return cat === "CASHIN_PAYOUT"
    case "DIRECT_RECEIPT":
      return cat === "DIRECT_TEST_RECEIPT"
    default:
      return true
  }
}

/**
 * Builds the complete AfriMoney 4-wallet passbook & reconciliation statement across
 * all completed Checkouts, Ads, Subscriptions, C2C Transfers, CashIn Payouts, and
 * unmatched direct/test Push USSD receipts.
 */
export async function buildAfriMoneyWalletStatement(
  params: WalletStatementParams
): Promise<WalletStatementResponse> {
  const walletMap = buildWalletLookupMap()
  const msisdnOf = (b: PlatformAccountBucket) => getAfriMoneyBucketMsisdn(b)

  const [
    orders,
    foodOrders,
    hotelBookings,
    ads,
    subscriptions,
    legacyProdSubs,
    legacyHotelSubs,
    legacyRestSubs,
    unmatchedLogs,
    completedSweeps,
    disbursedCashIns,
  ] = await Promise.all([
    prisma.order.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        paymentStatus: "COMPLETED",
        totalAmount: { gt: 0 },
      },
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        status: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        afriMerchantWallet: true,
        accountBucket: true,
        shippingFullName: true,
        shippingPhone: true,
        paidAt: true,
        createdAt: true,
        customer: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.foodOrder.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        paymentStatus: "COMPLETED",
        totalAmount: { gt: 0 },
      },
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        status: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        afriMerchantWallet: true,
        accountBucket: true,
        deliveryFullName: true,
        deliveryPhone: true,
        paidAt: true,
        createdAt: true,
        customer: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.hotelBooking.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        paymentStatus: "COMPLETED",
        totalPrice: { gt: 0 },
      },
      select: {
        id: true,
        totalPrice: true,
        status: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        afriMerchantWallet: true,
        accountBucket: true,
        guestName: true,
        guestPhone: true,
        paidAt: true,
        createdAt: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.sellerAd.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        paymentStatus: "COMPLETED",
      },
      select: {
        id: true,
        title: true,
        status: true,
        payableAmount: true,
        totalBudget: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        afriMerchantWallet: true,
        accountBucket: true,
        paidAt: true,
        createdAt: true,
        seller: { select: { user: { select: { name: true, email: true } } } },
        hotelSeller: { select: { user: { select: { name: true, email: true } } } },
        restaurantSeller: { select: { user: { select: { name: true, email: true } } } },
        customer: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.subscriptionPurchase.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        paidPrice: { gt: 0 },
        OR: [
          { paidAt: { not: null } },
          { status: { in: ["ACTIVE", "QUEUED", "EXPIRED"] } },
        ],
      },
      select: {
        id: true,
        sellerType: true,
        paidPrice: true,
        status: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        afriMerchantWallet: true,
        accountBucket: true,
        paidAt: true,
        createdAt: true,
        plan: { select: { name: true, displayName: true } },
        seller: { select: { user: { select: { name: true, email: true } } } },
        hotelSeller: { select: { user: { select: { name: true, email: true } } } },
        restaurantSeller: { select: { user: { select: { name: true, email: true } } } },
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.subscription.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        OR: [{ afriTxnId: { not: null } }, { afriFtxnId: { not: null } }],
      },
      select: {
        id: true,
        status: true,
        paidPrice: true,
        paidAt: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        createdAt: true,
        plan: { select: { name: true, displayName: true, price: true } },
        seller: { select: { user: { select: { name: true, email: true } } } },
      },
      take: 500,
    }),
    prisma.hotelSubscription.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        OR: [{ afriTxnId: { not: null } }, { afriFtxnId: { not: null } }],
      },
      select: {
        id: true,
        status: true,
        paidPrice: true,
        paidAt: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        createdAt: true,
        plan: { select: { name: true, displayName: true, price: true } },
        hotelSeller: { select: { user: { select: { name: true, email: true } } } },
      },
      take: 500,
    }),
    prisma.restaurantSubscription.findMany({
      where: {
        paymentMethod: "AFRIMONEY",
        OR: [{ afriTxnId: { not: null } }, { afriFtxnId: { not: null } }],
      },
      select: {
        id: true,
        status: true,
        paidPrice: true,
        paidAt: true,
        afriTxnId: true,
        afriFtxnId: true,
        afriMsisdn: true,
        createdAt: true,
        plan: { select: { name: true, displayName: true, price: true } },
        restaurantSeller: { select: { user: { select: { name: true, email: true } } } },
      },
      take: 500,
    }),
    prisma.paymentLog.findMany({
      where: {
        gateway: "AFRIMONEY",
        eventType: "UNMATCHED_CALLBACK",
        status: "COMPLETED",
        amount: { gt: 0 },
      },
      select: {
        id: true,
        paymentSection: true,
        correlationKey: true,
        entityRef: true,
        amount: true,
        payerPhone: true,
        gatewayTxnId: true,
        gatewayFtxnId: true,
        merchantWallet: true,
        accountBucket: true,
        message: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 1000,
    }),
    prisma.platformWalletSweepBatch.findMany({
      where: {
        gateway: "AFRIMONEY",
        status: "COMPLETED",
        totalAmount: { gt: 0 },
      },
      select: {
        id: true,
        sweepRef: true,
        fromBucket: true,
        toBucket: true,
        fromWallet: true,
        toWallet: true,
        totalAmount: true,
        entryCount: true,
        mode: true,
        externalTransferId: true,
        status: true,
        initiatedByAdminId: true,
        note: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 2500,
    }),
    prisma.sellerPayoutRequest.findMany({
      where: {
        status: "DISBURSED",
        requestedAmount: { gt: 0 },
        OR: [
          { payoutChannel: { in: ["AFRIMONEY_CASHIN", "AFRIMONEY_MANUAL"] } },
          {
            AND: [
              { payoutMethod: "AfriMoney" },
              { OR: [{ payoutChannel: null }, { payoutChannel: { in: ["AFRIMONEY_CASHIN", "AFRIMONEY_MANUAL"] } }] },
            ],
          },
        ],
      },
      select: {
        id: true,
        sellerSector: true,
        sellerId: true,
        requestedAmount: true,
        status: true,
        payoutChannel: true,
        sourceBucket: true,
        sourceWallet: true,
        payoutAccountSnapshot: true,
        payoutReference: true,
        disbursedByAdminId: true,
        requestedAt: true,
        disbursedAt: true,
      },
      orderBy: [{ disbursedAt: "desc" }, { requestedAt: "desc" }],
      take: 2500,
    }),
  ])

  const adminIds = Array.from(
    new Set(
      [
        ...completedSweeps.map((s) => s.initiatedByAdminId),
        ...disbursedCashIns.map((c) => c.disbursedByAdminId),
      ].filter((id): id is string => Boolean(id && id !== "SYSTEM_DAILY_BATCH"))
    )
  )
  const adminUsers =
    adminIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, name: true, email: true },
        })
      : []
  const adminMap = new Map(adminUsers.map((u) => [u.id, u]))

  // Track known external / receipt IDs so unmatched callbacks that later matched aren't double-counted
  const knownTxnIds = new Set<string>()
  const knownFtxnIds = new Set<string>()
  const rememberIds = (txnId?: string | null, ftxnId?: string | null) => {
    if (txnId && txnId.trim()) knownTxnIds.add(txnId.trim().toUpperCase())
    if (ftxnId && ftxnId.trim()) knownFtxnIds.add(ftxnId.trim().toUpperCase())
  }

  // Reconciliation accumulator across all 4 production wallets
  const reconMap: Record<PlatformAccountBucket, WalletBucketReconciliation> = {
    MAIN: {
      bucket: PlatformAccountBucket.MAIN,
      walletMsisdn: msisdnOf(PlatformAccountBucket.MAIN),
      inflowCount: 0,
      inflowTotal: 0,
      externalInflowTotal: 0,
      c2cInflowTotal: 0,
      outflowCount: 0,
      outflowTotal: 0,
      c2cOutflowTotal: 0,
      cashInOutflowTotal: 0,
      netCalculatedBalance: 0,
    },
    PRIVATE: {
      bucket: PlatformAccountBucket.PRIVATE,
      walletMsisdn: msisdnOf(PlatformAccountBucket.PRIVATE),
      inflowCount: 0,
      inflowTotal: 0,
      externalInflowTotal: 0,
      c2cInflowTotal: 0,
      outflowCount: 0,
      outflowTotal: 0,
      c2cOutflowTotal: 0,
      cashInOutflowTotal: 0,
      netCalculatedBalance: 0,
    },
    GENERAL: {
      bucket: PlatformAccountBucket.GENERAL,
      walletMsisdn: msisdnOf(PlatformAccountBucket.GENERAL),
      inflowCount: 0,
      inflowTotal: 0,
      externalInflowTotal: 0,
      c2cInflowTotal: 0,
      outflowCount: 0,
      outflowTotal: 0,
      c2cOutflowTotal: 0,
      cashInOutflowTotal: 0,
      netCalculatedBalance: 0,
    },
    DELIVERY: {
      bucket: PlatformAccountBucket.DELIVERY,
      walletMsisdn: msisdnOf(PlatformAccountBucket.DELIVERY),
      inflowCount: 0,
      inflowTotal: 0,
      externalInflowTotal: 0,
      c2cInflowTotal: 0,
      outflowCount: 0,
      outflowTotal: 0,
      c2cOutflowTotal: 0,
      cashInOutflowTotal: 0,
      netCalculatedBalance: 0,
    },
  }

  const recordInflow = (bucket: PlatformAccountBucket, amt: number, isC2C: boolean) => {
    const target = reconMap[bucket]
    target.inflowCount += 1
    target.inflowTotal = roundMoney2(target.inflowTotal + amt)
    if (isC2C) {
      target.c2cInflowTotal = roundMoney2(target.c2cInflowTotal + amt)
    } else {
      target.externalInflowTotal = roundMoney2(target.externalInflowTotal + amt)
    }
    target.netCalculatedBalance = roundMoney2(target.inflowTotal - target.outflowTotal)
  }

  const recordOutflow = (bucket: PlatformAccountBucket, amt: number, isC2C: boolean) => {
    const target = reconMap[bucket]
    target.outflowCount += 1
    target.outflowTotal = roundMoney2(target.outflowTotal + amt)
    if (isC2C) {
      target.c2cOutflowTotal = roundMoney2(target.c2cOutflowTotal + amt)
    } else {
      target.cashInOutflowTotal = roundMoney2(target.cashInOutflowTotal + amt)
    }
    target.netCalculatedBalance = roundMoney2(target.inflowTotal - target.outflowTotal)
  }

  type InternalEvent = {
    id: string
    category: StatementCategory
    customCategoryLabel?: string
    bucket: PlatformAccountBucket
    targetBucket?: PlatformAccountBucket | null
    amount: number
    ref: string
    afriTxnId: string | null
    afriFtxnId: string | null
    phone: string | null
    partyLabel: string
    subLabel: string | null
    orderOrPayoutStatus: string | null
    triggerLabel: string | null
    entitySection: WalletStatementRow["entitySection"]
    entityId: string
    correlationKey: string | null
    timestamp: Date
    kind: "EXTERNAL_IN" | "EXTERNAL_OUT" | "C2C"
  }

  const events: InternalEvent[] = []

  // 1. Customer Product / Service Orders -> MAIN
  for (const o of orders) {
    rememberIds(o.afriTxnId, o.afriFtxnId)
    const bucket = resolveAfriBucket({
      explicitBucket: o.accountBucket,
      merchantWallet: o.afriMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(o.totalAmount || 0))
    if (amt <= 0) continue
    recordInflow(bucket, amt, false)
    events.push({
      id: `order:${o.id}`,
      category: "CUSTOMER_ORDER",
      bucket,
      amount: amt,
      ref: o.orderNumber || o.id,
      afriTxnId: o.afriTxnId,
      afriFtxnId: o.afriFtxnId,
      phone: o.afriMsisdn || o.shippingPhone || null,
      partyLabel: o.customer?.name || o.shippingFullName || o.customer?.email || "Customer",
      subLabel: `Order Status: ${o.status}`,
      orderOrPayoutStatus: o.status,
      triggerLabel: "Customer Checkout",
      entitySection: "ORDER",
      entityId: o.id,
      correlationKey: null,
      timestamp: o.paidAt || o.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 2. Customer Food Orders -> MAIN
  for (const f of foodOrders) {
    rememberIds(f.afriTxnId, f.afriFtxnId)
    const bucket = resolveAfriBucket({
      explicitBucket: f.accountBucket,
      merchantWallet: f.afriMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(f.totalAmount || 0))
    if (amt <= 0) continue
    recordInflow(bucket, amt, false)
    events.push({
      id: `food:${f.id}`,
      category: "CUSTOMER_FOOD",
      bucket,
      amount: amt,
      ref: f.orderNumber || f.id,
      afriTxnId: f.afriTxnId,
      afriFtxnId: f.afriFtxnId,
      phone: f.afriMsisdn || f.deliveryPhone || null,
      partyLabel: f.customer?.name || f.deliveryFullName || f.customer?.email || "Customer",
      subLabel: `Food Order Status: ${f.status}`,
      orderOrPayoutStatus: f.status,
      triggerLabel: "Food Checkout",
      entitySection: "FOOD_ORDER",
      entityId: f.id,
      correlationKey: null,
      timestamp: f.paidAt || f.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 3. Customer Hotel Bookings -> MAIN
  for (const h of hotelBookings) {
    rememberIds(h.afriTxnId, h.afriFtxnId)
    const bucket = resolveAfriBucket({
      explicitBucket: h.accountBucket,
      merchantWallet: h.afriMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(h.totalPrice || 0))
    if (amt <= 0) continue
    recordInflow(bucket, amt, false)
    events.push({
      id: `hotel:${h.id}`,
      category: "CUSTOMER_HOTEL",
      bucket,
      amount: amt,
      ref: `HTL-${h.id.slice(-8).toUpperCase()}`,
      afriTxnId: h.afriTxnId,
      afriFtxnId: h.afriFtxnId,
      phone: h.afriMsisdn || h.guestPhone || null,
      partyLabel: h.user?.name || h.guestName || h.user?.email || "Hotel Guest",
      subLabel: `Booking Status: ${h.status}`,
      orderOrPayoutStatus: h.status,
      triggerLabel: "Hotel Booking",
      entitySection: "HOTEL_BOOKING",
      entityId: h.id,
      correlationKey: null,
      timestamp: h.paidAt || h.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 4. Seller & Customer Ads -> GENERAL
  for (const ad of ads) {
    rememberIds(ad.afriTxnId, ad.afriFtxnId)
    const bucket = resolveAfriBucket({
      explicitBucket: ad.accountBucket,
      merchantWallet: ad.afriMerchantWallet,
      fallbackBucket: PlatformAccountBucket.GENERAL,
      walletMap,
    })
    if (!bucket) continue
    const rawAmt = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget || 0)
    const amt = roundMoney2(rawAmt)
    if (amt <= 0) continue
    recordInflow(bucket, amt, false)
    const ownerUser =
      ad.seller?.user || ad.hotelSeller?.user || ad.restaurantSeller?.user || ad.customer
    events.push({
      id: `ad:${ad.id}`,
      category: "AD_PAYMENT",
      bucket,
      amount: amt,
      ref: `AD-${ad.id.slice(-8).toUpperCase()}`,
      afriTxnId: ad.afriTxnId,
      afriFtxnId: ad.afriFtxnId,
      phone: ad.afriMsisdn || null,
      partyLabel: ownerUser?.name || ownerUser?.email || "Advertiser",
      subLabel: ad.title,
      orderOrPayoutStatus: ad.status,
      triggerLabel: ad.customer ? "Customer Ad" : "Seller Ad",
      entitySection: "SELLER_AD",
      entityId: ad.id,
      correlationKey: null,
      timestamp: ad.paidAt || ad.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 5. Seller Subscriptions -> GENERAL
  for (const sub of subscriptions) {
    rememberIds(sub.afriTxnId, sub.afriFtxnId)
    const bucket = resolveAfriBucket({
      explicitBucket: sub.accountBucket,
      merchantWallet: sub.afriMerchantWallet,
      fallbackBucket: PlatformAccountBucket.GENERAL,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(sub.paidPrice || 0))
    if (amt <= 0) continue
    recordInflow(bucket, amt, false)
    const ownerUser =
      sub.seller?.user || sub.hotelSeller?.user || sub.restaurantSeller?.user
    const planLabel = sub.plan?.displayName || sub.plan?.name || sub.sellerType
    events.push({
      id: `sub:${sub.id}`,
      category: "SUBSCRIPTION",
      bucket,
      amount: amt,
      ref: `SUB-${sub.id.slice(-8).toUpperCase()}`,
      afriTxnId: sub.afriTxnId,
      afriFtxnId: sub.afriFtxnId,
      phone: sub.afriMsisdn || null,
      partyLabel: ownerUser?.name || ownerUser?.email || "Seller",
      subLabel: `${planLabel} (${sub.sellerType})`,
      orderOrPayoutStatus: sub.status,
      triggerLabel: "Seller Subscription",
      entitySection: "SUBSCRIPTION",
      entityId: sub.id,
      correlationKey: null,
      timestamp: sub.paidAt || sub.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 5B. Legacy Subscription tables (only if not already covered by SubscriptionPurchase above)
  const legacySubsCombined = [
    ...legacyProdSubs.map((s) => ({
      ...s,
      sellerTypeLabel: "PRODUCT_SERVICE",
      owner: s.seller?.user,
    })),
    ...legacyHotelSubs.map((s) => ({
      ...s,
      sellerTypeLabel: "HOTEL",
      owner: s.hotelSeller?.user,
    })),
    ...legacyRestSubs.map((s) => ({
      ...s,
      sellerTypeLabel: "RESTAURANT",
      owner: s.restaurantSeller?.user,
    })),
  ]
  for (const lsub of legacySubsCombined) {
    const txnUpper = lsub.afriTxnId?.trim().toUpperCase() || ""
    const ftxnUpper = lsub.afriFtxnId?.trim().toUpperCase() || ""
    if ((txnUpper && knownTxnIds.has(txnUpper)) || (ftxnUpper && knownFtxnIds.has(ftxnUpper))) {
      continue
    }
    rememberIds(lsub.afriTxnId, lsub.afriFtxnId)
    const amt = roundMoney2(Number(lsub.paidPrice ?? lsub.plan?.price ?? 0))
    if (amt <= 0) continue
    const bucket = PlatformAccountBucket.GENERAL
    recordInflow(bucket, amt, false)
    const planLabel = lsub.plan?.displayName || lsub.plan?.name || lsub.sellerTypeLabel
    events.push({
      id: `legacysub:${lsub.id}`,
      category: "SUBSCRIPTION",
      bucket,
      amount: amt,
      ref: `SUB-${lsub.id.slice(-8).toUpperCase()}`,
      afriTxnId: lsub.afriTxnId,
      afriFtxnId: lsub.afriFtxnId,
      phone: lsub.afriMsisdn || null,
      partyLabel: lsub.owner?.name || lsub.owner?.email || "Seller",
      subLabel: `${planLabel} (${lsub.sellerTypeLabel})`,
      orderOrPayoutStatus: lsub.status,
      triggerLabel: "Seller Subscription (Legacy)",
      entitySection: "SUBSCRIPTION",
      entityId: lsub.id,
      correlationKey: null,
      timestamp: lsub.paidAt || lsub.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 6. Unmatched / Direct Push USSD Test Receipts (deduplicated against matched txns and duplicates)
  const seenUnmatchedKeys = new Set<string>()
  for (const log of unmatchedLogs) {
    const txnUpper = log.gatewayTxnId?.trim().toUpperCase() || ""
    const ftxnUpper = log.gatewayFtxnId?.trim().toUpperCase() || ""
    if ((txnUpper && knownTxnIds.has(txnUpper)) || (ftxnUpper && knownFtxnIds.has(ftxnUpper))) {
      continue
    }
    const dedupKey = txnUpper || ftxnUpper || log.correlationKey
    if (dedupKey) {
      if (seenUnmatchedKeys.has(dedupKey)) continue
      seenUnmatchedKeys.add(dedupKey)
    }

    const bucket = resolveAfriBucket({
      explicitBucket: log.accountBucket,
      merchantWallet: log.merchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(log.amount || 0))
    if (amt <= 0) continue
    const resolvedSection: WalletStatementRow["entitySection"] =
      log.paymentSection === "FOOD_ORDER" ||
      log.paymentSection === "HOTEL_BOOKING" ||
      log.paymentSection === "SELLER_AD" ||
      log.paymentSection === "SUBSCRIPTION" ||
      log.paymentSection === "PAYOUT"
        ? log.paymentSection
        : "ORDER"

    recordInflow(bucket, amt, false)
    events.push({
      id: `direct:${log.id}`,
      category: "DIRECT_TEST_RECEIPT",
      bucket,
      amount: amt,
      ref: log.gatewayFtxnId || log.entityRef || log.gatewayTxnId || log.id.slice(-8),
      afriTxnId: log.gatewayTxnId,
      afriFtxnId: log.gatewayFtxnId,
      phone: log.payerPhone || null,
      partyLabel: log.payerPhone ? `Subscriber ${log.payerPhone}` : "Direct AfriMoney Payer",
      subLabel: log.message || "Direct / Diagnostic Push USSD Receipt",
      orderOrPayoutStatus: "COMPLETED",
      triggerLabel: "Direct / Test Push USSD",
      entitySection: resolvedSection,
      entityId: log.id,
      correlationKey: log.correlationKey,
      timestamp: log.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  // 7. Internal C2C Transfers (Cron, Admin Manual, and C2C Tests)
  for (const sw of completedSweeps) {
    const cleanFromWallet = (sw.fromWallet || "").trim()
    const cleanToWallet = (sw.toWallet || "").trim()
    if (
      walletMap.size > 0 &&
      ((cleanFromWallet && !walletMap.has(cleanFromWallet)) ||
        (cleanToWallet && !walletMap.has(cleanToWallet)))
    ) {
      continue
    }
    const fromBucket =
      (cleanFromWallet && walletMap.get(cleanFromWallet)) ||
      (BUCKETS.includes(sw.fromBucket) ? sw.fromBucket : PlatformAccountBucket.MAIN)
    const toBucket =
      (cleanToWallet && walletMap.get(cleanToWallet)) ||
      (BUCKETS.includes(sw.toBucket) ? sw.toBucket : PlatformAccountBucket.PRIVATE)
    const amt = roundMoney2(Number(sw.totalAmount || 0))
    if (amt <= 0) continue

    recordOutflow(fromBucket, amt, true)
    recordInflow(toBucket, amt, true)

    const isTest = sw.mode === "C2C_TEST"
    const isCron = sw.initiatedByAdminId === "SYSTEM_DAILY_BATCH"
    const adminUser =
      sw.initiatedByAdminId && sw.initiatedByAdminId !== "SYSTEM_DAILY_BATCH"
        ? adminMap.get(sw.initiatedByAdminId)
        : null
    const triggerLabel = isCron
      ? "Daily Cron"
      : isTest
      ? "C2C Test"
      : "Admin Manual"

    events.push({
      id: `c2c:${sw.id}`,
      category: isTest ? "C2C_TEST" : "C2C_SWEEP",
      bucket: fromBucket,
      targetBucket: toBucket,
      amount: amt,
      ref: sw.sweepRef,
      afriTxnId: sw.externalTransferId,
      afriFtxnId: sw.sweepRef,
      phone: msisdnOf(toBucket),
      partyLabel: adminUser ? `${adminUser.name || adminUser.email}` : triggerLabel,
      subLabel: sw.note || `${fromBucket} -> ${toBucket} (${sw.entryCount} entries)`,
      orderOrPayoutStatus: sw.status,
      triggerLabel,
      entitySection: "PAYOUT",
      entityId: sw.id,
      correlationKey: `SWEEP:${sw.sweepRef}`,
      timestamp: sw.createdAt,
      kind: "C2C",
    })
  }

  // 8. Disbursed Seller & Rider AfriMoney CashIn Payouts
  for (const c of disbursedCashIns) {
    const fallbackBucket =
      c.sellerSector === "RIDER" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.MAIN
    const bucket = resolveAfriBucket({
      explicitBucket: c.sourceBucket,
      merchantWallet: c.sourceWallet,
      fallbackBucket,
      walletMap,
    })
    if (!bucket) continue
    const amt = roundMoney2(Number(c.requestedAmount || 0))
    if (amt <= 0) continue
    recordOutflow(bucket, amt, false)

    const isCashInApi = c.payoutChannel !== "AFRIMONEY_MANUAL"
    const sectorRoleLabel = c.sellerSector === "RIDER" ? "Rider" : "Seller"
    const adminUser = c.disbursedByAdminId ? adminMap.get(c.disbursedByAdminId) : null
    events.push({
      id: `cashin:${c.id}`,
      category: "CASHIN_PAYOUT",
      customCategoryLabel: isCashInApi
        ? `CashIn Payout (${sectorRoleLabel})`
        : `AfriMoney Manual (${sectorRoleLabel})`,
      bucket,
      amount: amt,
      ref: `PAY-${c.id.slice(-8).toUpperCase()}`,
      afriTxnId: c.payoutReference,
      afriFtxnId: null,
      phone: null,
      partyLabel: `${c.sellerSector} · ${c.sellerId.slice(-8)}`,
      subLabel: c.payoutAccountSnapshot || (isCashInApi ? "AfriMoney CashIn" : "AfriMoney Manual Payout"),
      orderOrPayoutStatus: c.status,
      triggerLabel: adminUser
        ? `Admin: ${adminUser.name || adminUser.email}`
        : isCashInApi
        ? "Admin CashIn"
        : "Admin Manual",
      entitySection: "PAYOUT",
      entityId: c.id,
      correlationKey: null,
      timestamp: c.disbursedAt || c.requestedAt,
      kind: "EXTERNAL_OUT",
    })
  }

  // Sort all events newest-first
  events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())

  const bucketFilterUpper = (params.bucketFilter || "ALL").toUpperCase()
  const activeBucketFilter = BUCKETS.includes(bucketFilterUpper as PlatformAccountBucket)
    ? (bucketFilterUpper as PlatformAccountBucket)
    : null
  const categoryFilterUpper = (params.categoryFilter || "ALL").toUpperCase()
  const directionFilterUpper = (params.directionFilter || "ALL").toUpperCase()
  const searchLower = (params.search || "").trim().toLowerCase()

  const projectedRows: WalletStatementRow[] = []
  let filteredInflowTotal = 0
  let filteredOutflowTotal = 0
  let filteredInternalTotal = 0

  for (const ev of events) {
    if (params.dateGte && ev.timestamp < params.dateGte) continue
    if (params.dateLte && ev.timestamp > params.dateLte) continue
    if (!matchesCategoryFilter(ev.category, categoryFilterUpper)) continue

    let rowDirection: StatementDirection
    let rowBucket: PlatformAccountBucket
    let rowTargetBucket: PlatformAccountBucket | null = null
    let signedAmount = 0

    if (ev.kind === "C2C") {
      const fromB = ev.bucket
      const toB = ev.targetBucket || PlatformAccountBucket.PRIVATE

      if (activeBucketFilter) {
        if (fromB === activeBucketFilter && toB === activeBucketFilter) {
          rowDirection = "INTERNAL"
          rowBucket = activeBucketFilter
          rowTargetBucket = toB
          signedAmount = 0
        } else if (fromB === activeBucketFilter) {
          rowDirection = "OUT"
          rowBucket = fromB
          rowTargetBucket = toB
          signedAmount = -ev.amount
        } else if (toB === activeBucketFilter) {
          rowDirection = "IN"
          rowBucket = toB
          rowTargetBucket = fromB
          signedAmount = ev.amount
        } else {
          continue
        }
      } else {
        rowDirection = "INTERNAL"
        rowBucket = fromB
        rowTargetBucket = toB
        signedAmount = 0
      }
    } else if (ev.kind === "EXTERNAL_IN") {
      if (activeBucketFilter && ev.bucket !== activeBucketFilter) continue
      rowDirection = "IN"
      rowBucket = ev.bucket
      signedAmount = ev.amount
    } else {
      if (activeBucketFilter && ev.bucket !== activeBucketFilter) continue
      rowDirection = "OUT"
      rowBucket = ev.bucket
      signedAmount = -ev.amount
    }

    if (directionFilterUpper === "IN" && rowDirection !== "IN") continue
    if (directionFilterUpper === "OUT" && rowDirection !== "OUT") continue

    if (searchLower) {
      const haystack = [
        ev.ref,
        ev.afriTxnId,
        ev.afriFtxnId,
        ev.phone,
        ev.partyLabel,
        ev.subLabel,
        ev.triggerLabel,
        rowBucket,
        rowTargetBucket,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      if (!haystack.includes(searchLower)) continue
    }

    if (rowDirection === "IN") {
      filteredInflowTotal = roundMoney2(filteredInflowTotal + ev.amount)
    } else if (rowDirection === "OUT") {
      filteredOutflowTotal = roundMoney2(filteredOutflowTotal + ev.amount)
    } else {
      filteredInternalTotal = roundMoney2(filteredInternalTotal + ev.amount)
    }

    projectedRows.push({
      id: ev.id,
      category: ev.category,
      categoryLabel: ev.customCategoryLabel || formatCategoryLabel(ev.category),
      direction: rowDirection,
      bucket: rowBucket,
      targetBucket: rowTargetBucket,
      walletMsisdn: msisdnOf(rowBucket),
      targetWalletMsisdn: rowTargetBucket ? msisdnOf(rowTargetBucket) : null,
      signedAmount,
      amount: ev.amount,
      ref: ev.ref,
      afriTxnId: ev.afriTxnId,
      afriFtxnId: ev.afriFtxnId,
      phone: ev.phone,
      partyLabel: ev.partyLabel,
      subLabel: ev.subLabel,
      orderOrPayoutStatus: ev.orderOrPayoutStatus,
      triggerLabel: ev.triggerLabel,
      entitySection: ev.entitySection,
      entityId: ev.entityId,
      correlationKey: ev.correlationKey,
      timestamp: ev.timestamp.toISOString(),
    })
  }

  const page = Math.max(1, params.page || 1)
  const limit = Math.min(2000, Math.max(1, params.limit || 25))
  const total = projectedRows.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const safePage = Math.min(page, totalPages)
  const start = (safePage - 1) * limit
  const entries = projectedRows.slice(start, start + limit)

  const reconciliation = BUCKETS.map((b) => reconMap[b])
  const combinedReconciliation = {
    externalInflowTotal: roundMoney2(
      reconciliation.reduce((sum, r) => sum + r.externalInflowTotal, 0)
    ),
    cashInOutflowTotal: roundMoney2(
      reconciliation.reduce((sum, r) => sum + r.cashInOutflowTotal, 0)
    ),
    internalC2CTotal: roundMoney2(
      reconciliation.reduce((sum, r) => sum + r.c2cInflowTotal, 0)
    ),
    netCombinedBalance: roundMoney2(
      reconciliation.reduce((sum, r) => sum + r.netCalculatedBalance, 0)
    ),
  }

  return {
    reconciliation,
    combinedReconciliation,
    filteredSummary: {
      count: total,
      inflowTotal: filteredInflowTotal,
      outflowTotal: filteredOutflowTotal,
      internalTotal: filteredInternalTotal,
      netTotal: roundMoney2(filteredInflowTotal - filteredOutflowTotal),
    },
    entries,
    pagination: {
      page: safePage,
      limit,
      total,
      totalPages,
    },
  }
}
