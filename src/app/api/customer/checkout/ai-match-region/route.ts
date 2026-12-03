import { NextRequest, NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { prisma } from "@/lib/prisma"
import { matchRegionWithAI, AddressInput } from "@/lib/ai-region-matcher"
import { resolveRegionChargeAmount } from "@/lib/shipping-calculator"

export async function POST(req: NextRequest) {
  try {
    let isAuthenticated = false
    const hasBearer = Boolean(req.headers.get("authorization")?.trim())

    if (hasBearer) {
      const mobileAuth = await getMobileCustomerAuth(req)
      if (!mobileAuth.ok) {
        return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
      }
      isAuthenticated = true
    } else {
      const session = await auth()
      if (session?.user?.id) {
        if (session.user.role !== UserRole.CUSTOMER) {
          return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
        }
        isAuthenticated = true
      }
    }

    const rateLimit = await checkIpRateLimit(req, {
      action: isAuthenticated ? "ai_match_region_auth" : "ai_match_region_anon",
      maxRequests: isAuthenticated ? 40 : 15,
      windowSeconds: 60,
    })
    if (!rateLimit.allowed) {
      return rateLimit.response!
    }

    const rawBody = await req.json().catch(() => null)
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json({ success: false, error: "Invalid address input payload" }, { status: 400 })
    }
    const body = rawBody as AddressInput

    const aiResult = await matchRegionWithAI(body)

    // Fetch live delivery surcharge using the exact same region + "Other" fallback logic as checkout shipping
    const globalSettings = await (prisma as any).globalSetting.findFirst({
      select: { regionDeliveryCharges: true },
    })
    const regionCharges = Array.isArray(globalSettings?.regionDeliveryCharges)
      ? globalSettings.regionDeliveryCharges
      : []
    const regionCharge = resolveRegionChargeAmount(
      aiResult.matchedRegion,
      regionCharges,
      aiResult.zone
    )

    return NextResponse.json({
      success: true,
      data: {
        ...aiResult,
        charge: regionCharge,
      },
    })
  } catch (error: any) {
    console.error("[API AI Match Region Error]:", error)
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to process AI region matching",
      },
      { status: 500 }
    )
  }
}
