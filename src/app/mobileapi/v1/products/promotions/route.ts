import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray } from "@/lib/utils"
import { getRequestPublicOrigin, toFirstPublicMediaUrl } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"
import { activeProductSellerWhere } from "@/lib/subscriptions"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const maxDiscountParam = searchParams.get("max_discount")
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10)))

    const maxDiscountFilter = maxDiscountParam ? parseFloat(maxDiscountParam) : 50

    const [products, shippingConfig] = await Promise.all([
      prisma.product.findMany({
        where: {
          isActive: true,
          isDeleted: false,
          seller: activeProductSellerWhere(),
          variants: {
            some: {
              discount: { gt: 0 },
            },
          },
        },
        take: Math.max(limit * 4, 40),

        include: {
          category: { select: { id: true, name: true, slug: true } },
          variants: {
            where: { discount: { gt: 0 } },
            select: {
              id: true,
              price: true,
              discount: true,
              stock: true,
              deliveryDays: true,
              weight: true,
              height: true,
              width: true,
              depth: true,
            },
          },
          reviews: { select: { rating: true } },
        },
      }),
      loadMobileShippingConfig(),
    ])

    const origin = getRequestPublicOrigin(request)
    const promoProducts = products
      .map((p) => {
        const { variant, totalStock, discountPercent } = pickRepresentativeBrowseVariant(p.variants)
        if (!variant || variant.price <= 0) return null

        const originalPrice = variant.price
        const discountAmount = variant.discount || 0
        const currentPrice = Math.max(0, originalPrice - discountAmount)
        const discountPercentage = discountPercent
        const deliveryDays = variant.deliveryDays ?? 7
        const estimatedDeliveryCharge = estimateMobileShippingCharge(variant, shippingConfig)

        // Cap at requested max_discount ceiling if specified
        if (discountPercentage > maxDiscountFilter && maxDiscountFilter > 0) return null

        const thumbnail = toFirstPublicMediaUrl(p.images, origin)

        const totalRating = p.reviews.reduce((acc, r) => acc + r.rating, 0)
        const rating = p.reviews.length > 0 ? parseFloat((totalRating / p.reviews.length).toFixed(1)) : 0.0

        return {
          id: p.id,
          product_id: p.id,
          defaultVariantId: variant.id ?? null,
          variantId: variant.id ?? null,
          title: p.name,
          name: p.name,
          slug: p.slug,
          category_name: p.category?.name || "General",
          thumbnail,
          thumbnail_url: thumbnail,
          current_price: currentPrice,
          price: currentPrice,
          original_price: originalPrice,
          originalPrice,
          discount_percentage: discountPercentage,
          discount_tag: `${discountPercentage}% OFF`,
          deliveryDays,
          delivery_days: deliveryDays,
          estimatedDeliveryDays: deliveryDays,
          estimatedDeliveryCharge,
          estimated_delivery_charge: estimatedDeliveryCharge,
          rating,
          averageRating: rating,
          review_count: p.reviews.length,
          reviewCount: p.reviews.length,
          totalReviews: p.reviews.length,
          reviewsCount: p.reviews.length,
          stock_status: totalStock > 0 ? "IN_STOCK" : "OUT_OF_STOCK",
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    const randomizedPromoProducts = shuffleArray(promoProducts).slice(0, limit)


    return NextResponse.json(
      {
        success: true,
        data: randomizedPromoProducts,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Product promotions API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
