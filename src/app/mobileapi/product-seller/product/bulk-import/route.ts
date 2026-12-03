import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { verifyMobileAuth } from "@/lib/mobile-auth-server"
import { checkProductLimit } from "@/lib/subscriptions"
import { parseBulkFile, parseVariantAttributes, type BulkDataRow } from "@/lib/product-seller-bulk-import-parse"
import { getSmartFallbackDimensions } from "@/lib/ai-dimensions"
import { startBulkAIDimensionJob, collectMissingBulkAiItems, type MissingDimensionFields } from "@/lib/bulk-ai-dimension-queue"
import {
  parseVariantInput,
  slugFromName,
  uniqueSlugSuffix,
  type NormalizedVariant,
  type VariantInput,
} from "@/lib/product-seller-product-payload"

export const dynamic = "force-dynamic"

const MAX_DATA_ROWS = 500
const MAX_FILE_BYTES = 8 * 1024 * 1024

function parseImageList(s: string): string[] {
  if (!s?.trim()) return []
  return s.split(/[\n|]+/).map((x) => x.trim()).filter(Boolean)
}

function parseCleanNumber(val: string | number | undefined | null): number {
  if (val == null) return NaN
  const s = String(val).replace(/,/g, "").replace(/[^0-9.-]/g, "").trim()
  return s ? Number(s) : NaN
}

function parseBoolTri(s: string): boolean | undefined {
  const t = s.trim().toLowerCase()
  if (!t) return undefined
  if (["y", "yes", "true", "1"].includes(t)) return true
  if (["n", "no", "false", "0"].includes(t)) return false
  return undefined
}

function parseReplacementTrue(s: string): boolean {
  const t = s.trim().toLowerCase()
  return ["y", "yes", "true", "1"].includes(t)
}

function parseAttributesJson(s: string, excelRow: number): { ok: true; attrs: Record<string, string> } | { ok: false; error: string } {
  return parseVariantAttributes(s, excelRow)
}

function levenshteinDistance(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0)
  )
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        matrix[i][j] = matrix[i - 1][j - 1]
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        )
      }
    }
  }
  return matrix[a.length][b.length]
}

function findBestCategoryMatch<T extends { id: string; name: string }>(input: string, categories: T[]): T | null {
  const cleanInput = input.trim().toLowerCase()
  if (!cleanInput) return null

  // 1. Exact match (case-insensitive)
  const bestMatch = categories.find((c) => c.name.toLowerCase() === cleanInput)
  if (bestMatch) return bestMatch

  // 2. Starts-with or includes match
  const matches = categories.filter((c) => {
    const name = c.name.toLowerCase()
    return name.includes(cleanInput) || cleanInput.includes(name)
  })
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    const startsWithMatch = matches.find((c) => c.name.toLowerCase().startsWith(cleanInput))
    if (startsWithMatch) return startsWithMatch
    return matches[0]
  }

  // 3. Levenshtein distance
  let minDistance = Infinity
  let closest: T | null = null
  for (const cat of categories) {
    const dist = levenshteinDistance(cleanInput, cat.name.toLowerCase())
    if (dist < minDistance) {
      minDistance = dist
      closest = cat
    }
  }
  if (closest && minDistance < Math.max(cleanInput.length, closest.name.length) * 0.6) {
    return closest
  }

  return null
}

function groupKey(row: BulkDataRow): string {
  const pn = row.cells.product_name?.trim().toLowerCase()
  if (pn) return `name:${pn}`
  return `single:${row.excelRow}`
}

type PreparedProduct = {
  categoryId: string
  name: string
  description: string | null
  images: string[]
  subcategoryId: string | null
  condition: string
  deliveryChargePerKm: number
  variants: NormalizedVariant[]
  missingDimensions: MissingDimensionFields[]
}

/**
 * POST /mobileapi/product-seller/product/bulk-import
 * Import products & variants in bulk from an uploaded Excel (.xlsx) or CSV file.
 */
export async function POST(request: NextRequest) {
  const auth = await verifyMobileAuth(request, UserRole.SELLER_PRODUCT)
  if (!auth.success) return auth.errorResponse

  const seller = await prisma.seller.findUnique({
    where: { id: auth.seller.id },
    include: {
      selectedCategories: {
        where: { isActive: true },
        select: { id: true, name: true, weightMandatory: true },
      },
    },
  })

  if (!seller) {
    return NextResponse.json({ success: false, error: "Seller profile not found" }, { status: 404 })
  }
  if (!seller.isApproved) {
    return NextResponse.json(
      { success: false, error: "Your seller account is pending approval." },
      { status: 403 }
    )
  }
  if (seller.isSuspended) {
    return NextResponse.json(
      { success: false, error: "Your seller account has been suspended." },
      { status: 403 }
    )
  }

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json(
      { success: false, error: "Expected multipart/form-data with a 'file' field." },
      { status: 400 }
    )
  }

  const file = formData.get("file")
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { success: false, error: "Please upload a valid .csv or .xlsx file." },
      { status: 400 }
    )
  }
  if (file.size > MAX_FILE_BYTES) {
    return NextResponse.json(
      { success: false, error: "File too large (max 8 MB allowed)." },
      { status: 400 }
    )
  }

  const buf = Buffer.from(await file.arrayBuffer())
  const { rows, sheetErrors } = parseBulkFile(buf, file.name)
  const errors: string[] = [...sheetErrors]

  if (rows.length > MAX_DATA_ROWS) {
    return NextResponse.json(
      {
        success: false,
        error: `Too many data rows (maximum ${MAX_DATA_ROWS} allowed).`,
        errors,
      },
      { status: 400 }
    )
  }

  if (rows.length > 0) {
    const hasVariantName = rows.some((r) => (r.cells.variant_name ?? "").trim() !== "")
    if (!hasVariantName) {
      errors.push(
        "No variant data found: at least one row must include variant_name, price, and stock (variant columns are required)."
      )
    }
  }

  if (rows.length === 0) {
    if (errors.length === 0) {
      errors.push("No data rows found. Add at least one product row below the header, with category and variant fields.")
    }
    return NextResponse.json({ success: false, error: "Import failed", errors }, { status: 400 })
  }

  if (errors.length > 0) {
    return NextResponse.json(
      { success: false, error: "Import validation failed", errors: [...new Set(errors)] },
      { status: 400 }
    )
  }

  const groupMap = new Map<string, BulkDataRow[]>()
  for (const row of rows) {
    const k = groupKey(row)
    const list = groupMap.get(k)
    if (list) list.push(row)
    else groupMap.set(k, [row])
  }

  const prepared: PreparedProduct[] = []

  for (const [, groupRows] of groupMap) {
    const errBeforeGroup = errors.length
    const sorted = [...groupRows].sort((a, b) => a.excelRow - b.excelRow)
    const rowNums = sorted.map((r) => r.excelRow).join(", ")

    let productName = ""
    let brand: string | null = null
    let description: string | null = null
    const categoryStrings = new Set<string>()
    let nameConflict = false

    for (const r of sorted) {
      const c = r.cells
      const pn = (c.product_name ?? "").trim()
      if (pn) {
        if (!productName) productName = pn
        else if (pn.toLowerCase() !== productName.toLowerCase()) {
          errors.push(`Rows ${rowNums}: conflicting product_name for the same product group`)
          nameConflict = true
        }
      }

      const br = (c.brand ?? "").trim()
      if (br && !brand) {
        brand = br
      }

      const catText = (c.category ?? "").trim()
      if (catText) categoryStrings.add(catText)

      const desc = (c.product_description ?? "").trim()
      if (desc && !description && !desc.startsWith("http://") && !desc.startsWith("https://")) {
        description = desc
      }
    }

    // Delivery charge per km is deprecated as shipping is now calculated based on dimension, zone, and weight
    const deliveryChargePerKm = 0

    if (nameConflict) continue

    if (!productName) {
      errors.push(`Row ${sorted[0].excelRow}: product_name is required`)
      continue
    }

    if (categoryStrings.size === 0) {
      errors.push(`Product "${productName}" (rows ${rowNums}): category is required for each product group`)
      continue
    }
    if (categoryStrings.size > 1) {
      errors.push(
        `Product "${productName}" (rows ${rowNums}): all rows with the same product name must use the same category. Found: ${[...categoryStrings].join(", ")}`
      )
      continue
    }

    const inputCategoryText = [...categoryStrings][0]
    let matchedCategory = findBestCategoryMatch(inputCategoryText, seller.selectedCategories)

    if (!matchedCategory) {
      // 1. Try to match globally from all active categories in database
      const allActiveCategories = await prisma.category.findMany({
        where: { isActive: true },
        select: { id: true, name: true, weightMandatory: true },
      })
      const globalMatchedCategory = findBestCategoryMatch(inputCategoryText, allActiveCategories)

      if (globalMatchedCategory) {
        // Connect the existing global category to this seller
        await prisma.seller.update({
          where: { id: seller.id },
          data: {
            selectedCategories: {
              connect: { id: globalMatchedCategory.id },
            },
          },
        })
        seller.selectedCategories.push(globalMatchedCategory)
        matchedCategory = globalMatchedCategory
      } else {
        // 2. Create a brand new category
        const cleanName = inputCategoryText.trim().replace(/\b\w/g, (c) => c.toUpperCase())
        const cleanSlug = `${slugFromName(cleanName)}-${uniqueSlugSuffix()}`

        // Find the first available image of the product from the excel sheet
        let firstCategoryImg: string | null = null
        for (const r of sorted) {
          const c = r.cells
          let imgs = parseImageList(c.product_variant_images ?? "")
          if (!imgs.length) {
            const pDesc = (c.product_description ?? "").trim()
            if (pDesc.startsWith("http://") || pDesc.startsWith("https://")) {
              imgs = parseImageList(pDesc)
            }
          }
          if (imgs.length > 0 && imgs[0]) {
            firstCategoryImg = imgs[0]
            break
          }
        }

        // Fallback: search across all rows in the file belonging to this category
        if (!firstCategoryImg) {
          for (const r of rows) {
            const catCell = (r.cells.category ?? "").trim().toLowerCase()
            if (catCell === inputCategoryText.trim().toLowerCase()) {
              let imgs = parseImageList(r.cells.product_variant_images ?? "")
              if (!imgs.length) {
                const pDesc = (r.cells.product_description ?? "").trim()
                if (pDesc.startsWith("http://") || pDesc.startsWith("https://")) {
                  imgs = parseImageList(pDesc)
                }
              }
              if (imgs.length > 0 && imgs[0]) {
                firstCategoryImg = imgs[0]
                break
              }
            }
          }
        }

        const existingByName = await prisma.category.findFirst({
          where: { name: { equals: cleanName, mode: "insensitive" } },
          select: { id: true, name: true, weightMandatory: true, image: true, isActive: true },
        })

        if (existingByName) {
          await prisma.seller.update({
            where: { id: seller.id },
            data: {
              selectedCategories: { connect: { id: existingByName.id } },
            },
          })
          if (!existingByName.isActive || (!existingByName.image && firstCategoryImg)) {
            await prisma.category.update({
              where: { id: existingByName.id },
              data: {
                isActive: true,
                ...(firstCategoryImg && !existingByName.image ? { image: firstCategoryImg, mobileIcon: firstCategoryImg } : {}),
              },
            })
          }
          seller.selectedCategories.push(existingByName)
          matchedCategory = existingByName
        } else {
          const newCategory = await prisma.category.create({
            data: {
              name: cleanName,
              slug: cleanSlug,
              description: `Auto-created category via bulk upload.`,
              image: firstCategoryImg || null,
              mobileIcon: firstCategoryImg || null,
              isActive: true,
              sellers: {
                connect: { id: seller.id },
              },
            },
            select: { id: true, name: true, weightMandatory: true },
          })

          seller.selectedCategories.push(newCategory)
          matchedCategory = newCategory
        }
      }
    }

    const groupCategoryId = matchedCategory.id
    const subcategoryId: string | null = null

    const firstValidCondition = sorted.find((r) => (r.cells.condition ?? "").trim())?.cells.condition?.trim().toUpperCase()
    const condition = firstValidCondition === "USED" ? "USED" : "NEW"

    const variants: NormalizedVariant[] = []
    const missingDimensions: MissingDimensionFields[] = []
    for (const r of sorted) {
      const c = r.cells
      const vName = (c.variant_name ?? "").trim()
      if (!vName) {
        errors.push(`Row ${r.excelRow}: variant_name is required`)
        continue
      }

      const price = parseCleanNumber(c.price)
      const stock = parseCleanNumber(c.stock)
      const discount = c.discount !== undefined && String(c.discount).trim() !== "" ? parseCleanNumber(c.discount) : 0

      const gstTri = parseBoolTri(c.gst_applicable ?? "")
      const hasGst = gstTri === undefined ? true : gstTri

      const returnType =
        (c.return_policy ?? "").trim().toUpperCase() === "RETURNABLE" ? "RETURNABLE" : "NON_RETURNABLE"
      const returnDaysRaw = parseCleanNumber(c.return_limit_days)
      const returnDays =
        returnType === "RETURNABLE" && !isNaN(returnDaysRaw) && returnDaysRaw > 0
          ? Math.floor(returnDaysRaw)
          : undefined

      const replacementAllowed = returnType === "RETURNABLE" && parseReplacementTrue(c.replacement_allowed ?? "")

      const attrParsed = parseAttributesJson(c.variant_details ?? "", r.excelRow)
      if (!attrParsed.ok) {
        errors.push(attrParsed.error)
        continue
      }

      const smartFallback = getSmartFallbackDimensions(productName)
      const weightRaw = parseCleanNumber(c.weight)
      const missingWeight = isNaN(weightRaw) || weightRaw <= 0
      const weight = !missingWeight ? weightRaw : smartFallback.weight
      const heightRaw = parseCleanNumber(c.height)
      const missingHeight = isNaN(heightRaw) || heightRaw <= 0
      const height = !missingHeight ? heightRaw : smartFallback.height
      const widthRaw = parseCleanNumber(c.width)
      const missingWidth = isNaN(widthRaw) || widthRaw <= 0
      const width = !missingWidth ? widthRaw : smartFallback.width
      const depthRaw = parseCleanNumber(c.depth)
      const missingDepth = isNaN(depthRaw) || depthRaw <= 0
      const depth = !missingDepth ? depthRaw : smartFallback.depth

      let images = parseImageList(c.product_variant_images ?? "")
      if (!images.length) {
        const pDesc = (c.product_description ?? "").trim()
        if (pDesc.startsWith("http://") || pDesc.startsWith("https://")) {
          images = parseImageList(pDesc)
        }
      }

      const mergedAttrs = {
        ...attrParsed.attrs,
        ...(brand ? { brand } : {}),
      }

      const deliveryDaysRaw = parseCleanNumber(c.delivery_days)
      const deliveryDays = !isNaN(deliveryDaysRaw) && deliveryDaysRaw > 0 ? Math.floor(deliveryDaysRaw) : 7

      const vInput: VariantInput = {
        name: vName,
        price,
        stock,
        discount,
        sku: (c.sku_code ?? "").trim() || undefined,
        weight,
        height,
        width,
        depth,
        hasGst,
        images,
        attributes: Object.keys(mergedAttrs).length ? mergedAttrs : undefined,
        specification: (c.specifications ?? "").trim() || undefined,
        details: (c.additional_details ?? "").trim() || undefined,
        returnType,
        returnDays,
        replacementAllowed,
        deliveryDays,
      }

      const parsed = parseVariantInput(vInput, variants.length)
      if (!parsed.ok) {
        errors.push(`Row ${r.excelRow}: ${parsed.error}`)
        continue
      }

      const isWeightMandatory = matchedCategory?.weightMandatory ?? false
      if (isWeightMandatory && (parsed.variant.weight === null || parsed.variant.weight <= 0)) {
        errors.push(`Row ${r.excelRow}: weight is mandatory for category ${matchedCategory?.name || ""}`)
        continue
      }

      variants.push(parsed.variant)
      missingDimensions.push({
        weight: missingWeight,
        height: missingHeight,
        width: missingWidth,
        depth: missingDepth,
      })
    }

    if (errors.length > errBeforeGroup) continue

    if (variants.length === 0) {
      errors.push(`Product "${productName}" (rows ${rowNums}): no valid variants`)
      continue
    }

    const firstVarImages = (Array.isArray(variants[0]?.images) ? variants[0].images : []) as string[]
    const masterImages = firstVarImages.length ? [firstVarImages[0]] : []

    prepared.push({
      categoryId: groupCategoryId,
      name: productName,
      description,
      images: masterImages,
      subcategoryId,
      condition,
      deliveryChargePerKm,
      variants,
      missingDimensions,
    })
  }

  if (errors.length > 0) {
    return NextResponse.json(
      { success: false, error: "Import validation failed", errors: [...new Set(errors)] },
      { status: 400 }
    )
  }

  if (prepared.length === 0) {
    return NextResponse.json({ success: false, error: "Nothing to import" }, { status: 400 })
  }

  const limitCheck = await checkProductLimit(seller.id)
  if (!limitCheck.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: `Product limit reached. Plan allows ${limitCheck.limit}. Upgrade to add more.`,
      },
      { status: 403 }
    )
  }
  if (limitCheck.limit != null && limitCheck.current + prepared.length > limitCheck.limit) {
    return NextResponse.json(
      {
        success: false,
        error: `This import would create ${prepared.length} products but your plan allows ${limitCheck.limit} total (${limitCheck.current} in use).`,
      },
      { status: 403 }
    )
  }

  try {
    const created = await prisma.$transaction(
      prepared.map((p) =>
        prisma.product.create({
          data: {
            sellerId: seller.id,
            categoryId: p.categoryId,
            subcategoryId: p.subcategoryId,
            name: p.name,
            slug: `${slugFromName(p.name)}-${uniqueSlugSuffix()}`,
            description: p.description,
            condition: p.condition as any,
            deliveryChargePerKm: p.deliveryChargePerKm,
            images: (p.images.length ? p.images : []) as object,
            variants: {
              create: p.variants.map((v) => ({
                name: v.name,
                sku: v.sku,
                price: v.price,
                discount: v.discount,
                hasGst: v.hasGst,
                stock: v.stock,
                weight: v.weight,
                height: v.height,
                width: v.width,
                depth: v.depth,
                images: v.images,
                attributes: v.attributes,
                specification: v.specification,
                details: v.details,
                returnType: v.returnType,
                returnDays: v.returnDays ?? undefined,
                replacementAllowed: v.replacementAllowed,
                deliveryDays: v.deliveryDays ?? 7,
              })),
            },
          } as any,
          select: {
            id: true,
            name: true,
            variants: {
              select: { id: true, name: true, images: true },
            },
          },
        })
      )
    )

    const itemsToEnrich = collectMissingBulkAiItems(created, prepared)
    const jobId = startBulkAIDimensionJob(seller.id, itemsToEnrich)
    const variantCount = prepared.reduce((acc, p) => acc + p.variants.length, 0)

    return NextResponse.json({
      success: true,
      ok: true,
      data: {
        createdProducts: created.length,
        createdVariants: variantCount,
        jobId,
      },
      createdProducts: created.length,
      createdVariants: variantCount,
      jobId,
      message: `Successfully imported ${created.length} product(s) with ${variantCount} variant(s).`,
    })
  } catch (e: unknown) {
    const err = e as { code?: string; message?: string }
    if (err.code === "P2002") {
      return NextResponse.json(
        {
          success: false,
          error: "A product slug conflict occurred. Please retry the import.",
          errors: ["A product slug conflict occurred. Please retry the import."],
        },
        { status: 400 }
      )
    }
    console.error("Mobile bulk import error:", e)
    const errMsg = err?.message || String(e || "An unexpected error occurred during import.")
    return NextResponse.json(
      { success: false, error: "Failed to import products", errors: [errMsg] },
      { status: 500 }
    )
  }
}
