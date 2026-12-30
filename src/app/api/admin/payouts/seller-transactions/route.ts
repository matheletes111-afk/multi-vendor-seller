import { NextRequest, NextResponse } from "next/server"
import { PlatformAccountBucket, Prisma } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import { computeUnsettledGatewayBreakdownTx, roundMoney2 } from "@/lib/platform-split-ledger"

export const dynamic = "force-dynamic"

type SectorType = "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"

function isValidSector(s: string): s is SectorType {
  return ["PRODUCT", "SERVICE", "HOTEL", "RESTAURANT", "RIDER"].includes(s)
}

function resolveTransferModeLabel(payoutChannel?: string | null, payoutMethod?: string | null): {
  mode: "AUTO_AFRI" | "AUTO_ORANGE" | "MANUAL"
  label: string
} {
  if (payoutChannel === "AFRIMONEY_CASHIN") {
    return { mode: "AUTO_AFRI", label: "Auto AfriMoney CashIn" }
  }
  if (payoutChannel === "ORANGE_MONEY_P2P") {
    return { mode: "AUTO_ORANGE", label: "Auto Orange P2P (x-flag=1)" }
  }
  return {
    mode: "MANUAL",
    label: `Manual (${payoutMethod || payoutChannel || "Admin"})`,
  }
}

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const sellerSector = (searchParams.get("sellerSector") || "").trim().toUpperCase()
    const sellerId = (searchParams.get("sellerId") || "").trim()

    if (!isValidSector(sellerSector) || !sellerId) {
      return NextResponse.json(
        { success: false, error: "Valid sellerSector and sellerId are required." },
        { status: 400 }
      )
    }

    let sellerName = "Vendor"
    let currentNetBalance = 0
    let balanceTxns: Array<{
      id: string
      amount: number
      kind: string
      reason: string
      note: string | null
      refId: string | null
      createdAt: string
    }> = []

    if (sellerSector === "PRODUCT" || sellerSector === "SERVICE") {
      const seller = await prisma.seller.findUnique({
        where: { id: sellerId },
        include: {
          store: { select: { name: true } },
          user: { select: { name: true, email: true } },
        },
      })
      if (!seller) {
        return NextResponse.json({ success: false, error: "Seller not found." }, { status: 404 })
      }
      sellerName = seller.store?.name || seller.user.name || "Seller"
      currentNetBalance = Number(seller.netBalance)

      const rows = await prisma.sellerBalanceTransaction.findMany({
        where: { sellerId },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
      balanceTxns = rows.map((r) => ({
        id: r.id,
        amount: Number(r.amount),
        kind: r.kind,
        reason: r.reason,
        note: r.note,
        refId: r.orderId || r.orderItemId || r.returnRequestId || null,
        createdAt: r.createdAt.toISOString(),
      }))
    } else if (sellerSector === "HOTEL") {
      const hotelSeller = await prisma.hotelSeller.findUnique({
        where: { id: sellerId },
        include: {
          hotels: { select: { name: true }, take: 1 },
          businessInfo: { select: { businessName: true } },
          user: { select: { name: true } },
        },
      })
      if (!hotelSeller) {
        return NextResponse.json({ success: false, error: "Hotel seller not found." }, { status: 404 })
      }
      sellerName =
        hotelSeller.hotels[0]?.name ||
        hotelSeller.businessInfo?.businessName ||
        hotelSeller.user.name ||
        "Hotel"
      currentNetBalance = Number(hotelSeller.netBalance)

      const rows = await prisma.hotelBalanceTransaction.findMany({
        where: { hotelSellerId: sellerId },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
      balanceTxns = rows.map((r) => ({
        id: r.id,
        amount: Number(r.amount),
        kind: r.kind,
        reason: r.reason,
        note: r.note,
        refId: r.bookingId || null,
        createdAt: r.createdAt.toISOString(),
      }))
    } else if (sellerSector === "RESTAURANT") {
      const restaurantSeller = await prisma.restaurantSeller.findUnique({
        where: { id: sellerId },
        include: {
          businessInfo: { select: { businessName: true } },
          user: { select: { name: true } },
        },
      })
      if (!restaurantSeller) {
        return NextResponse.json(
          { success: false, error: "Restaurant seller not found." },
          { status: 404 }
        )
      }
      sellerName =
        restaurantSeller.businessInfo?.businessName || restaurantSeller.user.name || "Restaurant"
      currentNetBalance = Number(restaurantSeller.netBalance)

      const rows = await prisma.restaurantBalanceTransaction.findMany({
        where: { restaurantSellerId: sellerId },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
      balanceTxns = rows.map((r) => ({
        id: r.id,
        amount: Number(r.amount),
        kind: r.kind,
        reason: r.reason,
        note: r.note,
        refId: r.foodOrderId || null,
        createdAt: r.createdAt.toISOString(),
      }))
    } else {
      const rider = await prisma.rider.findUnique({
        where: { id: sellerId },
        include: { user: { select: { name: true } } },
      })
      if (!rider) {
        return NextResponse.json({ success: false, error: "Rider not found." }, { status: 404 })
      }
      sellerName = `Rider: ${rider.user?.name || "Delivery Partner"}`
      currentNetBalance = Number(rider.netBalance)

      const rows = await prisma.riderBalanceTransaction.findMany({
        where: { riderId: sellerId },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
      balanceTxns = rows.map((r) => ({
        id: r.id,
        amount: Number(r.amount),
        kind: r.kind,
        reason: r.reason,
        note: r.note,
        refId: r.orderId || null,
        createdAt: r.createdAt.toISOString(),
      }))
    }

    const ownerWhere: Prisma.PlatformSplitLedgerWhereInput =
      sellerSector === "HOTEL"
        ? { hotelSellerId: sellerId }
        : sellerSector === "RESTAURANT"
        ? { restaurantSellerId: sellerId }
        : sellerSector === "RIDER"
        ? { riderId: sellerId }
        : { sellerId }

    const [payoutRows, splitRows, gatewayBreakdownRaw] = await Promise.all([
      prisma.sellerPayoutRequest.findMany({
        where: {
          sellerId,
          ...(sellerSector === "PRODUCT" || sellerSector === "SERVICE"
            ? { sellerSector: { in: ["PRODUCT", "SERVICE"] } }
            : { sellerSector }),
        },
        orderBy: { requestedAt: "desc" },
        take: 100,
      }),
      prisma.platformSplitLedger.findMany({
        where: ownerWhere,
        include: {
          sweepBatch: {
            select: {
              sweepRef: true,
              mode: true,
              status: true,
              externalTransferId: true,
              initiatedByAdminId: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 150,
      }),
      computeUnsettledGatewayBreakdownTx(prisma, { sellerSector, sellerId }),
    ])

    const adminIds = Array.from(
      new Set([
        ...payoutRows.map((p) => p.disbursedByAdminId).filter((v): v is string => !!v),
        ...splitRows
          .map((s) => s.sweepBatch?.initiatedByAdminId)
          .filter((v): v is string => !!v && v !== "SYSTEM_DAILY_BATCH"),
      ])
    )
    const admins =
      adminIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: adminIds } },
            select: { id: true, name: true, email: true },
          })
        : []
    const adminMap = new Map(admins.map((a) => [a.id, a.name || a.email || "Admin"]))

    const payouts = payoutRows.map((p) => {
      const modeInfo = resolveTransferModeLabel(p.payoutChannel, p.payoutMethod)
      return {
        id: p.id,
        amount: p.requestedAmount,
        status: p.status,
        payoutMethod: p.payoutMethod || "Manual",
        payoutChannel: p.payoutChannel,
        transferMode: modeInfo.mode,
        transferModeLabel: modeInfo.label,
        sourceBucket: p.sourceBucket,
        sourceWallet: p.sourceWallet,
        payoutReference: p.payoutReference,
        payoutAccountSnapshot: p.payoutAccountSnapshot,
        sellerNote: p.sellerNote,
        adminNote: p.adminNote,
        initiatedByLabel: p.disbursedByAdminId
          ? adminMap.get(p.disbursedByAdminId) || "Admin"
          : p.status === "PENDING"
          ? "Seller Requested"
          : "Admin",
        requestedAt: p.requestedAt.toISOString(),
        disbursedAt: p.disbursedAt ? p.disbursedAt.toISOString() : null,
      }
    })

    const walletSplits = splitRows.map((s) => {
      const batch = s.sweepBatch
      const isCronSweep = batch?.initiatedByAdminId === "SYSTEM_DAILY_BATCH"
      const triggerMode: "AUTO_CRON" | "MANUAL_SWEEP" | "AUTO_P2P" | "MANUAL_PAYOUT" | "PENDING" =
        batch
          ? isCronSweep
            ? "AUTO_CRON"
            : "MANUAL_SWEEP"
          : s.payoutChannel === "AFRIMONEY_CASHIN" || s.payoutChannel === "ORANGE_MONEY_P2P"
          ? "AUTO_P2P"
          : s.payoutRequestId
          ? "MANUAL_PAYOUT"
          : "PENDING"

      const triggerLabel =
        triggerMode === "AUTO_CRON"
          ? "Auto Daily Cron"
          : triggerMode === "MANUAL_SWEEP"
          ? `Admin Manual Sweep (${
              batch?.initiatedByAdminId ? adminMap.get(batch.initiatedByAdminId) || "Admin" : "Admin"
            })`
          : triggerMode === "AUTO_P2P"
          ? s.payoutChannel === "ORANGE_MONEY_P2P"
            ? "Auto Orange P2P"
            : "Auto AfriMoney CashIn"
          : triggerMode === "MANUAL_PAYOUT"
          ? "Manual Payout"
          : s.bucket === PlatformAccountBucket.MAIN
          ? "Waiting Payout"
          : "Pending Transfer"

      return {
        id: s.id,
        bucket: s.bucket,
        gateway: s.gateway,
        sourceType: s.sourceType,
        entityRef: s.entityRef || s.entityId,
        grossAmount: Number(s.grossAmount),
        splitAmount: Number(s.splitAmount),
        settlementState: s.settlementState,
        payoutChannel: s.payoutChannel,
        transferRef: s.transferRef || batch?.externalTransferId || null,
        sweepRef: batch?.sweepRef || null,
        triggerMode,
        triggerLabel,
        note: s.note,
        createdAt: s.createdAt.toISOString(),
        disbursedAt: s.disbursedAt ? s.disbursedAt.toISOString() : null,
      }
    })

    const gatewayBreakdown = {
      ...gatewayBreakdownRaw,
      otherAmount: Math.max(0, roundMoney2(currentNetBalance - gatewayBreakdownRaw.total)),
    }

    const alreadyPaidTotal = roundMoney2(
      payoutRows
        .filter((p) => p.status === "DISBURSED")
        .reduce((sum, p) => sum + Number(p.requestedAmount || 0), 0)
    )
    const inFlightReservedTotal = roundMoney2(
      payoutRows
        .filter((p) => p.status === "CASHIN_PENDING")
        .reduce((sum, p) => sum + Number(p.requestedAmount || 0), 0)
    )
    const totalEarned = roundMoney2(alreadyPaidTotal + currentNetBalance + inFlightReservedTotal)

    return NextResponse.json({
      success: true,
      data: {
        sellerId,
        sellerSector,
        sellerName,
        totalEarned,
        alreadyPaidTotal,
        inFlightReservedTotal,
        remainingBalance: currentNetBalance,
        gatewayBreakdown,
        payouts,
        balanceTxns,
        walletSplits,
      },
    })
  } catch (error: any) {
    console.error("Admin GET /api/admin/payouts/seller-transactions error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load seller transactions." },
      { status: 500 }
    )
  }
}
