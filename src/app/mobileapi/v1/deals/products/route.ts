import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray, fairMarketplaceInterleave } from "@/lib/utils"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toFirstPublicMediaUrl } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10)))

    // Calculate end of current calendar day timestamp (23:59:59.999 PM)
    const endOfDay = new Date()
    endOfDay.setHours(23, 59, 59, 999)
    const dealEndsAt = endOfDay.toISOString()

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
        take: Math.max(limit * 6, 60),

        include: {
          seller: { select: { id: true, store: { select: { name: true } } } },
          category: { select: { id: true, name: true, slug: true } },
          variants: {
            where: { discount: { gt: 0 } },
            orderBy: { createdAt: "asc" },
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
    const deals = products
      .map((p, index) => {
        const { variant, totalStock, discountPercent } = pickRepresentativeBrowseVariant(p.variants)
        if (!variant || variant.price <= 0) return null

        const originalPrice = variant.price
        const discountAmount = variant.discount || 0
        const currentPrice = Math.max(0, originalPrice - discountAmount)
        const discountPercentage = discountPercent
        const deliveryDays = variant.deliveryDays ?? 7
        const estimatedDeliveryCharge = estimateMobileShippingCharge(variant, shippingConfig)

        const imageUrl = toFirstPublicMediaUrl(p.images, origin)

        const totalRating = p.reviews.reduce((acc, r) => acc + r.rating, 0)
        const rating = p.reviews.length > 0 ? parseFloat((totalRating / p.reviews.length).toFixed(1)) : 0.0

        const stockStatus =
          totalStock <= 0
            ? "OUT_OF_STOCK"
            : totalStock < 5
            ? `ONLY ${totalStock} LEFT`
            : "IN_STOCK"

        return {
          deal_id: `deal_prod_${p.id}_${index}`,
          id: p.id,
          product_id: p.id,
          defaultVariantId: variant.id ?? null,
          variantId: variant.id ?? null,
          title: p.name,
          name: p.name,
          slug: p.slug,
          category_name: p.category?.name || "General",
          image_url: imageUrl,
          price: currentPrice,
          current_price: currentPrice,
          original_price: originalPrice,
          originalPrice,
          discount_percentage: discountPercentage,
          discount_badge: `${discountPercentage}% OFF`,
          deliveryDays,
          delivery_days: deliveryDays,
          estimatedDeliveryDays: deliveryDays,
          estimatedDeliveryCharge,
          estimated_delivery_charge: estimatedDeliveryCharge,
          deal_ends_at: dealEndsAt,
          stock_status: stockStatus,
          rating,
          averageRating: rating,
          review_count: p.reviews.length,
          reviewCount: p.reviews.length,
          totalReviews: p.reviews.length,
          reviewsCount: p.reviews.length,
          seller_id: p.sellerId || p.seller?.id,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    const randomizedDeals = fairMarketplaceInterleave(deals, (d) => d.seller_id).slice(0, limit)


    return NextResponse.json(
      {
        success: true,
        data: randomizedDeals,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Product deals of the day API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
