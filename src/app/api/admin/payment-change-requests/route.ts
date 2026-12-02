import { NextRequest, NextResponse } from "next/server"
import { PaymentChangeRequestStatus, PaymentPartnerType } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePaymentRequests, canUnlockPartnerPayments } from "@/lib/rbac"
import {
  extractPaymentSnapshot,
  formatPaymentSnapshotSummary,
  getPartnerAdminDetailHref,
  PARTNER_TYPE_LABELS,
} from "@/lib/payment-lock"
import { createManualAdminUnlock } from "@/lib/payment-request-service"

export const dynamic = "force-dynamic"

async function batchLivePaymentSummaries(
  requests: { partnerType: PaymentPartnerType; partnerId: string }[]
): Promise<Map<string, string>> {
  const sellerIds = new Set<string>()
  const hotelIds = new Set<string>()
  const restaurantIds = new Set<string>()
  const riderIds = new Set<string>()

  for (const r of requests) {
    if (r.partnerType === PaymentPartnerType.SELLER_PRODUCT || r.partnerType === PaymentPartnerType.SELLER_SERVICE) {
      sellerIds.add(r.partnerId)
    } else if (r.partnerType === PaymentPartnerType.SELLER_HOTEL) {
      hotelIds.add(r.partnerId)
    } else if (r.partnerType === PaymentPartnerType.SELLER_RESTAURANT) {
      restaurantIds.add(r.partnerId)
    } else if (r.partnerType === PaymentPartnerType.RIDER) {
      riderIds.add(r.partnerId)
    }
  }

  const [sellers, hotels, restaurants, riders] = await Promise.all([
    sellerIds.size > 0
      ? prisma.seller.findMany({
          where: { id: { in: Array.from(sellerIds) } },
          select: { id: true, bankDetails: true },
        })
      : Promise.resolve([]),
    hotelIds.size > 0
      ? prisma.hotelSeller.findMany({
          where: { id: { in: Array.from(hotelIds) } },
          select: { id: true, bankDetails: true },
        })
      : Promise.resolve([]),
    restaurantIds.size > 0
      ? prisma.restaurantSeller.findMany({
          where: { id: { in: Array.from(restaurantIds) } },
          select: { id: true, bankDetails: true },
        })
      : Promise.resolve([]),
    riderIds.size > 0
      ? prisma.rider.findMany({
          where: { id: { in: Array.from(riderIds) } },
          select: {
            id: true,
            paymentOption: true,
            preferredPayoutMethod: true,
            mobileMoneyOption: true,
            mobileNumber: true,
            agentNumber: true,
            bankName: true,
            bankAddress: true,
            accountHolderName: true,
            accountNumber: true,
            bbanNumber: true,
            branchName: true,
          },
        })
      : Promise.resolve([]),
  ])

  const summaryMap = new Map<string, string>()
  for (const s of sellers) {
    const summary = formatPaymentSnapshotSummary(extractPaymentSnapshot(s.bankDetails))
    summaryMap.set(`${PaymentPartnerType.SELLER_PRODUCT}:${s.id}`, summary)
    summaryMap.set(`${PaymentPartnerType.SELLER_SERVICE}:${s.id}`, summary)
  }
  for (const h of hotels) {
    summaryMap.set(
      `${PaymentPartnerType.SELLER_HOTEL}:${h.id}`,
      formatPaymentSnapshotSummary(extractPaymentSnapshot(h.bankDetails))
    )
  }
  for (const r of restaurants) {
    summaryMap.set(
      `${PaymentPartnerType.SELLER_RESTAURANT}:${r.id}`,
      formatPaymentSnapshotSummary(extractPaymentSnapshot(r.bankDetails))
    )
  }
  for (const r of riders) {
    summaryMap.set(
      `${PaymentPartnerType.RIDER}:${r.id}`,
      formatPaymentSnapshotSummary(extractPaymentSnapshot(r))
    )
  }
  return summaryMap
}

export async function GET(request: NextRequest) {
  const session = await auth()
  if (!session?.user || !canManagePaymentRequests(session.user as any)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const statusParam = (searchParams.get("status") || "ALL").toUpperCase()
  const partnerTypeParam = (searchParams.get("partnerType") || "ALL").toUpperCase()
  const query = searchParams.get("query")?.trim() || ""

  // Expire any stale approved windows first so counts & statuses are accurate
  await prisma.paymentChangeRequest.updateMany({
    where: {
      status: PaymentChangeRequestStatus.APPROVED,
      unlockExpiresAt: { lt: new Date() },
    },
    data: { status: PaymentChangeRequestStatus.EXPIRED },
  })

  const where: any = {}
  if (statusParam !== "ALL" && Object.values(PaymentChangeRequestStatus).includes(statusParam as any)) {
    where.status = statusParam
  }
  if (partnerTypeParam !== "ALL" && Object.values(PaymentPartnerType).includes(partnerTypeParam as any)) {
    where.partnerType = partnerTypeParam
  }
  if (query) {
    where.OR = [
      { partnerName: { contains: query, mode: "insensitive" } },
      { requesterEmail: { contains: query, mode: "insensitive" } },
      { requesterPhone: { contains: query, mode: "insensitive" } },
      { reason: { contains: query, mode: "insensitive" } },
      { user: { name: { contains: query, mode: "insensitive" } } },
      { user: { email: { contains: query, mode: "insensitive" } } },
    ]
  }

  const [requests, pendingCount, approvedCount, completedCount, rejectedCount, expiredCount] =
    await Promise.all([
      prisma.paymentChangeRequest.findMany({
        where,
        include: {
          user: {
            select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true },
          },
        },
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
        take: 150,
      }),
      prisma.paymentChangeRequest.count({ where: { status: PaymentChangeRequestStatus.PENDING } }),
      prisma.paymentChangeRequest.count({ where: { status: PaymentChangeRequestStatus.APPROVED } }),
      prisma.paymentChangeRequest.count({ where: { status: PaymentChangeRequestStatus.COMPLETED } }),
      prisma.paymentChangeRequest.count({ where: { status: PaymentChangeRequestStatus.REJECTED } }),
      prisma.paymentChangeRequest.count({ where: { status: PaymentChangeRequestStatus.EXPIRED } }),
    ])

  const liveSummaries = await batchLivePaymentSummaries(requests)

  const enriched = requests.map((req) => ({
    ...req,
    partnerLabel: PARTNER_TYPE_LABELS[req.partnerType],
    detailHref: getPartnerAdminDetailHref(req.partnerType, req.partnerId),
    previousSummary: formatPaymentSnapshotSummary(req.previousSnapshot as any),
    newSummary: req.newSnapshot ? formatPaymentSnapshotSummary(req.newSnapshot as any) : null,
    currentLiveSummary: liveSummaries.get(`${req.partnerType}:${req.partnerId}`) || null,
  }))

  return NextResponse.json({
    success: true,
    requests: enriched,
    counts: {
      pending: pendingCount,
      approved: approvedCount,
      completed: completedCount,
      rejected: rejectedCount,
      expired: expiredCount,
      all: pendingCount + approvedCount + completedCount + rejectedCount + expiredCount,
    },
  })
}

export async function POST(request: NextRequest) {
  const session = await auth()
  const body = await request.json().catch(() => ({}))
  const { partnerType, partnerId, adminNote, unlockHours } = body

  if (!partnerType || !Object.values(PaymentPartnerType).includes(partnerType)) {
    return NextResponse.json({ error: "Invalid partnerType." }, { status: 400 })
  }
  if (!session?.user?.id || !canUnlockPartnerPayments(session.user as any, partnerType)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!partnerId || typeof partnerId !== "string") {
    return NextResponse.json({ error: "partnerId is required." }, { status: 400 })
  }

  const result = await createManualAdminUnlock({
    partnerType,
    partnerId,
    adminUserId: session.user.id,
    adminNote,
    unlockHours,
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  return NextResponse.json({
    success: true,
    message: result.message,
    request: result.request,
  })
}
