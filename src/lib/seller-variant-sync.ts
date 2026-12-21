import type { ProductVariant, ReturnPolicyType } from "@prisma/client"
import { prisma } from "@/lib/prisma"

export type NormalizedSellerVariantInput = {
  incomingId?: string
  name: string
  sku: string | null
  price: number
  discount: number
  hasGst: boolean
  stock: number
  weight: number | null
  height: number
  width: number
  depth: number
  deliveryDays: number
  images: object
  attributes: object
  specification: string | null
  details: string | null
  returnType: ReturnPolicyType
  returnDays: number | null
  replacementAllowed: boolean
}

/**
 * Updates existing product variants in place, creates newly added variants, and
 * removes deleted variants only if they are not referenced by existing OrderItem rows.
 * Matches by incoming `id` first, then falls back to unique unused name / single-variant
 * match for older clients that do not round-trip variant IDs.
 */
export async function syncProductVariantsSafely(params: {
  productId: string
  existingVariants: ProductVariant[]
  incomingVariants: NormalizedSellerVariantInput[]
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { productId, existingVariants, incomingVariants } = params

  const matchedExistingIds = new Set<string>()
  const existingById = new Map(existingVariants.map((ev) => [ev.id, ev]))

  const assignments: Array<{ matchedId?: string; data: NormalizedSellerVariantInput }> = incomingVariants.map((v) => {
    if (v.incomingId && existingById.has(v.incomingId) && !matchedExistingIds.has(v.incomingId)) {
      matchedExistingIds.add(v.incomingId)
      return { matchedId: v.incomingId, data: v }
    }
    return { matchedId: undefined, data: v }
  })

  // Secondary match for legacy clients omitting variant.id
  for (const item of assignments) {
    if (item.matchedId) continue
    const lowerName = item.data.name.trim().toLowerCase()
    const matchBySku =
      item.data.sku &&
      existingVariants.find((ev) => !matchedExistingIds.has(ev.id) && ev.sku && ev.sku === item.data.sku)
    const matchByName = existingVariants.find(
      (ev) => !matchedExistingIds.has(ev.id) && ev.name.trim().toLowerCase() === lowerName
    )
    const singleFallback =
      existingVariants.length === 1 && incomingVariants.length === 1 && !matchedExistingIds.has(existingVariants[0].id)
        ? existingVariants[0]
        : undefined
    const found = matchBySku || matchByName || singleFallback
    if (found) {
      matchedExistingIds.add(found.id)
      item.matchedId = found.id
    }
  }

  const removedIds = existingVariants.map((ev) => ev.id).filter((id) => !matchedExistingIds.has(id))
  if (removedIds.length > 0) {
    const orderedRefs = await prisma.orderItem.count({
      where: { productVariantId: { in: removedIds } },
    })
    if (orderedRefs > 0) {
      return {
        ok: false,
        error: "Cannot remove a variant that already has existing orders. Please set its stock to 0 instead.",
      }
    }
  }

  await prisma.$transaction(async (tx) => {
    if (removedIds.length > 0) {
      await tx.productVariant.deleteMany({ where: { id: { in: removedIds } } })
    }
    for (const item of assignments) {
      const nv = item.data
      if (item.matchedId) {
        await tx.productVariant.update({
          where: { id: item.matchedId },
          data: {
            name: nv.name,
            sku: nv.sku,
            price: nv.price,
            discount: nv.discount,
            hasGst: nv.hasGst,
            stock: nv.stock,
            weight: nv.weight,
            height: nv.height,
            width: nv.width,
            depth: nv.depth,
            deliveryDays: nv.deliveryDays,
            images: nv.images,
            attributes: nv.attributes,
            specification: nv.specification,
            details: nv.details,
            returnType: nv.returnType,
            returnDays: nv.returnDays,
            replacementAllowed: nv.replacementAllowed,
          },
        })
      } else {
        await tx.productVariant.create({
          data: {
            productId,
            name: nv.name,
            sku: nv.sku,
            price: nv.price,
            discount: nv.discount,
            hasGst: nv.hasGst,
            stock: nv.stock,
            weight: nv.weight,
            height: nv.height,
            width: nv.width,
            depth: nv.depth,
            deliveryDays: nv.deliveryDays,
            images: nv.images,
            attributes: nv.attributes,
            specification: nv.specification,
            details: nv.details,
            returnType: nv.returnType,
            returnDays: nv.returnDays ?? undefined,
            replacementAllowed: nv.replacementAllowed,
          },
        })
      }
    }
  })

  return { ok: true }
}
