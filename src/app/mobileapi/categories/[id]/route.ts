import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { getRequestPublicOrigin, toFirstPublicMediaUrl, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import { estimateMobileShippingCharge, loadMobileShippingConfig } from "@/lib/mobile-shipping-estimate"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"

export const dynamic = "force-dynamic"

// Define types
interface ProductVariant {
  price: number
  discount: number | null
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

interface SuccessResponse {
  success: true
  message: string
  data: any
}

interface ErrorResponse {
  success: false
  error: string
}

export async function GET(request: Request): Promise<NextResponse<SuccessResponse | ErrorResponse>> {
  try {
    const origin = getRequestPublicOrigin(request)
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!) : 20
    const includeSubcategoryProducts = searchParams.get('includeSubcategoryProducts') === 'true'

    console.log("Received request with ID:", id) // Debug log

    // If no ID is provided, return all categories (list view) plus featured section
    if (!id) {
      const categories = await prisma.category.findMany({
        where: { isActive: true },
        select: {
          id: true,
          name: true,
          slug: true,
          image: true,
          mobileIcon: true,
          description: true,
          products: {
            where: { isActive: true, isDeleted: false },
            select: { images: true },
            take: 1,
          },
          subcategories: {
            where: { isActive: true },
            select: { image: true },
            take: 1,
          },
          ...({ isFeatured: true } as Record<string, boolean>),
          _count: {
            select: {
              products: true,
              subcategories: true
            }
          }
        },
        orderBy: { name: "asc" }
      })
      type CategoryListItem = typeof categories[0] & { isFeatured?: boolean; mobileIcon?: string | null; products?: { images: string[] }[]; subcategories?: { image: string | null }[] }
      const list = categories as CategoryListItem[]

      const categoryItems = list.map(cat => {
        const prodImg = toFirstPublicMediaUrl(cat.products?.[0]?.images, origin)
        const resolvedImg = toPublicMediaUrl(cat.image || cat.mobileIcon || prodImg || cat.subcategories?.[0]?.image || null, origin)
        return {
          id: cat.id,
          name: cat.name,
          slug: cat.slug,
          image: resolvedImg,
          mobileIcon: toPublicMediaUrl(cat.mobileIcon ?? null, origin) || resolvedImg,
          description: cat.description,
          isFeatured: (cat as { isFeatured?: boolean }).isFeatured ?? false,
          productsCount: cat._count.products,
          subcategoriesCount: cat._count.subcategories
        }
      })

      // Featured section: categories with isFeatured true (max 4 for mobile)
      const featured = categoryItems
        .filter(c => c.isFeatured)
        .slice(0, 4)

      return NextResponse.json({
        success: true,
        message: "Categories fetched successfully",
        data: {
          categories: categoryItems,
          featured,
          total: categories.length
        }
      })
    }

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

    // Get products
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

    // Get total products count & global shipping brackets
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

    // Transform products consistently using the representative variant
    const transformedProducts = products.map(product => {
      const prices = product.variants.map(v => v.price)
      const minPrice = prices.length > 0 ? Math.min(...prices) : 0
      const maxPrice = prices.length > 0 ? Math.max(...prices) : 0

      const { variant: repVariant, totalStock, discountPercent } = pickRepresentativeBrowseVariant(product.variants)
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
        seller: product.seller,
        variants: repVariant ? [{ price: repVariant.price, discount: repVariant.discount }] : product.variants.slice(0, 1),
        price: finalPrice,
        originalPrice: disc > 0 ? basePrice : null,
        minPrice,
        maxPrice,
        discount: disc > 0 ? disc : null,
        discountPercent,
        discountPercentage: discountPercent,
        deliveryDays,
        delivery_days: deliveryDays,
        estimatedDeliveryDays: deliveryDays,
        estimatedDeliveryCharge,
        estimated_delivery_charge: estimatedDeliveryCharge,
        inStock: product.variants.length > 0 ? totalStock > 0 : true,
        averageRating,
        reviewsCount,
        totalReviews: reviewsCount,
      }
    })

    // Transform subcategories
    const transformedSubcategories = subcategories.map(sub => ({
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
    console.error("Categories API error:", error)
    
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : "Internal server error"
    }, { status: 500 })
  }
}