import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray } from "@/lib/utils"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toFirstPublicMediaUrl } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10))
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10)))
    const skip = (page - 1) * limit

    const where = {
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
    }

    const [totalItems, products, shippingConfig] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        skip,
        take: page === 1 ? Math.max(limit * 3, 30) : limit,

        include: {
          category: { select: { name: true } },
          variants: {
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
    const formattedFeed = products.map((p) => {
      const { variant, totalStock, discountPercent } = pickRepresentativeBrowseVariant(p.variants)
      const originalPrice = variant ? variant.price : 0
      const discountAmount = variant ? (variant.discount || 0) : 0
      const currentPrice = Math.max(0, originalPrice - discountAmount)
      const deliveryDays = variant?.deliveryDays ?? 7
      const estimatedDeliveryCharge = estimateMobileShippingCharge(variant, shippingConfig)

      const imageUrl = toFirstPublicMediaUrl(p.images, origin)

      const totalRating = p.reviews.reduce((acc, r) => acc + r.rating, 0)
      const rating = p.reviews.length > 0 ? parseFloat((totalRating / p.reviews.length).toFixed(1)) : 0.0

      const badge = discountPercent > 0 ? `${discountPercent}% OFF` : null

      return {
        id: p.id,
        product_id: p.id,
        defaultVariantId: variant?.id ?? null,
        variantId: variant?.id ?? null,
        title: p.name,
        name: p.name,
        slug: p.slug,
        category: p.category?.name || "General",
        image: imageUrl,
        image_url: imageUrl,
        price: currentPrice,
        current_price: currentPrice,
        original_price: discountAmount > 0 ? originalPrice : null,
        originalPrice: discountAmount > 0 ? originalPrice : null,
        discount_percentage: discountPercent,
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
        badge,
        in_stock: p.variants.length > 0 ? totalStock > 0 : true,
        inStock: p.variants.length > 0 ? totalStock > 0 : true,
      }
    })

    const totalPages = Math.ceil(totalItems / limit)
    const items = page === 1 ? shuffleArray(formattedFeed).slice(0, limit) : formattedFeed

    return NextResponse.json(
      {
        success: true,
        data: {
          items,
          pagination: {
            current_page: page,
            total_pages: totalPages,
            total_items: totalItems,
            has_more: page < totalPages,
          },
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Product recommendations feed API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
