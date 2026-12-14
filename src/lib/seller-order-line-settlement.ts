import type { Prisma } from "@prisma/client"
import { originalOrderItemLineTotalInclGst, roundMoney } from "@/lib/exchange-pricing"
import {
  allocateOrderItemCouponShare,
  recordOrderHeaderShippingFallbackTx,
  recordOrderItemDeliveredSplitTx,
} from "@/lib/platform-split-ledger"

const EPS = 0.01

/** Ledger reason: seller net credited when a product/service line is marked delivered. */
export const SELLER_BALANCE_REASON_ORDER_LINE_DELIVERED = "ORDER_LINE_DELIVERED"

/**
 * Credits the seller’s platform net balance when an order line is fulfilled (delivered).
 * Net = line total incl. GST + allocated shipping − commission (matches checkout).
 * Idempotent per order line via `orderItemId` + reason.
 */
export async function applySellerCreditForOrderLineDelivered(
  tx: Prisma.TransactionClient,
  orderItemId: string
): Promise<void> {
  const existing = await tx.sellerBalanceTransaction.findFirst({
    where: {
      orderItemId,
      reason: SELLER_BALANCE_REASON_ORDER_LINE_DELIVERED,
    },
  })
  if (existing) return

  const item = await tx.orderItem.findUnique({
    where: { id: orderItemId },
    select: {
      id: true,
      orderId: true,
      sellerId: true,
      productId: true,
      serviceId: true,
      subtotalInclGst: true,
      subtotal: true,
      gstAmount: true,
      shippingAmount: true,
      commissionAmount: true,
      commissionRateSnapshot: true,
      itemStatus: true,
      isSelfDelivery: true,
      exchangeSourceOrderItemId: true,
      order: {
        select: {
          orderNumber: true,
          paymentMethod: true,
          couponDiscount: true,
          shipping: true,
        },
      },
    },
  })
  if (!item?.sellerId || item.itemStatus !== "DELIVERED") return
  if (!item.productId && !item.serviceId) return

  const lineIncl = originalOrderItemLineTotalInclGst(item)
  const comm = typeof item.commissionAmount === "number" ? item.commissionAmount : 0
  const isSelf = Boolean(item.isSelfDelivery)
  const shippingFee = item.productId ? (item.shippingAmount || 0) : 0

  // For Self-Delivery: Seller fulfilled delivery in-house, so customer delivery charge is added to seller wallet.
  // For Platform Rider: Platform pays the rider directly from customer shipping payment; seller receives product net (lineIncl - comm).
  const creditAmount = roundMoney(
    isSelf
      ? Math.max(0, lineIncl + shippingFee - comm)
      : Math.max(0, lineIncl - comm)
  )
  if (creditAmount <= EPS) return

  const isPrepaid = item.order?.paymentMethod === "AFRIMONEY" || item.order?.paymentMethod === "FLOAT"
  const isService = Boolean(item.serviceId)

  // If prepaid (AfriMoney) or platform rider delivery (where platform collects customer shipping/COD),
  // platform holds the funds and owes the seller -> YET_TO_PAY.
  // If self-delivery product COD or service COD, seller/provider collected the cash directly -> COD_COLLECTED_BY_SELLER.
  const newSettlementStatus = isPrepaid || (!isSelf && !isService) ? "YET_TO_PAY" : "COD_COLLECTED_BY_SELLER"

  await tx.orderItem.update({
    where: { id: item.id },
    data: { settlementStatus: newSettlementStatus },
  })

  // ONLY increment seller netBalance and create CREDIT transaction if platform owes payout (YET_TO_PAY)
  if (newSettlementStatus === "YET_TO_PAY") {
    await tx.seller.update({
      where: { id: item.sellerId },
      data: { netBalance: { increment: creditAmount } },
    })
    await tx.sellerBalanceTransaction.create({
      data: {
        sellerId: item.sellerId,
        amount: creditAmount,
        kind: "CREDIT",
        reason: SELLER_BALANCE_REASON_ORDER_LINE_DELIVERED,
        orderItemId: item.id,
        orderId: item.orderId,
        note: item.productId
          ? isSelf
            ? `Seller net credit: Item incl. GST (${roundMoney(lineIncl)}) + delivery charge credited (${roundMoney(shippingFee)}) − platform commission (${roundMoney(comm)}) [Self-Delivery Fulfilled]`
            : `Seller net credit: Item incl. GST (${roundMoney(lineIncl)}) − platform commission (${roundMoney(comm)})`
          : `Seller net credit: Service line incl. GST (${roundMoney(lineIncl)}) − platform commission (${roundMoney(comm)})`,
      },
    })
  }

  // Exchange replacement shipments do not represent new checkout cash inflows;
  // price differences are tracked via RETURN_REFUND / EXCHANGE_PRICE_DIFFERENCE / EXCHANGE_TOP_UP.
  if (item.exchangeSourceOrderItemId) return

  const siblingOrderItems = await tx.orderItem.findMany({
    where: {
      orderId: item.orderId,
      exchangeSourceOrderItemId: null,
    },
    select: {
      id: true,
      sellerId: true,
      subtotalInclGst: true,
      subtotal: true,
      gstAmount: true,
      shippingAmount: true,
      productId: true,
      isSelfDelivery: true,
    },
  })

  const itemCouponDiscount = allocateOrderItemCouponShare({
    orderCouponDiscount: item.order?.couponDiscount ?? 0,
    currentItemId: item.id,
    originalItems: siblingOrderItems.map((s) => ({
      id: s.id,
      lineGross: originalOrderItemLineTotalInclGst(s),
    })),
  })

  const deliveredAssignment = !isSelf && item.productId
    ? await tx.riderDeliveryAssignment
        .findFirst({
          where: {
            orderId: item.orderId,
            sellerId: item.sellerId,
            status: "DELIVERED",
          },
          select: { riderId: true },
        })
        .catch(() => null)
    : null

  await recordOrderItemDeliveredSplitTx(tx, {
    orderId: item.orderId,
    orderNumber: item.order?.orderNumber || item.orderId,
    orderItemId: item.id,
    paymentMethod: item.order?.paymentMethod,
    sellerId: item.sellerId,
    riderId: deliveredAssignment?.riderId ?? null,
    lineGrossInclGst: lineIncl,
    commissionAmount: comm,
    commissionRateSnapshot: item.commissionRateSnapshot ?? null,
    shippingAmount: shippingFee,
    isSelfDelivery: isSelf,
    isProduct: Boolean(item.productId),
    itemCouponDiscount,
  })

  const orderHeaderShipping = item.order?.shipping ?? 0
  if (orderHeaderShipping > EPS) {
    const itemsAllocatedShipping = siblingOrderItems.reduce(
      (sum, s) => sum + (s.productId ? s.shippingAmount || 0 : 0),
      0
    )
    const distinctPlatformSellers = new Set(
      siblingOrderItems
        .filter((s) => s.productId && !s.isSelfDelivery && s.sellerId)
        .map((s) => s.sellerId!)
    )
    await recordOrderHeaderShippingFallbackTx(tx, {
      orderId: item.orderId,
      orderNumber: item.order?.orderNumber || item.orderId,
      paymentMethod: item.order?.paymentMethod,
      orderShipping: orderHeaderShipping,
      alreadyAllocatedShipping: itemsAllocatedShipping,
      riderId: deliveredAssignment?.riderId ?? null,
      sellerId: item.sellerId,
      sellerCount: Math.max(1, distinctPlatformSellers.size),
    })
  }
}
