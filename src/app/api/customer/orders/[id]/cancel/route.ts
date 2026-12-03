import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { releaseServiceSlotsForOrderItems } from "@/lib/release-service-slot"
import { ORDER_CANCEL_BLOCKED_DELIVERED } from "@/lib/order-cancel-guard"
import { notifyCustomerOrderCancelled } from "@/lib/notifications"

/** POST /api/customer/orders/[id]/cancel — cancel own order if all items are still PENDING. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (session.user.role !== UserRole.CUSTOMER) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const { id: orderId } = await params
  const order = await prisma.order.findFirst({
    where: { id: orderId, customerId: session.user.id },
    include: {
      items: {
        select: {
          id: true,
          itemStatus: true,
          productVariantId: true,
          quantity: true,
        },
      },
    },
  })
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 })
  if (order.items.length === 0) return NextResponse.json({ error: "No items found for this order" }, { status: 400 })
  if (order.items.some((item) => item.itemStatus === "DELIVERED")) {
    return NextResponse.json({ error: ORDER_CANCEL_BLOCKED_DELIVERED }, { status: 400 })
  }
  if (order.items.some((item) => item.itemStatus !== "PENDING")) {
    return NextResponse.json({ error: "Only orders with all items in PENDING can be cancelled" }, { status: 400 })
  }

  const didCancel = await prisma.$transaction(async (tx) => {
    const updatedOrder = await tx.order.updateMany({
      where: { id: order.id, status: { not: "CANCELLED" } },
      data: {
        status: "CANCELLED",
        ...(order.paymentStatus === "PENDING" ? { paymentStatus: "FAILED" } : {}),
      },
    })
    if (updatedOrder.count === 0) {
      return false
    }

    await tx.orderItem.updateMany({
      where: { orderId: order.id },
      data: { itemStatus: "CANCELLED", settlementStatus: "CANCELLED" },
    })
    await tx.orderItemStatusHistory.createMany({
      data: order.items.map((item) => ({
        orderItemId: item.id,
        status: "CANCELLED",
        note: "Cancelled by customer",
      })),
    })
    for (const item of order.items) {
      if (item.productVariantId) {
        await tx.productVariant.update({
          where: { id: item.productVariantId },
          data: { stock: { increment: item.quantity } },
        })
      }
    }
    await releaseServiceSlotsForOrderItems(
      tx,
      order.items.map((i) => i.id)
    )
    await tx.couponUsage.deleteMany({
      where: { orderId: order.id },
    })

    if (order.paymentStatus === "COMPLETED" && order.totalAmount > 0) {
      await tx.user.update({
        where: { id: session.user.id },
        data: { walletBalance: { increment: order.totalAmount } },
      })
      await tx.walletTransaction.create({
        data: {
          userId: session.user.id,
          amount: order.totalAmount,
          reason: "Order Cancellation Refund",
          note: `Refund for cancelled order ${order.orderNumber}`,
        },
      })
    }

    return true
  })

  if (!didCancel) {
    return NextResponse.json({ error: "Order is already cancelled" }, { status: 400 })
  }

  await notifyCustomerOrderCancelled(order.id)

  return NextResponse.json({ success: true })
}

