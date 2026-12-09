import crypto from "crypto"
import jwt from "jsonwebtoken"
import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

export type SellerCatalogEntity = "PRODUCT" | "SERVICE" | "FOOD" | "HOTEL"

export interface CatalogItemDeleteInfo {
  id: string
  name: string
  orderCount: number
  reason?: string
}

export interface DeleteParsedRequest {
  ids: string[]
  confirmStep?: number
  confirmationToken?: string
}

const MAX_BULK_DELETE_IDS = 200
const CONFIRM_TOKEN_TTL = "10m"
const DELETE_CONFIRM_PURPOSE = "SELLER_CATALOG_DELETE_STEP2"

const DELETE_CONFIRM_SECRET =
  process.env.NEXTAUTH_SECRET ||
  process.env.MOBILE_JWT_SECRET_KEY ||
  process.env.JWT_SECRET_KEY ||
  "meeem-seller-catalog-delete-secret"

const ENTITY_LABELS: Record<
  SellerCatalogEntity,
  { singular: string; plural: string; orderLabel: string; orderLabelPlural: string }
> = {
  PRODUCT: {
    singular: "product",
    plural: "products",
    orderLabel: "customer order",
    orderLabelPlural: "customer orders",
  },
  SERVICE: {
    singular: "service",
    plural: "services",
    orderLabel: "customer booking/order",
    orderLabelPlural: "customer bookings/orders",
  },
  FOOD: {
    singular: "food item",
    plural: "food items",
    orderLabel: "customer order",
    orderLabelPlural: "customer orders",
  },
  HOTEL: {
    singular: "hotel",
    plural: "hotels",
    orderLabel: "customer booking",
    orderLabelPlural: "customer bookings",
  },
}

interface DeleteConfirmJwtPayload {
  purpose: string
  entity: SellerCatalogEntity
  sellerId: string
  requestedIdsHash: string
  deletableIdsHash: string
  mode: "SINGLE" | "BULK"
}

interface InspectedCatalogRow {
  id: string
  name: string
  slug?: string | null
  orderCount: number
}

function hashIdList(ids: string[]): string {
  const normalized = Array.from(new Set(ids.map((v) => v.trim()).filter(Boolean))).sort()
  return crypto.createHash("sha256").update(normalized.join(",")).digest("hex")
}

function normalizeIds(rawIds: unknown): string[] {
  if (!Array.isArray(rawIds)) return []
  return Array.from(
    new Set(
      rawIds
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim())
        .filter(Boolean)
    )
  )
}

function buildDeletedSlug(rawSlug: string | null | undefined, index: number): string {
  const cleanBase = (rawSlug || "item")
    .replace(/-deleted-\d+(?:-[a-z0-9]+)?$/i, "")
    .slice(0, 120)
  const suffix = crypto.randomBytes(2).toString("hex")
  return `${cleanBase}-deleted-${Date.now()}-${index}-${suffix}`
}

function signDeleteConfirmToken(payload: Omit<DeleteConfirmJwtPayload, "purpose">): string {
  return jwt.sign(
    {
      purpose: DELETE_CONFIRM_PURPOSE,
      ...payload,
    },
    DELETE_CONFIRM_SECRET,
    { expiresIn: CONFIRM_TOKEN_TTL }
  )
}

function verifyDeleteConfirmToken(
  token: string,
  expected: {
    entity: SellerCatalogEntity
    sellerId: string
    idsHash: string
    mode: "SINGLE" | "BULK"
  }
): boolean {
  try {
    const decoded = jwt.verify(token, DELETE_CONFIRM_SECRET) as DeleteConfirmJwtPayload
    if (!decoded || decoded.purpose !== DELETE_CONFIRM_PURPOSE) return false
    if (decoded.entity !== expected.entity) return false
    if (decoded.sellerId !== expected.sellerId) return false
    if (decoded.mode !== expected.mode) return false
    return (
      decoded.requestedIdsHash === expected.idsHash ||
      decoded.deletableIdsHash === expected.idsHash
    )
  } catch {
    return false
  }
}

function formatBlockedList(entity: SellerCatalogEntity, items: CatalogItemDeleteInfo[]): string {
  const labels = ENTITY_LABELS[entity]
  const preview = items
    .slice(0, 5)
    .map(
      (i) =>
        `${i.name} (${i.orderCount} ${i.orderCount === 1 ? labels.orderLabel : labels.orderLabelPlural})`
    )
    .join(", ")
  return items.length > 5 ? `${preview}, and ${items.length - 5} more` : preview
}

async function inspectCatalogItems(
  entity: SellerCatalogEntity,
  sellerId: string,
  ids: string[]
): Promise<InspectedCatalogRow[]> {
  if (ids.length === 0) return []

  switch (entity) {
    case "PRODUCT": {
      const rows = await prisma.product.findMany({
        where: { id: { in: ids }, sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { orderItems: true } },
          variants: { select: { _count: { select: { orderItems: true } } } },
        },
      })
      return rows.map((p) => {
        const variantOrders = p.variants.reduce((sum, v) => sum + v._count.orderItems, 0)
        return {
          id: p.id,
          name: p.name,
          slug: p.slug,
          orderCount: Math.max(p._count.orderItems, variantOrders),
        }
      })
    }

    case "SERVICE": {
      const rows = await prisma.service.findMany({
        where: { id: { in: ids }, sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { orderItems: true } },
        },
      })
      return rows.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        orderCount: s._count.orderItems,
      }))
    }

    case "FOOD": {
      const rows = await prisma.foodItem.findMany({
        where: { id: { in: ids }, restaurantSellerId: sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          _count: { select: { orderItems: true } },
        },
      })
      return rows.map((f) => ({
        id: f.id,
        name: f.name,
        orderCount: f._count.orderItems,
      }))
    }

    case "HOTEL": {
      const rows = await prisma.hotel.findMany({
        where: { id: { in: ids }, hotelSellerId: sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          _count: { select: { bookings: true } },
          rooms: { select: { _count: { select: { bookings: true } } } },
        },
      })
      return rows.map((h) => {
        const roomBookings = h.rooms.reduce((sum, r) => sum + r._count.bookings, 0)
        return {
          id: h.id,
          name: h.name,
          orderCount: Math.max(h._count.bookings, roomBookings),
        }
      })
    }
  }
}

async function performSoftDeleteInTx(
  entity: SellerCatalogEntity,
  sellerId: string,
  idsToDelete: string[]
): Promise<{
  deleted: CatalogItemDeleteInfo[]
  skippedDuringRace: CatalogItemDeleteInfo[]
}> {
  if (idsToDelete.length === 0) {
    return { deleted: [], skippedDuringRace: [] }
  }

  return await prisma.$transaction(async (tx) => {
    const labels = ENTITY_LABELS[entity]
    let liveRows: InspectedCatalogRow[] = []

    if (entity === "PRODUCT") {
      const rows = await tx.product.findMany({
        where: { id: { in: idsToDelete }, sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { orderItems: true } },
          variants: { select: { _count: { select: { orderItems: true } } } },
        },
      })
      liveRows = rows.map((p) => ({
        id: p.id,
        name: p.name,
        slug: p.slug,
        orderCount: Math.max(
          p._count.orderItems,
          p.variants.reduce((sum, v) => sum + v._count.orderItems, 0)
        ),
      }))
    } else if (entity === "SERVICE") {
      const rows = await tx.service.findMany({
        where: { id: { in: idsToDelete }, sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { orderItems: true } },
        },
      })
      liveRows = rows.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        orderCount: s._count.orderItems,
      }))
    } else if (entity === "FOOD") {
      const rows = await tx.foodItem.findMany({
        where: { id: { in: idsToDelete }, restaurantSellerId: sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          _count: { select: { orderItems: true } },
        },
      })
      liveRows = rows.map((f) => ({
        id: f.id,
        name: f.name,
        orderCount: f._count.orderItems,
      }))
    } else if (entity === "HOTEL") {
      const rows = await tx.hotel.findMany({
        where: { id: { in: idsToDelete }, hotelSellerId: sellerId, isDeleted: false },
        select: {
          id: true,
          name: true,
          _count: { select: { bookings: true } },
          rooms: { select: { _count: { select: { bookings: true } } } },
        },
      })
      liveRows = rows.map((h) => ({
        id: h.id,
        name: h.name,
        orderCount: Math.max(
          h._count.bookings,
          h.rooms.reduce((sum, r) => sum + r._count.bookings, 0)
        ),
      }))
    }

    const deletableRows = liveRows.filter((r) => r.orderCount === 0)
    const skippedDuringRace: CatalogItemDeleteInfo[] = liveRows
      .filter((r) => r.orderCount > 0)
      .map((r) => ({
        id: r.id,
        name: r.name,
        orderCount: r.orderCount,
        reason: `Has ${r.orderCount} ${r.orderCount === 1 ? labels.orderLabel : labels.orderLabelPlural}`,
      }))

    const deletableIds = deletableRows.map((r) => r.id)
    if (deletableIds.length > 0) {
      if (entity === "PRODUCT") {
        for (let i = 0; i < deletableRows.length; i++) {
          const row = deletableRows[i]
          await tx.product.update({
            where: { id: row.id },
            data: {
              isDeleted: true,
              isActive: false,
              slug: buildDeletedSlug(row.slug, i),
            },
          })
        }
        await tx.sellerAd.updateMany({
          where: {
            productId: { in: deletableIds },
            status: { in: ["ACTIVE", "PENDING_APPROVAL"] },
          },
          data: { status: "PAUSED" },
        })
      } else if (entity === "SERVICE") {
        for (let i = 0; i < deletableRows.length; i++) {
          const row = deletableRows[i]
          await tx.service.update({
            where: { id: row.id },
            data: {
              isDeleted: true,
              isActive: false,
              slug: buildDeletedSlug(row.slug, i),
            },
          })
        }
        await tx.sellerAd.updateMany({
          where: {
            serviceId: { in: deletableIds },
            status: { in: ["ACTIVE", "PENDING_APPROVAL"] },
          },
          data: { status: "PAUSED" },
        })
      } else if (entity === "FOOD") {
        await tx.foodItem.updateMany({
          where: {
            id: { in: deletableIds },
            restaurantSellerId: sellerId,
            isDeleted: false,
          },
          data: {
            isDeleted: true,
            isActive: false,
          },
        })
        await tx.sellerAd.updateMany({
          where: {
            foodItemId: { in: deletableIds },
            status: { in: ["ACTIVE", "PENDING_APPROVAL"] },
          },
          data: { status: "PAUSED" },
        })
      } else if (entity === "HOTEL") {
        await tx.hotel.updateMany({
          where: {
            id: { in: deletableIds },
            hotelSellerId: sellerId,
            isDeleted: false,
          },
          data: {
            isDeleted: true,
            isActive: false,
          },
        })
        await tx.room.updateMany({
          where: {
            hotelId: { in: deletableIds },
            isDeleted: false,
          },
          data: {
            isDeleted: true,
            isActive: false,
          },
        })
        await tx.sellerAd.updateMany({
          where: {
            hotelId: { in: deletableIds },
            status: { in: ["ACTIVE", "PENDING_APPROVAL"] },
          },
          data: { status: "PAUSED" },
        })
      }
    }

    return {
      deleted: deletableRows.map((r) => ({ id: r.id, name: r.name, orderCount: 0 })),
      skippedDuringRace,
    }
  })
}

export async function parseDeleteRequestPayload(
  request: NextRequest,
  fixedSingleId?: string
): Promise<DeleteParsedRequest> {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const sp = request.nextUrl.searchParams

  let ids = fixedSingleId ? [fixedSingleId] : normalizeIds(body?.ids)
  if (!fixedSingleId && ids.length === 0) {
    const queryIds = sp.get("ids")
    if (queryIds) {
      ids = normalizeIds(queryIds.split(","))
    }
  }

  const rawStep = body?.confirmStep ?? sp.get("confirmStep")
  const parsedStep =
    rawStep !== undefined && rawStep !== null && String(rawStep).trim() !== ""
      ? Number(rawStep)
      : undefined
  const confirmStep = Number.isFinite(parsedStep) ? parsedStep : undefined

  const rawToken = body?.confirmationToken ?? sp.get("confirmationToken")
  const confirmationToken =
    typeof rawToken === "string" && rawToken.trim() ? rawToken.trim() : undefined

  return { ids, confirmStep, confirmationToken }
}

/**
 * Shared 2-step soft-delete executor for Product, Service, Food, and Hotel across Web & Mobile APIs.
 * - Rejects suspended sellers.
 * - Never deletes any item that has 1+ customer orders/bookings.
 * - Strictly enforces Step 1 (preview + signed token) -> Step 2 (confirm + token) for BOTH bulk and single deletes.
 * - Auto-pauses active/pending ads linked to deleted items.
 */
export async function handleSellerCatalogDelete(params: {
  entity: SellerCatalogEntity
  sellerId: string
  ids: string[]
  confirmStep?: number
  confirmationToken?: string
  isSingle?: boolean
  isSuspended?: boolean
}) {
  const {
    entity,
    sellerId,
    ids,
    confirmStep,
    confirmationToken,
    isSingle = false,
    isSuspended = false,
  } = params
  const labels = ENTITY_LABELS[entity]

  if (isSuspended) {
    return NextResponse.json(
      {
        success: false,
        error: "Your seller account has been suspended. Catalog deletions are disabled.",
      },
      { status: 403 }
    )
  }

  const uniqueIds = normalizeIds(ids)

  if (uniqueIds.length === 0) {
    return NextResponse.json(
      { success: false, error: `No ${labels.singular} IDs provided.` },
      { status: 400 }
    )
  }

  if (uniqueIds.length > MAX_BULK_DELETE_IDS) {
    return NextResponse.json(
      {
        success: false,
        error: `You can delete at most ${MAX_BULK_DELETE_IDS} ${labels.plural} at once.`,
      },
      { status: 400 }
    )
  }

  const foundRows = await inspectCatalogItems(entity, sellerId, uniqueIds)
  if (isSingle && foundRows.length === 0) {
    const labelCap = labels.singular.charAt(0).toUpperCase() + labels.singular.slice(1)
    return NextResponse.json(
      { success: false, error: `${labelCap} not found.` },
      { status: 404 }
    )
  }

  const foundSet = new Set(foundRows.map((r) => r.id))
  const notFoundIds = uniqueIds.filter((id) => !foundSet.has(id))

  const deletableItems: CatalogItemDeleteInfo[] = foundRows
    .filter((r) => r.orderCount === 0)
    .map((r) => ({ id: r.id, name: r.name, orderCount: 0 }))

  const blockedItems: CatalogItemDeleteInfo[] = foundRows
    .filter((r) => r.orderCount > 0)
    .map((r) => ({
      id: r.id,
      name: r.name,
      orderCount: r.orderCount,
      reason: `Has ${r.orderCount} ${r.orderCount === 1 ? labels.orderLabel : labels.orderLabelPlural}`,
    }))

  const mode: "SINGLE" | "BULK" = isSingle ? "SINGLE" : "BULK"
  const requestedIdsHash = hashIdList(uniqueIds)

  // Single-item immediate order guard
  if (isSingle && blockedItems.length > 0) {
    const blocked = blockedItems[0]
    const msg = `Cannot delete "${blocked.name}" because ${blocked.orderCount} ${
      blocked.orderCount === 1 ? labels.orderLabel : labels.orderLabelPlural
    } exist for this ${labels.singular}. You can mark it inactive instead.`
    return NextResponse.json(
      {
        success: false,
        canDelete: false,
        requiresSecondConfirmation: false,
        error: msg,
        message: msg,
        summary: {
          requestedCount: 1,
          deletableCount: 0,
          blockedCount: 1,
          notFoundCount: 0,
        },
        deletableItems: [],
        blockedItems,
        skippedItems: blockedItems,
      },
      { status: 409 }
    )
  }

  // Should we run Step 2 or Step 1? (Enforce 2-step token confirmation for both bulk and single deletes)
  const wantsStep2 = confirmStep === 2

  if (!wantsStep2) {
    // STEP 1: Preview & First Confirmation Check (no DB mutations)
    if (foundRows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: `None of the selected ${labels.plural} were found or they are already deleted.`,
        },
        { status: 404 }
      )
    }

    if (deletableItems.length === 0) {
      const blockedSummary = formatBlockedList(entity, blockedItems)
      const msg =
        blockedItems.length === 1
          ? `Cannot delete "${blockedItems[0].name}" because ${blockedItems[0].orderCount} ${
              blockedItems[0].orderCount === 1 ? labels.orderLabel : labels.orderLabelPlural
            } exist.`
          : `None of the ${blockedItems.length} selected ${labels.plural} can be deleted because customer orders exist for all of them: ${blockedSummary}.`

      return NextResponse.json(
        {
          success: false,
          confirmStep: 1,
          canDelete: false,
          requiresSecondConfirmation: false,
          error: msg,
          message: msg,
          summary: {
            requestedCount: uniqueIds.length,
            deletableCount: 0,
            blockedCount: blockedItems.length,
            notFoundCount: notFoundIds.length,
          },
          deletableItems: [],
          blockedItems,
          skippedItems: blockedItems,
          notFoundIds,
        },
        { status: 409 }
      )
    }

    const deletableIdsHash = hashIdList(deletableItems.map((i) => i.id))
    const issuedToken = signDeleteConfirmToken({
      entity,
      sellerId,
      requestedIdsHash,
      deletableIdsHash,
      mode,
    })

    const noun = deletableItems.length === 1 ? labels.singular : labels.plural
    const previewMsg =
      blockedItems.length > 0
        ? `${deletableItems.length} ${noun} can be deleted. ${blockedItems.length} ${
            blockedItems.length === 1 ? labels.singular : labels.plural
          } have customer orders and will NOT be deleted (${formatBlockedList(entity, blockedItems)}). Complete second confirmation to proceed.`
        : `${deletableItems.length} ${noun} ready for soft deletion. Please complete the second confirmation to proceed.`

    return NextResponse.json({
      success: true,
      confirmStep: 1,
      canDelete: true,
      requiresSecondConfirmation: true,
      confirmationToken: issuedToken,
      message: previewMsg,
      summary: {
        requestedCount: uniqueIds.length,
        deletableCount: deletableItems.length,
        blockedCount: blockedItems.length,
        notFoundCount: notFoundIds.length,
      },
      deletableItems,
      blockedItems,
      skippedItems: blockedItems,
      notFoundIds,
      data: {
        confirmStep: 1,
        requiresSecondConfirmation: true,
        confirmationToken: issuedToken,
        summary: {
          requestedCount: uniqueIds.length,
          deletableCount: deletableItems.length,
          blockedCount: blockedItems.length,
          notFoundCount: notFoundIds.length,
        },
        deletableItems,
        blockedItems,
      },
    })
  }

  // STEP 2 (or legacy single delete without confirmStep)
  if (wantsStep2) {
    if (!confirmationToken) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Second confirmation token is required. Please perform step 1 confirmation first.",
          requiresSecondConfirmation: true,
        },
        { status: 400 }
      )
    }
    const tokenOk = verifyDeleteConfirmToken(confirmationToken, {
      entity,
      sellerId,
      idsHash: requestedIdsHash,
      mode,
    })
    if (!tokenOk) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Confirmation token is invalid or expired. Please restart confirmation from step 1.",
          requiresSecondConfirmation: true,
        },
        { status: 400 }
      )
    }
  }

  if (deletableItems.length === 0) {
    const blockedSummary = formatBlockedList(entity, blockedItems)
    const msg = `No ${labels.plural} were deleted because customer orders exist for the selected item(s): ${blockedSummary}.`
    return NextResponse.json(
      {
        success: false,
        error: msg,
        message: msg,
        count: 0,
        deletedCount: 0,
        skippedCount: blockedItems.length,
        deletableItems: [],
        deletedItems: [],
        blockedItems,
        skippedItems: blockedItems,
      },
      { status: 409 }
    )
  }

  // Transactional soft delete with live race-condition re-check of customer orders
  const txRes = await performSoftDeleteInTx(
    entity,
    sellerId,
    deletableItems.map((i) => i.id)
  )

  const allSkipped = [...blockedItems, ...txRes.skippedDuringRace]
  const deleted = txRes.deleted

  if (deleted.length === 0) {
    const blockedSummary = formatBlockedList(entity, allSkipped)
    const msg = `No ${labels.plural} were deleted because customer orders exist for all selected item(s): ${blockedSummary}.`
    return NextResponse.json(
      {
        success: false,
        error: msg,
        message: msg,
        count: 0,
        deletedCount: 0,
        skippedCount: allSkipped.length,
        deletableItems: [],
        deletedItems: [],
        blockedItems: allSkipped,
        skippedItems: allSkipped,
      },
      { status: 409 }
    )
  }

  const deletedNoun = deleted.length === 1 ? labels.singular : labels.plural
  const skippedNoun = allSkipped.length === 1 ? labels.singular : labels.plural
  const finalMessage =
    allSkipped.length > 0
      ? `Successfully deleted ${deleted.length} ${deletedNoun}. ${allSkipped.length} ${skippedNoun} could not be deleted because customer orders exist: ${formatBlockedList(
          entity,
          allSkipped
        )}.`
      : `Successfully deleted ${deleted.length} ${deletedNoun}.`

  return NextResponse.json({
    success: true,
    confirmStep: 2,
    message: finalMessage,
    count: deleted.length,
    deletedCount: deleted.length,
    skippedCount: allSkipped.length,
    deletedItems: deleted,
    skippedItems: allSkipped,
    blockedItems: allSkipped,
    notFoundIds,
    data: {
      count: deleted.length,
      deletedCount: deleted.length,
      skippedCount: allSkipped.length,
      deletedItems: deleted,
      skippedItems: allSkipped,
      blockedItems: allSkipped,
    },
  })
}
