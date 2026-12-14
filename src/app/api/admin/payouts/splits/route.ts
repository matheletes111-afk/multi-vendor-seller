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

export const dynamic = "force-dynamic"

const BUCKETS: PlatformAccountBucket[] = [
  PlatformAccountBucket.MAIN,
  PlatformAccountBucket.PRIVATE,
  PlatformAccountBucket.GENERAL,
  PlatformAccountBucket.DELIVERY,
]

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

    const summaryWhere: Prisma.PlatformSplitLedgerWhereInput = {}
    if (
      gatewayParam !== "ALL" &&
      Object.values(PaymentGateway).includes(gatewayParam as PaymentGateway)
    ) {
      summaryWhere.gateway = gatewayParam as PaymentGateway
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

    const [grouped, entries, totalEntries, recentSweeps] = await Promise.all([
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
        orderBy: { createdAt: "desc" },
        take: 15,
      }),
    ])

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
        walletMsisdn: getAfriMoneyBucketMsisdn("MAIN"),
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
        walletMsisdn: getAfriMoneyBucketMsisdn("PRIVATE"),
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
        walletMsisdn: getAfriMoneyBucketMsisdn("GENERAL"),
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
        walletMsisdn: getAfriMoneyBucketMsisdn("DELIVERY"),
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
    if (includeBalances) {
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
        },
        buckets: BUCKETS.map((b) => bucketSummaryMap[b]),
        recentSweeps: recentSweeps.map((s) => ({
          ...s,
          totalAmount: Number(s.totalAmount),
        })),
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
