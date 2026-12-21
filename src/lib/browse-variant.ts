import { ReturnPolicyType } from "@prisma/client"

export type BrowseVariantCandidate = {
  id?: string
  price: number
  discount: number
  stock: number
  returnType?: ReturnPolicyType
  returnDays?: number | null
  attributes?: unknown
  weight?: number | null
  height?: number | null
  width?: number | null
  depth?: number | null
  deliveryDays?: number | null
}

/**
 * Selects a representative variant for browse/listing cards:
 * prefers in-stock variants, then highest discount percentage, then lowest final price.
 * Also aggregates total stock across all variants.
 */
export function pickRepresentativeBrowseVariant<T extends BrowseVariantCandidate>(variants: T[]): {
  variant: T | undefined
  totalStock: number
  discountPercent: number
} {
  if (!variants || variants.length === 0) {
    return { variant: undefined, totalStock: 0, discountPercent: 0 }
  }

  const totalStock = variants.reduce((sum, item) => sum + Math.max(0, item.stock ?? 0), 0)
  const inStock = variants.filter((item) => (item.stock ?? 0) > 0)
  const pool = inStock.length > 0 ? inStock : variants

  let best = pool[0]
  let bestPct = best.discount > 0 && best.price > 0 ? Math.round((best.discount / best.price) * 100) : 0
  let bestFinal = Math.max(0, best.price - (best.discount ?? 0))

  for (let i = 1; i < pool.length; i++) {
    const cand = pool[i]
    const pct = cand.discount > 0 && cand.price > 0 ? Math.round((cand.discount / cand.price) * 100) : 0
    const final = Math.max(0, cand.price - (cand.discount ?? 0))
    if (pct > bestPct || (pct === bestPct && final < bestFinal)) {
      best = cand
      bestPct = pct
      bestFinal = final
    }
  }

  return { variant: best, totalStock, discountPercent: bestPct }
}
