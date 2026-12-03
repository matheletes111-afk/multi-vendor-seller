import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import { initiateAfriMoneyAdPayment, reconcileAdPayment } from "@/lib/ad-payment"

export const dynamic = "force-dynamic"

/**
 * Initiate an AfriMoney Push USSD payment for a specific ad.
 * Universal for Product, Hotel, Restaurant, Service, and Customer Ads.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    const ad = await prisma.sellerAd.findUnique({
      where: { id },
      include: {
        seller: { select: { userId: true } },
        hotelSeller: { select: { userId: true } },
        restaurantSeller: { select: { userId: true } },
      },
    })

    if (!ad) {
      return NextResponse.json({ error: "Ad not found" }, { status: 404 })
    }

    const isOwner =
      ad.customerUserId === session.user.id ||
      ad.seller?.userId === session.user.id ||
      ad.hotelSeller?.userId === session.user.id ||
      ad.restaurantSeller?.userId === session.user.id

    if (!isOwner && !isAdmin(session.user)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const body = await request.json().catch(() => ({}))
    const phone = (body.phone || body.msisdn || "").toString().trim()

    if (!phone) {
      return NextResponse.json(
        { error: "Phone number (Africell MSISDN) is required to receive Push USSD" },
        { status: 400 }
      )
    }

    const result = await initiateAfriMoneyAdPayment({
      adId: id,
      payerMsisdn: phone,
      userId: session.user.id,
    })

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || result.message },
        { status: 400 }
      )
    }

    return NextResponse.json(result)
  } catch (error: any) {
    console.error("[POST /api/seller/ads/[id]/pay-afrimoney] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to initiate AfriMoney prompt" },
      { status: 500 }
    )
  }
}

/**
 * Check payment status of the ad
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const allowRecheckFailed = new URL(request.url).searchParams.get("recheck") === "true"

  let ad = await prisma.sellerAd.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      customerUserId: true,
      paymentStatus: true,
      paymentMethod: true,
      payableAmount: true,
      totalBudget: true,
      paidAt: true,
      afriTxnId: true,
      afriFtxnId: true,
      afriMsisdn: true,
      seller: { select: { userId: true } },
      hotelSeller: { select: { userId: true } },
      restaurantSeller: { select: { userId: true } },
    },
  })

  if (!ad) {
    return NextResponse.json({ error: "Ad not found" }, { status: 404 })
  }

  const isOwner =
    ad.customerUserId === session.user.id ||
    ad.seller?.userId === session.user.id ||
    ad.hotelSeller?.userId === session.user.id ||
    ad.restaurantSeller?.userId === session.user.id

  if (!isOwner && !isAdmin(session.user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  if (
    ad.paymentStatus === "PENDING" ||
    (ad.paymentStatus === "FAILED" && allowRecheckFailed)
  ) {
    const rec = await reconcileAdPayment({ adId: id, allowRecheckFailed }).catch(() => null)
    if (rec?.ad) {
      ad = {
        ...ad,
        id: rec.ad.id,
        title: rec.ad.title,
        paymentStatus: rec.ad.paymentStatus,
        paymentMethod: rec.ad.paymentMethod,
        payableAmount: rec.ad.payableAmount,
        totalBudget: rec.ad.totalBudget,
        paidAt: rec.ad.paidAt,
        afriTxnId: rec.ad.afriTxnId,
        afriFtxnId: rec.ad.afriFtxnId,
        afriMsisdn: rec.ad.afriMsisdn,
      }
    }
  }

  return NextResponse.json({
    success: true,
    paid: ad.paymentStatus === "COMPLETED",
    title: ad.title,
    paymentStatus: ad.paymentStatus,
    paymentMethod: ad.paymentMethod,
    payableAmount: ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget),
    totalBudget: Number(ad.totalBudget),
    paidAt: ad.paidAt,
    afriTxnId: ad.afriTxnId,
    afriFtxnId: ad.afriFtxnId,
    afriMsisdn: ad.afriMsisdn,
  })
}
