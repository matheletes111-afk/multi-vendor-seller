import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getRequestPublicOrigin, toFirstPublicMediaUrl, toPublicMediaUrl } from "@/lib/media-url"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

export async function GET(request: NextRequest) {
  try {
    const origin = getRequestPublicOrigin(request)
    const [ads, shippingConfig] = await Promise.all([
      prisma.sellerAd.findMany({
        where: {
          status: "ACTIVE",
          productId: { not: null },
          seller: activeProductSellerWhere(),
        },
        take: 5,
        orderBy: { createdAt: "desc" },
        include: {
          product: {
            include: {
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
          },
        },
      }),
      loadMobileShippingConfig(),
    ])

    const formattedAds = ads.map((ad) => {
      const p = ad.product
      const { variant } = pickRepresentativeBrowseVariant(p?.variants ?? [])
      const price = variant ? Math.max(0, variant.price - (variant.discount || 0)) : 0
      const deliveryDays = variant?.deliveryDays ?? 7
      const estimatedDeliveryCharge = estimateMobileShippingCharge(variant, shippingConfig)
      const totalRating = p?.reviews.reduce((acc, r) => acc + r.rating, 0) || 0
      const rating = p?.reviews.length ? parseFloat((totalRating / p.reviews.length).toFixed(1)) : 0

      return {
        ad_id: ad.id,
        is_sponsored: true,
        title: ad.title,
        subtitle: ad.description || "Featured Brand Spotlight",
        image_url: toPublicMediaUrl(ad.mobileCreativeUrl || ad.creativeUrl, origin) || toFirstPublicMediaUrl(p?.images, origin),
        product_id: ad.productId,
        defaultVariantId: variant?.id ?? null,
        variantId: variant?.id ?? null,
        price,
        deliveryDays,
        delivery_days: deliveryDays,
        estimatedDeliveryDays: deliveryDays,
        estimatedDeliveryCharge,
        estimated_delivery_charge: estimatedDeliveryCharge,
        rating,
        review_count: p?.reviews.length || 0,
        cta_text: "Shop Now",
        click_url: `/products/${ad.productId}`,
      }
    })

    return NextResponse.json({
      success: true,
      data: formattedAds,
    })
  } catch (error) {
    console.error("Product spotlight ad API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
