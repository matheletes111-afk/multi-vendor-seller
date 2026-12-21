import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@prisma/client"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"
import { calculateShippingBreakup } from "@/lib/shipping-calculator"

export const dynamic = "force-dynamic"

/**
 * GET /mobileapi/search
 * Search products by query term with ratings & reviews metadata.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const q = (searchParams.get("q") || searchParams.get("query") || "").trim()
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)))
    const skip = (page - 1) * limit
    const categoryId = searchParams.get("categoryId") || undefined
    const subcategoryId = searchParams.get("subcategoryId") || undefined

    const numQ = Number(q)
    const searchWhere: Prisma.ProductWhereInput = {
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
      ...(categoryId ? { categoryId } : {}),
      ...(subcategoryId ? { subcategoryId } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: Prisma.QueryMode.insensitive } },
              { variants: { some: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } } },
              { variants: { some: { sku: { contains: q, mode: Prisma.QueryMode.insensitive } } } },
              { category: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } },
              { subcategory: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } },
              { seller: { store: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } } },
              ...(!isNaN(numQ) && numQ > 0 ? [{ variants: { some: { price: { equals: numQ } } } }] : []),
            ],
          }
        : {}),
    }

    const [total, rawProducts] = await Promise.all([
      prisma.product.count({ where: searchWhere }),
      prisma.product.findMany({
        where: searchWhere,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          category: { select: { id: true, name: true, slug: true } },
          subcategory: { select: { id: true, name: true, slug: true } },
          seller: { select: { id: true, store: { select: { name: true, logo: true } } } },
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
          _count: { select: { reviews: true } },
        },
      }),
    ])

    const productIds = rawProducts.map((p) => p.id)
    const [ratingAggs, globalSetting] = await Promise.all([
      productIds.length > 0
        ? prisma.review.groupBy({
            by: ["productId"],
            where: { productId: { in: productIds } },
            _avg: { rating: true },
          })
        : Promise.resolve([]),
      prisma.globalSetting
        .findFirst({ select: { deliveryChargeRanges: true, dimensionDeliveryChargeRanges: true, regionDeliveryCharges: true } })
        .catch(() => null),
    ])

    const weightRanges = (globalSetting?.deliveryChargeRanges as any[]) || []
    const dimensionRanges = (globalSetting?.dimensionDeliveryChargeRanges as any[]) || []
    const regionCharges = (globalSetting?.regionDeliveryCharges as any[]) || []

    const ratingMap = Object.fromEntries(
      ratingAggs.map((r) => [r.productId, parseFloat(Number(r._avg.rating ?? 0).toFixed(1))])
    ) as Record<string, number>

    const origin = getRequestPublicOrigin(request)
    const products = rawProducts.map((p) => {
      const { variant: v, totalStock, discountPercent } = pickRepresentativeBrowseVariant(p.variants)
      const basePrice = v?.price ?? 0
      const discount = v?.discount ?? 0
      const finalPrice = Math.max(0, basePrice - discount)
      const deliveryDays = v?.deliveryDays ?? 7
      const estimatedDeliveryCharge = calculateShippingBreakup({
        items: [
          {
            weight: v?.weight ?? 0,
            height: v?.height ?? 0,
            width: v?.width ?? 0,
            depth: v?.depth ?? 0,
            quantity: 1,
            isPhysical: true,
          },
        ],
        weightRanges,
        dimensionRanges,
        regionCharges,
      }).totalShippingFee
      const reviewsCount = p._count?.reviews ?? 0
      const averageRating = ratingMap[p.id] ?? 0.0

      return {
        id: p.id,
        defaultVariantId: v?.id ?? null,
        variantId: v?.id ?? null,
        name: p.name,
        slug: p.slug,
        images: toPublicMediaUrlList(p.images, origin),
        price: finalPrice,
        basePrice,
        discount,
        finalPrice,
        originalPrice: discount > 0 ? basePrice : null,
        discountPercent,
        discountPercentage: discountPercent,
        deliveryDays,
        delivery_days: deliveryDays,
        estimatedDeliveryDays: deliveryDays,
        estimatedDeliveryCharge,
        estimated_delivery_charge: estimatedDeliveryCharge,
        averageRating,
        reviewsCount,
        totalReviews: reviewsCount,
        category: p.category,
        subcategory: p.subcategory,
        seller: p.seller
          ? {
              ...p.seller,
              store: p.seller.store
                ? {
                    ...p.seller.store,
                    logo: toPublicMediaUrl(p.seller.store.logo, origin),
                  }
                : p.seller.store,
            }
          : p.seller,
        inStock: p.variants.length > 0 ? totalStock > 0 : true,
      }
    })

    return NextResponse.json({
      success: true,
      data: {
        products,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasMore: page < Math.ceil(total / limit),
        },
      },
    })
  } catch (error) {
    console.error("Search API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
