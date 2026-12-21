import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { getMobileSellerAuth } from "../../../_helpers/seller-auth"
import { processHybridProductRequest } from "../../../_helpers/product-upload"
import { handleSellerCatalogDelete, parseDeleteRequestPayload } from "@/lib/seller-bulk-delete"
import { syncProductVariantsSafely, type NormalizedSellerVariantInput } from "@/lib/seller-variant-sync"

export const dynamic = 'force-dynamic'

/**
 * GET /mobileapi/product-seller/product/[id]
 * Get single product details.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId
  const { id } = await params

  try {
    const seller = await prisma.seller.findUnique({ where: { userId } })
    if (!seller) return NextResponse.json({ success: false, error: "Seller not found" }, { status: 404 })

    const product = await prisma.product.findFirst({
      where: { id, sellerId: seller.id, isDeleted: false },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        subcategory: { select: { id: true, name: true, slug: true } },
        variants: true
      },
    })

    if (!product) return NextResponse.json({ success: false, error: "Product not found" }, { status: 404 })

    const formattedVariants = product.variants.map((v) => ({
      ...v,
      sellingPrice: Math.max(0, v.price - (v.discount || 0)),
      discountedPrice: Math.max(0, v.price - (v.discount || 0)),
    }))

    return NextResponse.json({
      success: true,
      data: {
        ...product,
        variants: formattedVariants,
      },
    })
  } catch (error) {
    console.error("Mobile get product error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

/**
 * PUT /mobileapi/product-seller/product/[id]
 * Update an existing product. Supports JSON or FormData (for files).
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId
  const { id } = await params

  try {
    const seller = await prisma.seller.findUnique({ where: { userId } })
    if (!seller) return NextResponse.json({ success: false, error: "Seller not found" }, { status: 404 })

    const existing = await prisma.product.findFirst({
      where: { id, sellerId: seller.id, isDeleted: false },
      include: { variants: true },
    })
    if (!existing) return NextResponse.json({ success: false, error: "Product not found" }, { status: 404 })

    // Process Hybrid Payload (JSON or FormData)
    const result = await processHybridProductRequest(request)
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 })
    }
    const body = result.data

    const updateData: Record<string, any> = {}
    if (body.name !== undefined) {
      updateData.name = body.name.trim()
      updateData.slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")
    }
    if (body.description !== undefined) updateData.description = body.description
    if (body.categoryId !== undefined) updateData.categoryId = body.categoryId
    if (body.subcategoryId !== undefined) {
      if (body.subcategoryId) {
        const catId = body.categoryId ?? existing.categoryId
        const sub = await prisma.subcategory.findFirst({
          where: { id: body.subcategoryId, categoryId: catId },
        })
        if (!sub) return NextResponse.json({ success: false, error: "Subcategory does not belong to selected category" }, { status: 400 })
      }
      updateData.subcategoryId = body.subcategoryId || null
    }
    if (typeof body.isActive === "boolean") updateData.isActive = body.isActive
    if (typeof body.condition === "string") {
      const c = body.condition.toUpperCase()
      updateData.condition = (c === "USED") ? "USED" : "NEW"
    }
    if (body.deliveryChargePerKm !== undefined) updateData.deliveryChargePerKm = Number(body.deliveryChargePerKm || 0)

    // Handle Variants safely in-place (preserving ordered variant FKs)
    if (Array.isArray(body.variants)) {
      if (body.variants.length === 0) return NextResponse.json({ success: false, error: "At least one variant is required" }, { status: 400 })

      const firstVarImages = (Array.isArray(body.variants[0]?.images) ? body.variants[0].images : []) as string[]
      if (firstVarImages.length > 0) {
        updateData.images = [firstVarImages[0]]
      }

      const categoryIdForCheck = (body.categoryId ?? existing.categoryId) as string
      const categoryObj = await prisma.category.findUnique({
        where: { id: categoryIdForCheck }
      })
      const isWeightMandatory = categoryObj?.weightMandatory ?? false

      const brand = typeof body.brand === "string" ? body.brand.trim() : ""
      const normalizedVariants: NormalizedSellerVariantInput[] = []

      for (const v of (body.variants as any[])) {
        const vName = typeof v?.name === "string" ? v.name.trim() : "Variant"
        const vPrice = Number(v?.price ?? 0)
        const vStock = Number(v?.stock ?? 0)
        const rawSellingPrice =
          (v as any)?.sellingPrice !== undefined && (v as any)?.sellingPrice !== null && String((v as any).sellingPrice).trim() !== ""
            ? Number((v as any).sellingPrice)
            : (v as any)?.selling_price !== undefined && (v as any)?.selling_price !== null && String((v as any).selling_price).trim() !== ""
            ? Number((v as any).selling_price)
            : v?.discount !== undefined && v?.discount !== null && String(v.discount).trim() !== ""
            ? Number(v.discount)
            : undefined

        let vDiscount = 0
        if (rawSellingPrice !== undefined && !isNaN(rawSellingPrice) && rawSellingPrice > 0) {
          if (rawSellingPrice > vPrice) {
            return NextResponse.json({ success: false, error: `Selling price (${rawSellingPrice}) cannot exceed regular price (${vPrice})` }, { status: 400 })
          }
          vDiscount = Math.round((vPrice - rawSellingPrice) * 100) / 100
        }
        const vWeight = v?.weight !== undefined && v?.weight !== null ? Number(v.weight) : null

        if (isNaN(vPrice) || vPrice <= 0 || isNaN(vStock) || vStock < 0) {
          return NextResponse.json({ success: false, error: "Each variant must have valid price and stock" }, { status: 400 })
        }

        if (isWeightMandatory && (vWeight === null || isNaN(vWeight) || vWeight <= 0)) {
          return NextResponse.json({ success: false, error: `Each variant must have a valid weight for category ${categoryObj?.name || ""}` }, { status: 400 })
        }

        const vReturnType = v?.returnType === "RETURNABLE" ? "RETURNABLE" : "NON_RETURNABLE"
        const vReturnDays = typeof v?.returnDays === "number" ? Math.floor(v.returnDays) : null
        const vDeliveryDaysRaw = Number(v?.deliveryDays ?? v?.delivery_days ?? 7)
        const deliveryDays = !isNaN(vDeliveryDaysRaw) && vDeliveryDaysRaw >= 1 ? Math.floor(vDeliveryDaysRaw) : 7

        normalizedVariants.push({
          incomingId: typeof v?.id === "string" ? v.id : undefined,
          name: vName,
          sku: typeof v?.sku === "string" ? v.sku || null : null,
          price: vPrice,
          discount: vDiscount,
          hasGst: v?.hasGst !== false,
          stock: Math.floor(vStock),
          weight: vWeight !== null && !isNaN(vWeight) ? vWeight : null,
          height: (() => { const n = v?.height !== undefined && v?.height !== null ? Number(v.height) : 0; return !isNaN(n) && n >= 0 ? n : 0 })(),
          width: (() => { const n = v?.width !== undefined && v?.width !== null ? Number(v.width) : 0; return !isNaN(n) && n >= 0 ? n : 0 })(),
          depth: (() => { const n = v?.depth !== undefined && v?.depth !== null ? Number(v.depth) : 0; return !isNaN(n) && n >= 0 ? n : 0 })(),
          deliveryDays,
          images: Array.isArray(v?.images) ? (v.images as object) : [],
          attributes: {
            ...(v?.attributes && typeof v.attributes === "object" ? v.attributes : {}),
            ...(brand ? { brand } : {}),
          },
          specification: typeof v?.specification === "string" ? v.specification : null,
          details: typeof v?.details === "string" ? v.details : null,
          returnType: vReturnType,
          returnDays: vReturnDays,
          replacementAllowed: v?.replacementAllowed === true,
        })
      }

      const syncRes = await syncProductVariantsSafely({
        productId: id,
        existingVariants: existing.variants,
        incomingVariants: normalizedVariants,
      })
      if (!syncRes.ok) {
        return NextResponse.json({ success: false, error: syncRes.error }, { status: 400 })
      }
    }

    const product = await prisma.product.update({
      where: { id },
      data: updateData as any,
      include: { category: true, subcategory: true, variants: true },
    })

    const formattedVariants = product.variants.map((v) => ({
      ...v,
      sellingPrice: Math.max(0, v.price - (v.discount || 0)),
      discountedPrice: Math.max(0, v.price - (v.discount || 0)),
    }))

    return NextResponse.json({ success: true, data: { ...product, variants: formattedVariants } })
  } catch (error) {
    console.error("Mobile update product error:", error)
    return NextResponse.json({ success: false, error: "Failed to update product" }, { status: 500 })
  }
}

/**
 * DELETE /mobileapi/product-seller/product/[id]
 * Soft-delete a single product (protects customer-ordered products; supports 2-step confirm).
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId
  const { id } = await params

  try {
    const seller = await prisma.seller.findUnique({ where: { userId } })
    if (!seller) return NextResponse.json({ success: false, error: "Seller not found" }, { status: 404 })

    const parsed = await parseDeleteRequestPayload(request, id)
    return await handleSellerCatalogDelete({
      entity: "PRODUCT",
      sellerId: seller.id,
      isSuspended: seller.isSuspended,
      ...parsed,
      isSingle: true,
    })
  } catch (error) {
    console.error("Mobile delete product error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
