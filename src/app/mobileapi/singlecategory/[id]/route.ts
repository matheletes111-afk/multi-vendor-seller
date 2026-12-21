import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toFirstPublicMediaUrl, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

// Define types
interface ProductVariant {
  id?: string
  price: number
  discount: number | null
  stock?: number
  deliveryDays?: number
  weight?: number | null
  height?: number | null
  width?: number | null
  depth?: number | null
}

interface Product {
  id: string
  name: string
  slug: string
  images: any
  isFeatured: boolean
  createdAt: Date
  category: {
    id: string
    name: string
    slug: string
  } | null
  subcategory: {  // Added subcategory type
    id: string
    name: string
    slug: string
  } | null
  seller: {
    store: {
      name: string
    } | null
  } | null
  variants: ProductVariant[]
  minPrice?: number
  maxPrice?: number
  discount?: number | null
}

interface Subcategory {
  id: string
  name: string
  slug: string
  image: string | null
  description: string | null
  isActive: boolean
  createdAt: Date
  updatedAt: Date
  productsCount?: number
}

interface CategoryDetail {
  id: string
  name: string
  slug: string
  image: string | null
  description: string | null
  isActive: boolean
  createdAt: Date
  updatedAt: Date
  subcategories: Subcategory[]
  products: Product[]
  productsCount: number
  subcategoriesCount: number
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const origin = getRequestPublicOrigin(request)
    // Await the params Promise (Next.js 15 pattern)
    const { id } = await params
    
    // Get query parameters for filtering
    const { searchParams } = new URL(request.url)
    const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!) : 20

    console.log("Fetching category with ID:", id) // Debug log

    // Get single category with ID
    const category = await prisma.category.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        slug: true,
        image: true,
        mobileIcon: true,
        description: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        products: {
          where: { isActive: true, isDeleted: false },
          select: { images: true },
          take: 1,
        },
      }
    })

    if (!category) {
      return NextResponse.json({
        success: false,
        error: `Category not found with ID: ${id}`
      }, { status: 404 })
    }

    // Get subcategories
    const subcategories = await prisma.subcategory.findMany({
      where: { 
        categoryId: id,
        isActive: true 
      },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        slug: true,
        image: true,
        description: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            products: true,
          }
        }
      }
    })

    // Get products - FIXED: Added subcategory to select
    const products = await prisma.product.findMany({
      where: { 
        categoryId: id,
        isActive: true,
        isDeleted: false,
        seller: activeProductSellerWhere(),
      },
      take: limit,
      orderBy: [{ isFeatured: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        name: true,
        slug: true,
        images: true,
        isFeatured: true,
        createdAt: true,
        category: {
          select: {
            id: true,
            name: true,
            slug: true,
          }
        },
        subcategory: {  // ✅ ADD THIS - was missing
          select: {
            id: true,
            name: true,
            slug: true,
          }
        },
        seller: {
          select: {
            store: {
              select: {
                name: true,
              }
            }
          }
        },
        _count: {
          select: {
            reviews: true,
          },
        },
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
          }
        },
      },
    })

    const productIds = products.map((p) => p.id)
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

    // Get total products count & shipping brackets
    const [productsCount, shippingConfig] = await Promise.all([
      prisma.product.count({
        where: { 
          categoryId: id,
          isActive: true,
          isDeleted: false,
          seller: {
            isApproved: true,
            isSuspended: false,
          }
        }
      }),
      loadMobileShippingConfig(),
    ])

    // Transform products to include min/max price and discount
    const transformedProducts = products.map(product => {
      const prices = product.variants.map(v => v.price)
      const minPrice = prices.length > 0 ? Math.min(...prices) : 0
      const maxPrice = prices.length > 0 ? Math.max(...prices) : 0
      
      const discounts = product.variants
        .filter(v => v.discount)
        .map(v => v.discount)
      const bestDiscount = discounts.length > 0 ? Math.max(...discounts as number[]) : null

      const { variant: repVariant, discountPercent } = pickRepresentativeBrowseVariant(product.variants)
      const basePrice = repVariant?.price ?? 0
      const disc = repVariant?.discount ?? 0
      const finalPrice = Math.max(0, basePrice - disc)
      const deliveryDays = repVariant?.deliveryDays ?? 7
      const estimatedDeliveryCharge = estimateMobileShippingCharge(repVariant, shippingConfig)
      const reviewsCount = product._count?.reviews ?? 0
      const averageRating = ratingMap[product.id] ?? 0.0

      return {
        id: product.id,
        defaultVariantId: repVariant?.id ?? null,
        variantId: repVariant?.id ?? null,
        name: product.name,
        slug: product.slug,
        images: toPublicMediaUrlList(product.images, origin),
        isFeatured: product.isFeatured,
        createdAt: product.createdAt,
        category: product.category,
        subcategory: product.subcategory,
        seller: product.seller,
        variants: repVariant ? [{ price: repVariant.price, discount: repVariant.discount }] : product.variants.slice(0, 1),
        price: finalPrice,
        originalPrice: disc > 0 ? basePrice : null,
        minPrice,
        maxPrice,
        discount: bestDiscount,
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
      }
    })

    // Transform subcategories
    const transformedSubcategories: Subcategory[] = subcategories.map(sub => ({
      id: sub.id,
      name: sub.name,
      slug: sub.slug,
      image: toPublicMediaUrl(sub.image, origin),
      description: sub.description,
      isActive: sub.isActive,
      createdAt: sub.createdAt,
      updatedAt: sub.updatedAt,
      productsCount: sub._count.products,
    }))

    const catProdImg = toFirstPublicMediaUrl((category as any).products?.[0]?.images, origin)
    const resolvedCatImg = toPublicMediaUrl(
      category.image || (category as any).mobileIcon || catProdImg || subcategories?.[0]?.image || null,
      origin
    )

    // Return category details
    return NextResponse.json({
      success: true,
      message: "Category details fetched successfully",
      data: {
        id: category.id,
        name: category.name,
        slug: category.slug,
        image: resolvedCatImg,
        mobileIcon: toPublicMediaUrl((category as any).mobileIcon, origin) || resolvedCatImg,
        description: category.description,
        isActive: category.isActive,
        createdAt: category.createdAt,
        updatedAt: category.updatedAt,
        subcategories: transformedSubcategories,
        products: transformedProducts,
        productsCount,
        subcategoriesCount: subcategories.length,
      }
    })

  } catch (error) {
    console.error("Single category API error:", error)
    
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : "Internal server error"
    }, { status: 500 })
  }
}