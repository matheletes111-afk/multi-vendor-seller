import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { initiateOrangeMoneyAdPayment, reconcileAdPayment } from "@/lib/ad-payment"
import { getMobileUserAuth } from "@/app/mobileapi/_helpers/ad-afrimoney"

export const dynamic = "force-dynamic"

/**
 * Handle POST request for initiating Orange Money WebPay for an ad.
 * Universal for all seller types, customers, and ad categories.
 */
export async function handleMobileAdOrangemoneyPost(
  request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  const authResult = await getMobileUserAuth(request)
  if (!authResult.ok || !authResult.user) {
    return NextResponse.json(
      { success: false, error: authResult.error || "Unauthorized" },
      { status: authResult.status || 401 }
    )
  }

  const resolvedParams = await Promise.resolve(context?.params)
  const id = resolvedParams?.id
  if (!id || typeof id !== "string") {
    return NextResponse.json({ success: false, error: "Ad ID is required" }, { status: 400 })
  }

  const user = authResult.user
  const ad = await prisma.sellerAd.findUnique({
    where: { id },
    include: {
      seller: { select: { id: true, userId: true } },
      hotelSeller: { select: { id: true, userId: true } },
      restaurantSeller: { select: { id: true, userId: true } },
    },
  })

  if (!ad) {
    return NextResponse.json({ success: false, error: "Ad not found" }, { status: 404 })
  }

  const isOwner =
    ad.customerUserId === user.id ||
    ad.seller?.userId === user.id ||
    ad.hotelSeller?.userId === user.id ||
    ad.restaurantSeller?.userId === user.id
  const isAdminUser = user.role === UserRole.ADMIN

  if (!isOwner && !isAdminUser) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to pay for this ad" },
      { status: 403 }
    )
  }

  if (ad.paymentStatus === "COMPLETED") {
    return NextResponse.json({
      success: true,
      paid: true,
      payableAmount: 0,
      paymentStatus: "COMPLETED",
      message: "Ad is already paid",
      data: {
        adId: ad.id,
        paid: true,
        payableAmount: 0,
        paymentStatus: "COMPLETED",
        paymentMethod: ad.paymentMethod || "ORANGE_MONEY",
        omOrderId: ad.omOrderId,
        omPayToken: ad.omPayToken,
        omTxnId: ad.omTxnId,
      },
    })
  }

  const body = await request.json().catch(() => ({}))
  const forceNewToken = Boolean(body?.forceNewToken || body?.refresh)

  const result = await initiateOrangeMoneyAdPayment({
    adId: ad.id,
    userId: user.id,
    forceNewToken,
  })

  if (!result.success) {
    return NextResponse.json(
      { success: false, error: result.error || result.message || "Failed to initiate Orange Money WebPay" },
      { status: 400 }
    )
  }

  return NextResponse.json({
    success: true,
    paid: result.paymentStatus === "COMPLETED",
    adId: ad.id,
    omOrderId: result.omOrderId,
    omPayToken: result.omPayToken,
    omPaymentUrl: result.omPaymentUrl,
    currency: result.currency,
    reused: result.reused,
    payableAmount: result.payableAmount,
    paymentStatus: result.paymentStatus,
    message: result.message,
    data: {
      adId: ad.id,
      omOrderId: result.omOrderId,
      omPayToken: result.omPayToken,
      omPaymentUrl: result.omPaymentUrl,
      currency: result.currency,
      reused: result.reused,
      payableAmount: result.payableAmount,
      paymentStatus: result.paymentStatus,
    },
  })
}

/**
 * Handle GET request for checking/reconciling Orange Money WebPay status of an ad.
 */
export async function handleMobileAdOrangemoneyGet(
  request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  const authResult = await getMobileUserAuth(request)
  if (!authResult.ok || !authResult.user) {
    return NextResponse.json(
      { success: false, error: authResult.error || "Unauthorized" },
      { status: authResult.status || 401 }
    )
  }

  const resolvedParams = await Promise.resolve(context?.params)
  const id = resolvedParams?.id
  if (!id || typeof id !== "string") {
    return NextResponse.json({ success: false, error: "Ad ID is required" }, { status: 400 })
  }

  const user = authResult.user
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
      omOrderId: true,
      omPayToken: true,
      omPaymentUrl: true,
      omTxnId: true,
      status: true,
      seller: { select: { userId: true } },
      hotelSeller: { select: { userId: true } },
      restaurantSeller: { select: { userId: true } },
    },
  })

  if (!ad) {
    return NextResponse.json({ success: false, error: "Ad not found" }, { status: 404 })
  }

  const isOwner =
    ad.customerUserId === user.id ||
    ad.seller?.userId === user.id ||
    ad.hotelSeller?.userId === user.id ||
    ad.restaurantSeller?.userId === user.id
  const isAdminUser = user.role === UserRole.ADMIN

  if (!isOwner && !isAdminUser) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to view this ad's payment status" },
      { status: 403 }
    )
  }

  if (ad.paymentStatus === "PENDING" || (ad.paymentStatus === "FAILED" && allowRecheckFailed)) {
    const rec = await reconcileAdPayment({ adId: id, allowRecheckFailed }).catch(() => null)
    if (rec?.ad) {
      ad = {
        ...ad,
        paymentStatus: rec.ad.paymentStatus,
        paymentMethod: rec.ad.paymentMethod,
        payableAmount: rec.ad.payableAmount,
        totalBudget: rec.ad.totalBudget,
        paidAt: rec.ad.paidAt,
        omOrderId: rec.ad.omOrderId,
        omPayToken: rec.ad.omPayToken,
        omPaymentUrl: rec.ad.omPaymentUrl,
        omTxnId: rec.ad.omTxnId,
        status: rec.ad.status,
      }
    }
  }

  const isPaid = ad.paymentStatus === "COMPLETED"
  const payableAmount = ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
  const totalBudget = Number(ad.totalBudget)

  return NextResponse.json({
    success: true,
    paid: isPaid,
    title: ad.title,
    paymentStatus: ad.paymentStatus,
    paymentMethod: ad.paymentMethod,
    payableAmount,
    totalBudget,
    paidAt: ad.paidAt ? ad.paidAt.toISOString() : null,
    omOrderId: ad.omOrderId,
    omPayToken: ad.omPayToken,
    omPaymentUrl: ad.omPaymentUrl,
    omTxnId: ad.omTxnId,
    status: ad.status,
    data: {
      id: ad.id,
      title: ad.title,
      paid: isPaid,
      paymentStatus: ad.paymentStatus,
      paymentMethod: ad.paymentMethod,
      payableAmount,
      totalBudget,
      paidAt: ad.paidAt ? ad.paidAt.toISOString() : null,
      omOrderId: ad.omOrderId,
      omPayToken: ad.omPayToken,
      omPaymentUrl: ad.omPaymentUrl,
      omTxnId: ad.omTxnId,
      status: ad.status,
    },
  })
}
