import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

export const dynamic = "force-dynamic"

/**
 * GET /mobileapi/subcategory/:id
 * Retrieve subcategory details and its products with ratings & reviews.
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await props.params
    if (!id) {
      return NextResponse.json({ success: false, error: "Subcategory ID is required" }, { status: 400 })
    }

    const { searchParams } = new URL(request.url)
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)))
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10))
    const skip = (page - 1) * limit

    const subcategory = await prisma.subcategory.findFirst({
      where: {
        OR: [{ id }, { slug: id }],
        isActive: true,
      },
      include: {
        category: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
      },
    })

    if (!subcategory) {
      return NextResponse.json({ success: false, error: "Subcategory not found" }, { status: 404 })
    }

    const productWhere = {
      subcategoryId: subcategory.id,
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
    }

    const [totalProducts, rawProducts, shippingConfig] = await Promise.all([
      prisma.product.count({ where: productWhere }),
      prisma.product.findMany({
        where: productWhere,
        skip,
        take: limit,
        orderBy: [{ isFeatured: "desc" }, { createdAt: "desc" }],
        include: {
          category: { select: { id: true, name: true, slug: true } },
          seller: { select: { id: true, store: { select: { name: true, logo: true } } } },
          variants: {
            orderBy: { price: "asc" },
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
      loadMobileShippingConfig(),
    ])

    const productIds = rawProducts.map((p) => p.id)
    const ratingAggs =
      productIds.length > 0
        ? await prisma.review.groupBy({
            by: ["productId"],
            where: { productId: { in: productIds } },
            _avg: { rating: true },
          })
        : []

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
      const estimatedDeliveryCharge = estimateMobileShippingCharge(v, shippingConfig)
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
        originalPrice: discount > 0 ? basePrice : null,
        minPrice: basePrice,
        maxPrice: basePrice,
        discount: discount > 0 ? discount : null,
        discountPercent,
        discountPercentage: discountPercent,
        deliveryDays,
        delivery_days: deliveryDays,
        estimatedDeliveryDays: deliveryDays,
        estimatedDeliveryCharge,
        estimated_delivery_charge: estimatedDeliveryCharge,
        inStock: p.variants.length > 0 ? totalStock > 0 : true,
        averageRating,
        reviewsCount,
        totalReviews: reviewsCount,
        category: p.category,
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
        isFeatured: p.isFeatured,
      }
    })

    return NextResponse.json({
      success: true,
      data: {
        id: subcategory.id,
        name: subcategory.name,
        slug: subcategory.slug,
        image: toPublicMediaUrl(subcategory.image, origin),
        description: subcategory.description,
        category: subcategory.category,
        products,
        productsCount: totalProducts,
        pagination: {
          page,
          limit,
          total: totalProducts,
          totalPages: Math.ceil(totalProducts / limit),
          hasMore: page < Math.ceil(totalProducts / limit),
        },
      },
    })
  } catch (error) {
    console.error("Subcategory API error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
