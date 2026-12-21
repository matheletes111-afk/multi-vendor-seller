import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getRequestPublicOrigin, toFirstPublicMediaUrl, toPublicMediaUrl } from "@/lib/media-url"
import { activeProductSellerWhere } from "@/lib/subscriptions"

export async function GET(request: NextRequest) {
  try {
    const origin = getRequestPublicOrigin(request)
    const ads = await prisma.sellerAd.findMany({
      where: {
        status: "ACTIVE",
        serviceId: { not: null },
        seller: activeProductSellerWhere(),
      },
      take: 5,
      orderBy: { createdAt: "desc" },
      include: {
        service: {
          include: {
            reviews: { select: { rating: true } },
          },
        },
      },
    })

    const formattedAds = ads.map((ad) => {
      const s = ad.service
      const price = s ? Math.max(0, (s.basePrice || 0) - (s.discount || 0)) : 0
      const totalRating = s?.reviews.reduce((acc, r) => acc + r.rating, 0) || 0
      const rating = s?.reviews.length ? parseFloat((totalRating / s.reviews.length).toFixed(1)) : 0

      return {
        ad_id: ad.id,
        is_sponsored: true,
        title: ad.title,
        subtitle: ad.description || "Top-Rated Service Spotlight",
        image_url: toPublicMediaUrl(ad.mobileCreativeUrl || ad.creativeUrl, origin) || toFirstPublicMediaUrl(s?.images, origin),
        service_id: ad.serviceId,
        price,
        rating,
        review_count: s?.reviews.length || 0,
        cta_text: "Book Service",
        click_url: `/services/${ad.serviceId}`,
      }
    })

    return NextResponse.json({
      success: true,
      data: formattedAds,
    })
  } catch (error) {
    console.error("Service spotlight ad API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
