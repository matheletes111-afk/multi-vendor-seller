import { NextRequest, NextResponse } from "next/server"
import { verifyMobileHotelRestaurantAuth } from "@/lib/mobile-hotel-restaurant-auth-server"
import { UserRole, PlanType } from "@prisma/client"
import { initiateOrangeMoneySubscriptionPayment } from "@/lib/subscriptions"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  const auth = await verifyMobileHotelRestaurantAuth(request, UserRole.SELLER_RESTAURANT)
  if (!auth.success) return auth.errorResponse

  try {
    const body = await request.json().catch(() => ({}))
    const { planId, couponCode, forceNewToken, refresh } = body

    if (!planId) {
      return NextResponse.json({ error: "planId is required" }, { status: 400 })
    }

    const result = await initiateOrangeMoneySubscriptionPayment({
      sellerType: PlanType.RESTAURANT,
      sellerId: auth.seller.id,
      planId,
      couponCode,
      userId: auth.user.id,
      forceNewToken: Boolean(forceNewToken || refresh),
    })

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || result.message, ...result },
        { status: 400 }
      )
    }

    return NextResponse.json(result)
  } catch (error: any) {
    console.error("[POST /mobileapi/restaurant-seller/subscription/pay-orangemoney] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Internal server error" },
      { status: 500 }
    )
  }
}
