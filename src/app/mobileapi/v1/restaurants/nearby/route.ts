import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray, fairMarketplaceInterleave, formatLocationPart, formatRestaurantLocation, parseCleanStringArray } from "@/lib/utils"
import { getRequestPublicOrigin, toPublicMediaUrl } from "@/lib/media-url"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const latParam = searchParams.get("lat") || request.headers.get("x-user-latitude")
    const lngParam = searchParams.get("lng") || request.headers.get("x-user-longitude")
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "6", 10)))

    const restaurants = await prisma.restaurantSeller.findMany({
      where: {
        isApproved: true,
        isSuspended: false,
      },
      take: Math.max(limit * 3, 30),
      include: {
        user: { select: { name: true, image: true } },
        businessInfo: { select: { businessName: true, city: true, street: true, landmark: true } },
        foods: {
          where: { isActive: true, isDeleted: false },
          select: {
            category: true,
            price: true,
            discount: true,
            reviews: { select: { rating: true } },
          },
          take: 20,
        },
      },
    })

    const formattedRestaurants = restaurants.map((r, index) => {
      const randomizedFoods = shuffleArray(r.foods)
      const cuisineList = parseCleanStringArray([
        ...parseCleanStringArray(r.primaryCuisine),
        ...randomizedFoods.map((fi) => fi.category).filter(Boolean),
      ])
      const cuisineType = cuisineList.length > 0 ? cuisineList.join(", ") : "Multi-Cuisine"

      const origin = getRequestPublicOrigin(request)
      let imageUrl: string | null = toPublicMediaUrl(r.mainPhoto || r.banner || r.logo || null, origin)
      if (!imageUrl && r.user?.image) {
        imageUrl = toPublicMediaUrl(r.user.image, origin)
      }

      // Collect all food item ratings to calculate restaurant average rating
      const allRatings = randomizedFoods.flatMap((f) => f.reviews.map((rev) => rev.rating))
      const totalRating = allRatings.reduce((acc, curr) => acc + curr, 0)
      const rating = allRatings.length > 0 ? parseFloat((totalRating / allRatings.length).toFixed(1)) : 0.0

      const simulatedDistanceKm = parseFloat((1.2 + (index * 0.8)).toFixed(1))
      const deliveryTimeRange = `${20 + index * 5}-${30 + index * 5} mins`

      const maxFoodDiscountPct = r.foods.reduce((max, f) => {
        if ((f.discount ?? 0) > 0 && (f.price ?? 0) > 0) {
          return Math.max(max, Math.round(((f.discount ?? 0) / f.price) * 100))
        }
        return max
      }, 0)
      const offerTag = maxFoodDiscountPct > 0 ? `UP TO ${maxFoodDiscountPct}% OFF` : "OPEN NOW"

      const city = formatLocationPart(r.businessInfo?.city) || "Local"
      const street = formatLocationPart(r.businessInfo?.street)
      const locationText = formatRestaurantLocation({
        landmark: r.businessInfo?.landmark,
        street: r.businessInfo?.street,
        city: r.businessInfo?.city,
        fallback: "Local",
      })
      const displayName = r.businessInfo?.businessName || r.user?.name || "Gourmet Kitchen"

      return {
        id: r.id,
        restaurant_id: r.id,
        name: displayName,
        businessName: displayName,
        cuisine_type: cuisineType,
        cuisines: cuisineList,
        image_url: imageUrl || "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=600&q=80",
        logo: toPublicMediaUrl(r.logo || r.user?.image || null, getRequestPublicOrigin(request)),
        banner: toPublicMediaUrl(r.banner, getRequestPublicOrigin(request)),
        mainPhoto: toPublicMediaUrl(r.mainPhoto, getRequestPublicOrigin(request)),
        main_photo: toPublicMediaUrl(r.mainPhoto, getRequestPublicOrigin(request)),
        city,
        street,
        location_text: locationText,
        rating,
        averageRating: rating,
        review_count: allRatings.length,
        reviewCount: allRatings.length,
        totalReviews: allRatings.length,
        reviewsCount: allRatings.length,
        delivery_time_range: deliveryTimeRange,
        distance_km: simulatedDistanceKm,
        offer_tag: offerTag,
      }
    })

    const randomizedRestaurants = fairMarketplaceInterleave(formattedRestaurants, (r) => r.id).slice(0, limit)

    return NextResponse.json(
      {
        success: true,
        data: randomizedRestaurants,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Nearby restaurants API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
