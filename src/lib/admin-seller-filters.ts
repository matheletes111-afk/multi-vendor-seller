export type ItemUploadFilter = "ALL" | "UPLOADED" | "NOT_UPLOADED"

/**
 * Filters seller items by whether at least one item has been uploaded or none yet.
 */
export function filterSellersByItemUpload<T extends { itemsCount?: number | null }>(
  sellers: T[],
  itemUpload?: string | null
): T[] {
  const normalized = (itemUpload || "ALL").trim().toUpperCase()
  if (normalized === "UPLOADED") {
    return sellers.filter((s) => (s.itemsCount || 0) > 0)
  }
  if (normalized === "NOT_UPLOADED") {
    return sellers.filter((s) => (s.itemsCount || 0) === 0)
  }
  return sellers
}
