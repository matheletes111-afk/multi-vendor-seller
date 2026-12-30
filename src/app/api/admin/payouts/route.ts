import { NextRequest, NextResponse } from "next/server"
import { PaymentGateway, PlatformAccountBucket, PlatformSplitSettlementState } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import { rebalanceGatewayTotals } from "@/lib/platform-split-ledger"

type GatewayBreakdown = {
  afrimoney: number
  orangeMoney: number
  floatAmount: number
  other: number
}

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100
}

function normalizePreferenceType(raw?: string | null): "AFRIMONEY" | "ORANGE_MONEY" | "BANK" {
  const lower = (raw || "").toLowerCase()
  if (lower.includes("afri")) return "AFRIMONEY"
  if (lower.includes("orange")) return "ORANGE_MONEY"
  return "BANK"
}

function resolveEffectivePreference(bank: any): "AfriMoney" | "Orange Money" | "Bank Transfer" {
  const combined = `${bank?.paymentOption || ""} ${bank?.preferredPayoutMethod || ""} ${bank?.mobileMoneyOption || ""}`.toLowerCase()
  if (combined.includes("afri")) return "AfriMoney"
  if (combined.includes("orange")) return "Orange Money"
  if (bank?.bankName || bank?.accountNumber) return "Bank Transfer"
  if (bank?.mobileNumber) return "AfriMoney"
  return "Bank Transfer"
}

function formatAccountSnapshot(bank: any): string {
  if (!bank) return "No bank or mobile money details on file"
  const parts: string[] = []
  if (bank.paymentOption) parts.push(`Method: ${bank.paymentOption}`)
  if (bank.bankName) parts.push(`Bank: ${bank.bankName}`)
  if (bank.accountHolderName) parts.push(`Holder: ${bank.accountHolderName}`)
  if (bank.accountNumber) parts.push(`Acc: ${bank.accountNumber}`)
  if (bank.mobileNumber) parts.push(`Mobile: ${bank.mobileNumber}`)
  if (bank.mobileMoneyOption) parts.push(`Wallet: ${bank.mobileMoneyOption}`)
  return parts.join(" • ") || "No bank details on file"
}

export async function GET(_request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    // 1. Fetch all pending & in-flight CashIn payout requests
    const pendingRequestsRaw = await prisma.sellerPayoutRequest.findMany({
      where: { status: { in: ["PENDING", "CASHIN_PENDING"] } },
      orderBy: { requestedAt: "desc" },
    })

    // 2. Fetch all disbursed payout requests (history) & aggregates
    const [disbursedHistoryRaw, disbursedAgg, totalDisbursedCount] = await Promise.all([
      prisma.sellerPayoutRequest.findMany({
        where: { status: "DISBURSED" },
        orderBy: { disbursedAt: "desc" },
        take: 200,
      }),
      prisma.sellerPayoutRequest.aggregate({
        where: { status: "DISBURSED" },
        _sum: { requestedAmount: true },
      }),
      prisma.sellerPayoutRequest.count({
        where: { status: "DISBURSED" },
      }),
    ])

    const cashInPendingIds = {
      product: pendingRequestsRaw
        .filter((r) => r.status === "CASHIN_PENDING" && (r.sellerSector === "PRODUCT" || r.sellerSector === "SERVICE"))
        .map((r) => r.sellerId),
      hotel: pendingRequestsRaw
        .filter((r) => r.status === "CASHIN_PENDING" && r.sellerSector === "HOTEL")
        .map((r) => r.sellerId),
      restaurant: pendingRequestsRaw
        .filter((r) => r.status === "CASHIN_PENDING" && r.sellerSector === "RESTAURANT")
        .map((r) => r.sellerId),
    }

    // 3. Fetch all sellers with netBalance > 0 or CASHIN_PENDING across seller sectors (salaried riders excluded)
    const [productSellers, hotelSellers, restaurantSellers] = await Promise.all([
      prisma.seller.findMany({
        where: {
          OR: [
            { netBalance: { gt: 0 } },
            ...(cashInPendingIds.product.length > 0 ? [{ id: { in: cashInPendingIds.product } }] : []),
          ],
        },
        include: {
          store: { select: { name: true, phone: true } },
          user: { select: { name: true, email: true, phone: true, phoneCountryCode: true } },
          bankDetails: true,
        },
        orderBy: { netBalance: "desc" },
      }),
      prisma.hotelSeller.findMany({
        where: {
          OR: [
            { netBalance: { gt: 0 } },
            ...(cashInPendingIds.hotel.length > 0 ? [{ id: { in: cashInPendingIds.hotel } }] : []),
          ],
        },
        include: {
          hotels: { select: { name: true, city: true }, take: 1 },
          businessInfo: { select: { businessName: true, pocContact: true } },
          user: { select: { name: true, email: true, phone: true, phoneCountryCode: true } },
          bankDetails: true,
        },
        orderBy: { netBalance: "desc" },
      }),
      prisma.restaurantSeller.findMany({
        where: {
          OR: [
            { netBalance: { gt: 0 } },
            ...(cashInPendingIds.restaurant.length > 0 ? [{ id: { in: cashInPendingIds.restaurant } }] : []),
          ],
        },
        include: {
          businessInfo: { select: { businessName: true, pocContact: true } },
          user: { select: { name: true, email: true, phone: true, phoneCountryCode: true } },
          bankDetails: true,
        },
        orderBy: { netBalance: "desc" },
      }),
    ])

    // Helper map to enrich seller details for payout requests
    const allSellerIds = Array.from(
      new Set([
        ...pendingRequestsRaw.map((r) => r.sellerId),
        ...disbursedHistoryRaw.map((r) => r.sellerId),
      ])
    )

    const [sellersForRequests, hotelSellersForRequests, restaurantSellersForRequests, ridersForRequests] =
      await Promise.all([
        prisma.seller.findMany({
          where: { id: { in: allSellerIds } },
          include: {
            store: { select: { name: true } },
            user: { select: { name: true, email: true, phone: true } },
            bankDetails: true,
          },
        }),
        prisma.hotelSeller.findMany({
          where: { id: { in: allSellerIds } },
          include: {
            hotels: { select: { name: true }, take: 1 },
            businessInfo: { select: { businessName: true } },
            user: { select: { name: true, email: true, phone: true } },
            bankDetails: true,
          },
        }),
        prisma.restaurantSeller.findMany({
          where: { id: { in: allSellerIds } },
          include: {
            businessInfo: { select: { businessName: true } },
            user: { select: { name: true, email: true, phone: true } },
            bankDetails: true,
          },
        }),
        prisma.rider.findMany({
          where: { id: { in: allSellerIds } },
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        }),
      ])

    const sellerMap = new Map<string, any>()
    sellersForRequests.forEach((s) => sellerMap.set(s.id, {
      storeName: s.store?.name || s.user.name || "Product Seller",
      ownerName: s.user.name,
      email: s.user.email,
      phone: s.user.phone,
      bankDetails: s.bankDetails,
      currentNetBalance: Number(s.netBalance),
    }))
    hotelSellersForRequests.forEach((h) => sellerMap.set(h.id, {
      storeName: h.hotels[0]?.name || h.businessInfo?.businessName || h.user.name || "Hotel Partner",
      ownerName: h.user.name,
      email: h.user.email,
      phone: h.user.phone,
      bankDetails: h.bankDetails,
      currentNetBalance: Number(h.netBalance),
    }))
    restaurantSellersForRequests.forEach((r) => sellerMap.set(r.id, {
      storeName: r.businessInfo?.businessName || r.user.name || "Restaurant Partner",
      ownerName: r.user.name,
      email: r.user.email,
      phone: r.user.phone,
      bankDetails: r.bankDetails,
      currentNetBalance: Number(r.netBalance),
    }))
    ridersForRequests.forEach((r) => sellerMap.set(r.id, {
      storeName: `Rider: ${r.user?.name || "Delivery Partner"}`,
      ownerName: r.user?.name || "Rider",
      email: r.user?.email,
      phone: r.user?.phone,
      bankDetails: {
        paymentOption: r.paymentOption,
        preferredPayoutMethod: r.preferredPayoutMethod,
        bankName: r.bankName,
        accountHolderName: r.accountHolderName,
        accountNumber: r.accountNumber,
        mobileNumber: r.mobileNumber,
        mobileMoneyOption: r.mobileMoneyOption,
      },
      currentNetBalance: Number(r.netBalance),
    }))

    const sellerIdsForBreakdown = Array.from(
      new Set([
        ...allSellerIds,
        ...productSellers.map((s) => s.id),
        ...hotelSellers.map((h) => h.id),
        ...restaurantSellers.map((r) => r.id),
      ])
    )

    const [unsettledSplitRows, disbursedSumBySeller] =
      sellerIdsForBreakdown.length > 0
        ? await Promise.all([
            prisma.platformSplitLedger.findMany({
              where: {
                payoutRequestId: null,
                OR: [
                  {
                    bucket: PlatformAccountBucket.MAIN,
                    settlementState: PlatformSplitSettlementState.ALLOCATED,
                    OR: [
                      { sellerId: { in: sellerIdsForBreakdown } },
                      { hotelSellerId: { in: sellerIdsForBreakdown } },
                      { restaurantSellerId: { in: sellerIdsForBreakdown } },
                    ],
                  },
                  {
                    bucket: PlatformAccountBucket.DELIVERY,
                    settlementState: {
                      in: [
                        PlatformSplitSettlementState.ALLOCATED,
                        PlatformSplitSettlementState.SWEPT,
                        PlatformSplitSettlementState.READY_FOR_SWEEP,
                      ],
                    },
                    riderId: { in: sellerIdsForBreakdown },
                  },
                ],
              },
              select: {
                sellerId: true,
                hotelSellerId: true,
                restaurantSellerId: true,
                riderId: true,
                gateway: true,
                splitAmount: true,
              },
            }),
            prisma.sellerPayoutRequest.groupBy({
              by: ["sellerId"],
              where: {
                status: "DISBURSED",
                sellerId: { in: sellerIdsForBreakdown },
              },
              _sum: { requestedAmount: true },
            }),
          ])
        : [[], []]

    const rawGatewayMap = new Map<
      string,
      { afri: number; orange: number; float: number }
    >()
    for (const row of unsettledSplitRows) {
      const ownerId =
        row.sellerId || row.hotelSellerId || row.restaurantSellerId || row.riderId
      if (!ownerId) continue
      const current = rawGatewayMap.get(ownerId) ?? { afri: 0, orange: 0, float: 0 }
      const amt = Number(row.splitAmount)
      if (row.gateway === PaymentGateway.AFRIMONEY) current.afri += amt
      else if (row.gateway === PaymentGateway.ORANGE_MONEY) current.orange += amt
      else if (row.gateway === PaymentGateway.FLOAT) current.float += amt
      rawGatewayMap.set(ownerId, current)
    }

    const alreadyPaidMap = new Map<string, number>()
    for (const row of disbursedSumBySeller) {
      alreadyPaidMap.set(row.sellerId, round2(Number(row._sum.requestedAmount || 0)))
    }

    const buildGatewayBreakdown = (
      ownerId: string,
      netBalance: number
    ): GatewayBreakdown => {
      const raw = rawGatewayMap.get(ownerId) ?? { afri: 0, orange: 0, float: 0 }
      const balanced = rebalanceGatewayTotals(raw.afri, raw.orange, raw.float, netBalance)
      const other = Math.max(0, round2(netBalance - balanced.total))
      return {
        afrimoney: balanced.afrimoney,
        orangeMoney: balanced.orangeMoney,
        floatAmount: balanced.floatAmount,
        other,
      }
    }

    const cashInPendingBySeller = new Map<string, (typeof pendingRequestsRaw)[number]>()
    for (const p of pendingRequestsRaw) {
      if (p.status === "CASHIN_PENDING" && !cashInPendingBySeller.has(p.sellerId)) {
        cashInPendingBySeller.set(p.sellerId, p)
      }
    }

    const pendingRequests = pendingRequestsRaw.map((req) => {
      const sellerInfo = sellerMap.get(req.sellerId)
      const currentNet = sellerInfo?.currentNetBalance ?? req.requestedAmount
      const preferredMethod =
        req.payoutMethod || resolveEffectivePreference(sellerInfo?.bankDetails)
      return {
        ...req,
        sellerStoreName: sellerInfo?.storeName || "Vendor",
        sellerOwnerName: sellerInfo?.ownerName || "Seller",
        sellerEmail: sellerInfo?.email || "",
        sellerPhone: sellerInfo?.phone || "",
        payoutMobileNumber:
          sellerInfo?.bankDetails?.mobileNumber || sellerInfo?.phone || "",
        currentNetBalance: currentNet,
        alreadyPaidTotal: alreadyPaidMap.get(req.sellerId) ?? 0,
        preferredType: normalizePreferenceType(preferredMethod),
        gatewayBreakdown: buildGatewayBreakdown(req.sellerId, currentNet),
        payoutAccountSnapshot:
          req.payoutAccountSnapshot || formatAccountSnapshot(sellerInfo?.bankDetails),
      }
    })

    const disbursedHistory = disbursedHistoryRaw.map((req) => {
      const sellerInfo = sellerMap.get(req.sellerId)
      return {
        ...req,
        sellerStoreName: sellerInfo?.storeName || "Vendor",
        sellerOwnerName: sellerInfo?.ownerName || "Seller",
        sellerEmail: sellerInfo?.email || "",
      }
    })

    // Construct Yet to Pay Seller list across all sectors
    const yetToPaySellers = [
      ...productSellers.map((s) => {
        const net = Number(s.netBalance)
        const method = resolveEffectivePreference(s.bankDetails)
        const cashInPendingReq = cashInPendingBySeller.get(s.id) || null
        return {
          sellerId: s.id,
          sellerSector: s.type === "SERVICE" ? ("SERVICE" as const) : ("PRODUCT" as const),
          storeName: s.store?.name || s.user.name || (s.type === "SERVICE" ? "Service Provider" : "Store"),
          ownerName: s.user.name,
          email: s.user.email,
          phone: s.user.phone ? `${s.user.phoneCountryCode || ""}${s.user.phone}` : null,
          payoutMobileNumber: s.bankDetails?.mobileNumber || s.user.phone || "",
          netBalance: net,
          alreadyPaidTotal: alreadyPaidMap.get(s.id) ?? 0,
          payoutMethod: method,
          preferredType: normalizePreferenceType(method),
          gatewayBreakdown: buildGatewayBreakdown(s.id, net),
          payoutAccountSnapshot: formatAccountSnapshot(s.bankDetails),
          hasPendingRequest: pendingRequestsRaw.some((p) => p.sellerId === s.id),
          cashInPendingRequest: cashInPendingReq
            ? {
                id: cashInPendingReq.id,
                requestedAmount: cashInPendingReq.requestedAmount,
                payoutMethod: cashInPendingReq.payoutMethod,
                payoutChannel: cashInPendingReq.payoutChannel,
                payoutReference: cashInPendingReq.payoutReference,
              }
            : null,
        }
      }),
      ...hotelSellers.map((h) => {
        const net = Number(h.netBalance)
        const method = resolveEffectivePreference(h.bankDetails)
        const cashInPendingReq = cashInPendingBySeller.get(h.id) || null
        return {
          sellerId: h.id,
          sellerSector: "HOTEL" as const,
          storeName: h.hotels[0]?.name || h.businessInfo?.businessName || h.user.name || "Hotel",
          ownerName: h.user.name,
          email: h.user.email,
          phone: h.user.phone ? `${h.user.phoneCountryCode || ""}${h.user.phone}` : null,
          payoutMobileNumber: h.bankDetails?.mobileNumber || h.user.phone || "",
          netBalance: net,
          alreadyPaidTotal: alreadyPaidMap.get(h.id) ?? 0,
          payoutMethod: method,
          preferredType: normalizePreferenceType(method),
          gatewayBreakdown: buildGatewayBreakdown(h.id, net),
          payoutAccountSnapshot: formatAccountSnapshot(h.bankDetails),
          hasPendingRequest: pendingRequestsRaw.some((p) => p.sellerId === h.id),
          cashInPendingRequest: cashInPendingReq
            ? {
                id: cashInPendingReq.id,
                requestedAmount: cashInPendingReq.requestedAmount,
                payoutMethod: cashInPendingReq.payoutMethod,
                payoutChannel: cashInPendingReq.payoutChannel,
                payoutReference: cashInPendingReq.payoutReference,
              }
            : null,
        }
      }),
      ...restaurantSellers.map((r) => {
        const net = Number(r.netBalance)
        const method = resolveEffectivePreference(r.bankDetails)
        const cashInPendingReq = cashInPendingBySeller.get(r.id) || null
        return {
          sellerId: r.id,
          sellerSector: "RESTAURANT" as const,
          storeName: r.businessInfo?.businessName || r.user.name || "Restaurant",
          ownerName: r.user.name,
          email: r.user.email,
          phone: r.user.phone ? `${r.user.phoneCountryCode || ""}${r.user.phone}` : null,
          payoutMobileNumber: r.bankDetails?.mobileNumber || r.user.phone || "",
          netBalance: net,
          alreadyPaidTotal: alreadyPaidMap.get(r.id) ?? 0,
          payoutMethod: method,
          preferredType: normalizePreferenceType(method),
          gatewayBreakdown: buildGatewayBreakdown(r.id, net),
          payoutAccountSnapshot: formatAccountSnapshot(r.bankDetails),
          hasPendingRequest: pendingRequestsRaw.some((p) => p.sellerId === r.id),
          cashInPendingRequest: cashInPendingReq
            ? {
                id: cashInPendingReq.id,
                requestedAmount: cashInPendingReq.requestedAmount,
                payoutMethod: cashInPendingReq.payoutMethod,
                payoutChannel: cashInPendingReq.payoutChannel,
                payoutReference: cashInPendingReq.payoutReference,
              }
            : null,
        }
      }),
    ].sort((a, b) => b.netBalance - a.netBalance)

    // Per-sector summary for top-of-page balance cards
    const sectorKeys = ["ALL", "PRODUCT", "SERVICE", "HOTEL", "RESTAURANT"] as const
    const disbursedBySectorAgg = await prisma.sellerPayoutRequest.groupBy({
      by: ["sellerSector"],
      where: { status: "DISBURSED" },
      _sum: { requestedAmount: true },
      _count: { _all: true },
    })

    const sectorSummary = sectorKeys.reduce<
      Record<
        string,
        {
          totalYetToPay: number
          sellerCount: number
          pendingCount: number
          pendingAmount: number
          totalDisbursed: number
          disbursedCount: number
        }
      >
    >((acc, key) => {
      const sellersInSector =
        key === "ALL"
          ? yetToPaySellers
          : yetToPaySellers.filter((s) => s.sellerSector === key)
      const pendingInSector =
        key === "ALL"
          ? pendingRequests
          : pendingRequests.filter((p) => p.sellerSector === key)
      const disbursedRows =
        key === "ALL"
          ? disbursedBySectorAgg
          : disbursedBySectorAgg.filter((d) => d.sellerSector === key)

      acc[key] = {
        totalYetToPay: round2(sellersInSector.reduce((s, item) => s + item.netBalance, 0)),
        sellerCount: sellersInSector.filter((item) => item.netBalance > 0).length,
        pendingCount: pendingInSector.length,
        pendingAmount: round2(pendingInSector.reduce((s, item) => s + item.requestedAmount, 0)),
        totalDisbursed: round2(
          disbursedRows.reduce((s, item) => s + Number(item._sum.requestedAmount || 0), 0)
        ),
        disbursedCount: disbursedRows.reduce((s, item) => s + item._count._all, 0),
      }
      return acc
    }, {})

    // Summary metrics
    const totalYetToPay = yetToPaySellers.reduce((sum, s) => sum + s.netBalance, 0)
    const totalPendingRequested = pendingRequests.reduce((sum, p) => sum + p.requestedAmount, 0)
    const totalDisbursed = disbursedAgg._sum.requestedAmount || 0

    return NextResponse.json({
      success: true,
      data: {
        summary: {
          totalYetToPay,
          totalPendingRequested,
          pendingCount: pendingRequests.length,
          totalDisbursed,
          disbursedCount: totalDisbursedCount,
          totalYetToPaySellersCount: yetToPaySellers.filter((s) => s.netBalance > 0).length,
          sectorSummary,
        },
        pendingRequests,
        yetToPaySellers,
        disbursedHistory,
      },
    })
  } catch (error) {
    console.error("Admin GET /api/admin/payouts error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

