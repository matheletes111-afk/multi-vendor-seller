import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { getMobileHotelRestaurantSellerAuth } from "../../_helpers/hotel-restaurant-seller-auth"
import { saveAdCreativeFile, validateAdCreativeFile } from "@/lib/ad-upload"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"

export const dynamic = 'force-dynamic'

/**
 * GET /mobileapi/restaurant-seller/admanagement
 * List ads for the authenticated restaurant seller.
 */
export async function GET(request: NextRequest) {
  const authStatus = getMobileHotelRestaurantSellerAuth(request, UserRole.SELLER_RESTAURANT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId

  try {
    const seller = await prisma.restaurantSeller.findUnique({
      where: { userId },
    })

    if (!seller) {
      return NextResponse.json({ success: false, error: "Seller profile not found" }, { status: 404 })
    }

    const { searchParams } = new URL(request.url)
    const { skip, take, page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? undefined,
    })

    const where = { restaurantSellerId: seller.id }

    const [ads, totalCount] = await Promise.all([
      prisma.sellerAd.findMany({
        where,
        skip,
        take,
        include: {
          foodItem: { select: { id: true, name: true } },
          _count: { select: { adClicks: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.sellerAd.count({ where }),
    ])

    const adIds = ads.map((a) => a.id)
    const usages = adIds.length > 0
      ? await prisma.couponUsage.findMany({
          where: { sellerAdId: { in: adIds } },
          include: { coupon: true },
        })
      : []
    const usageMap = Object.fromEntries(usages.filter((u) => u.sellerAdId).map((u) => [u.sellerAdId!, u]))

    const serialized = ads.map((ad) => {
      const usage = usageMap[ad.id]
      let couponDiscount = 0
      if (usage?.coupon) {
        if (usage.coupon.discountType === "PERCENTAGE") {
          couponDiscount = (Number(ad.totalBudget) * usage.coupon.discountValue) / 100
        } else {
          couponDiscount = Math.min(usage.coupon.discountValue, Number(ad.totalBudget))
        }
      }
      return {
        ...ad,
        totalBudget: Number(ad.totalBudget),
        spentAmount: Number(ad.spentAmount),
        maxCpc: Number(ad.maxCpc),
        payableAmount: ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget),
        couponCode: usage?.coupon?.code || null,
        couponDiscount,
        targetCountries: ad.targetCountries as string[] | null,
      }
    })

    const totalPages = Math.ceil(totalCount / perPage) || 1

    return NextResponse.json({
      success: true,
      data: {
        ads: serialized,
        pagination: {
          totalCount,
          totalPages,
          page,
          perPage
        }
      }
    })
  } catch (error) {
    console.error("Mobile list ads error:", error)
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
  }
}

/**
 * POST /mobileapi/restaurant-seller/admanagement
 * Create a new ad for the seller (supports multipart/form-data creative uploads).
 */
export async function POST(request: NextRequest) {
  const authStatus = getMobileHotelRestaurantSellerAuth(request, UserRole.SELLER_RESTAURANT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId

  try {
    const seller = await prisma.restaurantSeller.findUnique({
      where: { userId },
    })

    if (!seller) {
      return NextResponse.json({ success: false, error: "Seller profile not found" }, { status: 404 })
    }

    let body: Record<string, string | number | boolean | undefined>
    const contentType = request.headers.get("content-type") || ""

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData()
      const placements = formData.getAll("placements") as string[]
      const hasWeb = placements.includes("WEB")
      const hasMobile = placements.includes("MOBILE")

      const creativeFile = formData.get("creativeFile") as File | null
      let creativeUrl = (formData.get("creativeUrl") as string) || ""
      if (hasWeb && creativeFile && creativeFile.size > 0) {
        const check = validateAdCreativeFile(creativeFile)
        if (!check.ok) {
          return NextResponse.json({ success: false, error: "Web Creative: " + check.error }, { status: 400 })
        }
        try {
          creativeUrl = await saveAdCreativeFile(creativeFile)
        } catch (e) {
          return NextResponse.json({ success: false, error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 })
        }
      }

      const mobileCreativeFile = formData.get("mobilecreativeFile") as File | null
      let mobileCreativeUrl = (formData.get("mobilecreativeUrl") as string) || ""
      if (hasMobile && mobileCreativeFile && mobileCreativeFile.size > 0) {
        const check = validateAdCreativeFile(mobileCreativeFile)
        if (!check.ok) {
          return NextResponse.json({ success: false, error: "Mobile Creative: " + check.error }, { status: 400 })
        }
        try {
          mobileCreativeUrl = await saveAdCreativeFile(mobileCreativeFile)
        } catch (e) {
          return NextResponse.json({ success: false, error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 })
        }
      }

      const totalBudgetStr = (formData.get("totalBudget") as string) || ""
      const maxCpcStr = (formData.get("maxCpc") as string) || ""
      const targetAudienceStr = (formData.get("targetAudience") as string) || ""
      const totalBudget = parseFloat(totalBudgetStr)
      let maxCpc = parseFloat(maxCpcStr)
      if (!maxCpcStr && targetAudienceStr) {
        const aud = parseInt(targetAudienceStr, 10)
        if (aud >= 1) maxCpc = totalBudget / aud
      }

      body = {
        adType: (formData.get("adType") as string) || "promote_product",
        foodItemId: (formData.get("foodItemId") as string) || (formData.get("foodId") as string) || (formData.get("productId") as string),
        title: formData.get("title") as string,
        description: (formData.get("description") as string) || undefined,
        placements: placements as any,
        creativeType: ((formData.get("creativeType") as string) || "IMAGE") as any,
        creativeUrl,
        mobileCreativeType: ((formData.get("mobilecreativeType") as string) || "IMAGE") as any,
        mobileCreativeUrl,
        totalBudget,
        maxCpc,
        startAt: formData.get("startAt") as string,
        endAt: formData.get("endAt") as string,
        targetCountries: (formData.get("targetCountries") as string) || undefined,
        targetAudience: targetAudienceStr ? parseInt(targetAudienceStr, 10) : undefined,
        targetAgeMin: (formData.get("targetAgeMin") as string) ? parseInt((formData.get("targetAgeMin") as string), 10) : undefined,
        targetAgeMax: (formData.get("targetAgeMax") as string) ? parseInt((formData.get("targetAgeMax") as string), 10) : undefined,
        expandAudience: (formData.get("expandAudience") as string) === "on" || (formData.get("expandAudience") as string) === "true",
        couponCode: (formData.get("couponCode") as string) || undefined,
        paymentMethod: (formData.get("paymentMethod") as string) || undefined,
        flotPaymentType: ((formData.get("flotPaymentType") || formData.get("paymentType")) as string) || undefined,
      }
    } else {
      body = await request.json().catch(() => ({}))
    }



    const adTypeRaw = String(body.adType ?? "promote_product").trim().toLowerCase().replace(/-/g, "_")
    const isOwnAd = adTypeRaw === "own_ad" || adTypeRaw === "ownad"
    const foodItemIdRaw = String(body.foodItemId ?? "").trim()
    const resolvedFoodItemId = isOwnAd ? null : foodItemIdRaw
    const title = String(body.title ?? "").trim()
    let rawPlacements = (body.placements as unknown as string[]) || ["WEB"]
    if (typeof rawPlacements === 'string') {
      rawPlacements = (rawPlacements as string).split(",")
    }
    const placements = Array.isArray(rawPlacements)
      ? rawPlacements.flatMap(p => String(p).split(",")).map(p => p.trim().toUpperCase()).filter(Boolean)
      : ["WEB"]
    const creativeUrl = String(body.creativeUrl ?? "").trim()
    const creativeType = body.creativeType === "VIDEO" ? "VIDEO" : "IMAGE"
    const mobileCreativeUrl = String(body.mobileCreativeUrl ?? "").trim()
    const mobileCreativeType = body.mobileCreativeType === "VIDEO" ? "VIDEO" : "IMAGE"
    const totalBudget = Number(body.totalBudget ?? 0)
    const maxCpc = Number(body.maxCpc ?? 0)
    const startAt = new Date(String(body.startAt ?? ""))
    const endAt = new Date(String(body.endAt ?? ""))

    if (placements.length === 0) {
      return NextResponse.json({ success: false, error: "At least one placement is required" }, { status: 400 })
    }
    if (!isOwnAd && !foodItemIdRaw) {
      return NextResponse.json({ success: false, error: "foodItemId is required when promoting a food item" }, { status: 400 })
    }
    if (!title) {
      return NextResponse.json({ success: false, error: "Title is required" }, { status: 400 })
    }
    if (placements.includes("WEB") && !creativeUrl) {
      return NextResponse.json({ success: false, error: "Web creative URL or file is required for Web placement" }, { status: 400 })
    }
    if (placements.includes("MOBILE") && !mobileCreativeUrl) {
      return NextResponse.json({ success: false, error: "Mobile creative URL or file is required for Mobile placement" }, { status: 400 })
    }
    if (isNaN(totalBudget) || totalBudget <= 0 || isNaN(maxCpc) || maxCpc <= 0) {
      return NextResponse.json({ success: false, error: "Valid totalBudget and maxCpc required" }, { status: 400 })
    }
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
      return NextResponse.json({ success: false, error: "Valid startAt and endAt required" }, { status: 400 })
    }
    if (endAt <= startAt) {
      return NextResponse.json({ success: false, error: "End date must be after start date" }, { status: 400 })
    }

    if (!isOwnAd && resolvedFoodItemId) {
      const foodItem = await prisma.foodItem.findFirst({
        where: { id: resolvedFoodItemId, restaurantSellerId: seller.id, isDeleted: false },
      })
      if (!foodItem) {
        return NextResponse.json({ success: false, error: "Food item not found or unauthorized" }, { status: 404 })
      }
    }

    let targetCountries: string[] | null = null
    const tc = body.targetCountries
    if (tc) {
      try {
        const parsed = typeof tc === "string" ? JSON.parse(tc) : tc
        targetCountries = Array.isArray(parsed) ? parsed.map((c: unknown) => String(c).trim()).filter(Boolean) : null
      } catch {
        targetCountries = String(tc).split(",").map((c) => c.trim()).filter(Boolean)
      }
    }

    const targetAgeMin = body.targetAgeMin != null && !isNaN(Number(body.targetAgeMin)) ? Number(body.targetAgeMin) : null
    const targetAgeMax = body.targetAgeMax != null && !isNaN(Number(body.targetAgeMax)) ? Number(body.targetAgeMax) : null
    const targetAudience = body.targetAudience != null && Number(body.targetAudience) >= 1 ? Number(body.targetAudience) : null

    let couponDiscount = 0
    let validatedCoupon: any = null
    if (body.couponCode && String(body.couponCode).trim()) {
      const { validateSellerCoupon } = await import("@/lib/coupons")
      const val = await validateSellerCoupon({
        code: String(body.couponCode).trim(),
        amount: totalBudget,
        userId,
      })
      if (!val.valid) {
        return NextResponse.json({ success: false, error: val.error || "Invalid coupon code" }, { status: 400 })
      }
      couponDiscount = val.discountAmount || 0
      validatedCoupon = val.coupon
    }
    const payableAmount = Math.max(0, totalBudget - couponDiscount)

    const createdAd = await prisma.sellerAd.create({
      data: {
        restaurantSellerId: seller.id,
        customerUserId: null,
        foodItemId: resolvedFoodItemId,
        title,
        description: (body.description as string) || null,
        placements: placements as any,
        creativeType: creativeType,
        creativeUrl: creativeUrl || mobileCreativeUrl || "",
        mobileCreativeType: mobileCreativeType,
        mobileCreativeUrl: mobileCreativeUrl || null,
        status: "PENDING_APPROVAL",
        totalBudget,
        payableAmount,
        paymentStatus: payableAmount <= 0 ? "COMPLETED" : "PENDING",
        paymentMethod:
          payableAmount <= 0
            ? "COUPON_100_PERCENT"
            : String(body.paymentMethod || "").toUpperCase() === "FLOAT"
            ? "FLOAT"
            : String(body.paymentMethod || "").toUpperCase() === "ORANGE_MONEY"
            ? "ORANGE_MONEY"
            : "AFRIMONEY",
        paidAt: payableAmount <= 0 ? new Date() : null,
        spentAmount: 0,
        maxCpc,
        targetAudience,
        startAt,
        endAt,
        targetCountries: targetCountries?.length ? (targetCountries as unknown as object) : undefined,
        targetAgeMin,
        targetAgeMax,
        expandAudience: body.expandAudience === true,
      },
    })

    let paymentUrl: string | null = null
    let flotCode: string | null = null
    let flotPaymentType: string | null = null
    let flotOrderId: string | null = null
    let omPaymentUrl: string | null = null
    let omOrderId: string | null = null
    let omPayToken: string | null = null
    if (createdAd.paymentMethod === "FLOAT" && payableAmount > 0) {
      const { refreshAdPaymentLink } = await import("@/lib/ad-payment")
      const flotRes = await refreshAdPaymentLink(createdAd.id, body.flotPaymentType ?? body.paymentType).catch(() => null)
      if (flotRes && (flotRes.paymentUrl || flotRes.paymentCode)) {
        paymentUrl = flotRes.paymentUrl || null
        flotCode = flotRes.paymentCode || null
        flotPaymentType = flotRes.paymentType || "card"
        flotOrderId = flotRes.ad?.flotOrderId || null
      }
    } else if (createdAd.paymentMethod === "ORANGE_MONEY" && payableAmount > 0) {
      const { initiateOrangeMoneyAdPayment } = await import("@/lib/ad-payment")
      const omRes = await initiateOrangeMoneyAdPayment({ adId: createdAd.id, userId }).catch(() => null)
      if (omRes?.success && omRes.omPaymentUrl) {
        omPaymentUrl = omRes.omPaymentUrl
        omOrderId = omRes.omOrderId || null
        omPayToken = omRes.omPayToken || null
        paymentUrl = omRes.omPaymentUrl
      }
    }

    if (validatedCoupon) {
      const { recordSellerCouponUsage } = await import("@/lib/coupons")
      await recordSellerCouponUsage({
        couponId: validatedCoupon.id,
        userId,
        sellerAdId: createdAd.id,
      }).catch(() => {})
    }

    return NextResponse.json({
      success: true,
      data: {
        ...createdAd,
        paymentUrl,
        flotPaymentLink: paymentUrl,
        flotCode,
        ussdCode: flotCode,
        flotPaymentType,
        flotOrderId,
        omPaymentUrl,
        omOrderId,
        omPayToken,
        payableAmount,
        couponDiscount,
        couponCode: validatedCoupon?.code || null,
      },
    })
  } catch (error: any) {
    console.error("Mobile create ad error:", error)
    return NextResponse.json(
      { success: false, error: `Failed to create ad: ${error instanceof Error ? error.message : "Unknown"}` },
      { status: 500 }
    )
  }
}
