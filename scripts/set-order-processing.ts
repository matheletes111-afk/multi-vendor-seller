import fs from "node:fs"
import path from "node:path"
import { DeliveryAssignmentStatus, OrderStatus } from "@prisma/client"
import { prisma } from "../src/lib/prisma"

function ensureDatabaseUrlFromEnvFile(): void {
  if (process.env.DATABASE_URL) return
  const envPath = path.resolve(process.cwd(), ".env")
  if (!fs.existsSync(envPath)) return
  const raw = fs.readFileSync(envPath, "utf-8")
  const match = raw.match(/^\s*DATABASE_URL\s*=\s*["']?([^"'\r\n]+)["']?/m)
  if (match?.[1]) {
    process.env.DATABASE_URL = match[1].trim()
  }
}

function parseOrderId(): string {
  const argFlag = process.argv.find((arg) => arg.startsWith("--orderId="))
  if (argFlag) {
    return argFlag.slice("--orderId=".length).trim()
  }
  const positional = process.argv.slice(2).find((arg) => !arg.startsWith("--"))
  return positional?.trim() || "cmxsysnru0011gnvkhvcj7xib"
}

async function main(): Promise<void> {
  ensureDatabaseUrlFromEnvFile()
  const orderId = parseOrderId()
  const force = process.argv.includes("--force")

  const [existing, creditTxns] = await Promise.all([
    prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            statusHistory: { orderBy: { createdAt: "asc" } },
          },
        },
        deliveryAssignments: {
          orderBy: { attemptNumber: "asc" },
        },
      },
    }),
    prisma.sellerBalanceTransaction.findMany({
      where: { orderId, kind: "CREDIT" },
      select: { id: true, sellerId: true, amount: true, reason: true },
    }),
  ])

  if (!existing) {
    throw new Error(`Order not found: ${orderId}`)
  }

  const hasTerminalOrSettled =
    ["DELIVERED", "CANCELLED", "REFUNDED"].includes(existing.status) ||
    existing.items.some(
      (i) =>
        ["DELIVERED", "CANCELLED", "REFUNDED", "EXCHANGED"].includes(i.itemStatus) ||
        i.settlementStatus === "PAID_OUT" ||
        i.settlementStatus === "YET_TO_PAY"
    ) ||
    creditTxns.length > 0

  if (hasTerminalOrSettled && !force) {
    throw new Error(
      `Refusing to revert order ${existing.orderNumber} (${orderId}) because it is already DELIVERED/CANCELLED/REFUNDED or settled in seller balance ledger. Pass --force only if you have manually reversed seller credits/splits.`
    )
  }

  console.log("Before update:", {
    orderId: existing.id,
    orderNumber: existing.orderNumber,
    orderStatus: existing.status,
    items: existing.items.map((item) => ({
      id: item.id,
      itemStatus: item.itemStatus,
      deliveryOtp: item.deliveryOtp,
      history: item.statusHistory.map((h) => ({
        id: h.id,
        status: h.status,
        note: h.note,
      })),
    })),
    activeAssignments: existing.deliveryAssignments
      .filter((a) =>
        ["OFFERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(a.status)
      )
      .map((a) => ({ id: a.id, status: a.status })),
  })

  const itemIds = existing.items.map((i) => i.id)

  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { status: OrderStatus.PROCESSING },
    })

    if (itemIds.length > 0) {
      await tx.orderItem.updateMany({
        where: { orderId },
        data: {
          itemStatus: OrderStatus.PROCESSING,
          deliveryOtp: null,
          deliveryOtpExpires: null,
          deliveryProofImage: null,
          deliveredAt: null,
          pickupProofPhotos: [],
        },
      })

      await tx.orderItemStatusHistory.deleteMany({
        where: {
          orderItemId: { in: itemIds },
          status: {
            in: [OrderStatus.SHIPPED, OrderStatus.OUT_FOR_DELIVERY, OrderStatus.DELIVERED],
          },
        },
      })

      for (const item of existing.items) {
        const processingEntries = item.statusHistory.filter(
          (h) => h.status === OrderStatus.PROCESSING
        )
        if (processingEntries.length > 0) {
          const latestProcessing = processingEntries[processingEntries.length - 1]
          await tx.orderItemStatusHistory.update({
            where: { id: latestProcessing.id },
            data: {
              location: latestProcessing.location || "Order Management",
              note: "Order is being processed",
            },
          })
        } else {
          await tx.orderItemStatusHistory.create({
            data: {
              orderItemId: item.id,
              status: OrderStatus.PROCESSING,
              location: "Order Management",
              note: "Order is being processed",
            },
          })
        }
      }
    }

    await tx.riderDeliveryAssignment.updateMany({
      where: {
        orderId,
        status: {
          in: [
            DeliveryAssignmentStatus.OFFERED,
            DeliveryAssignmentStatus.ACCEPTED,
            DeliveryAssignmentStatus.AT_PICKUP,
            DeliveryAssignmentStatus.PICKED_UP,
            DeliveryAssignmentStatus.OUT_FOR_DELIVERY,
          ],
        },
      },
      data: {
        status: DeliveryAssignmentStatus.REASSIGNED_BY_ADMIN,
        cancelledAt: new Date(),
        cancellationReason: "Order status reverted to PROCESSING via admin script",
      },
    })
  })

  const updated = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: {
        include: {
          statusHistory: { orderBy: { createdAt: "asc" } },
        },
      },
      deliveryAssignments: {
        orderBy: { attemptNumber: "asc" },
      },
    },
  })

  console.log("After update:", {
    orderId: updated?.id,
    orderNumber: updated?.orderNumber,
    orderStatus: updated?.status,
    items: updated?.items.map((item) => ({
      id: item.id,
      itemStatus: item.itemStatus,
      deliveryOtp: item.deliveryOtp,
      deliveryOtpExpires: item.deliveryOtpExpires,
      history: item.statusHistory.map((h) => ({
        id: h.id,
        status: h.status,
        location: h.location,
        note: h.note,
        createdAt: h.createdAt,
      })),
    })),
    assignmentStatuses: updated?.deliveryAssignments.map((a) => ({
      id: a.id,
      attemptNumber: a.attemptNumber,
      status: a.status,
    })),
  })
}

main()
  .catch((err) => {
    console.error("Failed to set order to PROCESSING:", err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
