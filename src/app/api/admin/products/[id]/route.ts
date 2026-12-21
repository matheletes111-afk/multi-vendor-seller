import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    const product = await prisma.product.findFirst({
      where: { id, isDeleted: false },
      include: { category: true, subcategory: true, variants: true, seller: { include: { store: true, user: true } } },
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
  } catch (error) {
    console.error("Error fetching single admin product:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    const existing = await prisma.product.findFirst({
      where: { id, isDeleted: false },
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
        sellingPrice?: number
        hasGst?: boolean
        stock?: number
        deliveryDays?: number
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
    if (body.name !== undefined) updateData.name = body.name.trim()
    if (body.description !== undefined) updateData.description = body.description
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
    if (Array.isArray(body.images)) {
      updateData.images = body.images
    }
    if (typeof body.isActive === "boolean") updateData.isActive = body.isActive
    if (typeof body.condition === "string") {
      const c = body.condition.toUpperCase()
      updateData.condition = (c === "USED") ? "USED" : "NEW"
    }
    if (body.deliveryChargePerKm !== undefined) updateData.deliveryChargePerKm = Number(body.deliveryChargePerKm || 0)

    if (body.name) {
      (updateData as { slug?: string }).slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")
    }

    if (Array.isArray(body.variants) && body.variants.length === 0) {
      return NextResponse.json({ error: "At least one variant is required" }, { status: 400 })
    }

    if (Array.isArray(body.variants) && body.variants.length > 0) {
      const existingById = new Map(existing.variants.map((ev) => [ev.id, ev]))
      type V = (typeof body.variants)[number]
      const normalizedVariants: Array<{
        existingId?: string
        name: string
        sku: string | null
        price: number
        discount: number
        hasGst: boolean
        stock: number
        deliveryDays: number
        images?: object
        attributes: object
        specification?: string | null
        details?: string | null
        returnType: "NON_RETURNABLE" | "RETURNABLE"
        returnDays: number | null
        replacementAllowed: boolean
      }> = []

      for (const v of body.variants as V[]) {
        const vName = typeof v?.name === "string" ? v.name.trim() : "Variant"
        const vPrice = Number(v?.price ?? 0)
        const vStock = Number(v?.stock ?? 0)
        const rawSellingPrice =
          v?.sellingPrice !== undefined && v?.sellingPrice !== null && String(v.sellingPrice).trim() !== ""
            ? Number(v.sellingPrice)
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
        if (isNaN(vPrice) || vPrice <= 0 || isNaN(vStock) || vStock < 0) {
          return NextResponse.json({ error: "Each variant must have valid price and stock" }, { status: 400 })
        }
        const matchedExisting = v?.id ? existingById.get(v.id) : undefined
        const parsedDeliveryDays =
          v?.deliveryDays !== undefined && v?.deliveryDays !== null && String(v.deliveryDays).trim() !== ""
            ? Number(v.deliveryDays)
            : (matchedExisting?.deliveryDays ?? 7)
        if (!Number.isFinite(parsedDeliveryDays) || parsedDeliveryDays < 1) {
          return NextResponse.json({ error: `Variant "${vName}" expected delivery days must be at least 1` }, { status: 400 })
        }
        const vReturnType = v?.returnType === "RETURNABLE" ? "RETURNABLE" : "NON_RETURNABLE"
        const vReturnDaysRaw = typeof v?.returnDays === "number" ? v.returnDays : undefined
        const vReturnDays =
          vReturnType === "RETURNABLE" && typeof vReturnDaysRaw === "number" && vReturnDaysRaw > 0
            ? Math.floor(vReturnDaysRaw)
            : null
        const replacementAllowed = v?.replacementAllowed === true

        normalizedVariants.push({
          existingId: matchedExisting?.id,
          name: vName,
          sku: typeof v?.sku === "string" ? v.sku || null : null,
          price: vPrice,
          discount: vDiscount,
          hasGst: v?.hasGst !== false,
          stock: Math.floor(vStock),
          deliveryDays: Math.floor(parsedDeliveryDays),
          images: Array.isArray(v?.images) ? (v.images as object) : undefined,
          attributes: (v?.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes)) ? v.attributes as object : {},
          specification: typeof v?.specification === "string" ? v.specification : undefined,
          details: typeof v?.details === "string" ? v.details : undefined,
          returnType: vReturnType,
          returnDays: vReturnDays,
          replacementAllowed,
        })
      }

      const incomingIds = new Set(normalizedVariants.map((nv) => nv.existingId).filter((vid): vid is string => Boolean(vid)))
      const removedIds = existing.variants.map((ev) => ev.id).filter((evId) => !incomingIds.has(evId))

      if (removedIds.length > 0) {
        const orderedRefs = await prisma.orderItem.count({
          where: { productVariantId: { in: removedIds } },
        })
        if (orderedRefs > 0) {
          return NextResponse.json(
            { error: "Cannot delete a variant that already has existing orders. Please set its stock to 0 instead." },
            { status: 400 }
          )
        }
      }

      await prisma.$transaction(async (tx) => {
        if (removedIds.length > 0) {
          await tx.productVariant.deleteMany({ where: { id: { in: removedIds } } })
        }
        for (const nv of normalizedVariants) {
          if (nv.existingId) {
            await tx.productVariant.update({
              where: { id: nv.existingId },
              data: {
                name: nv.name,
                sku: nv.sku,
                price: nv.price,
                discount: nv.discount,
                hasGst: nv.hasGst,
                stock: nv.stock,
                deliveryDays: nv.deliveryDays,
                ...(nv.images !== undefined ? { images: nv.images } : {}),
                attributes: nv.attributes,
                ...(nv.specification !== undefined ? { specification: nv.specification } : {}),
                ...(nv.details !== undefined ? { details: nv.details } : {}),
                returnType: nv.returnType,
                returnDays: nv.returnDays,
                replacementAllowed: nv.replacementAllowed,
              },
            })
          } else {
            await tx.productVariant.create({
              data: {
                productId: id,
                name: nv.name,
                sku: nv.sku,
                price: nv.price,
                discount: nv.discount,
                hasGst: nv.hasGst,
                stock: nv.stock,
                deliveryDays: nv.deliveryDays,
                images: nv.images ?? [],
                attributes: nv.attributes,
                specification: nv.specification ?? null,
                details: nv.details ?? null,
                returnType: nv.returnType,
                returnDays: nv.returnDays ?? undefined,
                replacementAllowed: nv.replacementAllowed,
              },
            })
          }
        }
      })
    }

    const product = await prisma.product.update({
      where: { id },
      data: updateData as any,
      include: { category: true, subcategory: true, variants: true },
    })

    return NextResponse.json(product)
  } catch (error) {
    console.error("Error updating admin product:", error)
    return NextResponse.json(
      { error: `Failed to update: ${error instanceof Error ? error.message : "Unknown error"}` },
      { status: 500 }
    )
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    const product = await prisma.product.findUnique({ where: { id } })
    if (!product) {
      return NextResponse.json({ error: "Product not found" }, { status: 404 })
    }

    const deletedSlug = `${product.slug}-deleted-${Date.now()}`
    await prisma.product.update({
      where: { id },
      data: {
        isDeleted: true,
        isActive: false,
        slug: deletedSlug
      }
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Error deleting product:", error)
    return NextResponse.json({ error: "Failed to delete product" }, { status: 500 })
  }
}
