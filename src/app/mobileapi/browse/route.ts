import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { Prisma, ReturnPolicyType, SubscriptionPlan, ProductCondition } from "@prisma/client"
import { shuffleArray, seededShuffle, fairMarketplaceInterleave } from "@/lib/utils"
import { resolveFeedSeed, parseExcludedIds } from "@/lib/feed-session"
import { activeProductSellerWhere } from "@/lib/subscriptions"
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant"
import { calculateShippingBreakup } from "@/lib/shipping-calculator"
import { getRequestPublicOrigin, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"

export const dynamic = "force-dynamic"
export const revalidate = 0

const DEFAULT_PAGE_SIZE = 12
const MAX_PAGE_SIZE = 100

type EnrichedProduct = {
  id: string
  name: string
  slug: string
  description: string | null
  images: unknown
  isActive: boolean
  isFeatured: boolean
  createdAt: Date
  category: { id: string; name: string; slug: string }
  seller: {
    store: { name: string; logo: string | null } | null
    subscription: { plan: { name: SubscriptionPlan } } | null
  } | null
  variants: {
    id?: string
    price: number
    discount: number
    stock: number
    returnType: ReturnPolicyType
    returnDays: number | null
    attributes: unknown
    weight?: number | null
    height?: number | null
    width?: number | null
    depth?: number | null
    deliveryDays?: number | null
  }[]
  deliveryDays: number
  defaultVariantId?: string | null
  _count: { reviews: number }
  basePrice: number
  discount: number
  finalPrice: number
  avgRating: number
  averageRating?: number
  reviewsCount?: number
  totalReviews?: number
  soldCount: number
  brand: string | null
  stock: number
  returnType: ReturnPolicyType
  returnDays: number | null
  isBrandedSeller: boolean
  discountPercent: number
  condition: ProductCondition
}

function parseCommaList(s: string | null): string[] {
  if (!s || !s.trim()) return []
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
}

function extractBrand(attributes: unknown): string | null {
  if (!attributes || typeof attributes !== "object") return null
  const o = attributes as Record<string, unknown>
  const b = o.brand ?? o.Brand ?? o.BRAND
  return typeof b === "string" && b.trim() ? b.trim() : null
}

function computeDiscountPercent(basePrice: number, discount: number): number {
  if (basePrice <= 0) return 0
  return Math.round((discount / basePrice) * 100)
}

function isBrandedSeller(
  store: { logo: string | null } | null | undefined,
  planName: SubscriptionPlan | undefined
): boolean {
  if (store?.logo) return true
  if (planName && planName !== SubscriptionPlan.FREE) return true
  return false
}

function matchesReturnFilters(
  returnType: ReturnPolicyType,
  returnDays: number | null,
  codes: string[]
): boolean {
  return codes.some((code) => {
    switch (code) {
      case "fr":
        return returnType === ReturnPolicyType.RETURNABLE && (returnDays ?? 0) >= 7
      case "7":
        return returnDays === 7
      case "10":
        return returnDays === 10
      case "30":
        return returnDays === 30
      case "none":
        return returnType === ReturnPolicyType.NON_RETURNABLE
      default:
        return false
    }
  })
}

/** GET browse data: products, services. Public. Supports extended filters (brands, rating, discount, return policy, stock, seller type). */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const legacyCategoryId = searchParams.get("categoryId") ?? undefined
    const catsParam = searchParams.get("cats")
    const categoryIdsFromCats = catsParam ? parseCommaList(catsParam) : []
    const effectiveCategoryIds =
      categoryIdsFromCats.length > 0 ? categoryIdsFromCats : legacyCategoryId ? [legacyCategoryId] : []

    const subcategoryId = searchParams.get("subcategoryId") ?? undefined
    const serviceCategoryId = searchParams.get("serviceCategoryId") ?? undefined

    const rawPage = Number(searchParams.get("page") ?? "1")
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1
    const rawPageSize = Number(searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE))
    const pageSize =
      Number.isFinite(rawPageSize) && rawPageSize >= 1 && rawPageSize <= MAX_PAGE_SIZE
        ? Math.floor(rawPageSize)
        : DEFAULT_PAGE_SIZE

    const effectiveSeed = resolveFeedSeed(request, page, "mobile_browse")
    const seed = effectiveSeed
    const excludedIds = parseExcludedIds(searchParams)

    const sortParam = searchParams.get("sort")
    const sort =
      sortParam === "price_desc" ||
      sortParam === "price_asc" ||
      sortParam === "newest" ||
      sortParam === "featured" ||
      sortParam === "bestseller" ||
      sortParam === "rating" ||
      sortParam === "random"
        ? sortParam
        : "random"

    const minPriceParam = searchParams.get("minPrice")
    const maxPriceParam = searchParams.get("maxPrice")
    const minPriceRaw = minPriceParam == null ? NaN : Number(minPriceParam)
    const maxPriceRaw = maxPriceParam == null ? NaN : Number(maxPriceParam)
    const minPrice = Number.isFinite(minPriceRaw) ? Math.max(0, minPriceRaw) : undefined
    const maxPrice = Number.isFinite(maxPriceRaw) ? Math.max(0, maxPriceRaw) : undefined

    const qRaw = searchParams.get("q") ?? ""
    const q = typeof qRaw === "string" ? qRaw.trim() : ""

    const brandsFilter = parseCommaList(searchParams.get("brands"))
    const minRatingParam = searchParams.get("rating")
    const minRating =
      minRatingParam === "1" || minRatingParam === "2" || minRatingParam === "3" || minRatingParam === "4"
        ? Number(minRatingParam)
        : undefined

    const discFilter = parseCommaList(searchParams.get("disc"))
      .map((x) => Number(x))
      .filter((n) => [10, 20, 30, 40, 50].includes(n))

    const retFilter = parseCommaList(searchParams.get("ret")).filter((x) =>
      ["fr", "7", "10", "30", "none"].includes(x)
    )

    const availParam = searchParams.get("avail")
    const avail = availParam === "in" || availParam === "out" ? availParam : undefined

    const sellerParam = searchParams.get("seller")
    const sellerFilter = sellerParam === "branded" || sellerParam === "regular" ? sellerParam : undefined

    const conditionFilter = parseCommaList(searchParams.get("condition")).filter((x) =>
      ["NEW", "USED"].includes(x)
    ) as ProductCondition[]

    const isServiceCategoryOnly = Boolean(serviceCategoryId && effectiveCategoryIds.length === 0 && !subcategoryId)

    // Build smart search filter (supports "productTerm, storeTerm" comma syntax or general matching)
    let searchConditions: Prisma.ProductWhereInput | undefined = undefined
    if (q) {
      if (q.includes(",")) {
        const parts = q.split(",").map((p) => p.trim()).filter(Boolean)
        const productTerm = parts[0] || ""
        const storeTerm = parts[1] || ""

        const andList: Prisma.ProductWhereInput[] = []
        if (productTerm) {
          const numTerm = Number(productTerm)
          andList.push({
            OR: [
              { name: { contains: productTerm, mode: Prisma.QueryMode.insensitive } },
              { variants: { some: { name: { contains: productTerm, mode: Prisma.QueryMode.insensitive } } } },
              { variants: { some: { sku: { contains: productTerm, mode: Prisma.QueryMode.insensitive } } } },
              { category: { name: { contains: productTerm, mode: Prisma.QueryMode.insensitive } } },
              { subcategory: { name: { contains: productTerm, mode: Prisma.QueryMode.insensitive } } },
              ...(!isNaN(numTerm) && numTerm > 0 ? [{ variants: { some: { price: { equals: numTerm } } } }] : []),
            ],
          })
        }
        if (storeTerm) {
          andList.push({
            seller: {
              isApproved: true,
              isSuspended: false,
              store: {
                name: { contains: storeTerm, mode: Prisma.QueryMode.insensitive },
              },
            },
          })
        }
        if (andList.length > 0) {
          searchConditions = { AND: andList }
        }
      } else {
        // No comma: general search across product name, variant name, sku, category, subcategory, store name, price (excluding description)
        const numQ = Number(q)
        searchConditions = {
          OR: [
            { name: { contains: q, mode: Prisma.QueryMode.insensitive } },
            { variants: { some: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } } },
            { variants: { some: { sku: { contains: q, mode: Prisma.QueryMode.insensitive } } } },
            { category: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } },
            { subcategory: { name: { contains: q, mode: Prisma.QueryMode.insensitive } } },
            {
              seller: {
                store: {
                  name: { contains: q, mode: Prisma.QueryMode.insensitive },
                },
              },
            },
            ...(!isNaN(numQ) && numQ > 0 ? [{ variants: { some: { price: { equals: numQ } } } }] : []),
          ],
        }
      }
    }

    const productWhere: Prisma.ProductWhereInput = {
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
      ...(effectiveCategoryIds.length > 0 && { categoryId: { in: effectiveCategoryIds } }),
      ...(subcategoryId && { subcategoryId }),
      ...(conditionFilter.length > 0 && { condition: { in: conditionFilter } }),
      ...(searchConditions && searchConditions),
    }

    const isFiltered = true

    const [
      sponsoredAdsRaw,
      allProductsRaw,
      categoryWithSubs,
      subcategoryWithCategory,
    ] = await Promise.all([
      isFiltered
        ? Promise.resolve([])
        : prisma.sellerAd.findMany({
            where: {
              status: "ACTIVE",
              startAt: { lte: new Date() },
              endAt: { gte: new Date() },
            },
            include: {
              product: { select: { id: true, name: true } },
              service: { select: { id: true, name: true } },
            },
            take: 12,
            orderBy: { createdAt: "desc" },
          }),
      isServiceCategoryOnly
        ? Promise.resolve([])
        : prisma.product.findMany({
            where: productWhere,
            include: {
              category: true,
              seller: {
                include: {
                  store: true,
                  subscription: { include: { plan: { select: { name: true } } } },
                },
              },
              variants: {
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  price: true,
                  discount: true,
                  stock: true,
                  returnType: true,
                  returnDays: true,
                  attributes: true,
                  weight: true,
                  height: true,
                  width: true,
                  depth: true,
                  deliveryDays: true,
                },
              },
              _count: { select: { reviews: true } },
            },
            orderBy: { createdAt: "desc" },
          }),
      effectiveCategoryIds.length === 1 && !subcategoryId
        ? prisma.category.findUnique({
            where: { id: effectiveCategoryIds[0], isActive: true },
            select: {
              id: true,
              name: true,
              slug: true,
              subcategories: {
                where: { isActive: true },
                orderBy: { name: "asc" },
                select: { id: true, name: true, slug: true },
              },
            },
          })
        : Promise.resolve(null),
      subcategoryId
        ? prisma.subcategory.findUnique({
            where: { id: subcategoryId, isActive: true },
            select: {
              id: true,
              name: true,
              slug: true,
              category: { select: { id: true, name: true, slug: true } },
            },
          })
        : Promise.resolve(null),
    ])

    type AdRow = { spentAmount?: unknown; totalBudget?: unknown; [k: string]: unknown }
    const sponsoredAds = isFiltered ? [] : (sponsoredAdsRaw as AdRow[]).filter((ad) => Number(ad.spentAmount) < Number(ad.totalBudget))

    const productIds = allProductsRaw.map((p) => p.id)

    const [ratingRows, soldRows] =
      productIds.length > 0
        ? await Promise.all([
            prisma.review.groupBy({
              by: ["productId"],
              where: { productId: { in: productIds } },
              _avg: { rating: true },
            }),
            prisma.orderItem.groupBy({
              by: ["productId"],
              where: { productId: { in: productIds } },
              _sum: { quantity: true },
            }),
          ])
        : [[], []]

    const ratingByProduct = Object.fromEntries(
      ratingRows.map((r) => [r.productId, { avg: Number(r._avg.rating ?? 0) }])
    ) as Record<string, { avg: number }>
    const soldByProduct = Object.fromEntries(
      soldRows.map((r) => [r.productId, r._sum.quantity ?? 0])
    ) as Record<string, number>

    const uniqueProductsMap = new Map<string, typeof allProductsRaw[0]>()
    for (const p of allProductsRaw) {
      if (!uniqueProductsMap.has(p.id)) {
        uniqueProductsMap.set(p.id, p)
      }
    }
    const deduplicatedProductsRaw = Array.from(uniqueProductsMap.values())

    const enriched: EnrichedProduct[] = deduplicatedProductsRaw.map((p) => {
      const { variant: v, totalStock, discountPercent } = pickRepresentativeBrowseVariant(p.variants)
      const basePrice = v?.price ?? 0
      const discount = v?.discount ?? 0
      const finalPrice = Math.max(0, basePrice - discount)
      const planName = p.seller?.subscription?.plan?.name
      const stock = totalStock
      const returnType = v?.returnType ?? ReturnPolicyType.NON_RETURNABLE
      const returnDays = v?.returnDays ?? null
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        description: p.description,
        images: p.images,
        isActive: p.isActive,
        isFeatured: p.isFeatured,
        createdAt: p.createdAt,
        category: p.category,
        seller: p.seller
          ? {
              store: p.seller.store ? { name: p.seller.store.name, logo: p.seller.store.logo } : null,
              subscription: p.seller.subscription
                ? { plan: { name: p.seller.subscription.plan.name } }
                : null,
            }
          : null,
        variants: v
          ? [
              {
                id: v.id,
                price: v.price,
                discount: v.discount,
                stock,
                returnType: v.returnType,
                returnDays: v.returnDays,
                attributes: v.attributes,
                weight: v.weight,
                height: v.height,
                width: v.width,
                depth: v.depth,
                deliveryDays: v.deliveryDays ?? 7,
              },
            ]
          : [],
        deliveryDays: v?.deliveryDays ?? 7,
        _count: p._count,
        basePrice,
        discount,
        finalPrice,
        avgRating: ratingByProduct[p.id]?.avg ?? 0,
        averageRating: ratingByProduct[p.id]?.avg ?? 0,
        reviewsCount: p._count?.reviews ?? 0,
        totalReviews: p._count?.reviews ?? 0,
        soldCount: soldByProduct[p.id] ?? 0,
        brand: extractBrand(v?.attributes),
        stock,
        returnType,
        returnDays,
        isBrandedSeller: isBrandedSeller(p.seller?.store ?? null, planName),
        discountPercent: discountPercent || computeDiscountPercent(basePrice, discount),
        condition: p.condition,
      }
    })

    let filtered = enriched.filter((p) => {
      if (excludedIds.size > 0 && excludedIds.has(p.id)) return false
      if (brandsFilter.length > 0) {
        const b = (p.brand || "Other").trim().toLowerCase()
        if (!brandsFilter.some((f) => b === f.trim().toLowerCase())) return false
      }
      if (minRating != null && p.avgRating < minRating) return false
      if (discFilter.length > 0 && !discFilter.some((d) => p.discountPercent >= d)) return false
      if (retFilter.length > 0 && !matchesReturnFilters(p.returnType, p.returnDays, retFilter)) return false
      if (avail === "in" && p.stock <= 0) return false
      if (avail === "out" && p.stock > 0) return false
      if (sellerFilter === "branded" && !p.isBrandedSeller) return false
      if (sellerFilter === "regular" && p.isBrandedSeller) return false
      const minF = minPrice ?? 0
      if (p.finalPrice < minF) return false
      if (typeof maxPrice === "number" && p.finalPrice > maxPrice) return false
      return true
    })

    let sorted: EnrichedProduct[] = []
    if (!sortParam || sort === "random") {
      sorted = fairMarketplaceInterleave(
        filtered,
        (p) => p.seller?.store?.name || (p as any).sellerId || (p as any).seller?.id || "unknown",
        seed
      )
    } else if (sort === "price_asc") {
      sorted = [...filtered].sort((a, b) => a.finalPrice - b.finalPrice)
    } else if (sort === "price_desc") {
      sorted = [...filtered].sort((a, b) => b.finalPrice - a.finalPrice)
    } else if (sort === "featured") {
      sorted = [...filtered].sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured) || b.createdAt.getTime() - a.createdAt.getTime())
    } else if (sort === "bestseller") {
      sorted = [...filtered].sort((a, b) => b.soldCount - a.soldCount || b.createdAt.getTime() - a.createdAt.getTime())
    } else if (sort === "rating") {
      sorted = [...filtered].sort((a, b) => b.avgRating - a.avgRating || b._count.reviews - a._count.reviews)
    } else {
      sorted = [...filtered].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    }

    const totalProducts = sorted.length
    const totalPages = Math.max(1, Math.ceil(totalProducts / pageSize))
    const currentPage = Math.min(page, totalPages)
    const paginatedProducts = sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize)

    const categoryName = categoryWithSubs?.name ?? subcategoryWithCategory?.category?.name ?? null
    const subcategoryName = subcategoryWithCategory?.name ?? null
    const subcategories = categoryWithSubs?.subcategories ?? []
    const resolvedCategoryId = effectiveCategoryIds[0] ?? subcategoryWithCategory?.category?.id ?? legacyCategoryId ?? null

    const isProductCategoryFilter = Boolean(effectiveCategoryIds.length > 0 || subcategoryId)
    const resolvedServiceCategoryId = serviceCategoryId ?? undefined
    const [servicesRaw, serviceCategoryWithName, globalSetting] = await Promise.all([
      isProductCategoryFilter
        ? Promise.resolve([])
        : prisma.service.findMany({
            where: {
              isActive: true,
              isDeleted: false,
              seller: activeProductSellerWhere(),
              ...(resolvedServiceCategoryId && { serviceCategoryId: resolvedServiceCategoryId }),
              ...(q && { name: { contains: q, mode: Prisma.QueryMode.insensitive } }),
            },
            include: {
              serviceCategory: true,
              seller: { include: { store: true } },
              _count: { select: { reviews: true } },
            },
            take: 50,
            orderBy: { createdAt: "desc" },
          }),
      resolvedServiceCategoryId && !isProductCategoryFilter
        ? prisma.serviceCategory.findUnique({
            where: { id: resolvedServiceCategoryId, isActive: true },
            select: { name: true },
          })
        : Promise.resolve(null),
      prisma.globalSetting
        .findFirst({ select: { deliveryChargeRanges: true, dimensionDeliveryChargeRanges: true, regionDeliveryCharges: true } })
        .catch(() => null),
    ])

    const weightRanges = (globalSetting?.deliveryChargeRanges as any[]) || []
    const dimensionRanges = (globalSetting?.dimensionDeliveryChargeRanges as any[]) || []
    const regionCharges = (globalSetting?.regionDeliveryCharges as any[]) || []

    const serviceIds = servicesRaw.map((s) => s.id)
    const serviceRatingRows = serviceIds.length > 0
      ? await prisma.review.groupBy({
          by: ["serviceId"],
          where: { serviceId: { in: serviceIds } },
          _avg: { rating: true },
        })
      : []
    const ratingByService = Object.fromEntries(
      serviceRatingRows.map((r) => [r.serviceId, Number(r._avg.rating ?? 0)])
    ) as Record<string, number>

    const origin = getRequestPublicOrigin(request)
    const rawMappedServices = servicesRaw.map((s) => {
      const base = s.basePrice ?? null
      const disc = s.discount ?? 0
      const finalPrice = base != null ? Math.max(0, base - disc) : null
      const discountPercent = base != null && base > 0 && disc > 0 ? Math.round((disc / base) * 100) : 0
      return {
        ...s,
        displayPrice: finalPrice,
        finalPrice,
        discountPercent,
        originalPrice: disc > 0 ? base : null,
        images: toPublicMediaUrlList(s.images, origin),
        galleryImages: toPublicMediaUrlList(s.galleryImages, origin),
        seller: s.seller
          ? {
              ...s.seller,
              store: s.seller.store
                ? {
                    ...s.seller.store,
                    logo: toPublicMediaUrl(s.seller.store.logo, origin),
                  }
                : s.seller.store,
            }
          : s.seller,
        averageRating: ratingByService[s.id] ?? 0,
      }
    })
    const services = (!sortParam || sort === "random")
      ? fairMarketplaceInterleave(
          rawMappedServices,
          (s) => (s as any).sellerId || s.seller?.store?.name || (s as any).seller?.id || "unknown",
          seed
        )
      : rawMappedServices

    const serviceCategoryName = serviceCategoryWithName?.name ?? null

    const serializeProduct = (p: EnrichedProduct) => {
      const repVar = p.variants?.[0]
      const estimatedDeliveryCharge = calculateShippingBreakup({
        items: [
          {
            weight: repVar?.weight ?? 0,
            height: repVar?.height ?? 0,
            width: repVar?.width ?? 0,
            depth: repVar?.depth ?? 0,
            quantity: 1,
            isPhysical: true,
          },
        ],
        weightRanges,
        dimensionRanges,
        regionCharges,
      }).totalShippingFee
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        description: p.description,
        images: toPublicMediaUrlList(p.images, origin),
        isFeatured: p.isFeatured,
        createdAt: p.createdAt.toISOString(),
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
        variants: p.variants,
        defaultVariantId: repVar?.id ?? null,
        variantId: repVar?.id ?? null,
        _count: p._count,
        price: p.finalPrice,
        basePrice: p.basePrice,
        discount: p.discount,
        finalPrice: p.finalPrice,
        originalPrice: p.discount > 0 ? p.basePrice : null,
        avgRating: p.avgRating,
        averageRating: p.avgRating,
        reviewsCount: p._count?.reviews ?? 0,
        totalReviews: p._count?.reviews ?? 0,
        soldCount: p.soldCount,
        brand: p.brand,
        stock: p.stock,
        returnType: p.returnType,
        returnDays: p.returnDays,
        isBrandedSeller: p.isBrandedSeller,
        discountPercent: p.discountPercent,
        condition: p.condition,
        deliveryDays: p.deliveryDays,
        delivery_days: p.deliveryDays,
        estimatedDeliveryDays: p.deliveryDays,
        estimatedDeliveryCharge,
        estimated_delivery_charge: estimatedDeliveryCharge,
      }
    }

    return NextResponse.json({
      success: true,
      message: "Search results loaded successfully",
      data: {
        page: currentPage,
        pageSize,
        seed: effectiveSeed,
        totalProducts,
        totalPages,
        sort,
        minPrice: minPrice ?? null,
        maxPrice: maxPrice ?? null,
        categoryId: legacyCategoryId ?? null,
        cats: effectiveCategoryIds,
        subcategoryId: subcategoryId ?? null,
        serviceCategoryId: serviceCategoryId ?? null,
        resolvedCategoryId,
        categoryName,
        subcategoryName,
        serviceCategoryName,
        subcategories,
        sponsoredAds: sponsoredAds.map((ad: AdRow) => ({
          ...ad,
          creativeUrl: toPublicMediaUrl(ad.creativeUrl as string | null | undefined, origin),
          mobileCreativeUrl: toPublicMediaUrl(ad.mobileCreativeUrl as string | null | undefined, origin),
          totalBudget: Number(ad.totalBudget),
          spentAmount: Number(ad.spentAmount),
          maxCpc: Number(ad.maxCpc),
        })),
        products: paginatedProducts.map(serializeProduct),
        services,
      }
    }, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      }
    })
  } catch (error) {
    console.error("Browse API error:", error)
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : "Internal server error"
    }, {
      status: 500,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      }
    })
  }
}

/** POST /mobileapi/browse: Accepts JSON filter body and forwards to browse query engine. */
export async function POST(request: NextRequest) {
  try {
    let body: Record<string, any> = {}
    try {
      body = await request.json()
    } catch {
      body = {}
    }

    const url = new URL(request.url)
    Object.entries(body).forEach(([k, v]) => {
      if (v !== undefined && v !== null && !url.searchParams.has(k)) {
        if (Array.isArray(v)) {
          url.searchParams.set(k, v.join(","))
        } else {
          url.searchParams.set(k, String(v))
        }
      }
    })

    const getReq = new NextRequest(url.toString(), {
      method: "GET",
      headers: request.headers,
    })

    return GET(getReq)
  } catch (error) {
    console.error("Browse POST API error:", error)
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : "Internal server error"
    }, { status: 500 })
  }
}

