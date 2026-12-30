import type { PrismaClient } from "@prisma/client"

/** Shown when any line on the order is already delivered and a cancel is attempted. */
export const ORDER_CANCEL_BLOCKED_DELIVERED =
  "Cannot cancel: at least one item on this order has been delivered."

/** Shown when seller/admin tries to change fulfillment status after a line is already delivered. */
export const ORDER_ITEM_LOCKED_AFTER_DELIVERED =
  "Cannot change status after this item has been delivered."

/** Shown when a product seller tries to set OUT_FOR_DELIVERY or DELIVERED without self-delivery enabled. */
export const SELLER_SELF_DELIVERY_REQUIRED_FOR_FINAL_STATUS =
  "Self-delivery must be enabled before changing status to Out for Delivery or Delivered."

/**
 * Returns true if the target status requires seller in-house self-delivery to be active.
 */
export function sellerRequiresSelfDeliveryForStatus(
  status: string,
  isSelfDelivery: boolean
): boolean {
  const normalized = status.trim().toUpperCase()
  return (normalized === "OUT_FOR_DELIVERY" || normalized === "DELIVERED") && !isSelfDelivery
}

type PrismaWithOrderItem = Pick<PrismaClient, "orderItem">

export async function getOrderHasDeliveredLine(
  prisma: PrismaWithOrderItem,
  orderId: string
): Promise<boolean> {
  const row = await prisma.orderItem.findFirst({
    where: { orderId, itemStatus: "DELIVERED" },
    select: { id: true },
  })
  return !!row
}
