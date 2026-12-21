import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray } from "@/lib/utils"
import { getRequestPublicOrigin, toFirstPublicMediaUrl } from "@/lib/media-url"
import { activeProductSellerWhere } from "@/lib/subscriptions"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const maxPriceParam = searchParams.get("max_price")
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10)))

    const maxPriceFilter = maxPriceParam ? parseFloat(maxPriceParam) : null

    const where: any = {
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
      OR: [
        { discount: { gt: 0 } },
        { basePrice: { lte: maxPriceFilter || 999 } },
      ],
    }

    const services = await prisma.service.findMany({
      where,
      take: Math.max(limit * 4, 40),

      include: {
        serviceCategory: { select: { id: true, name: true, slug: true } },
        seller: { select: { user: { select: { name: true } } } },
        reviews: { select: { rating: true } },
      },
    })

    const origin = getRequestPublicOrigin(request)
    const promoServices = services
      .map((s) => {
        const basePrice = s.basePrice || 0
        const discountAmount = s.discount || 0
        const currentPrice = Math.max(0, basePrice - discountAmount)
        const discountPercentage = basePrice > 0 ? Math.round((discountAmount / basePrice) * 100) : 0

        // If max_price param was supplied, filter out prices higher than max_price
        if (maxPriceFilter && currentPrice > maxPriceFilter) return null

        const imageUrl = toFirstPublicMediaUrl(s.images, origin)

        const totalRating = s.reviews.reduce((acc, r) => acc + r.rating, 0)
        const rating = s.reviews.length > 0 ? parseFloat((totalRating / s.reviews.length).toFixed(1)) : 0.0

        const badgeText = discountPercentage > 0
          ? `${discountPercentage}% OFF`
          : maxPriceFilter
          ? `UNDER NLe ${Math.round(maxPriceFilter)}`
          : "SPECIAL DEAL"

        return {
          service_id: s.id,
          title: s.name,
          slug: s.slug,
          category_name: s.serviceCategory?.name || "Home Services",
          provider_name: s.seller?.user?.name || "Professional Provider",
          image_url: imageUrl,
          price: currentPrice,
          current_price: currentPrice,
          original_price: discountAmount > 0 ? basePrice : null,
          discount_percentage: discountPercentage,
          discount_tag: badgeText,
          duration_mins: s.duration,
          rating,
          averageRating: rating,
          review_count: s.reviews.length,
          reviewCount: s.reviews.length,
          totalReviews: s.reviews.length,
          reviewsCount: s.reviews.length,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    const randomizedPromoServices = shuffleArray(promoServices).slice(0, limit)


    return NextResponse.json(
      {
        success: true,
        data: randomizedPromoServices,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Service promotions API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
