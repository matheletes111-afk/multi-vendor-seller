import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isProductSeller } from "@/lib/rbac"
import { isSellerSubscriptionActive } from "@/lib/subscriptions"
import { PlanType } from "@prisma/client"
import { saveAdCreativeFile, validateAdCreativeFile } from "@/lib/ad-upload"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import { sanitizeInput } from "@/lib/html-sanitization"
import { initiateAdPayment } from "@/lib/ad-payment"
import { validateSellerCoupon, recordSellerCouponUsage } from "@/lib/coupons"

export async function GET(request: NextRequest) {
  const session = await auth()

  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
  })

  if (!seller || seller.type !== "PRODUCT") {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const isSubActive = await isSellerSubscriptionActive(PlanType.PRODUCT_SERVICE, seller.id)
  if (!isSubActive) {
    return NextResponse.json({ error: "Your subscription has expired. Please recharge to create ads." }, { status: 403 })
  }

  const { searchParams } = new URL(request.url)
  const { skip, take, page, perPage } = getPaginationFromSearchParams({
    page: searchParams.get("page") ?? undefined,
    perPage: searchParams.get("perPage") ?? undefined,
  })

  const where = { sellerId: seller.id }

  const [ads, totalCount] = await Promise.all([
    prisma.sellerAd.findMany({
      where,
      skip,
      take,
      include: {
        product: { select: { id: true, name: true, slug: true } },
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
        include: { coupon: true }
      })
    : []

  const usageMap = Object.fromEntries(usages.filter(u => u.sellerAdId).map((u) => [u.sellerAdId!, u]))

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
      paymentStatus: ad.paymentStatus,
      flotPaymentLink: ad.flotPaymentLink,
      flotOrderId: ad.flotOrderId,
      targetCountries: ad.targetCountries as string[] | null,
      couponCode: usage?.coupon?.code || null,
      couponDiscount,
    }
  })

  const totalPages = Math.ceil(totalCount / perPage) || 1

  return NextResponse.json({
    ads: serialized,
    totalCount,
    totalPages,
    page,
    perPage,
  })
}

export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
  })
  if (!seller || seller.type !== "PRODUCT") {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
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
      if (!check.ok) return NextResponse.json({ error: "Web Creative: " + check.error }, { status: 400 })
      try {
        creativeUrl = await saveAdCreativeFile(creativeFile)
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 })
      }
    }

    const mobileCreativeFile = formData.get("mobilecreativeFile") as File | null
    let mobileCreativeUrl = (formData.get("mobilecreativeUrl") as string) || ""
    if (hasMobile && mobileCreativeFile && mobileCreativeFile.size > 0) {
      const check = validateAdCreativeFile(mobileCreativeFile)
      if (!check.ok) return NextResponse.json({ error: "Mobile Creative: " + check.error }, { status: 400 })
      try {
        mobileCreativeUrl = await saveAdCreativeFile(mobileCreativeFile)
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 })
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
      productId: formData.get("productId") as string,
      title: formData.get("title") as string,
      description: (formData.get("description") as string) || undefined,
      placements: placements,
      creativeType: ((formData.get("creativeType") as string) || "IMAGE") as "IMAGE" | "VIDEO",
      creativeUrl,
      mobileCreativeType: ((formData.get("mobilecreativeType") as string) || "IMAGE") as "IMAGE" | "VIDEO",
      mobileCreativeUrl,
      totalBudget,
      maxCpc,
      startAt: formData.get("startAt") as string,
      endAt: formData.get("endAt") as string,
      targetCountries: (formData.get("targetCountries") as string) || undefined,
      targetAudience: targetAudienceStr ? parseInt(targetAudienceStr, 10) : undefined,
      targetAgeMin: (formData.get("targetAgeMin") as string) ? parseInt((formData.get("targetAgeMin") as string), 10) : undefined,
      targetAgeMax: (formData.get("targetAgeMax") as string) ? parseInt((formData.get("targetAgeMax") as string), 10) : undefined,
      expandAudience: (formData.get("expandAudience") as string) === "on",
      paymentMethod: (formData.get("paymentMethod") as string) || "AFRIMONEY",
      couponCode: (formData.get("couponCode") as string) || undefined,
    } as unknown as Record<string, string | number | boolean | undefined>
  } else {
    body = await request.json().catch(() => ({})) as Record<string, string | number | boolean | undefined>
  }

  const adTypeRaw = String(body.adType ?? "promote_product").trim().toLowerCase().replace(/-/g, "_")
  const isOwnAd = adTypeRaw === "own_ad" || adTypeRaw === "ownad"
  const productIdRaw = String(body.productId ?? "").trim()
  const titleRaw = String(body.title ?? "").trim()
  const title = sanitizeInput(titleRaw)
  const placements = (body.placements as unknown as string[]) || ["WEB"]
  const creativeUrl = String(body.creativeUrl ?? "").trim()
  const creativeType = body.creativeType === "VIDEO" ? "VIDEO" : "IMAGE"
  const mobileCreativeUrl = String(body.mobileCreativeUrl ?? "").trim()
  const mobileCreativeType = body.mobileCreativeType === "VIDEO" ? "VIDEO" : "IMAGE"
  const totalBudget = Number(body.totalBudget ?? 0)
  const maxCpc = Number(body.maxCpc ?? 0)
  const startAt = new Date(String(body.startAt ?? ""))
  const endAt = new Date(String(body.endAt ?? ""))

  if (placements.length === 0) {
    return NextResponse.json({ error: "At least one placement is required" }, { status: 400 })
  }
  if (!isOwnAd && !productIdRaw) {
    return NextResponse.json({ error: "productId is required when promoting a product" }, { status: 400 })
  }
  if (!title) {
    return NextResponse.json({ error: "Title is required" }, { status: 400 })
  }
  if (placements.includes("WEB") && !creativeUrl) {
    return NextResponse.json({ error: "Web creative URL or file is required for Web placement" }, { status: 400 })
  }
  if (placements.includes("MOBILE") && !mobileCreativeUrl) {
    return NextResponse.json({ error: "Mobile creative URL or file is required for Mobile placement" }, { status: 400 })
  }
  if (isNaN(totalBudget) || totalBudget <= 0 || isNaN(maxCpc) || maxCpc <= 0) {
    return NextResponse.json({ error: "Valid totalBudget and maxCpc required" }, { status: 400 })
  }
  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
    return NextResponse.json({ error: "Valid startAt and endAt required" }, { status: 400 })
  }
  if (endAt <= startAt) return NextResponse.json({ error: "End date must be after start date" }, { status: 400 })

  const resolvedProductId = isOwnAd ? null : productIdRaw

  if (!isOwnAd && resolvedProductId) {
    const product = await prisma.product.findFirst({
      where: { id: resolvedProductId, sellerId: seller.id },
    })
    if (!product) return NextResponse.json({ error: "Product not found" }, { status: 404 })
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
  const sanitizedDescription = typeof body.description === "string" ? sanitizeInput(body.description) : null
 
  let appliedCoupon: any = null
  if (body.couponCode && String(body.couponCode).trim()) {
    const { validateSellerCoupon } = await import("@/lib/coupons")
    const val = await validateSellerCoupon({
      code: String(body.couponCode).trim(),
      amount: totalBudget,
      userId: session.user.id
    })
    if (!val.valid) {
      return NextResponse.json({ error: val.error }, { status: 400 })
    }
    appliedCoupon = val.coupon
  }

  try {
    const createdAd = await prisma.sellerAd.create({
      data: {
        sellerId: seller.id,
        customerUserId: null,
        productId: resolvedProductId,
        title,
        description: sanitizedDescription,
        // @ts-ignore
        placements: placements as any,
        creativeType: creativeType,
        creativeUrl: creativeUrl || mobileCreativeUrl || "",
        // @ts-ignore
        mobileCreativeType: mobileCreativeType,
        // @ts-ignore
        mobileCreativeUrl: mobileCreativeUrl || null,
        status: "PENDING_APPROVAL",
        paymentStatus: "PENDING",
        totalBudget,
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

    const rawPaymentMethod = String(body.paymentMethod || "AFRIMONEY").toUpperCase()
    const requestedMethod =
      rawPaymentMethod === "FLOAT"
        ? "FLOAT"
        : rawPaymentMethod === "ORANGE_MONEY"
        ? "ORANGE_MONEY"
        : "AFRIMONEY"

    // 1. Compute discount from pre-validated coupon
    let couponDiscount = 0
    if (appliedCoupon) {
      if (appliedCoupon.discountType === "PERCENTAGE") {
        couponDiscount = (totalBudget * appliedCoupon.discountValue) / 100
      } else {
        couponDiscount = Math.min(appliedCoupon.discountValue, totalBudget)
      }
    }
    const payableAmount = Math.max(0, totalBudget - couponDiscount)

    // 2. 100% coupon discount / Zero payable amount
    if (payableAmount <= 0) {
      await prisma.sellerAd.update({
        where: { id: createdAd.id },
        data: {
          paymentStatus: "COMPLETED",
          paymentMethod: "COUPON_100_PERCENT",
          payableAmount: 0,
          paidAt: new Date(),
        },
      })
      if (appliedCoupon) {
        await recordSellerCouponUsage({
          couponId: appliedCoupon.id,
          userId: session.user.id,
          sellerAdId: createdAd.id,
        }).catch(() => {})
      }
      return NextResponse.json({
        success: true,
        ad: createdAd,
        requiresPayment: false,
        paymentMethod: "COUPON_100_PERCENT",
        paymentUrl: null,
        payableAmount: 0,
        couponDiscount,
      })
    }

    // 3. Float payment path
    if (requestedMethod === "FLOAT") {
      const paymentResult = await initiateAdPayment({
        adId: createdAd.id,
        totalBudget,
        couponCode: (body.couponCode as string) || null,
        userId: session.user.id,
      })

      if (paymentResult.success && paymentResult.paymentUrl) {
        return NextResponse.json({
          success: true,
          ad: createdAd,
          requiresPayment: paymentResult.requiresPayment,
          paymentMethod: "FLOAT",
          paymentUrl: paymentResult.paymentUrl,
          payableAmount: paymentResult.payableAmount,
          couponDiscount: paymentResult.couponDiscount,
        })
      }

      // If Float fails (e.g. CURRENCY_NOT_AVAILABLE_FOR_ORDER), fallback to AfriMoney smoothly!
      await prisma.sellerAd.update({
        where: { id: createdAd.id },
        data: {
          paymentStatus: "PENDING",
          paymentMethod: "AFRIMONEY",
          payableAmount,
        },
      })
      if (appliedCoupon) {
        await recordSellerCouponUsage({
          couponId: appliedCoupon.id,
          userId: session.user.id,
          sellerAdId: createdAd.id,
        }).catch(() => {})
      }

      return NextResponse.json({
        success: true,
        ad: createdAd,
        requiresPayment: true,
        paymentMethod: "AFRIMONEY",
        paymentUrl: null,
        payableAmount,
        couponDiscount,
        warning: "Float payment is temporarily unavailable. Please complete your payment using AfriMoney Push USSD.",
      })
    }

    // 3b. Orange Money WebPay payment path
    if (requestedMethod === "ORANGE_MONEY") {
      await prisma.sellerAd.update({
        where: { id: createdAd.id },
        data: {
          paymentStatus: "PENDING",
          paymentMethod: "ORANGE_MONEY",
          payableAmount,
        },
      })
      const { initiateOrangeMoneyAdPayment } = await import("@/lib/ad-payment")
      const omRes = await initiateOrangeMoneyAdPayment({
        adId: createdAd.id,
        userId: session.user.id,
      })
      if (!omRes.success) {
        await prisma.sellerAd.delete({ where: { id: createdAd.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: omRes.error || omRes.message || "Failed to initialize Orange Money payment" },
          { status: 502 }
        )
      }
      if (appliedCoupon) {
        await recordSellerCouponUsage({
          couponId: appliedCoupon.id,
          userId: session.user.id,
          sellerAdId: createdAd.id,
        }).catch(() => {})
      }
      return NextResponse.json({
        success: true,
        ad: createdAd,
        requiresPayment: true,
        paymentMethod: "ORANGE_MONEY",
        paymentUrl: omRes.omPaymentUrl || null,
        omPaymentUrl: omRes.omPaymentUrl || null,
        omOrderId: omRes.omOrderId || null,
        omPayToken: omRes.omPayToken || null,
        payableAmount: omRes.payableAmount,
        couponDiscount,
      })
    }

    // 4. Default: AfriMoney payment path (No Float dependency)
    await prisma.sellerAd.update({
      where: { id: createdAd.id },
      data: {
        paymentStatus: "PENDING",
        paymentMethod: "AFRIMONEY",
        payableAmount,
      },
    })

    if (appliedCoupon) {
      await recordSellerCouponUsage({
        couponId: appliedCoupon.id,
        userId: session.user.id,
        sellerAdId: createdAd.id,
      }).catch(() => {})
    }

    return NextResponse.json({
      success: true,
      ad: createdAd,
      requiresPayment: true,
      paymentMethod: "AFRIMONEY",
      paymentUrl: null,
      payableAmount,
      couponDiscount,
    })
  } catch (error: unknown) {
    return NextResponse.json(
      { error: `Failed to create ad: ${error instanceof Error ? error.message : "Unknown"}` },
      { status: 500 }
    )
  }
}
