import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { getMobileSellerAuth } from "../../../../_helpers/seller-auth"
import { triggerOrderAutoDispatch } from "@/lib/delivery-dispatch"
import { notifyDeliveryMilestone } from "@/lib/notifications"

/**
 * PATCH /mobileapi/product-seller/orders/[id]/self-delivery
 * Mobile API endpoint to toggle in-house self-delivery on/off for a seller's package in an order.
 *
 * Headers: Authorization: Bearer <sellerToken>
 * Body: { "isSelfDelivery": true | false }
 *
 * Behavior:
 * - When isSelfDelivery = true:
 *   - Updates OrderItem.isSelfDelivery = true for all items belonging to this seller in this order.
 *   - Revokes and cancels any pending OFFERED/ACCEPTED delivery rider assignments.
 *   - Prevents auto-dispatch from notifying external delivery riders.
 *   - Customer delivery charges are credited directly to the seller's account upon delivery.
 * - When isSelfDelivery = false:
 *   - Restores platform rider delivery mode.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const seller = await prisma.seller.findUnique({
    where: { userId: authStatus.userId },
    select: { id: true, store: { select: { name: true } } },
  })

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const { id: orderId } = await params

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const isSelfDelivery = Boolean((body as { isSelfDelivery?: boolean })?.isSelfDelivery)

  // Verify seller items in the order
  const sellerItems = await prisma.orderItem.findMany({
    where: {
      orderId,
      sellerId: seller.id,
      productId: { not: null },
    },
    select: { id: true, itemStatus: true, isSelfDelivery: true },
  })

  if (sellerItems.length === 0) {
    return NextResponse.json(
      { error: "No product order items found for this seller in the given order" },
      { status: 404 }
    )
  }

  const terminalStatuses = new Set(["DELIVERED", "CANCELLED", "REFUNDED", "EXCHANGED"])
  const activeItems = sellerItems.filter((i) => !terminalStatuses.has(i.itemStatus))
  if (activeItems.length === 0) {
    return NextResponse.json(
      { error: "Cannot change delivery mode for delivered, cancelled, or refunded items" },
      { status: 400 }
    )
  }

  if (!isSelfDelivery && activeItems.some((i) => i.itemStatus === "OUT_FOR_DELIVERY")) {
    return NextResponse.json(
      { error: "Cannot disable self-delivery after items are already Out for Delivery." },
      { status: 400 }
    )
  }

  // Guard if rider has already picked up package
  if (isSelfDelivery) {
    const activeInFlightRider = await prisma.riderDeliveryAssignment.findFirst({
      where: {
        orderId,
        sellerId: seller.id,
        status: { in: ["PICKED_UP", "OUT_FOR_DELIVERY"] },
      },
    })
    if (activeInFlightRider) {
      return NextResponse.json(
        { error: "Cannot switch to self-delivery: A platform rider has already collected this package." },
        { status: 400 }
      )
    }
  }

  const activeItemIds = activeItems.map((i) => i.id)

  // Update in transaction
  await prisma.$transaction(async (tx) => {
    // 1. Update OrderItem.isSelfDelivery for active items
    await tx.orderItem.updateMany({
      where: {
        id: { in: activeItemIds },
      },
      data: {
        isSelfDelivery,
      },
    })

    // 2. Revoke any pending rider offers
    if (isSelfDelivery) {
      await tx.riderDeliveryAssignment.updateMany({
        where: {
          orderId,
          sellerId: seller.id,
          status: { in: ["OFFERED", "ACCEPTED", "AT_PICKUP"] },
        },
        data: {
          status: "CANCELLED_BY_RIDER",
          cancellationReason: "Seller switched to in-house Self-Delivery via Mobile App",
          cancelledAt: new Date(),
          adminNotes: "Auto-revoked offer/assignment: Mobile Seller activated self-delivery",
        },
      })
    }
  })

  // If turning ON self-delivery, notify customer via Email/SMS + Mobile FCM Push
  if (isSelfDelivery) {
    const orderInfo = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
      },
    })
    if (orderInfo?.customer) {
      await notifyDeliveryMilestone({
        milestone: "SELF_DELIVERY_ENABLED",
        orderId: orderInfo.id,
        orderNumber: orderInfo.orderNumber,
        customer: orderInfo.customer,
      })
    }
  }

  // If turning OFF self-delivery (restoring platform riders) and order is ready/in-progress, trigger auto-dispatch
  if (!isSelfDelivery) {
    const isReadyForDispatch = activeItems.some((i) =>
      ["READY_FOR_PICKUP", "SHIPPED"].includes(i.itemStatus)
    )
    if (isReadyForDispatch) {
      triggerOrderAutoDispatch(orderId, seller.id, {
        forceRedispatch: true,
        allowReofferRejected: true,
      }).catch((err) =>
        console.error("[AutoDispatch] Mobile self-delivery toggle trigger failed:", err?.message || err)
      )
    }
  }

  scheduleActivityLog({
    request,
    actorGroup: ActivityActorGroup.PARTNER,
    actorRole: UserRole.SELLER_PRODUCT,
    actorUserId: authStatus.userId,
    partnerSector: "PRODUCT",
    partnerId: seller.id,
    partnerDisplayName: seller.store?.name || null,
    channel: ActivityChannel.MOBILE_APP,
    category: ActivityCategory.DELIVERY,
    action: isSelfDelivery ? "SELF_DELIVERY_ENABLED" : "SELF_DELIVERY_DISABLED",
    status: ActivityStatus.INFO,
    entityType: "ORDER",
    entityId: orderId,
    summary: `Mobile Product Seller ${seller.store?.name || seller.id} ${isSelfDelivery ? "activated in-house self-delivery" : "restored platform riders"} for Order ${orderId}`,
    details: { isSelfDelivery, itemCount: sellerItems.length },
  })

  return NextResponse.json({
    success: true,
    isSelfDelivery,
    message: isSelfDelivery
      ? "In-house self-delivery activated. Platform riders will not be notified."
      : "Platform rider delivery mode active.",
  })
}
