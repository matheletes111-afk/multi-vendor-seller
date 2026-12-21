import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getMobileUserAuth } from "./ad-afrimoney"
import { refreshAdPaymentLink, reconcileAdPayment } from "@/lib/ad-payment"
import { normalizeFlotPaymentType } from "@/lib/flot"
import { UserRole } from "@prisma/client"

export const dynamic = "force-dynamic"

/**
 * Handle POST request for initiating Float Hosted Checkout for a mobile ad.
 * Universal for all seller types and ad categories.
 */
export async function handleMobileAdFloatPost(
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
      paymentStatus: "COMPLETED",
      paymentMethod: ad.paymentMethod || "FLOAT",
      flotOrderId: ad.flotOrderId,
      flotPaymentLink: ad.flotPaymentLink,
    })
  }

  // Refresh or generate Float payment link/code for chosen paymentType ("card" | "in-app" | "momo")
  const body = await request.json().catch(() => ({}))
  const paymentType = normalizeFlotPaymentType(
    body?.paymentType ?? body?.flotPaymentType ?? body?.type,
    "card"
  )
  const result = await refreshAdPaymentLink(ad.id, paymentType)

  if (!result.success || (!result.paymentUrl && !result.paymentCode)) {
    return NextResponse.json(
      { success: false, error: result.error || "Failed to generate Float payment link" },
      { status: 400 }
    )
  }

  return NextResponse.json({
    success: true,
    paid: false,
    paymentStatus: result.ad?.paymentStatus || "PENDING",
    paymentMethod: "FLOAT",
    flotPaymentType: result.paymentType || paymentType,
    paymentUrl: result.paymentUrl || null,
    flotOrderId: result.ad?.flotOrderId,
    flotPaymentLink: result.paymentUrl || null,
    paymentCode: result.paymentCode || null,
    flotCode: result.paymentCode || null,
    ussdCode: result.paymentCode || null,
  })
}

/**
 * Handle GET request for verifying payment status of an ad.
 */
export async function handleMobileAdVerifyPayment(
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
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  if (ad.paymentStatus === "COMPLETED") {
    return NextResponse.json({
      success: true,
      paid: true,
      paymentStatus: "COMPLETED",
      paymentMethod: ad.paymentMethod,
      flotOrderId: ad.flotOrderId,
      paidAt: ad.paidAt,
    })
  }

  // Actively reconcile Float, AfriMoney, or Orange Money payment status
  if (
    ad.paymentMethod === "FLOAT" ||
    ad.flotOrderId ||
    ad.paymentMethod === "AFRIMONEY" ||
    ad.afriFtxnId ||
    ad.paymentMethod === "ORANGE_MONEY" ||
    (ad.omOrderId && ad.omPayToken)
  ) {
    const allowRecheckFailed = new URL(request.url).searchParams.get("recheck") === "true"
    const reconcileRes = await reconcileAdPayment({ adId: ad.id, allowRecheckFailed })
    const isCompleted = reconcileRes.status === "COMPLETED" || reconcileRes.ad?.paymentStatus === "COMPLETED"
    return NextResponse.json({
      success: reconcileRes.success,
      paid: isCompleted,
      paymentStatus: reconcileRes.ad?.paymentStatus || reconcileRes.status || ad.paymentStatus,
      paymentMethod: reconcileRes.ad?.paymentMethod || ad.paymentMethod,
      flotOrderId: reconcileRes.ad?.flotOrderId || ad.flotOrderId,
      afriTxnId: reconcileRes.ad?.afriTxnId || ad.afriTxnId,
      afriFtxnId: reconcileRes.ad?.afriFtxnId || ad.afriFtxnId,
      omOrderId: reconcileRes.ad?.omOrderId || ad.omOrderId,
      omPayToken: reconcileRes.ad?.omPayToken || ad.omPayToken,
      omTxnId: reconcileRes.ad?.omTxnId || ad.omTxnId,
      omPaymentUrl: reconcileRes.ad?.omPaymentUrl || ad.omPaymentUrl,
      paidAt: reconcileRes.ad?.paidAt || ad.paidAt,
    })
  }

  return NextResponse.json({
    success: true,
    paid: false,
    paymentStatus: ad.paymentStatus,
    paymentMethod: ad.paymentMethod,
    flotOrderId: ad.flotOrderId,
  })
}
