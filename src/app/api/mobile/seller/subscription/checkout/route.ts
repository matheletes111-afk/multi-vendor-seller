import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { validateSellerCoupon, recordSellerCouponUsage } from "@/lib/coupons"
import { createPlanSnapshot, activateOrQueuePurchase, initiateOrangeMoneySubscriptionPayment } from "@/lib/subscriptions"
import { PlanType } from "@prisma/client"
import { getMobileUserAuth } from "@/app/mobileapi/_helpers/ad-afrimoney"

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    const mobileAuth = !session?.user?.id ? await getMobileUserAuth(request) : null
    const body = await request.json().catch(() => ({}))
    const { planId, couponCode, sellerType, userId: bodyUserId, paymentMethod, forceNewToken, refresh } = body

    const userId = session?.user?.id || mobileAuth?.user?.id || bodyUserId

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized / Seller User ID required" }, { status: 401 })
    }

    if (!planId) {
      return NextResponse.json({ error: "Plan ID is required" }, { status: 400 })
    }

    const plan = await prisma.plan.findUnique({ where: { id: planId } })
    if (!plan) {
      return NextResponse.json({ error: "Plan not found" }, { status: 404 })
    }

    if (plan.price <= 0) {
      return NextResponse.json(
        { error: "Free introductory plan is granted once upon admin approval and cannot be extended or repurchased." },
        { status: 400 }
      )
    }

    const type = sellerType || plan.type // "PRODUCT_SERVICE", "HOTEL", "RESTAURANT"

    // Validate Coupon if provided
    let discountAmount = 0
    let validatedCoupon: any = null

    if (couponCode) {
      const val = await validateSellerCoupon({
        code: couponCode,
        amount: plan.price,
        userId
      })
      if (!val.valid) {
        return NextResponse.json({ error: val.error }, { status: 400 })
      }
      discountAmount = val.discountAmount || 0
      validatedCoupon = val.coupon
    }

    const finalAmount = Math.max(0, plan.price - discountAmount)
    const now = new Date()
    const periodEnd = new Date(now.getTime() + (plan.duration || 30) * 24 * 60 * 60 * 1000)
    const snapshot = createPlanSnapshot(plan)

    let createdSubId = ""

    const targetType = type === "HOTEL" ? PlanType.HOTEL : type === "RESTAURANT" ? PlanType.RESTAURANT : PlanType.PRODUCT_SERVICE

    let effectiveSellerId = ""
    if (type === "HOTEL") {
      const hSeller = await prisma.hotelSeller.findUnique({ where: { userId } })
      if (!hSeller) return NextResponse.json({ error: "Hotel seller not found" }, { status: 404 })
      effectiveSellerId = hSeller.id
    } else if (type === "RESTAURANT") {
      const rSeller = await prisma.restaurantSeller.findUnique({ where: { userId } })
      if (!rSeller) return NextResponse.json({ error: "Restaurant seller not found" }, { status: 404 })
      effectiveSellerId = rSeller.id
    } else {
      const pSeller = await prisma.seller.findUnique({ where: { userId } })
      if (!pSeller) return NextResponse.json({ error: "Seller not found" }, { status: 404 })
      effectiveSellerId = pSeller.id
    }

    if (String(paymentMethod || "").toUpperCase() === "ORANGE_MONEY" && finalAmount > 0) {
      const omRes = await initiateOrangeMoneySubscriptionPayment({
        sellerType: targetType,
        sellerId: effectiveSellerId,
        planId: plan.id,
        couponCode,
        userId,
        forceNewToken: Boolean(forceNewToken || refresh),
      })
      if (!omRes.success) {
        return NextResponse.json(
          { error: omRes.error || omRes.message || "Failed to initiate Orange Money subscription" },
          { status: 400 }
        )
      }
      return NextResponse.json(omRes)
    }

    const purchaseResult = await activateOrQueuePurchase({
      sellerType: targetType,
      ...(targetType === PlanType.PRODUCT_SERVICE ? { sellerId: effectiveSellerId } : {}),
      ...(targetType === PlanType.HOTEL ? { hotelSellerId: effectiveSellerId } : {}),
      ...(targetType === PlanType.RESTAURANT ? { restaurantSellerId: effectiveSellerId } : {}),
      planId: plan.id,
      price: plan.price,
      paidPrice: finalAmount,
      discountAmount,
      couponCode: validatedCoupon?.code || null,
      paymentMethod: validatedCoupon && finalAmount === 0 ? "COUPON_100_PERCENT" : "MOBILE_DIRECT",
      paidAt: now,
    })

    if (validatedCoupon) {
      await recordSellerCouponUsage({
        couponId: validatedCoupon.id,
        userId,
        subscriptionId: purchaseResult.purchase.id,
      })
    }

    return NextResponse.json({
      success: true,
      message: purchaseResult.status === "QUEUED" ? "Subscription scheduled and queued successfully" : "Subscription activated successfully",
      status: purchaseResult.status,
      subscriptionId: purchaseResult.purchase.id,
      paidAmount: finalAmount,
      discountAmount,
      couponCode: validatedCoupon?.code || null,
    })
  } catch (error: any) {
    console.error("Mobile subscription checkout error:", error)
    return NextResponse.json(
      { error: error.message || "Failed to process mobile subscription checkout" },
      { status: 500 }
    )
  }
}
