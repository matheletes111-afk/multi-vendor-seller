import { PlatformAccountBucket } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getOrangeMoneyBucketMsisdn } from "@/lib/orangemoney"
import { roundMoney2 } from "@/lib/platform-split-ledger"
import type {
  WalletBucketReconciliation,
  WalletStatementParams,
  WalletStatementResponse,
  WalletStatementRow,
} from "@/lib/afrimoney-wallet-statement"

const BUCKETS: PlatformAccountBucket[] = [
  PlatformAccountBucket.MAIN,
  PlatformAccountBucket.PRIVATE,
  PlatformAccountBucket.GENERAL,
  PlatformAccountBucket.DELIVERY,
]

type StatementDirection = "IN" | "OUT" | "INTERNAL"
type StatementCategory =
  | "CUSTOMER_ORDER"
  | "CUSTOMER_FOOD"
  | "CUSTOMER_HOTEL"
  | "AD_PAYMENT"
  | "SUBSCRIPTION"
  | "C2C_SWEEP"
  | "C2C_TEST"
  | "CASHIN_PAYOUT"

function buildOrangeWalletLookupMap(): Map<string, PlatformAccountBucket> {
  const map = new Map<string, PlatformAccountBucket>()
  for (const b of BUCKETS) {
    const msisdn = getOrangeMoneyBucketMsisdn(b).trim()
    if (msisdn && !map.has(msisdn)) {
      map.set(msisdn, b)
    }
  }
  return map
}

function resolveOrangeBucket(params: {
  explicitBucket: PlatformAccountBucket | null | undefined
  merchantWallet: string | null | undefined
  fallbackBucket: PlatformAccountBucket
  walletMap: Map<string, PlatformAccountBucket>
}): PlatformAccountBucket {
  // Prefer explicitBucket first so shared Testbed MSISDN (76830817) stays separated by logical role
  if (params.explicitBucket && BUCKETS.includes(params.explicitBucket)) {
    return params.explicitBucket
  }
  const cleanWallet = (params.merchantWallet || "").trim()
  if (cleanWallet) {
    const mapped = params.walletMap.get(cleanWallet)
    if (mapped) return mapped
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
      return "P2P Transfer"
    case "C2C_TEST":
      return "P2P Transfer (Test)"
    case "CASHIN_PAYOUT":
      return "Orange Payout"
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
      return false
    default:
      return true
  }
}

/**
 * Builds the Orange Money 4-wallet reconciliation & statement ledger across WebPay collections,
 * Cellcube P2P internal transfers, and Seller/Rider Orange Money disbursements.
 */
export async function buildOrangeMoneyWalletStatement(
  params: WalletStatementParams
): Promise<WalletStatementResponse> {
  const walletMap = buildOrangeWalletLookupMap()
  const msisdnOf = (b: PlatformAccountBucket) => getOrangeMoneyBucketMsisdn(b)

  const [
    orders,
    foodOrders,
    hotelBookings,
    ads,
    subscriptions,
    completedSweeps,
    disbursedPayouts,
  ] = await Promise.all([
    prisma.order.findMany({
      where: {
        paymentMethod: "ORANGE_MONEY",
        paymentStatus: "COMPLETED",
        totalAmount: { gt: 0 },
      },
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        status: true,
        omTxnId: true,
        omOrderId: true,
        omMsisdn: true,
        omMerchantWallet: true,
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
        paymentMethod: "ORANGE_MONEY",
        paymentStatus: "COMPLETED",
        totalAmount: { gt: 0 },
      },
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        status: true,
        omTxnId: true,
        omOrderId: true,
        omMsisdn: true,
        omMerchantWallet: true,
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
        paymentMethod: "ORANGE_MONEY",
        paymentStatus: "COMPLETED",
        totalPrice: { gt: 0 },
      },
      select: {
        id: true,
        totalPrice: true,
        status: true,
        omTxnId: true,
        omOrderId: true,
        omMsisdn: true,
        omMerchantWallet: true,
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
        paymentMethod: "ORANGE_MONEY",
        paymentStatus: "COMPLETED",
      },
      select: {
        id: true,
        title: true,
        status: true,
        payableAmount: true,
        totalBudget: true,
        omTxnId: true,
        omOrderId: true,
        omMsisdn: true,
        omMerchantWallet: true,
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
        paymentMethod: "ORANGE_MONEY",
        paidPrice: { gt: 0 },
        OR: [{ paidAt: { not: null } }, { status: { in: ["ACTIVE", "QUEUED", "EXPIRED"] } }],
      },
      select: {
        id: true,
        sellerType: true,
        paidPrice: true,
        status: true,
        omTxnId: true,
        omOrderId: true,
        omMsisdn: true,
        omMerchantWallet: true,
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
    prisma.platformWalletSweepBatch.findMany({
      where: {
        gateway: "ORANGE_MONEY",
        status: "COMPLETED",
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
        status: true,
        externalTransferId: true,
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
        OR: [
          { payoutChannel: { in: ["ORANGE_MONEY", "ORANGE_MONEY_P2P", "ORANGE_MONEY_MANUAL"] } },
          { payoutMethod: { contains: "Orange", mode: "insensitive" } },
        ],
      },
      select: {
        id: true,
        sellerSector: true,
        sellerId: true,
        requestedAmount: true,
        payoutChannel: true,
        sourceBucket: true,
        sourceWallet: true,
        payoutAccountSnapshot: true,
        payoutReference: true,
        disbursedByAdminId: true,
        disbursedAt: true,
        requestedAt: true,
        status: true,
      },
      orderBy: [{ disbursedAt: "desc" }, { requestedAt: "desc" }],
      take: 2500,
    }),
  ])

  const adminIds = Array.from(
    new Set(
      [
        ...completedSweeps.map((s) => s.initiatedByAdminId),
        ...disbursedPayouts.map((c) => c.disbursedByAdminId),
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

  const makeEmptyRecon = (bucket: PlatformAccountBucket): WalletBucketReconciliation => ({
    bucket,
    walletMsisdn: msisdnOf(bucket),
    inflowCount: 0,
    inflowTotal: 0,
    externalInflowTotal: 0,
    c2cInflowTotal: 0,
    outflowCount: 0,
    outflowTotal: 0,
    c2cOutflowTotal: 0,
    cashInOutflowTotal: 0,
    netCalculatedBalance: 0,
  })

  const reconMap: Record<PlatformAccountBucket, WalletBucketReconciliation> = {
    MAIN: makeEmptyRecon(PlatformAccountBucket.MAIN),
    PRIVATE: makeEmptyRecon(PlatformAccountBucket.PRIVATE),
    GENERAL: makeEmptyRecon(PlatformAccountBucket.GENERAL),
    DELIVERY: makeEmptyRecon(PlatformAccountBucket.DELIVERY),
  }

  type RawEvent = {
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
    subLabel: string
    orderOrPayoutStatus: string
    triggerLabel: string
    entitySection: "ORDER" | "FOOD_ORDER" | "HOTEL_BOOKING" | "SELLER_AD" | "SUBSCRIPTION" | "PAYOUT"
    entityId: string
    correlationKey: string | null
    timestamp: Date
    kind: "EXTERNAL_IN" | "EXTERNAL_OUT" | "C2C"
  }

  const events: RawEvent[] = []

  for (const o of orders) {
    const bucket = resolveOrangeBucket({
      explicitBucket: o.accountBucket,
      merchantWallet: o.omMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    const amt = roundMoney2(Number(o.totalAmount || 0))
    if (amt <= 0) continue
    reconMap[bucket].inflowCount += 1
    reconMap[bucket].inflowTotal = roundMoney2(reconMap[bucket].inflowTotal + amt)
    reconMap[bucket].externalInflowTotal = roundMoney2(reconMap[bucket].externalInflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance + amt)
    events.push({
      id: `order:${o.id}`,
      category: "CUSTOMER_ORDER",
      bucket,
      amount: amt,
      ref: o.orderNumber,
      afriTxnId: o.omTxnId,
      afriFtxnId: o.omOrderId,
      phone: o.omMsisdn || o.shippingPhone || null,
      partyLabel: o.customer?.name || o.shippingFullName || o.customer?.email || "Customer",
      subLabel: `Order #${o.orderNumber}`,
      orderOrPayoutStatus: o.status,
      triggerLabel: "Customer WebPay",
      entitySection: "ORDER",
      entityId: o.id,
      correlationKey: null,
      timestamp: o.paidAt || o.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  for (const f of foodOrders) {
    const bucket = resolveOrangeBucket({
      explicitBucket: f.accountBucket,
      merchantWallet: f.omMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    const amt = roundMoney2(Number(f.totalAmount || 0))
    if (amt <= 0) continue
    reconMap[bucket].inflowCount += 1
    reconMap[bucket].inflowTotal = roundMoney2(reconMap[bucket].inflowTotal + amt)
    reconMap[bucket].externalInflowTotal = roundMoney2(reconMap[bucket].externalInflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance + amt)
    events.push({
      id: `food:${f.id}`,
      category: "CUSTOMER_FOOD",
      bucket,
      amount: amt,
      ref: f.orderNumber,
      afriTxnId: f.omTxnId,
      afriFtxnId: f.omOrderId,
      phone: f.omMsisdn || f.deliveryPhone || null,
      partyLabel: f.customer?.name || f.deliveryFullName || f.customer?.email || "Customer",
      subLabel: `Food #${f.orderNumber}`,
      orderOrPayoutStatus: f.status,
      triggerLabel: "Customer WebPay",
      entitySection: "FOOD_ORDER",
      entityId: f.id,
      correlationKey: null,
      timestamp: f.paidAt || f.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  for (const h of hotelBookings) {
    const bucket = resolveOrangeBucket({
      explicitBucket: h.accountBucket,
      merchantWallet: h.omMerchantWallet,
      fallbackBucket: PlatformAccountBucket.MAIN,
      walletMap,
    })
    const amt = roundMoney2(Number(h.totalPrice || 0))
    if (amt <= 0) continue
    reconMap[bucket].inflowCount += 1
    reconMap[bucket].inflowTotal = roundMoney2(reconMap[bucket].inflowTotal + amt)
    reconMap[bucket].externalInflowTotal = roundMoney2(reconMap[bucket].externalInflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance + amt)
    events.push({
      id: `hotel:${h.id}`,
      category: "CUSTOMER_HOTEL",
      bucket,
      amount: amt,
      ref: `HTL-${h.id.slice(-8).toUpperCase()}`,
      afriTxnId: h.omTxnId,
      afriFtxnId: h.omOrderId,
      phone: h.omMsisdn || h.guestPhone || null,
      partyLabel: h.user?.name || h.guestName || h.user?.email || "Guest",
      subLabel: `Hotel Booking`,
      orderOrPayoutStatus: h.status,
      triggerLabel: "Guest WebPay",
      entitySection: "HOTEL_BOOKING",
      entityId: h.id,
      correlationKey: null,
      timestamp: h.paidAt || h.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  for (const ad of ads) {
    const amt = roundMoney2(Number(ad.payableAmount ?? ad.totalBudget ?? 0))
    if (amt <= 0) continue
    const bucket = resolveOrangeBucket({
      explicitBucket: ad.accountBucket,
      merchantWallet: ad.omMerchantWallet,
      fallbackBucket: PlatformAccountBucket.GENERAL,
      walletMap,
    })
    const partyUser =
      ad.seller?.user || ad.hotelSeller?.user || ad.restaurantSeller?.user || ad.customer
    reconMap[bucket].inflowCount += 1
    reconMap[bucket].inflowTotal = roundMoney2(reconMap[bucket].inflowTotal + amt)
    reconMap[bucket].externalInflowTotal = roundMoney2(reconMap[bucket].externalInflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance + amt)
    events.push({
      id: `ad:${ad.id}`,
      category: "AD_PAYMENT",
      bucket,
      amount: amt,
      ref: `AD-${ad.id.slice(-8).toUpperCase()}`,
      afriTxnId: ad.omTxnId,
      afriFtxnId: ad.omOrderId,
      phone: ad.omMsisdn || null,
      partyLabel: partyUser?.name || partyUser?.email || "Advertiser",
      subLabel: ad.title,
      orderOrPayoutStatus: ad.status,
      triggerLabel: "Seller WebPay",
      entitySection: "SELLER_AD",
      entityId: ad.id,
      correlationKey: null,
      timestamp: ad.paidAt || ad.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  for (const sub of subscriptions) {
    const amt = roundMoney2(Number(sub.paidPrice || 0))
    if (amt <= 0) continue
    const bucket = resolveOrangeBucket({
      explicitBucket: sub.accountBucket,
      merchantWallet: sub.omMerchantWallet,
      fallbackBucket: PlatformAccountBucket.GENERAL,
      walletMap,
    })
    const partyUser =
      sub.seller?.user || sub.hotelSeller?.user || sub.restaurantSeller?.user
    reconMap[bucket].inflowCount += 1
    reconMap[bucket].inflowTotal = roundMoney2(reconMap[bucket].inflowTotal + amt)
    reconMap[bucket].externalInflowTotal = roundMoney2(reconMap[bucket].externalInflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance + amt)
    events.push({
      id: `sub:${sub.id}`,
      category: "SUBSCRIPTION",
      bucket,
      amount: amt,
      ref: `SUB-${sub.id.slice(-8).toUpperCase()}`,
      afriTxnId: sub.omTxnId,
      afriFtxnId: sub.omOrderId,
      phone: sub.omMsisdn || null,
      partyLabel: partyUser?.name || partyUser?.email || `${sub.sellerType} Seller`,
      subLabel: `${sub.plan?.displayName || sub.plan?.name || "Subscription"} (${sub.sellerType})`,
      orderOrPayoutStatus: sub.status,
      triggerLabel: "Seller WebPay",
      entitySection: "SUBSCRIPTION",
      entityId: sub.id,
      correlationKey: null,
      timestamp: sub.paidAt || sub.createdAt,
      kind: "EXTERNAL_IN",
    })
  }

  for (const sw of completedSweeps) {
    const fromB = BUCKETS.includes(sw.fromBucket) ? sw.fromBucket : PlatformAccountBucket.MAIN
    const toB = BUCKETS.includes(sw.toBucket) ? sw.toBucket : PlatformAccountBucket.PRIVATE
    const amt = roundMoney2(Number(sw.totalAmount || 0))
    if (amt <= 0) continue
    if (fromB !== toB) {
      reconMap[fromB].outflowCount += 1
      reconMap[fromB].outflowTotal = roundMoney2(reconMap[fromB].outflowTotal + amt)
      reconMap[fromB].c2cOutflowTotal = roundMoney2(reconMap[fromB].c2cOutflowTotal + amt)
      reconMap[fromB].netCalculatedBalance = roundMoney2(reconMap[fromB].netCalculatedBalance - amt)
      reconMap[toB].inflowCount += 1
      reconMap[toB].inflowTotal = roundMoney2(reconMap[toB].inflowTotal + amt)
      reconMap[toB].c2cInflowTotal = roundMoney2(reconMap[toB].c2cInflowTotal + amt)
      reconMap[toB].netCalculatedBalance = roundMoney2(reconMap[toB].netCalculatedBalance + amt)
    }

    const isTest = sw.mode === "C2C_TEST"
    const adminUser = sw.initiatedByAdminId ? adminMap.get(sw.initiatedByAdminId) : null
    events.push({
      id: `sweep:${sw.id}`,
      category: isTest ? "C2C_TEST" : "C2C_SWEEP",
      bucket: fromB,
      targetBucket: toB,
      amount: amt,
      ref: sw.sweepRef,
      afriTxnId: sw.externalTransferId || null,
      afriFtxnId: sw.sweepRef,
      phone: null,
      partyLabel: `${fromB} (${sw.fromWallet}) → ${toB} (${sw.toWallet})`,
      subLabel:
        sw.note ||
        `${sw.mode} (${sw.entryCount} ${sw.entryCount === 1 ? "entry" : "entries"})`,
      orderOrPayoutStatus: sw.status,
      triggerLabel:
        sw.initiatedByAdminId === "SYSTEM_DAILY_BATCH"
          ? "Daily Cron"
          : adminUser
          ? `Admin: ${adminUser.name || adminUser.email}`
          : isTest
          ? "Admin P2P Test"
          : "Admin Manual",
      entitySection: "PAYOUT",
      entityId: sw.id,
      correlationKey: `SWEEP:${sw.sweepRef}`,
      timestamp: sw.createdAt,
      kind: "C2C",
    })
  }

  for (const p of disbursedPayouts) {
    const bucket = p.sourceBucket && BUCKETS.includes(p.sourceBucket)
      ? p.sourceBucket
      : p.sellerSector === "RIDER"
      ? PlatformAccountBucket.DELIVERY
      : PlatformAccountBucket.MAIN
    const amt = roundMoney2(Number(p.requestedAmount || 0))
    if (amt <= 0) continue

    reconMap[bucket].outflowCount += 1
    reconMap[bucket].outflowTotal = roundMoney2(reconMap[bucket].outflowTotal + amt)
    reconMap[bucket].cashInOutflowTotal = roundMoney2(reconMap[bucket].cashInOutflowTotal + amt)
    reconMap[bucket].netCalculatedBalance = roundMoney2(reconMap[bucket].netCalculatedBalance - amt)

    const isP2p = p.payoutChannel === "ORANGE_MONEY_P2P"
    const sectorRoleLabel = p.sellerSector === "RIDER" ? "Rider" : "Seller"
    const adminUser = p.disbursedByAdminId ? adminMap.get(p.disbursedByAdminId) : null
    events.push({
      id: `cashin:${p.id}`,
      category: "CASHIN_PAYOUT",
      customCategoryLabel: isP2p
        ? `Orange P2P Payout (${sectorRoleLabel})`
        : `Orange Manual (${sectorRoleLabel})`,
      bucket,
      amount: amt,
      ref: `PAY-${p.id.slice(-8).toUpperCase()}`,
      afriTxnId: p.payoutReference,
      afriFtxnId: null,
      phone: null,
      partyLabel: `${p.sellerSector} · ${p.sellerId.slice(-8)}`,
      subLabel: p.payoutAccountSnapshot || "Orange Money Payout",
      orderOrPayoutStatus: p.status,
      triggerLabel: adminUser ? `Admin: ${adminUser.name || adminUser.email}` : "Admin",
      entitySection: "PAYOUT",
      entityId: p.id,
      correlationKey: null,
      timestamp: p.disbursedAt || p.requestedAt,
      kind: "EXTERNAL_OUT",
    })
  }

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

    if (rowDirection === "IN") filteredInflowTotal = roundMoney2(filteredInflowTotal + ev.amount)
    else if (rowDirection === "OUT") filteredOutflowTotal = roundMoney2(filteredOutflowTotal + ev.amount)
    else filteredInternalTotal = roundMoney2(filteredInternalTotal + ev.amount)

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
    externalInflowTotal: roundMoney2(reconciliation.reduce((s, r) => s + r.externalInflowTotal, 0)),
    cashInOutflowTotal: roundMoney2(reconciliation.reduce((s, r) => s + r.cashInOutflowTotal, 0)),
    internalC2CTotal: roundMoney2(reconciliation.reduce((s, r) => s + r.c2cInflowTotal, 0)),
    netCombinedBalance: roundMoney2(reconciliation.reduce((s, r) => s + r.netCalculatedBalance, 0)),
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
