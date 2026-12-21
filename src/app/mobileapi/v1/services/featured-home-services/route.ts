import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { shuffleArray } from "@/lib/utils"
import { getRequestPublicOrigin, toPublicMediaUrl } from "@/lib/media-url"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "4", 10)))

    const categories = await prisma.serviceCategory.findMany({
      where: { isActive: true },
      take: Math.max(limit * 3, 20),

      include: {
        services: {
          where: { isActive: true, isDeleted: false },
          select: { basePrice: true, discount: true },
          orderBy: { basePrice: "asc" },
        },
      },
    })

    const origin = getRequestPublicOrigin(request)
    const featuredGrid = categories
      .filter((cat) => cat.services.length > 0)
      .map((cat, index) => {
        const minService = cat.services[0]
        const startingPrice = minService
          ? Math.max(0, (minService.basePrice || 0) - (minService.discount || 0))
          : 0

        const maxRealDiscountPct = cat.services.reduce((max, s) => {
          if ((s.discount ?? 0) > 0 && (s.basePrice ?? 0) > 0) {
            return Math.max(max, Math.round((s.discount! / s.basePrice!) * 100))
          }
          return max
        }, 0)

        const imageUrl = toPublicMediaUrl(cat.image || cat.mobileIcon || null, origin)
        const mobileIcon = toPublicMediaUrl(cat.mobileIcon || null, origin)

        const fallbackTags = ["POPULAR", "EXPRESS SERVICE", "TOP RATED"]
        const discountTag =
          maxRealDiscountPct > 0
            ? `UP TO ${maxRealDiscountPct}% OFF`
            : fallbackTags[index % fallbackTags.length]

        return {
          service_id: cat.id,
          name: cat.name,
          slug: cat.slug,
          image_url: imageUrl || "https://images.unsplash.com/photo-1581578731548-c64695cc6952?auto=format&fit=crop&w=400&q=80",
          mobile_icon: mobileIcon,
          discount_tag: discountTag,
          starting_price: startingPrice,
          currency: "NLe",
          deep_link: `/services?category=${encodeURIComponent(cat.slug)}`,
        }
      })

    const randomizedGrid = shuffleArray(featuredGrid).slice(0, limit)

    return NextResponse.json(
      {
        success: true,
        data: randomizedGrid,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        },
      }
    )
  } catch (error) {
    console.error("Featured home services API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
