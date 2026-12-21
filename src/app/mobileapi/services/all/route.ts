import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getServiceDisplayImageUrls } from "@/lib/service-images"
import { shuffleArray } from "@/lib/utils"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toPublicMediaUrl } from "@/lib/media-url"

export const dynamic = "force-dynamic"
export const revalidate = 0

type ServiceItem = {
  id: string
  serviceCategoryId: string
  serviceCategory: { id: string; name: string; slug: string }
  name: string
  slug: string
  description: string | null
  serviceType: string
  basePrice: number | null
  discount: number
  hasGst: boolean
  images: string[]
  isActive: boolean
  isFeatured: boolean
  duration: number | null
  createdAt: Date
  updatedAt: Date
  seller?: { store: { name: string } | null } | null
}

type SuccessResponse = {
  success: true
  message: string
  data: { services: ServiceItem[]; total: number }
}

type ErrorResponse = { success: false; error: string }

/** GET /mobileapi/services/all — list all services (public). */
export async function GET(request: NextRequest): Promise<NextResponse<SuccessResponse | ErrorResponse>> {
  try {
    const { searchParams } = new URL(request.url)
    const activeOnly = searchParams.get("activeOnly") !== "false" // default true
    const limitRaw = searchParams.get("limit")
    const limit = limitRaw ? Math.max(1, Math.min(200, parseInt(limitRaw, 10) || 0)) : 50
    const featuredOnly = searchParams.get("featuredOnly") === "true"

    const q = (searchParams.get("q") || searchParams.get("search") || "").trim()

    const where: any = {
      isDeleted: false,
      ...(activeOnly ? { isActive: true } : {}),
      ...(featuredOnly ? { isFeatured: true } : {}),
      seller: activeProductSellerWhere(),
      ...(q ? {
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { serviceCategory: { name: { contains: q, mode: "insensitive" } } },
          { seller: { store: { name: { contains: q, mode: "insensitive" } } } },
          ...(!isNaN(Number(q)) && Number(q) > 0 ? [{ basePrice: { equals: Number(q) } }] : []),
        ]
      } : {})
    }

    const services = await prisma.service.findMany({
      where,
      take: q ? limit : Math.max(limit * 2, 40),
      orderBy: [{ isFeatured: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        serviceCategoryId: true,
        serviceCategory: { select: { id: true, name: true, slug: true } },
        name: true,
        slug: true,
        description: true,
        serviceType: true,
        basePrice: true,
        discount: true,
        hasGst: true,
        images: true,
        galleryImages: true,
        isActive: true,
        isFeatured: true,
        duration: true,
        createdAt: true,
        updatedAt: true,
        seller: {
          select: {
            store: { select: { name: true } },
            user: { select: { name: true } },
          },
        },
        _count: { select: { reviews: true } },
      },
    })

    const serviceIds = services.map((s) => s.id)
    const ratingAggs =
      serviceIds.length > 0
        ? await prisma.review.groupBy({
            by: ["serviceId"],
            where: { serviceId: { in: serviceIds } },
            _avg: { rating: true },
          })
        : []

    const ratingMap = Object.fromEntries(
      ratingAggs.map((r) => [r.serviceId, parseFloat(Number(r._avg.rating ?? 0).toFixed(1))])
    ) as Record<string, number>

    const origin = getRequestPublicOrigin(request)
    const mapped = services.map((s) => {
      const basePrice = s.basePrice || 0
      const discount = s.discount || 0
      const finalPrice = Math.max(0, basePrice - discount)
      const discountPercentage = basePrice > 0 && discount > 0 ? Math.round((discount / basePrice) * 100) : 0
      const reviewsCount = s._count?.reviews ?? 0
      const averageRating = ratingMap[s.id] ?? 0.0

      return {
        ...s,
        service_id: s.id,
        title: s.name,
        provider_name: s.seller?.user?.name || s.seller?.store?.name || "Professional Provider",
        price: finalPrice,
        displayPrice: s.basePrice != null ? finalPrice : null,
        original_price: discount > 0 ? basePrice : null,
        discountPercent: discountPercentage,
        discount_percentage: discountPercentage,
        discount_tag: discountPercentage > 0 ? `${discountPercentage}% OFF` : null,
        rating: averageRating,
        averageRating,
        review_count: reviewsCount,
        reviewCount: reviewsCount,
        totalReviews: reviewsCount,
        reviewsCount: reviewsCount,
        images: getServiceDisplayImageUrls({ images: s.images, galleryImages: s.galleryImages }).map(
          (u) => toPublicMediaUrl(u, origin) || u
        ),
      }
    })

    const total = await prisma.service.count({ where })
    const finalServices = q ? mapped : shuffleArray(mapped).slice(0, limit)

    return NextResponse.json(
      {
        success: true,
        message: "Services fetched successfully",
        data: { services: finalServices, total },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Mobile services all API error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

