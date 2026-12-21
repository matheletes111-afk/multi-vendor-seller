import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isRestaurantSeller } from "@/lib/rbac"
import { PlanType } from "@prisma/client"
import { initiateOrangeMoneySubscriptionPayment } from "@/lib/subscriptions"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !isRestaurantSeller(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const seller = await prisma.restaurantSeller.findUnique({
      where: { userId: session.user.id },
    })

    if (!seller) {
      return NextResponse.json({ error: "Restaurant seller record not found" }, { status: 404 })
    }

    const body = await request.json().catch(() => ({}))
    const { planId, couponCode, forceNewToken, refresh } = body

    if (!planId) {
      return NextResponse.json({ error: "planId is required" }, { status: 400 })
    }

    const result = await initiateOrangeMoneySubscriptionPayment({
      sellerType: PlanType.RESTAURANT,
      sellerId: seller.id,
      planId,
      couponCode,
      userId: session.user.id,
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
    console.error("[POST /api/restaurant-seller/subscription/pay-orangemoney] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Internal server error" },
      { status: 500 }
    )
  }
}
