import { Prisma } from "@prisma/client"
import { originalOrderItemLineTotalInclGst } from "@/lib/exchange-pricing"
import { applySellerDebitForCustomerWalletCredit } from "@/lib/seller-customer-wallet-mirror"
import { recordReturnOrExchangeSplitAdjustmentTx } from "@/lib/platform-split-ledger"

const EPS = 0.01

/**
 * Credits the customer's wallet for a normal (REFUND) return when pickup is confirmed,
 * idempotent via unique WalletTransaction.returnRequestId (same pattern as exchange price difference).
 * Deducts the same amount from the seller net balance and records a seller ledger entry.
 */
export async function creditReturnRefundToWalletOnPickup(
  tx: Prisma.TransactionClient,
  params: {
    returnRequestId: string
    customerId: string
    orderItemId: string
    sellerId: string
    orderId: string
  }
): Promise<{ creditedAmount: number }> {
  const orderItem = await tx.orderItem.findUnique({
    where: { id: params.orderItemId },
    select: {
      subtotalInclGst: true,
      subtotal: true,
      gstAmount: true,
      commissionAmount: true,
    },
  })
  if (!orderItem) {
    throw new Error("Order item not found")
  }
  const amount = originalOrderItemLineTotalInclGst(orderItem)
  if (amount <= EPS) {
    return { creditedAmount: 0 }
  }

  const existing = await tx.walletTransaction.findUnique({
    where: { returnRequestId: params.returnRequestId },
  })
  if (existing) {
    return { creditedAmount: Number(existing.amount) }
  }

  // Create the wallet transaction first so concurrency cannot double-credit.
  // If a second request races, it will hit the unique constraint and we treat it as already processed.
  try {
    await tx.walletTransaction.create({
      data: {
        userId: params.customerId,
        amount,
        reason: "RETURN_REFUND",
        returnRequestId: params.returnRequestId,
        note: "Return refund: credited to wallet after pickup (item received)",
      },
    })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const created = await tx.walletTransaction.findUnique({
        where: { returnRequestId: params.returnRequestId },
      })
      return { creditedAmount: created ? Number(created.amount) : amount }
    }
    throw e
  }

  await tx.user.update({
    where: { id: params.customerId },
    data: { walletBalance: { increment: amount } },
  })
  const sellerDebitAmount = Math.max(0, amount - (orderItem.commissionAmount ?? 0))
  await applySellerDebitForCustomerWalletCredit(tx, {
    sellerId: params.sellerId,
    returnRequestId: params.returnRequestId,
    orderId: params.orderId,
    amount: sellerDebitAmount,
    reason: "RETURN_REFUND",
    note: "Customer wallet credit for return refund (after pickup)",
  })

  const parentOrder = await tx.order
    .findUnique({ where: { id: params.orderId }, select: { paymentMethod: true } })
    .catch(() => null)
  await recordReturnOrExchangeSplitAdjustmentTx(tx, {
    returnRequestId: params.returnRequestId,
    orderId: params.orderId,
    orderItemId: params.orderItemId,
    sellerId: params.sellerId,
    paymentMethod: parentOrder?.paymentMethod,
    sellerDebitAmount,
    commissionReversalAmount: orderItem.commissionAmount ?? 0,
    reason: "RETURN_REFUND",
  })

  return { creditedAmount: amount }
}
