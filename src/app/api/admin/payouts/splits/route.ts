import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import {
  PaymentGateway,
  PlatformAccountBucket,
  PlatformSplitSettlementState,
  Prisma,
} from "@prisma/client"
import {
  getAfriMoneyBucketMsisdn,
  queryAfriMoneyMerchantBalance,
  type AfriMoneyWalletRole,
} from "@/lib/afrimoney"
import { roundMoney2 } from "@/lib/platform-split-ledger"
import { buildAfriMoneyWalletStatement } from "@/lib/afrimoney-wallet-statement"
import { getOrangeMoneyBucketMsisdn, getOrangeMoneyConfig } from "@/lib/orangemoney"
import { buildOrangeMoneyWalletStatement } from "@/lib/orangemoney-wallet-statement"

export const dynamic = "force-dynamic"

const BUCKETS: PlatformAccountBucket[] = [
  PlatformAccountBucket.MAIN,
  PlatformAccountBucket.PRIVATE,
  PlatformAccountBucket.GENERAL,
  PlatformAccountBucket.DELIVERY,
]

type PeriodKey = "ALL" | "TODAY" | "WEEK" | "MONTH" | "CUSTOM"
type GroupByKey = "DAY" | "WEEK" | "MONTH"

function getUtcBoundaries(now: Date) {
  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
  )
  const dowFromMon = (now.getUTCDay() + 6) % 7
  const weekStart = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - dowFromMon,
      0,
      0,
      0,
      0
    )
  )
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
  )
  return { todayStart, weekStart, monthStart }
}

function getRollupKey(date: Date, groupBy: GroupByKey): { key: string; label: string } {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")

  if (groupBy === "MONTH") {
    const key = `${y}-${m}`
    return { key, label: key }
  }
  if (groupBy === "WEEK") {
    const dowFromMon = (date.getUTCDay() + 6) % 7
    const monday = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - dowFromMon)
    )
    const wy = monday.getUTCFullYear()
    const wm = String(monday.getUTCMonth() + 1).padStart(2, "0")
    const wd = String(monday.getUTCDate()).padStart(2, "0")
    const key = `${wy}-${wm}-${wd}`
    return { key, label: `Week of ${key}` }
  }
  const key = `${y}-${m}-${d}`
  return { key, label: key }
}

function classifySweepTrigger(batch: {
  initiatedByAdminId: string | null
  mode: string
}): "CRON" | "TEST" | "ADMIN_MANUAL" {
  if (batch.initiatedByAdminId === "SYSTEM_DAILY_BATCH") return "CRON"
  if (batch.mode === "C2C_TEST") return "TEST"
  return "ADMIN_MANUAL"
}

type PeriodStats = {
  totalCount: number
  completedCount: number
  failedCount: number
  pendingCount: number
  completedAmount: number
  cronCount: number
  cronAmount: number
  adminManualCount: number
  adminManualAmount: number
  testCount: number
  testAmount: number
  privateAmount: number
  deliveryAmount: number
  generalAmount: number
}

function createEmptyPeriodStats(): PeriodStats {
  return {
    totalCount: 0,
    completedCount: 0,
    failedCount: 0,
    pendingCount: 0,
    completedAmount: 0,
    cronCount: 0,
    cronAmount: 0,
    adminManualCount: 0,
    adminManualAmount: 0,
    testCount: 0,
    testAmount: 0,
    privateAmount: 0,
    deliveryAmount: 0,
    generalAmount: 0,
  }
}

function accumulateSweepBatchStats(
  acc: PeriodStats,
  batch: {
    status: string
    mode: string
    toBucket: PlatformAccountBucket
    initiatedByAdminId: string | null
    totalAmount: Prisma.Decimal | number
  }
) {
  const amt = roundMoney2(Number(batch.totalAmount || 0))
  const trigger = classifySweepTrigger(batch)
  acc.totalCount += 1

  if (batch.status === "COMPLETED") {
    acc.completedCount += 1
    acc.completedAmount = roundMoney2(acc.completedAmount + amt)
    if (trigger === "CRON") {
      acc.cronCount += 1
      acc.cronAmount = roundMoney2(acc.cronAmount + amt)
    } else if (trigger === "TEST") {
      acc.testCount += 1
      acc.testAmount = roundMoney2(acc.testAmount + amt)
    } else {
      acc.adminManualCount += 1
      acc.adminManualAmount = roundMoney2(acc.adminManualAmount + amt)
    }
    if (batch.toBucket === PlatformAccountBucket.PRIVATE) {
      acc.privateAmount = roundMoney2(acc.privateAmount + amt)
    } else if (batch.toBucket === PlatformAccountBucket.DELIVERY) {
      acc.deliveryAmount = roundMoney2(acc.deliveryAmount + amt)
    } else if (batch.toBucket === PlatformAccountBucket.GENERAL) {
      acc.generalAmount = roundMoney2(acc.generalAmount + amt)
    }
  } else if (batch.status === "PENDING") {
    acc.pendingCount += 1
  } else {
    acc.failedCount += 1
  }
}

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const gatewayParam = (searchParams.get("gateway") || "ALL").toUpperCase()
    const bucketParam = (searchParams.get("bucket") || "ALL").toUpperCase()
    const stateParam = (searchParams.get("state") || "ALL").toUpperCase()
    const includeBalances = searchParams.get("includeBalances") === "true"
    const page = Math.max(1, Number(searchParams.get("page") || 1) || 1)
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") || 25) || 25))

    const periodParamRaw = (searchParams.get("period") || "ALL").toUpperCase()
    const periodParam: PeriodKey =
      periodParamRaw === "TODAY" ||
      periodParamRaw === "WEEK" ||
      periodParamRaw === "MONTH" ||
      periodParamRaw === "CUSTOM"
        ? periodParamRaw
        : "ALL"
    const dateFromRaw = searchParams.get("dateFrom")?.trim() || ""
    const dateToRaw = searchParams.get("dateTo")?.trim() || ""
    const groupByRaw = (searchParams.get("groupBy") || "DAY").toUpperCase()
    const groupByParam: GroupByKey =
      groupByRaw === "WEEK" || groupByRaw === "MONTH" ? groupByRaw : "DAY"
    const sweepTriggerParam = (searchParams.get("sweepTrigger") || "ALL").toUpperCase()
    const sweepBucketParam = (searchParams.get("sweepBucket") || "ALL").toUpperCase()
    const sweepStatusParam = (searchParams.get("sweepStatus") || "ALL").toUpperCase()
    const sweepPage = Math.max(1, Number(searchParams.get("sweepPage") || 1) || 1)
    const sweepLimit = Math.min(2000, Math.max(1, Number(searchParams.get("sweepLimit") || 20) || 20))
    const cashInPage = Math.max(1, Number(searchParams.get("cashInPage") || 1) || 1)
    const cashInLimit = Math.min(100, Math.max(1, Number(searchParams.get("cashInLimit") || 20) || 20))
    const stmtBucketParam = (searchParams.get("stmtBucket") || "ALL").toUpperCase()
    const stmtCategoryParam = (searchParams.get("stmtCategory") || "ALL").toUpperCase()
    const stmtDirectionParam = (searchParams.get("stmtDirection") || "ALL").toUpperCase()
    const stmtSearchParam = searchParams.get("stmtSearch")?.trim() || ""
    const stmtPage = Math.max(1, Number(searchParams.get("stmtPage") || 1) || 1)
    const stmtLimit = Math.min(2000, Math.max(1, Number(searchParams.get("stmtLimit") || 25) || 25))

    const validGateway =
      gatewayParam !== "ALL" &&
      Object.values(PaymentGateway).includes(gatewayParam as PaymentGateway)
        ? (gatewayParam as PaymentGateway)
        : null

    const summaryWhere: Prisma.PlatformSplitLedgerWhereInput = {}
    if (validGateway) {
      summaryWhere.gateway = validGateway
    }

    const listWhere: Prisma.PlatformSplitLedgerWhereInput = { ...summaryWhere }
    if (
      bucketParam !== "ALL" &&
      Object.values(PlatformAccountBucket).includes(bucketParam as PlatformAccountBucket)
    ) {
      listWhere.bucket = bucketParam as PlatformAccountBucket
    }
    if (
      stateParam !== "ALL" &&
      Object.values(PlatformSplitSettlementState).includes(
        stateParam as PlatformSplitSettlementState
      )
    ) {
      listWhere.settlementState = stateParam as PlatformSplitSettlementState
    }

    const now = new Date()
    const { todayStart, weekStart, monthStart } = getUtcBoundaries(now)

    const sweepAndConditions: Prisma.PlatformWalletSweepBatchWhereInput[] = []
    if (validGateway) {
      sweepAndConditions.push({ gateway: validGateway })
    }
    if (periodParam === "TODAY") {
      sweepAndConditions.push({ createdAt: { gte: todayStart } })
    } else if (periodParam === "WEEK") {
      sweepAndConditions.push({ createdAt: { gte: weekStart } })
    } else if (periodParam === "MONTH") {
      sweepAndConditions.push({ createdAt: { gte: monthStart } })
    } else if (periodParam === "CUSTOM") {
      const dateCond: Prisma.DateTimeFilter = {}
      if (dateFromRaw) {
        const fromD = new Date(`${dateFromRaw}T00:00:00.000Z`)
        if (!Number.isNaN(fromD.getTime())) dateCond.gte = fromD
      }
      if (dateToRaw) {
        const toD = new Date(`${dateToRaw}T23:59:59.999Z`)
        if (!Number.isNaN(toD.getTime())) dateCond.lte = toD
      }
      if (dateCond.gte || dateCond.lte) {
        sweepAndConditions.push({ createdAt: dateCond })
      }
    }

    if (sweepTriggerParam === "CRON") {
      sweepAndConditions.push({ initiatedByAdminId: "SYSTEM_DAILY_BATCH" })
    } else if (sweepTriggerParam === "TEST") {
      sweepAndConditions.push({ mode: "C2C_TEST" })
    } else if (sweepTriggerParam === "ADMIN_MANUAL") {
      sweepAndConditions.push({ mode: { not: "C2C_TEST" } })
      sweepAndConditions.push({
        OR: [
          { initiatedByAdminId: null },
          { initiatedByAdminId: { not: "SYSTEM_DAILY_BATCH" } },
        ],
      })
    }

    if (
      sweepBucketParam !== "ALL" &&
      Object.values(PlatformAccountBucket).includes(sweepBucketParam as PlatformAccountBucket)
    ) {
      sweepAndConditions.push({ toBucket: sweepBucketParam as PlatformAccountBucket })
    }
    if (["COMPLETED", "PENDING", "FAILED"].includes(sweepStatusParam)) {
      sweepAndConditions.push({ status: sweepStatusParam })
    }

    const sweepWhere: Prisma.PlatformWalletSweepBatchWhereInput =
      sweepAndConditions.length > 0 ? { AND: sweepAndConditions } : {}

    const sweepBaseWhere: Prisma.PlatformWalletSweepBatchWhereInput = validGateway
      ? { gateway: validGateway }
      : {}

    const isOrangeMode = validGateway === PaymentGateway.ORANGE_MONEY
    const includeAfriCashIn =
      !validGateway ||
      validGateway === PaymentGateway.AFRIMONEY ||
      validGateway === PaymentGateway.ORANGE_MONEY
    const cashInPeriodDateFilter: Prisma.DateTimeFilter | null =
      periodParam === "TODAY"
        ? { gte: todayStart }
        : periodParam === "WEEK"
        ? { gte: weekStart }
        : periodParam === "MONTH"
        ? { gte: monthStart }
        : periodParam === "CUSTOM"
        ? (() => {
            const f: Prisma.DateTimeFilter = {}
            if (dateFromRaw) {
              const d = new Date(`${dateFromRaw}T00:00:00.000Z`)
              if (!Number.isNaN(d.getTime())) f.gte = d
            }
            if (dateToRaw) {
              const d = new Date(`${dateToRaw}T23:59:59.999Z`)
              if (!Number.isNaN(d.getTime())) f.lte = d
            }
            return f.gte || f.lte ? f : null
          })()
        : null

    const afriPayoutFilter: Prisma.SellerPayoutRequestWhereInput = isOrangeMode
      ? {
          OR: [
            { payoutChannel: { in: ["ORANGE_MONEY", "ORANGE_MONEY_P2P", "ORANGE_MONEY_MANUAL"] } },
            { payoutMethod: { contains: "Orange", mode: "insensitive" } },
          ],
        }
      : {
          OR: [
            { payoutChannel: { in: ["AFRIMONEY_CASHIN", "AFRIMONEY_MANUAL"] } },
            {
              AND: [
                { payoutMethod: "AfriMoney" },
                { OR: [{ payoutChannel: null }, { payoutChannel: { in: ["AFRIMONEY_CASHIN", "AFRIMONEY_MANUAL"] } }] },
              ],
            },
          ],
        }

    const cashInWhere: Prisma.SellerPayoutRequestWhereInput = cashInPeriodDateFilter
      ? {
          AND: [
            afriPayoutFilter,
            {
              OR: [
                { disbursedAt: cashInPeriodDateFilter },
                { AND: [{ disbursedAt: null }, { requestedAt: cashInPeriodDateFilter }] },
              ],
            },
          ],
        }
      : afriPayoutFilter

    const escrowPaymentMethodFilter = validGateway
      ? validGateway === PaymentGateway.AFRIMONEY ||
        validGateway === PaymentGateway.FLOAT ||
        validGateway === PaymentGateway.ORANGE_MONEY
        ? String(validGateway)
        : "__NONE__"
      : { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY"] }

    const [
      grouped,
      entries,
      totalEntries,
      filteredSweeps,
      totalFilteredSweeps,
      allGatewaySweeps,
      gatewayOverviewRaw,
      payoutSummaryRaw,
      cashInLogsRaw,
      totalCashInLogs,
      allAfriCashIns,
      pendingEscrowOrders,
      pendingEscrowFoodOrders,
      walletStatement,
    ] = await Promise.all([
      prisma.platformSplitLedger.groupBy({
        by: ["bucket", "settlementState"],
        where: summaryWhere,
        _sum: { splitAmount: true },
        _count: { id: true },
      }),
      prisma.platformSplitLedger.findMany({
        where: listWhere,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          sweepBatch: {
            select: {
              id: true,
              sweepRef: true,
              mode: true,
              externalTransferId: true,
              createdAt: true,
            },
          },
        },
      }),
      prisma.platformSplitLedger.count({ where: listWhere }),
      prisma.platformWalletSweepBatch.findMany({
        where: sweepWhere,
        orderBy: { createdAt: "desc" },
        skip: (sweepPage - 1) * sweepLimit,
        take: sweepLimit,
      }),
      prisma.platformWalletSweepBatch.count({ where: sweepWhere }),
      prisma.platformWalletSweepBatch.findMany({
        where: sweepBaseWhere,
        orderBy: { createdAt: "desc" },
        take: 2000,
        select: {
          id: true,
          toBucket: true,
          totalAmount: true,
          mode: true,
          status: true,
          initiatedByAdminId: true,
          createdAt: true,
        },
      }),
      prisma.platformSplitLedger.groupBy({
        by: ["gateway"],
        where: { settlementState: { not: PlatformSplitSettlementState.COD_TEST_ONLY } },
        _sum: { splitAmount: true },
        _count: { id: true },
      }),
      prisma.sellerPayoutRequest.groupBy({
        by: ["payoutChannel", "sourceBucket"],
        where: { status: "DISBURSED" },
        _sum: { requestedAmount: true },
        _count: { id: true },
      }),
      includeAfriCashIn
        ? prisma.sellerPayoutRequest.findMany({
            where: cashInWhere,
            orderBy: [{ disbursedAt: "desc" }, { requestedAt: "desc" }],
            skip: (cashInPage - 1) * cashInLimit,
            take: cashInLimit,
          })
        : Promise.resolve([]),
      includeAfriCashIn
        ? prisma.sellerPayoutRequest.count({ where: cashInWhere })
        : Promise.resolve(0),
      includeAfriCashIn
        ? prisma.sellerPayoutRequest.findMany({
            where: {
              ...afriPayoutFilter,
              status: { in: ["DISBURSED", "CASHIN_PENDING"] },
            },
            select: {
              requestedAmount: true,
              status: true,
              sourceBucket: true,
              disbursedAt: true,
              requestedAt: true,
            },
            take: 2000,
          })
        : Promise.resolve([]),
      prisma.order.aggregate({
        where: {
          paymentStatus: "COMPLETED",
          paymentMethod: escrowPaymentMethodFilter as any,
          status: { notIn: ["DELIVERED", "CANCELLED"] },
        },
        _sum: { totalAmount: true },
        _count: { id: true },
      }),
      prisma.foodOrder.aggregate({
        where: {
          paymentStatus: "COMPLETED",
          paymentMethod: escrowPaymentMethodFilter as any,
          status: { notIn: ["DELIVERED", "CANCELLED"] },
        },
        _sum: { totalAmount: true },
        _count: { id: true },
      }),
      includeAfriCashIn
        ? isOrangeMode
          ? buildOrangeMoneyWalletStatement({
              bucketFilter: stmtBucketParam,
              categoryFilter: stmtCategoryParam,
              directionFilter: stmtDirectionParam,
              search: stmtSearchParam,
              dateGte:
                cashInPeriodDateFilter?.gte instanceof Date
                  ? cashInPeriodDateFilter.gte
                  : null,
              dateLte:
                cashInPeriodDateFilter?.lte instanceof Date
                  ? cashInPeriodDateFilter.lte
                  : null,
              page: stmtPage,
              limit: stmtLimit,
            })
          : buildAfriMoneyWalletStatement({
              bucketFilter: stmtBucketParam,
              categoryFilter: stmtCategoryParam,
              directionFilter: stmtDirectionParam,
              search: stmtSearchParam,
              dateGte:
                cashInPeriodDateFilter?.gte instanceof Date
                  ? cashInPeriodDateFilter.gte
                  : null,
              dateLte:
                cashInPeriodDateFilter?.lte instanceof Date
                  ? cashInPeriodDateFilter.lte
                  : null,
              page: stmtPage,
              limit: stmtLimit,
            })
        : Promise.resolve(null),
    ])

    const escrowSummary = {
      pendingDeliveryAmount: roundMoney2(
        Number(pendingEscrowOrders._sum.totalAmount || 0) +
          Number(pendingEscrowFoodOrders._sum.totalAmount || 0)
      ),
      pendingDeliveryCount:
        (pendingEscrowOrders._count.id || 0) + (pendingEscrowFoodOrders._count.id || 0),
    }

    const adminIds = Array.from(
      new Set([
        ...filteredSweeps.map((s) => s.initiatedByAdminId),
        ...cashInLogsRaw.map((c) => c.disbursedByAdminId),
      ].filter((id): id is string => Boolean(id && id !== "SYSTEM_DAILY_BATCH")))
    )
    const adminUsers =
      adminIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: adminIds } },
            select: { id: true, name: true, email: true },
          })
        : []
    const adminMap = new Map(adminUsers.map((u) => [u.id, u]))

    const cashInSummary = {
      today: { amount: 0, count: 0, mainAmount: 0, deliveryAmount: 0 },
      week: { amount: 0, count: 0, mainAmount: 0, deliveryAmount: 0 },
      month: { amount: 0, count: 0, mainAmount: 0, deliveryAmount: 0 },
      allTime: { amount: 0, count: 0, mainAmount: 0, deliveryAmount: 0, pendingCount: 0 },
    }
    for (const c of allAfriCashIns) {
      if (c.status === "CASHIN_PENDING") {
        cashInSummary.allTime.pendingCount += 1
        continue
      }
      const amt = roundMoney2(Number(c.requestedAmount || 0))
      const dt = c.disbursedAt || c.requestedAt
      const addCashIn = (bucket: { amount: number; count: number; mainAmount: number; deliveryAmount: number }) => {
        bucket.amount = roundMoney2(bucket.amount + amt)
        bucket.count += 1
        if (c.sourceBucket === PlatformAccountBucket.DELIVERY) {
          bucket.deliveryAmount = roundMoney2(bucket.deliveryAmount + amt)
        } else {
          bucket.mainAmount = roundMoney2(bucket.mainAmount + amt)
        }
      }
      addCashIn(cashInSummary.allTime)
      if (dt >= todayStart) addCashIn(cashInSummary.today)
      if (dt >= weekStart) addCashIn(cashInSummary.week)
      if (dt >= monthStart) addCashIn(cashInSummary.month)
    }

    const enrichSweep = (s: (typeof filteredSweeps)[number]) => {
      const triggerType = classifySweepTrigger(s)
      const adminUser = s.initiatedByAdminId ? adminMap.get(s.initiatedByAdminId) : null
      const initiatedByLabel =
        triggerType === "CRON"
          ? "Daily Cron (Automated)"
          : adminUser
          ? `${adminUser.name || adminUser.email || "Admin"}`
          : s.mode === "C2C_TEST"
          ? "Admin C2C Test"
          : "Admin Manual"
      return {
        ...s,
        totalAmount: Number(s.totalAmount),
        triggerType,
        initiatedByLabel,
        initiatedByEmail: adminUser?.email || null,
      }
    }

    const enrichedSweeps = filteredSweeps.map(enrichSweep)

    const todayStats = createEmptyPeriodStats()
    const weekStats = createEmptyPeriodStats()
    const monthStats = createEmptyPeriodStats()
    const allTimeStats = createEmptyPeriodStats()
    const rollupMap = new Map<string, PeriodStats & { key: string; label: string }>()

    for (const s of allGatewaySweeps) {
      accumulateSweepBatchStats(allTimeStats, s)
      if (s.createdAt >= todayStart) accumulateSweepBatchStats(todayStats, s)
      if (s.createdAt >= weekStart) accumulateSweepBatchStats(weekStats, s)
      if (s.createdAt >= monthStart) accumulateSweepBatchStats(monthStats, s)

      const rk = getRollupKey(s.createdAt, groupByParam)
      let row = rollupMap.get(rk.key)
      if (!row) {
        row = { key: rk.key, label: rk.label, ...createEmptyPeriodStats() }
        rollupMap.set(rk.key, row)
      }
      accumulateSweepBatchStats(row, s)
    }

    const rollups = Array.from(rollupMap.values())
      .sort((a, b) => b.key.localeCompare(a.key))
      .slice(0, 60)

    const bucketSummaryMap: Record<
      PlatformAccountBucket,
      {
        bucket: PlatformAccountBucket
        walletMsisdn: string
        netLiveTotal: number
        allocated: number
        readyForSweep: number
        swept: number
        disbursed: number
        directRevenue: number
        codTestOnly: number
        entryCount: number
      }
    > = {
      MAIN: {
        bucket: PlatformAccountBucket.MAIN,
        walletMsisdn: isOrangeMode ? getOrangeMoneyBucketMsisdn("MAIN") : getAfriMoneyBucketMsisdn("MAIN"),
        netLiveTotal: 0,
        allocated: 0,
        readyForSweep: 0,
        swept: 0,
        disbursed: 0,
        directRevenue: 0,
        codTestOnly: 0,
        entryCount: 0,
      },
      PRIVATE: {
        bucket: PlatformAccountBucket.PRIVATE,
        walletMsisdn: isOrangeMode ? getOrangeMoneyBucketMsisdn("PRIVATE") : getAfriMoneyBucketMsisdn("PRIVATE"),
        netLiveTotal: 0,
        allocated: 0,
        readyForSweep: 0,
        swept: 0,
        disbursed: 0,
        directRevenue: 0,
        codTestOnly: 0,
        entryCount: 0,
      },
      GENERAL: {
        bucket: PlatformAccountBucket.GENERAL,
        walletMsisdn: isOrangeMode ? getOrangeMoneyBucketMsisdn("GENERAL") : getAfriMoneyBucketMsisdn("GENERAL"),
        netLiveTotal: 0,
        allocated: 0,
        readyForSweep: 0,
        swept: 0,
        disbursed: 0,
        directRevenue: 0,
        codTestOnly: 0,
        entryCount: 0,
      },
      DELIVERY: {
        bucket: PlatformAccountBucket.DELIVERY,
        walletMsisdn: isOrangeMode ? getOrangeMoneyBucketMsisdn("DELIVERY") : getAfriMoneyBucketMsisdn("DELIVERY"),
        netLiveTotal: 0,
        allocated: 0,
        readyForSweep: 0,
        swept: 0,
        disbursed: 0,
        directRevenue: 0,
        codTestOnly: 0,
        entryCount: 0,
      },
    }

    for (const row of grouped) {
      const target = bucketSummaryMap[row.bucket]
      if (!target) continue
      const sum = roundMoney2(Number(row._sum.splitAmount || 0))
      const count = row._count.id || 0
      target.entryCount += count

      if (row.settlementState === "COD_TEST_ONLY") {
        target.codTestOnly = roundMoney2(target.codTestOnly + sum)
        continue
      }
      target.netLiveTotal = roundMoney2(target.netLiveTotal + sum)
      if (row.settlementState === "ALLOCATED") target.allocated = roundMoney2(target.allocated + sum)
      else if (row.settlementState === "READY_FOR_SWEEP")
        target.readyForSweep = roundMoney2(target.readyForSweep + sum)
      else if (row.settlementState === "SWEPT") target.swept = roundMoney2(target.swept + sum)
      else if (row.settlementState === "DISBURSED")
        target.disbursed = roundMoney2(target.disbursed + sum)
      else if (row.settlementState === "DIRECT_REVENUE")
        target.directRevenue = roundMoney2(target.directRevenue + sum)
    }

    let walletBalances: Record<string, any> | null = null
    if (isOrangeMode) {
      const roles: AfriMoneyWalletRole[] = ["MAIN", "PRIVATE", "GENERAL", "DELIVERY"]
      const reconList = walletStatement?.reconciliation || []
      walletBalances = {}
      roles.forEach((role) => {
        const cfg = getOrangeMoneyConfig(role)
        const reconRow = reconList.find((r) => r.bucket === role)
        walletBalances![role] = {
          walletRole: role,
          msisdn: getOrangeMoneyBucketMsisdn(role),
          configured: Boolean(cfg.channelMsisdn && (cfg.channelPin || cfg.merchantKey)),
          ok: true,
          balance: reconRow?.netCalculatedBalance ?? 0,
          message: `Ledger Balance (${cfg.env}) • No Cellcube Balance API`,
        }
      })
    } else if (includeBalances) {
      const roles: AfriMoneyWalletRole[] = ["MAIN", "PRIVATE", "GENERAL", "DELIVERY"]
      const settled = await Promise.allSettled(
        roles.map((role) => queryAfriMoneyMerchantBalance(role))
      )
      walletBalances = {}
      roles.forEach((role, idx) => {
        const res = settled[idx]
        walletBalances![role] =
          res.status === "fulfilled"
            ? res.value
            : {
                walletRole: role,
                msisdn: getAfriMoneyBucketMsisdn(role),
                configured: false,
                ok: false,
                balance: null,
                message: "Live balance check failed",
              }
      })
    }

    return NextResponse.json({
      success: true,
      data: {
        filters: {
          gateway: gatewayParam,
          bucket: bucketParam,
          state: stateParam,
          period: periodParam,
          groupBy: groupByParam,
          sweepTrigger: sweepTriggerParam,
          sweepBucket: sweepBucketParam,
          sweepStatus: sweepStatusParam,
        },
        buckets: BUCKETS.map((b) => bucketSummaryMap[b]),
        recentSweeps: enrichedSweeps.slice(0, 15),
        sweepAnalytics: {
          periodSummary: {
            today: todayStats,
            week: weekStats,
            month: monthStats,
            allTime: allTimeStats,
          },
          rollups,
          sweeps: enrichedSweeps,
          sweepPagination: {
            page: sweepPage,
            limit: sweepLimit,
            total: totalFilteredSweeps,
            totalPages: Math.max(1, Math.ceil(totalFilteredSweeps / sweepLimit)),
          },
          gatewayOverview: gatewayOverviewRaw.map((g) => ({
            gateway: g.gateway,
            totalAmount: roundMoney2(Number(g._sum.splitAmount || 0)),
            entryCount: g._count.id || 0,
          })),
          payoutChannelSummary: payoutSummaryRaw.map((p) => ({
            payoutChannel: p.payoutChannel || "UNKNOWN",
            sourceBucket: p.sourceBucket || null,
            totalDisbursed: roundMoney2(Number(p._sum.requestedAmount || 0)),
            payoutCount: p._count.id || 0,
          })),
          cashInSummary,
          cashInLogs: cashInLogsRaw.map((c) => {
            const adminUser = c.disbursedByAdminId ? adminMap.get(c.disbursedByAdminId) : null
            return {
              id: c.id,
              sellerSector: c.sellerSector,
              sellerId: c.sellerId,
              requestedAmount: Number(c.requestedAmount),
              status: c.status,
              payoutMethod: c.payoutMethod,
              payoutChannel: c.payoutChannel,
              sourceBucket: c.sourceBucket,
              sourceWallet: c.sourceWallet,
              payoutAccountSnapshot: c.payoutAccountSnapshot,
              payoutReference: c.payoutReference,
              adminNote: c.adminNote,
              disbursedByLabel: adminUser ? adminUser.name || adminUser.email || "Admin" : null,
              requestedAt: c.requestedAt,
              disbursedAt: c.disbursedAt,
            }
          }),
          cashInPagination: {
            page: cashInPage,
            limit: cashInLimit,
            total: totalCashInLogs,
            totalPages: Math.max(1, Math.ceil(totalCashInLogs / cashInLimit)),
          },
          escrowSummary,
        },
        entries: entries.map((e) => ({
          ...e,
          grossAmount: Number(e.grossAmount),
          splitAmount: Number(e.splitAmount),
        })),
        pagination: {
          page,
          limit,
          total: totalEntries,
          totalPages: Math.max(1, Math.ceil(totalEntries / limit)),
        },
        walletStatement,
        walletBalances,
      },
    })
  } catch (error: any) {
    console.error("[Admin Payout Splits GET] Error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load split ledger" },
      { status: 500 }
    )
  }
}
