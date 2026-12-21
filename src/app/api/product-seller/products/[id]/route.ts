import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isProductSeller } from "@/lib/rbac"
import { sanitizeInput } from "@/lib/html-sanitization"
import { handleSellerCatalogDelete, parseDeleteRequestPayload } from "@/lib/seller-bulk-delete"
import { syncProductVariantsSafely, type NormalizedSellerVariantInput } from "@/lib/seller-variant-sync"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()

  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
  })

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const product = await prisma.product.findFirst({
    where: { id, sellerId: seller.id },
    include: { category: true, subcategory: true, variants: true },
  })

  if (!product) {
    return NextResponse.json({ error: "Product not found" }, { status: 404 })
  }

  const formattedVariants = product.variants.map((v) => ({
    ...v,
    sellingPrice: Math.max(0, v.price - (v.discount || 0)),
    discountedPrice: Math.max(0, v.price - (v.discount || 0)),
  }))

  return NextResponse.json({
    ...product,
    variants: formattedVariants,
  })
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
  })
  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const existing = await prisma.product.findFirst({
    where: { id, sellerId: seller.id, isDeleted: false },
    include: { variants: true },
  })
  if (!existing) {
    return NextResponse.json({ error: "Product not found" }, { status: 404 })
  }

  const body = await request.json().catch(() => ({})) as {
    name?: string
    description?: string
    categoryId?: string
    subcategoryId?: string | null
    images?: string[]
    isActive?: boolean
    condition?: string
    deliveryChargePerKm?: number
    variants?: Array<{
      id?: string
      name?: string
      sku?: string
      price?: number
      discount?: number
      hasGst?: boolean
      stock?: number
      images?: string[] | unknown
      attributes?: Record<string, string> | unknown
      specification?: string
      details?: string
      returnType?: "NON_RETURNABLE" | "RETURNABLE"
      returnDays?: number
      replacementAllowed?: boolean
    }>
  }

  const updateData: Record<string, unknown> = {}
  if (body.name !== undefined) updateData.name = sanitizeInput(body.name)
  if (body.description !== undefined) updateData.description = typeof body.description === "string" ? sanitizeInput(body.description) : body.description
  if (body.categoryId !== undefined) updateData.categoryId = body.categoryId
  if (body.subcategoryId !== undefined) {
    if (body.subcategoryId) {
      const catId = (body.categoryId ?? existing.categoryId) as string
      const sub = await prisma.subcategory.findFirst({
        where: { id: body.subcategoryId, categoryId: catId },
      })
      if (!sub) {
        return NextResponse.json(
          { error: "Subcategory does not belong to selected category" },
          { status: 400 }
        )
      }
    }
    updateData.subcategoryId = body.subcategoryId || null
  }
  if (typeof body.isActive === "boolean") updateData.isActive = body.isActive
  if (typeof body.condition === "string") {
    const c = body.condition.toUpperCase()
    updateData.condition = (c === "USED") ? "USED" : "NEW"
  }
  if (body.deliveryChargePerKm !== undefined) updateData.deliveryChargePerKm = Number(body.deliveryChargePerKm || 0)

  if (body.name) {
    (updateData as { slug?: string }).slug = sanitizeInput(body.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")
  }

  if (Array.isArray(body.variants) && body.variants.length === 0) {
    return NextResponse.json({ error: "At least one variant is required" }, { status: 400 })
  }

  const categoryIdForCheck = (body.categoryId ?? existing.categoryId) as string
  const categoryObj = await prisma.category.findUnique({
    where: { id: categoryIdForCheck }
  })
  const isWeightMandatory = categoryObj?.weightMandatory ?? false

  try {
    if (Array.isArray(body.variants) && body.variants.length > 0) {
      const firstVarImages = (Array.isArray(body.variants[0]?.images) ? body.variants[0].images : []) as string[]
      if (firstVarImages.length > 0) {
        updateData.images = [firstVarImages[0]]
      }

      type V = (typeof body.variants)[number] & { weight?: number; height?: number; width?: number; depth?: number; deliveryDays?: number; delivery_days?: number }
      const normalizedVariants: NormalizedSellerVariantInput[] = []
      for (const v of body.variants as V[]) {
        const vName = typeof v?.name === "string" ? sanitizeInput(v.name) : "Variant"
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
            return NextResponse.json({ error: `Selling price (${rawSellingPrice}) cannot exceed regular price (${vPrice})` }, { status: 400 })
          }
          vDiscount = Math.round((vPrice - rawSellingPrice) * 100) / 100
        }
        const vWeight = v?.weight !== undefined && v?.weight !== null ? Number(v.weight) : null
        const vHeight = v?.height !== undefined && v?.height !== null ? Number(v.height) : 0
        const vWidth = v?.width !== undefined && v?.width !== null ? Number(v.width) : 0
        const vDepth = v?.depth !== undefined && v?.depth !== null ? Number(v.depth) : 0
        const vDeliveryDaysRaw = Number(v?.deliveryDays ?? v?.delivery_days ?? 7)
        const deliveryDays = !isNaN(vDeliveryDaysRaw) && vDeliveryDaysRaw >= 1 ? Math.floor(vDeliveryDaysRaw) : 7
        if (isNaN(vPrice) || vPrice <= 0 || isNaN(vStock) || vStock < 0) {
          return NextResponse.json({ error: "Each variant must have valid price and stock" }, { status: 400 })
        }
        if (isWeightMandatory && (vWeight === null || isNaN(vWeight) || vWeight <= 0)) {
          return NextResponse.json({ error: `Each variant must have a valid weight for category ${categoryObj?.name || ""}` }, { status: 400 })
        }
        const vReturnType = v?.returnType === "RETURNABLE" ? "RETURNABLE" : "NON_RETURNABLE"
        const vReturnDaysRaw = typeof v?.returnDays === "number" ? v.returnDays : undefined
        const vReturnDays =
          vReturnType === "RETURNABLE" && typeof vReturnDaysRaw === "number" && vReturnDaysRaw > 0
            ? Math.floor(vReturnDaysRaw)
            : null
        const replacementAllowed = v?.replacementAllowed === true

        normalizedVariants.push({
          incomingId: typeof v?.id === "string" ? v.id : undefined,
          name: vName,
          sku: typeof v?.sku === "string" ? v.sku || null : null,
          price: vPrice,
          discount: vDiscount,
          hasGst: v?.hasGst !== false,
          stock: Math.floor(vStock),
          weight: vWeight !== null && !isNaN(vWeight) ? vWeight : null,
          height: !isNaN(vHeight) && vHeight >= 0 ? vHeight : 0,
          width: !isNaN(vWidth) && vWidth >= 0 ? vWidth : 0,
          depth: !isNaN(vDepth) && vDepth >= 0 ? vDepth : 0,
          deliveryDays,
          images: Array.isArray(v?.images) ? (v.images as object) : [],
          attributes: (v?.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes)) ? v.attributes as object : {},
          specification: typeof v?.specification === "string" ? v.specification : null,
          details: typeof v?.details === "string" ? sanitizeInput(v.details) : null,
          returnType: vReturnType,
          returnDays: vReturnDays,
          replacementAllowed,
        })
      }

      const syncRes = await syncProductVariantsSafely({
        productId: id,
        existingVariants: existing.variants,
        incomingVariants: normalizedVariants,
      })
      if (!syncRes.ok) {
        return NextResponse.json({ error: syncRes.error }, { status: 400 })
      }
    }
    const product = await prisma.product.update({
      where: { id },
      data: updateData as any,
      include: { category: true, subcategory: true, variants: true },
    })
    return NextResponse.json(product)
  } catch (error: unknown) {
    return NextResponse.json(
      { error: `Failed to update: ${error instanceof Error ? error.message : "Unknown error"}` },
      { status: 500 }
    )
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
  })
  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  try {
    const parsed = await parseDeleteRequestPayload(request, id)
    return await handleSellerCatalogDelete({
      entity: "PRODUCT",
      sellerId: seller.id,
      isSuspended: seller.isSuspended,
      ...parsed,
      isSingle: true,
    })
  } catch (error) {
    console.error("Delete product error:", error)
    return NextResponse.json({ error: "Failed to delete product" }, { status: 500 })
  }
}
