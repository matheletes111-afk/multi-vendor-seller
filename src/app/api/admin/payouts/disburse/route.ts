import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import { PlatformAccountBucket, Prisma } from "@prisma/client"
import {
  buildAfriMoneyExternalRef,
  formatSierraLeoneLocalMsisdn,
  getAfriMoneyConfig,
  hasRealAfriMoneyReceiptId,
  initiateAfriMoneyCashIn,
  queryAfriMoneyPaymentStatus,
  verifyAfriMoneySubscriberForCashIn,
} from "@/lib/afrimoney"
import { notifyPayoutDisbursed } from "@/lib/notifications"
import { logPaymentEvent } from "@/lib/payment-logger"
import {
  computeUnsettledNonAfriSplitLiabilityTx,
  computeUnsettledNonOrangeSplitLiabilityTx,
  markDeliverySplitsDisbursedForRiderTx,
  markMainSplitsDisbursedForPayoutTx,
  resolvePayoutChannelAndSource,
  roundMoney2,
} from "@/lib/platform-split-ledger"
import {
  buildOrangeMoneyPtxn,
  formatOrangeMoney8DigitMsisdn,
  getOrangeMoneyConfig,
  initiateOrangeMoneyP2PTransfer,
  queryOrangeMoneyCellcubeStatus,
  queryOrangeMoneyKyc,
} from "@/lib/orangemoney"

export const dynamic = "force-dynamic"

type SectorType = "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | "RIDER"
type ExecutionMode = "MANUAL" | "AFRIMONEY_CASHIN" | "ORANGE_MONEY_P2P"

function isValidSector(sector: string): sector is SectorType {
  return ["PRODUCT", "SERVICE", "HOTEL", "RESTAURANT", "RIDER"].includes(sector)
}

function resolveSourceBucketForSector(sector: SectorType): PlatformAccountBucket {
  return sector === "RIDER" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.MAIN
}

function extractPhoneFromSnapshot(snapshot?: string | null): string {
  if (!snapshot) return ""
  const match = snapshot.match(/(?:Mobile|Phone|Tel)\s*:\s*(\+?\d[\d\s-]{6,16})/i)
  if (match?.[1]) return match[1].replace(/[^\d]/g, "")
  const digitsMatch = snapshot.match(/(?:\+?232|0)\d{8}/)
  return digitsMatch?.[0] || ""
}

async function loadBeneficiaryWalletInfo(
  tx: Prisma.TransactionClient,
  sellerSector: SectorType,
  sellerId: string
): Promise<{
  netBalance: number
  savedMobileNumber: string
  userPhone: string
}> {
  if (sellerSector === "PRODUCT" || sellerSector === "SERVICE") {
    const seller = await tx.seller.findUnique({
      where: { id: sellerId },
      select: {
        id: true,
        netBalance: true,
        user: { select: { phone: true } },
        bankDetails: { select: { mobileNumber: true } },
      },
    })
    if (!seller) throw new Error("Seller profile not found.")
    return {
      netBalance: Number(seller.netBalance),
      savedMobileNumber: seller.bankDetails?.mobileNumber || "",
      userPhone: seller.user?.phone || "",
    }
  }

  if (sellerSector === "HOTEL") {
    const hotelSeller = await tx.hotelSeller.findUnique({
      where: { id: sellerId },
      select: {
        id: true,
        netBalance: true,
        user: { select: { phone: true } },
        bankDetails: { select: { mobileNumber: true } },
      },
    })
    if (!hotelSeller) throw new Error("Hotel seller profile not found.")
    return {
      netBalance: Number(hotelSeller.netBalance),
      savedMobileNumber: hotelSeller.bankDetails?.mobileNumber || "",
      userPhone: hotelSeller.user?.phone || "",
    }
  }

  if (sellerSector === "RESTAURANT") {
    const restaurantSeller = await tx.restaurantSeller.findUnique({
      where: { id: sellerId },
      select: {
        id: true,
        netBalance: true,
        user: { select: { phone: true } },
        bankDetails: { select: { mobileNumber: true } },
      },
    })
    if (!restaurantSeller) throw new Error("Restaurant seller profile not found.")
    return {
      netBalance: Number(restaurantSeller.netBalance),
      savedMobileNumber: restaurantSeller.bankDetails?.mobileNumber || "",
      userPhone: restaurantSeller.user?.phone || "",
    }
  }

  const rider = await tx.rider.findUnique({
    where: { id: sellerId },
    select: {
      id: true,
      netBalance: true,
      mobileNumber: true,
      user: { select: { phone: true } },
    },
  })
  if (!rider) throw new Error("Rider profile not found.")
  return {
    netBalance: Number(rider.netBalance),
    savedMobileNumber: rider.mobileNumber || "",
    userPhone: rider.user?.phone || "",
  }
}

async function adjustBeneficiaryNetBalanceTx(
  tx: Prisma.TransactionClient,
  sellerSector: SectorType,
  sellerId: string,
  deltaAmount: number
): Promise<void> {
  const absAmount = Math.abs(deltaAmount)
  const op =
    deltaAmount < 0
      ? { decrement: new Prisma.Decimal(absAmount) }
      : { increment: new Prisma.Decimal(absAmount) }

  if (sellerSector === "PRODUCT" || sellerSector === "SERVICE") {
    await tx.seller.update({ where: { id: sellerId }, data: { netBalance: op } })
  } else if (sellerSector === "HOTEL") {
    await tx.hotelSeller.update({ where: { id: sellerId }, data: { netBalance: op } })
  } else if (sellerSector === "RESTAURANT") {
    await tx.restaurantSeller.update({ where: { id: sellerId }, data: { netBalance: op } })
  } else {
    await tx.rider.update({ where: { id: sellerId }, data: { netBalance: op } })
  }
}

async function recordDebitAndMarkLinesPaidOutTx(
  tx: Prisma.TransactionClient,
  params: {
    sellerSector: SectorType
    sellerId: string
    disburseAmount: number
    remainingBalance: number
    payoutRequestId?: string
    trimmedReference: string
    trimmedMethod: string
    trimmedSnapshot: string
    trimmedNote: string | null
    orderItemId?: string
    orderId?: string
    bookingId?: string
    foodOrderId?: string
  }
): Promise<void> {
  const {
    sellerSector,
    sellerId,
    disburseAmount,
    remainingBalance,
    payoutRequestId,
    trimmedReference,
    trimmedMethod,
    trimmedSnapshot,
    trimmedNote,
    orderItemId,
    orderId,
    bookingId,
    foodOrderId,
  } = params

  const debitNote = `Disbursed SLE ${disburseAmount.toFixed(2)} via ${trimmedMethod}. Ref: ${trimmedReference}${
    trimmedNote ? ` | Note: ${trimmedNote}` : ""
  }`
  const paidOutData = {
    settlementStatus: "PAID_OUT" as const,
    payoutDisbursedAt: new Date(),
    payoutReference: trimmedReference,
    payoutMethod: trimmedMethod,
    payoutAccountSnapshot: trimmedSnapshot,
    payoutNote: trimmedNote,
  }
  const isFullSettlement = remainingBalance <= 0.01

  if (sellerSector === "PRODUCT" || sellerSector === "SERVICE") {
    await tx.sellerBalanceTransaction.create({
      data: {
        sellerId,
        amount: new Prisma.Decimal(disburseAmount),
        kind: "DEBIT",
        reason: "PAYOUT_DISBURSED",
        orderItemId: orderItemId || null,
        orderId: orderId || null,
        note: debitNote,
      },
    })

    if (isFullSettlement) {
      await tx.orderItem.updateMany({
        where: orderItemId
          ? { id: orderItemId }
          : orderId
          ? { orderId, sellerId, settlementStatus: "YET_TO_PAY" }
          : { sellerId, settlementStatus: "YET_TO_PAY" },
        data: paidOutData,
      })
    } else if (orderItemId || orderId) {
      const targetItems = await tx.orderItem.findMany({
        where: orderItemId
          ? { id: orderItemId, sellerId, settlementStatus: "YET_TO_PAY" }
          : { orderId: orderId!, sellerId, settlementStatus: "YET_TO_PAY" },
        select: {
          id: true,
          subtotal: true,
          gstAmount: true,
          subtotalInclGst: true,
          shippingAmount: true,
          commissionAmount: true,
          isSelfDelivery: true,
        },
      })
      const targetIds = targetItems.map((i) => i.id)
      if (targetIds.length > 0) {
        const allSplits = await tx.platformSplitLedger.findMany({
          where: { sellerId, bucket: PlatformAccountBucket.MAIN, orderItemId: { in: targetIds } },
          select: { orderItemId: true, payoutRequestId: true, settlementState: true },
        })
        if (allSplits.length > 0) {
          const openSet = new Set(
            allSplits
              .filter((s) => s.payoutRequestId === null && s.settlementState === "ALLOCATED")
              .map((s) => s.orderItemId)
          )
          const settledIds = targetIds.filter((id) => !openSet.has(id))
          if (settledIds.length > 0) {
            await tx.orderItem.updateMany({
              where: { id: { in: settledIds }, sellerId, settlementStatus: "YET_TO_PAY" },
              data: paidOutData,
            })
          }
        } else {
          const expectedNet = roundMoney2(
            targetItems.reduce((sum, item) => {
              const gross = item.subtotalInclGst ?? item.subtotal + item.gstAmount
              const ship = item.isSelfDelivery ? item.shippingAmount : 0
              return sum + Math.max(0, gross + ship - item.commissionAmount)
            }, 0)
          )
          const debitAgg = await tx.sellerBalanceTransaction.aggregate({
            where: {
              sellerId,
              kind: "DEBIT",
              ...(orderItemId ? { orderItemId } : { orderId }),
            },
            _sum: { amount: true },
          })
          if (Number(debitAgg._sum.amount || 0) + 0.01 >= expectedNet) {
            await tx.orderItem.updateMany({
              where: { id: { in: targetIds }, sellerId, settlementStatus: "YET_TO_PAY" },
              data: paidOutData,
            })
          }
        }
      }
    } else if (payoutRequestId) {
      const settledSplits = await tx.platformSplitLedger.findMany({
        where: { payoutRequestId, orderItemId: { not: null } },
        select: { orderItemId: true },
      })
      const candidateIds = Array.from(
        new Set(settledSplits.map((s) => s.orderItemId).filter((v): v is string => !!v))
      )
      if (candidateIds.length > 0) {
        const stillOpen = await tx.platformSplitLedger.findMany({
          where: {
            sellerId,
            bucket: PlatformAccountBucket.MAIN,
            payoutRequestId: null,
            settlementState: "ALLOCATED",
            orderItemId: { in: candidateIds },
          },
          select: { orderItemId: true },
        })
        const openSet = new Set(stillOpen.map((s) => s.orderItemId))
        const fullySettledIds = candidateIds.filter((id) => !openSet.has(id))
        if (fullySettledIds.length > 0) {
          await tx.orderItem.updateMany({
            where: { id: { in: fullySettledIds }, sellerId, settlementStatus: "YET_TO_PAY" },
            data: paidOutData,
          })
        }
      }
    }
  } else if (sellerSector === "HOTEL") {
    await tx.hotelBalanceTransaction.create({
      data: {
        hotelSellerId: sellerId,
        amount: new Prisma.Decimal(disburseAmount),
        kind: "DEBIT",
        reason: "PAYOUT_DISBURSED",
        bookingId: bookingId || null,
        note: debitNote,
      },
    })

    if (isFullSettlement) {
      await tx.hotelBooking.updateMany({
        where: bookingId
          ? { id: bookingId }
          : { hotel: { hotelSellerId: sellerId }, settlementStatus: "YET_TO_PAY" },
        data: paidOutData,
      })
    } else if (bookingId) {
      const allSplits = await tx.platformSplitLedger.findMany({
        where: { hotelSellerId: sellerId, bucket: PlatformAccountBucket.MAIN, hotelBookingId: bookingId },
        select: { payoutRequestId: true, settlementState: true },
      })
      let bookingSettled = false
      if (allSplits.length > 0) {
        bookingSettled = !allSplits.some(
          (s) => s.payoutRequestId === null && s.settlementState === "ALLOCATED"
        )
      } else {
        const [booking, debitAgg] = await Promise.all([
          tx.hotelBooking.findUnique({
            where: { id: bookingId },
            select: { sellerNetPayout: true, totalPrice: true, commissionAmount: true },
          }),
          tx.hotelBalanceTransaction.aggregate({
            where: { hotelSellerId: sellerId, bookingId, kind: "DEBIT" },
            _sum: { amount: true },
          }),
        ])
        const expectedNet =
          booking?.sellerNetPayout ??
          Math.max(0, (booking?.totalPrice || 0) - (booking?.commissionAmount || 0))
        bookingSettled = Number(debitAgg._sum.amount || 0) + 0.01 >= expectedNet
      }
      if (bookingSettled) {
        await tx.hotelBooking.updateMany({
          where: { id: bookingId, settlementStatus: "YET_TO_PAY" },
          data: paidOutData,
        })
      }
    } else if (payoutRequestId) {
      const settledSplits = await tx.platformSplitLedger.findMany({
        where: { payoutRequestId, hotelBookingId: { not: null } },
        select: { hotelBookingId: true },
      })
      const candidateIds = Array.from(
        new Set(settledSplits.map((s) => s.hotelBookingId).filter((v): v is string => !!v))
      )
      if (candidateIds.length > 0) {
        const stillOpen = await tx.platformSplitLedger.findMany({
          where: {
            hotelSellerId: sellerId,
            bucket: PlatformAccountBucket.MAIN,
            payoutRequestId: null,
            settlementState: "ALLOCATED",
            hotelBookingId: { in: candidateIds },
          },
          select: { hotelBookingId: true },
        })
        const openSet = new Set(stillOpen.map((s) => s.hotelBookingId))
        const fullySettledIds = candidateIds.filter((id) => !openSet.has(id))
        if (fullySettledIds.length > 0) {
          await tx.hotelBooking.updateMany({
            where: {
              id: { in: fullySettledIds },
              hotel: { hotelSellerId: sellerId },
              settlementStatus: "YET_TO_PAY",
            },
            data: paidOutData,
          })
        }
      }
    }
  } else if (sellerSector === "RESTAURANT") {
    await tx.restaurantBalanceTransaction.create({
      data: {
        restaurantSellerId: sellerId,
        amount: new Prisma.Decimal(disburseAmount),
        kind: "DEBIT",
        reason: "PAYOUT_DISBURSED",
        foodOrderId: foodOrderId || null,
        note: debitNote,
      },
    })

    if (isFullSettlement) {
      await tx.foodOrder.updateMany({
        where: foodOrderId
          ? { id: foodOrderId }
          : { restaurantSellerId: sellerId, settlementStatus: "YET_TO_PAY" },
        data: paidOutData,
      })
    } else if (foodOrderId) {
      const allSplits = await tx.platformSplitLedger.findMany({
        where: { restaurantSellerId: sellerId, bucket: PlatformAccountBucket.MAIN, foodOrderId },
        select: { payoutRequestId: true, settlementState: true },
      })
      let foodSettled = false
      if (allSplits.length > 0) {
        foodSettled = !allSplits.some(
          (s) => s.payoutRequestId === null && s.settlementState === "ALLOCATED"
        )
      } else {
        const [foodOrder, debitAgg] = await Promise.all([
          tx.foodOrder.findUnique({
            where: { id: foodOrderId },
            select: { sellerNetPayout: true },
          }),
          tx.restaurantBalanceTransaction.aggregate({
            where: { restaurantSellerId: sellerId, foodOrderId, kind: "DEBIT" },
            _sum: { amount: true },
          }),
        ])
        const expectedNet = Number(foodOrder?.sellerNetPayout || 0)
        foodSettled = Number(debitAgg._sum.amount || 0) + 0.01 >= expectedNet
      }
      if (foodSettled) {
        await tx.foodOrder.updateMany({
          where: { id: foodOrderId, settlementStatus: "YET_TO_PAY" },
          data: paidOutData,
        })
      }
    } else if (payoutRequestId) {
      const settledSplits = await tx.platformSplitLedger.findMany({
        where: { payoutRequestId, foodOrderId: { not: null } },
        select: { foodOrderId: true },
      })
      const candidateIds = Array.from(
        new Set(settledSplits.map((s) => s.foodOrderId).filter((v): v is string => !!v))
      )
      if (candidateIds.length > 0) {
        const stillOpen = await tx.platformSplitLedger.findMany({
          where: {
            restaurantSellerId: sellerId,
            bucket: PlatformAccountBucket.MAIN,
            payoutRequestId: null,
            settlementState: "ALLOCATED",
            foodOrderId: { in: candidateIds },
          },
          select: { foodOrderId: true },
        })
        const openSet = new Set(stillOpen.map((s) => s.foodOrderId))
        const fullySettledIds = candidateIds.filter((id) => !openSet.has(id))
        if (fullySettledIds.length > 0) {
          await tx.foodOrder.updateMany({
            where: {
              id: { in: fullySettledIds },
              restaurantSellerId: sellerId,
              settlementStatus: "YET_TO_PAY",
            },
            data: paidOutData,
          })
        }
      }
    }
  } else {
    await tx.riderBalanceTransaction.create({
      data: {
        riderId: sellerId,
        amount: new Prisma.Decimal(disburseAmount),
        kind: "DEBIT",
        reason: "PAYOUT_DISBURSED",
        orderId: orderId || null,
        note: debitNote,
      },
    })

    if (isFullSettlement) {
      await tx.riderDeliveryAssignment.updateMany({
        where: {
          riderId: sellerId,
          settlementStatus: "YET_TO_PAY",
        },
        data: paidOutData,
      })
    }
  }
}

async function markSectorSplitsDisbursedTx(
  tx: Prisma.TransactionClient,
  params: {
    sellerSector: SectorType
    sellerId: string
    payoutRequestId: string
    payoutChannel: string
    allowCrossGatewayFallback?: boolean
    transferRef: string
    disburseAmount: number
  }
) {
  if (params.sellerSector === "RIDER") {
    await markDeliverySplitsDisbursedForRiderTx(tx, {
      riderId: params.sellerId,
      payoutRequestId: params.payoutRequestId,
      payoutChannel: params.payoutChannel,
      allowCrossGatewayFallback: params.allowCrossGatewayFallback,
      transferRef: params.transferRef,
      disbursedAmount: params.disburseAmount,
    })
    return
  }

  const ledgerSellerType =
    params.sellerSector === "HOTEL"
      ? "HOTEL"
      : params.sellerSector === "RESTAURANT"
      ? "RESTAURANT"
      : "PRODUCT"

  await markMainSplitsDisbursedForPayoutTx(tx, {
    sellerType: ledgerSellerType,
    sellerRecordId: params.sellerId,
    payoutRequestId: params.payoutRequestId,
    payoutChannel: params.payoutChannel,
    allowCrossGatewayFallback: params.allowCrossGatewayFallback,
    transferRef: params.transferRef,
    disbursedAmount: params.disburseAmount,
  })
}

async function reconcileRemainingPendingRequestsTx(
  tx: Prisma.TransactionClient,
  params: {
    sellerSector: SectorType
    sellerId: string
    remainingBalance: number
  }
): Promise<void> {
  const openPending = await tx.sellerPayoutRequest.findMany({
    where: {
      sellerSector: params.sellerSector,
      sellerId: params.sellerId,
      status: "PENDING",
    },
    select: { id: true, requestedAmount: true },
  })
  if (openPending.length === 0) return

  if (params.remainingBalance <= 0.01) {
    await tx.sellerPayoutRequest.updateMany({
      where: { id: { in: openPending.map((r) => r.id) } },
      data: {
        status: "REJECTED",
        adminNote: "Closed automatically: full seller balance disbursed.",
      },
    })
    return
  }

  for (const r of openPending) {
    if (r.requestedAmount > params.remainingBalance + 0.01) {
      await tx.sellerPayoutRequest.update({
        where: { id: r.id },
        data: { requestedAmount: roundMoney2(params.remainingBalance) },
      })
    }
  }
}

async function reservePayoutRequestTx(
  tx: Prisma.TransactionClient,
  params: {
    payoutRequestId?: string
    sellerSector: SectorType
    sellerId: string
    disburseAmount: number
    payoutReference: string
    payoutMethod: string
    payoutChannel: string
    trimmedSnapshot: string
    trimmedNote: string | null
    sourceBucket: PlatformAccountBucket
    sourceWallet: string
  }
): Promise<{ reservedRequest: any; wasExistingPendingRequest: boolean }> {
  const existingPending = params.payoutRequestId
    ? await tx.sellerPayoutRequest.findFirst({
        where: { id: params.payoutRequestId, status: "PENDING" },
      })
    : await tx.sellerPayoutRequest.findFirst({
        where: {
          sellerSector: params.sellerSector,
          sellerId: params.sellerId,
          status: "PENDING",
        },
        orderBy: { requestedAt: "desc" },
      })

  if (params.payoutRequestId && !existingPending) {
    throw new Error("Payout request is no longer PENDING.")
  }

  if (existingPending && existingPending.requestedAmount > params.disburseAmount + 0.01) {
    // Partial payout on a PENDING request: keep the remaining amount PENDING on existingPending
    const remainingReqAmount = roundMoney2(existingPending.requestedAmount - params.disburseAmount)
    await tx.sellerPayoutRequest.update({
      where: { id: existingPending.id },
      data: { requestedAmount: remainingReqAmount },
    })
    const noteWithTag = params.trimmedNote
      ? `${params.trimmedNote} [SPLIT_FROM:${existingPending.id}]`
      : `[SPLIT_FROM:${existingPending.id}]`
    const reservedRequest = await tx.sellerPayoutRequest.create({
      data: {
        sellerSector: params.sellerSector,
        sellerId: params.sellerId,
        requestedAmount: params.disburseAmount,
        status: "CASHIN_PENDING",
        payoutReference: params.payoutReference,
        payoutMethod: params.payoutMethod,
        payoutAccountSnapshot: params.trimmedSnapshot,
        payoutChannel: params.payoutChannel,
        sourceBucket: params.sourceBucket,
        sourceWallet: params.sourceWallet,
        sellerNote: existingPending.sellerNote,
        adminNote: noteWithTag,
      },
    })
    return { reservedRequest, wasExistingPendingRequest: false }
  }

  if (existingPending) {
    const origTag =
      existingPending.requestedAmount < params.disburseAmount - 0.01
        ? `[ORIG_REQ:${existingPending.requestedAmount.toFixed(2)}]`
        : ""
    const noteWithTag = origTag
      ? params.trimmedNote
        ? `${params.trimmedNote} ${origTag}`
        : origTag
      : params.trimmedNote
    const reservedRequest = await tx.sellerPayoutRequest.update({
      where: { id: existingPending.id },
      data: {
        status: "CASHIN_PENDING",
        requestedAmount: params.disburseAmount,
        payoutReference: params.payoutReference,
        payoutMethod: params.payoutMethod,
        payoutAccountSnapshot: params.trimmedSnapshot,
        payoutChannel: params.payoutChannel,
        sourceBucket: params.sourceBucket,
        sourceWallet: params.sourceWallet,
        adminNote: noteWithTag,
      },
    })
    return { reservedRequest, wasExistingPendingRequest: true }
  }

  const directNote = params.trimmedNote
    ? `${params.trimmedNote} [DIRECT_INIT]`
    : "[DIRECT_INIT]"
  const reservedRequest = await tx.sellerPayoutRequest.create({
    data: {
      sellerSector: params.sellerSector,
      sellerId: params.sellerId,
      requestedAmount: params.disburseAmount,
      status: "CASHIN_PENDING",
      payoutReference: params.payoutReference,
      payoutMethod: params.payoutMethod,
      payoutAccountSnapshot: params.trimmedSnapshot,
      payoutChannel: params.payoutChannel,
      sourceBucket: params.sourceBucket,
      sourceWallet: params.sourceWallet,
      adminNote: directNote,
    },
  })
  return { reservedRequest, wasExistingPendingRequest: false }
}

function stripInternalMarkers(note?: string | null): string | null {
  if (!note) return null
  const cleaned = note
    .replace(/\s*\[SPLIT_FROM:[^\]]+\]/g, "")
    .replace(/\s*\[ORIG_REQ:[^\]]+\]/g, "")
    .replace(/\s*\[DIRECT_INIT\]/g, "")
    .trim()
  return cleaned || null
}

async function rollbackCashInReservation(params: {
  payoutRequestId: string
  wasExistingPendingRequest: boolean
  sellerSector: SectorType
  sellerId: string
  disburseAmount: number
  failureNote: string
}): Promise<{ resetToPending: boolean }> {
  return prisma.$transaction(async (tx) => {
    await adjustBeneficiaryNetBalanceTx(
      tx,
      params.sellerSector,
      params.sellerId,
      params.disburseAmount
    )
    const currentReq = await tx.sellerPayoutRequest.findUnique({
      where: { id: params.payoutRequestId },
      select: { adminNote: true },
    })
    const splitMatch = currentReq?.adminNote?.match(/\[SPLIT_FROM:([^\]]+)\]/)
    const isDirectInit = Boolean(currentReq?.adminNote?.includes("[DIRECT_INIT]"))
    if (splitMatch?.[1]) {
      const parent = await tx.sellerPayoutRequest.findUnique({
        where: { id: splitMatch[1] },
        select: { id: true, status: true, requestedAmount: true },
      })
      if (parent && parent.status === "PENDING") {
        await tx.sellerPayoutRequest.update({
          where: { id: parent.id },
          data: {
            requestedAmount: roundMoney2(parent.requestedAmount + params.disburseAmount),
          },
        })
      }
    }
    const origMatch = currentReq?.adminNote?.match(/\[ORIG_REQ:(\d+(?:\.\d+)?)\]/)
    const restoredAmount = origMatch?.[1] ? Number(origMatch[1]) : undefined
    const shouldResetToPending = Boolean(
      params.wasExistingPendingRequest && !splitMatch && !isDirectInit
    )

    await tx.sellerPayoutRequest.update({
      where: { id: params.payoutRequestId },
      data: {
        status: shouldResetToPending ? "PENDING" : "FAILED",
        ...(restoredAmount !== undefined ? { requestedAmount: restoredAmount } : {}),
        payoutReference: null,
        adminNote: params.failureNote.slice(0, 500),
      },
    })

    return { resetToPending: shouldResetToPending }
  })
}

async function finalizeCashInDisbursement(params: {
  payoutRequestId: string
  sellerSector: SectorType
  sellerId: string
  disburseAmount: number
  finalRef: string
  trimmedSnapshot: string
  trimmedNote: string | null
  sourceBucket: PlatformAccountBucket
  sourceWallet: string
  adminId: string
  payoutMethodLabel?: string
  payoutChannelLabel?: string
  orderItemId?: string
  orderId?: string
  bookingId?: string
  foodOrderId?: string
}) {
  const methodLabel = params.payoutMethodLabel || "AfriMoney"
  const channelLabel = params.payoutChannelLabel || "AFRIMONEY_CASHIN"
  return prisma.$transaction(async (tx) => {
    const existing = await tx.sellerPayoutRequest.findUnique({
      where: { id: params.payoutRequestId },
      select: { adminNote: true },
    })
    const priorCleanNote = stripInternalMarkers(existing?.adminNote)
    const incomingCleanNote = stripInternalMarkers(params.trimmedNote)
    const cleanNote = incomingCleanNote || priorCleanNote || null
    const payoutRequest = await tx.sellerPayoutRequest.update({
      where: { id: params.payoutRequestId },
      data: {
        status: "DISBURSED",
        requestedAmount: params.disburseAmount,
        payoutReference: params.finalRef,
        payoutMethod: methodLabel,
        payoutAccountSnapshot: params.trimmedSnapshot,
        payoutChannel: channelLabel,
        sourceBucket: params.sourceBucket,
        sourceWallet: params.sourceWallet,
        adminNote: cleanNote,
        disbursedAt: new Date(),
        disbursedByAdminId: params.adminId,
      },
    })

    await markSectorSplitsDisbursedTx(tx, {
      sellerSector: params.sellerSector,
      sellerId: params.sellerId,
      payoutRequestId: payoutRequest.id,
      payoutChannel: channelLabel,
      transferRef: params.finalRef,
      disburseAmount: params.disburseAmount,
    })

    const wallet = await loadBeneficiaryWalletInfo(tx, params.sellerSector, params.sellerId)

    await reconcileRemainingPendingRequestsTx(tx, {
      sellerSector: params.sellerSector,
      sellerId: params.sellerId,
      remainingBalance: wallet.netBalance,
    })

    await recordDebitAndMarkLinesPaidOutTx(tx, {
      sellerSector: params.sellerSector,
      sellerId: params.sellerId,
      disburseAmount: params.disburseAmount,
      remainingBalance: wallet.netBalance,
      payoutRequestId: payoutRequest.id,
      trimmedReference: params.finalRef,
      trimmedMethod: methodLabel,
      trimmedSnapshot: params.trimmedSnapshot,
      trimmedNote: cleanNote,
      orderItemId: params.orderItemId,
      orderId: params.orderId,
      bookingId: params.bookingId,
      foodOrderId: params.foodOrderId,
    })

    return {
      remainingBalance: wallet.netBalance,
      payoutRequest,
    }
  })
}

/**
 * GET /api/admin/payouts/disburse?action=verify_subscriber&msisdn=077...&sector=RIDER
 * Validates a recipient AfriMoney MSISDN via USERINFOREQ before CashIn.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const action = searchParams.get("action")
    const msisdn = searchParams.get("msisdn")?.trim() || ""
    const sectorRaw = (searchParams.get("sector") || "PRODUCT").toUpperCase()
    const walletRole = sectorRaw === "RIDER" ? "DELIVERY" : "MAIN"

    if (action === "verify_orange_kyc") {
      if (!msisdn) {
        return NextResponse.json({ success: false, error: "msisdn is required" }, { status: 400 })
      }
      const omConfig = getOrangeMoneyConfig(walletRole)
      if (!omConfig.bridgeUrl) {
        return NextResponse.json(
          {
            success: false,
            error: "Orange Cellcube VPN bridge URL (ORANGEMONEY_BRIDGE_URL) is not configured yet.",
          },
          { status: 400 }
        )
      }
      const kyc = await queryOrangeMoneyKyc(msisdn, omConfig)
      return NextResponse.json({
        success: kyc.ok,
        data: {
          walletRole,
          sourceWallet: omConfig.channelMsisdn || null,
          msisdn: kyc.msisdn,
          fullName: kyc.fullName,
          firstName: kyc.fname,
          lastName: kyc.lname,
          httpStatus: kyc.httpStatus,
          message: kyc.message,
        },
      })
    }

    if (action !== "verify_subscriber") {
      return NextResponse.json({ error: "Unsupported action" }, { status: 400 })
    }

    const config = getAfriMoneyConfig(walletRole)
    if (!config.consumerKey || !config.consumerSecret || !config.bridgeKey) {
      return NextResponse.json(
        {
          success: false,
          error: "AfriMoney OAuth or Bridge credentials are not configured.",
        },
        { status: 400 }
      )
    }

    const verification = await verifyAfriMoneySubscriberForCashIn(msisdn, config)
    return NextResponse.json({
      success: verification.ok,
      data: {
        walletRole,
        sourceWallet: config.merchantMsisdn || null,
        msisdn: verification.msisdn,
        exists: verification.exists,
        isActive: verification.isActive,
        isBarredAsReceiver: verification.isBarredAsReceiver,
        fullName: verification.fullName,
        userType: verification.userType,
        barDescription: verification.barDescription,
        message: verification.message,
      },
    })
  } catch (error: any) {
    console.error("Admin GET /api/admin/payouts/disburse error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to verify subscriber." },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json()
    const {
      payoutRequestId,
      sellerSector: rawSector,
      sellerId,
      amount,
      payoutMethod,
      payoutAccountSnapshot,
      payoutReference,
      adminNote,
      orderItemId,
      orderId,
      bookingId,
      foodOrderId,
      executionMode: rawExecutionMode,
      recipientMsisdn: rawRecipientMsisdn,
      skipSubscriberVerify,
      pendingResolution: rawPendingResolution,
    } = body

    const pendingResolution =
      typeof rawPendingResolution === "string"
        ? rawPendingResolution.trim().toUpperCase()
        : ""

    const rawExec = String(rawExecutionMode || "MANUAL").toUpperCase()
    const executionMode: ExecutionMode =
      rawExec === "AFRIMONEY_CASHIN"
        ? "AFRIMONEY_CASHIN"
        : rawExec === "ORANGE_MONEY_P2P"
        ? "ORANGE_MONEY_P2P"
        : "MANUAL"

    if (!rawSector || !isValidSector(rawSector)) {
      return NextResponse.json(
        { success: false, error: "Valid seller sector is required (PRODUCT, SERVICE, HOTEL, RESTAURANT, RIDER)." },
        { status: 400 }
      )
    }
    const sellerSector: SectorType = rawSector

    if (!sellerId || typeof sellerId !== "string") {
      return NextResponse.json(
        { success: false, error: "Seller ID is required." },
        { status: 400 }
      )
    }

    if (!payoutMethod || typeof payoutMethod !== "string" || !payoutMethod.trim()) {
      return NextResponse.json(
        { success: false, error: "Payout Method is required (e.g. AfriMoney, Orange Money, Bank Transfer)." },
        { status: 400 }
      )
    }

    if (!payoutAccountSnapshot || typeof payoutAccountSnapshot !== "string" || !payoutAccountSnapshot.trim()) {
      return NextResponse.json(
        { success: false, error: "Recipient Account Snapshot is required." },
        { status: 400 }
      )
    }

    const disburseAmount = Number(amount)
    if (isNaN(disburseAmount) || disburseAmount <= 0) {
      return NextResponse.json(
        { success: false, error: "Disbursed amount must be a positive number greater than SLE 0.00." },
        { status: 400 }
      )
    }

    if (
      executionMode === "MANUAL" &&
      (!payoutReference || typeof payoutReference !== "string" || !payoutReference.trim())
    ) {
      return NextResponse.json(
        { success: false, error: "Transaction ID / Reference Number is required." },
        { status: 400 }
      )
    }

    const trimmedMethod =
      executionMode === "AFRIMONEY_CASHIN"
        ? "AfriMoney"
        : executionMode === "ORANGE_MONEY_P2P"
        ? "Orange Money"
        : payoutMethod.trim()
    const trimmedSnapshot = payoutAccountSnapshot.trim()
    const trimmedNote = adminNote?.trim() || null

    if (executionMode === "ORANGE_MONEY_P2P") {
      const sourceBucket = resolveSourceBucketForSector(sellerSector)
      const omConfig = getOrangeMoneyConfig(
        sourceBucket === PlatformAccountBucket.DELIVERY ? "DELIVERY" : "MAIN"
      )
      const sourceWallet = omConfig.channelMsisdn || ""

      if (!omConfig.bridgeUrl || !omConfig.channelMsisdn || !omConfig.channelPin) {
        return NextResponse.json(
          {
            success: false,
            error: `Orange Money P2P requires ${sourceBucket} MSISDN, PIN, and ORANGEMONEY_BRIDGE_URL in env. Configure them first or use Manual Orange Reference.`,
          },
          { status: 400 }
        )
      }

      if (payoutRequestId) {
        const existingReq = await prisma.sellerPayoutRequest.findUnique({
          where: { id: payoutRequestId },
        })
        if (!existingReq) {
          return NextResponse.json({ success: false, error: "Payout request not found." }, { status: 404 })
        }
        if (existingReq.status === "DISBURSED") {
          return NextResponse.json(
            { success: false, error: "This payout request has already been disbursed." },
            { status: 409 }
          )
        }
        if (existingReq.status === "CASHIN_PENDING" && existingReq.payoutReference) {
          if (pendingResolution === "FORCE_MARK_FAILED") {
            const rb = await rollbackCashInReservation({
              payoutRequestId: existingReq.id,
              wasExistingPendingRequest: true,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              failureNote: `Admin marked pending Orange P2P ${existingReq.payoutReference} failed${trimmedNote ? `: ${trimmedNote}` : ""}`,
            })
            return NextResponse.json({
              success: true,
              resetToPending: rb.resetToPending,
              message: `Pending Orange P2P ${existingReq.payoutReference} marked FAILED. Balance restored.`,
            })
          }

          if (pendingResolution === "FORCE_CONFIRM_COMPLETED") {
            const manualRef =
              typeof payoutReference === "string" && payoutReference.trim()
                ? payoutReference.trim()
                : ""
            if (!manualRef) {
              return NextResponse.json(
                {
                  success: false,
                  error: "Actual Orange Money Transaction ID is required to force-confirm.",
                },
                { status: 400 }
              )
            }
            const finalized = await finalizeCashInDisbursement({
              payoutRequestId: existingReq.id,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              finalRef: manualRef,
              trimmedSnapshot,
              trimmedNote: trimmedNote || `Confirmed Orange P2P completed (${manualRef})`,
              sourceBucket,
              sourceWallet,
              adminId: session.user.id,
              payoutMethodLabel: "Orange Money",
              payoutChannelLabel: "ORANGE_MONEY_P2P",
              orderItemId,
              orderId,
              bookingId,
              foodOrderId,
            })
            await notifyPayoutDisbursed({
              sellerSector,
              sellerId,
              amount: existingReq.requestedAmount,
              payoutMethod: "Orange Money",
              payoutReference: manualRef,
            })
            return NextResponse.json({
              success: true,
              message: `Pending Orange P2P finalized as DISBURSED (${manualRef}).`,
              data: finalized,
            })
          }

          const check = await queryOrangeMoneyCellcubeStatus(existingReq.payoutReference, omConfig)
          if (check.outcome === "COMPLETED") {
            const finalRef = check.transactionId || existingReq.payoutReference
            const finalized = await finalizeCashInDisbursement({
              payoutRequestId: existingReq.id,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              finalRef,
              trimmedSnapshot,
              trimmedNote: trimmedNote || "Reconciled Orange P2P via Cellcube status check",
              sourceBucket,
              sourceWallet,
              adminId: session.user.id,
              payoutMethodLabel: "Orange Money",
              payoutChannelLabel: "ORANGE_MONEY_P2P",
              orderItemId,
              orderId,
              bookingId,
              foodOrderId,
            })
            await notifyPayoutDisbursed({
              sellerSector,
              sellerId,
              amount: existingReq.requestedAmount,
              payoutMethod: "Orange Money",
              payoutReference: finalRef,
            })
            return NextResponse.json({
              success: true,
              message: `Pending Orange P2P confirmed completed! Transaction ID: ${finalRef}.`,
              data: finalized,
            })
          }
          if (check.outcome === "FAILED") {
            await rollbackCashInReservation({
              payoutRequestId: existingReq.id,
              wasExistingPendingRequest: true,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              failureNote: `Orange P2P ${existingReq.payoutReference} failed (${check.message})`,
            })
            return NextResponse.json(
              {
                success: false,
                error: "Previous Orange P2P attempt failed. Balance has been restored so you can retry.",
              },
              { status: 400 }
            )
          }
          return NextResponse.json(
            {
              success: false,
              pendingVerification: true,
              error: `Orange P2P (${existingReq.payoutReference}) is still pending confirmation. Check again shortly.`,
            },
            { status: 202 }
          )
        }
      }

      const ptxn = buildOrangeMoneyPtxn("OMP")
      const reservation = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${sellerSector}:${sellerId}`}))`

        const inFlightOther = await tx.sellerPayoutRequest.findFirst({
          where: {
            sellerSector,
            sellerId,
            status: "CASHIN_PENDING",
            ...(payoutRequestId ? { id: { not: payoutRequestId } } : {}),
          },
          select: { id: true, payoutReference: true },
        })
        if (inFlightOther) {
          throw new Error(
            `Another payout (${inFlightOther.payoutReference || inFlightOther.id}) is still pending verification for this vendor.`
          )
        }

        const wallet = await loadBeneficiaryWalletInfo(tx, sellerSector, sellerId)
        if (wallet.netBalance < disburseAmount) {
          throw new Error(
            `Insufficient balance. Current balance is SLE ${wallet.netBalance.toFixed(
              2
            )}, but disbursement amount is SLE ${disburseAmount.toFixed(2)}.`
          )
        }

        const unsettledNonOrange = await computeUnsettledNonOrangeSplitLiabilityTx(tx, {
          sellerSector,
          sellerId,
        })
        const maxOrangePayout = Math.max(
          0,
          roundMoney2(wallet.netBalance - unsettledNonOrange.total)
        )
        if (unsettledNonOrange.total > 0.01 && disburseAmount > maxOrangePayout + 0.01) {
          const parts: string[] = []
          if (unsettledNonOrange.afrimoneyAmount > 0.01) {
            parts.push(`SLE ${unsettledNonOrange.afrimoneyAmount.toFixed(2)} AfriMoney`)
          }
          if (unsettledNonOrange.floatAmount > 0.01) {
            parts.push(`SLE ${unsettledNonOrange.floatAmount.toFixed(2)} Float`)
          }
          throw new Error(
            `Orange Money-funded payable balance is SLE ${maxOrangePayout.toFixed(
              2
            )} (${parts.join(" + ")} came from non-Orange orders). Use Afri Transfer or Bank / Manual Transfer for that portion.`
          )
        }

        const candidatePhone =
          (typeof rawRecipientMsisdn === "string" && rawRecipientMsisdn.trim()) ||
          wallet.savedMobileNumber ||
          extractPhoneFromSnapshot(trimmedSnapshot) ||
          wallet.userPhone
        const formattedRecipient = formatOrangeMoney8DigitMsisdn(candidatePhone)
        if (!/^\d{8}$/.test(formattedRecipient)) {
          throw new Error(
            "Valid 8-digit Orange Money number is required (e.g. 076123456 or 76123456)."
          )
        }

        await adjustBeneficiaryNetBalanceTx(tx, sellerSector, sellerId, -disburseAmount)

        const { reservedRequest, wasExistingPendingRequest } = await reservePayoutRequestTx(tx, {
          payoutRequestId,
          sellerSector,
          sellerId,
          disburseAmount,
          payoutReference: ptxn,
          payoutMethod: "Orange Money",
          payoutChannel: "ORANGE_MONEY_P2P",
          trimmedSnapshot,
          trimmedNote,
          sourceBucket,
          sourceWallet,
        })

        return { reservedRequest, wasExistingPendingRequest, formattedRecipient }
      })

      await logPaymentEvent({
        paymentSection: "PAYOUT",
        entityId: reservation.reservedRequest.id,
        entityRef: ptxn,
        payoutRequestId: reservation.reservedRequest.id,
        userId: session.user.id,
        gateway: "ORANGE_MONEY",
        subMethod: "ORANGE_MONEY_P2P",
        merchantWallet: sourceWallet,
        accountBucket: sourceBucket,
        eventType: "GATEWAY_REQUESTED",
        status: "CASHIN_PENDING",
        source: "Admin Orange Money P2P (x-flag=1)",
        channel: "ADMIN",
        amount: disburseAmount,
        payerPhone: reservation.formattedRecipient,
        gatewayFtxnId: ptxn,
        message: `Initiating Orange P2P (x-flag=1) SLE ${disburseAmount.toFixed(2)} from ${sourceWallet} to ${reservation.formattedRecipient}`,
        request,
      })

      const p2pRes = await initiateOrangeMoneyP2PTransfer(
        {
          amount: disburseAmount,
          toMsisdnOverride: reservation.formattedRecipient,
          flag: "1",
          externalReferenceId: ptxn,
        },
        omConfig
      )

      if (p2pRes.success) {
        const finalRef = p2pRes.transactionId || ptxn
        const finalized = await finalizeCashInDisbursement({
          payoutRequestId: reservation.reservedRequest.id,
          sellerSector,
          sellerId,
          disburseAmount,
          finalRef,
          trimmedSnapshot,
          trimmedNote,
          sourceBucket,
          sourceWallet,
          adminId: session.user.id,
          payoutMethodLabel: "Orange Money",
          payoutChannelLabel: "ORANGE_MONEY_P2P",
          orderItemId,
          orderId,
          bookingId,
          foodOrderId,
        })

        await notifyPayoutDisbursed({
          sellerSector,
          sellerId,
          amount: disburseAmount,
          payoutMethod: "Orange Money",
          payoutReference: finalRef,
        })

        await logPaymentEvent({
          paymentSection: "PAYOUT",
          entityId: finalized.payoutRequest.id,
          entityRef: finalRef,
          payoutRequestId: finalized.payoutRequest.id,
          orderId: typeof orderId === "string" ? orderId : null,
          foodOrderId: typeof foodOrderId === "string" ? foodOrderId : null,
          hotelBookingId: typeof bookingId === "string" ? bookingId : null,
          userId: session.user.id,
          gateway: "ORANGE_MONEY",
          subMethod: "ORANGE_MONEY_P2P",
          merchantWallet: sourceWallet,
          accountBucket: sourceBucket,
          eventType: "DISBURSED",
          status: "DISBURSED",
          previousStatus: "CASHIN_PENDING",
          source: "Admin Orange Money P2P (x-flag=1)",
          channel: "ADMIN",
          amount: disburseAmount,
          payerPhone: reservation.formattedRecipient,
          gatewayTxnId: finalRef,
          gatewayFtxnId: ptxn,
          message: `Orange P2P (x-flag=1) disbursed SLE ${disburseAmount.toFixed(2)} to ${reservation.formattedRecipient} (${finalRef})`,
          responsePayload: p2pRes.raw,
          request,
        })

        return NextResponse.json({
          success: true,
          message: `Orange Money P2P of SLE ${disburseAmount.toFixed(2)} succeeded! Transaction ID: ${finalRef}.`,
          data: finalized,
        })
      }

      if (!p2pRes.isAmbiguous) {
        await rollbackCashInReservation({
          payoutRequestId: reservation.reservedRequest.id,
          wasExistingPendingRequest: reservation.wasExistingPendingRequest,
          sellerSector,
          sellerId,
          disburseAmount,
          failureNote: `Orange P2P rejected (${p2pRes.status}): ${p2pRes.message}`,
        })

        await logPaymentEvent({
          paymentSection: "PAYOUT",
          entityId: reservation.reservedRequest.id,
          entityRef: ptxn,
          payoutRequestId: reservation.reservedRequest.id,
          userId: session.user.id,
          gateway: "ORANGE_MONEY",
          subMethod: "ORANGE_MONEY_P2P",
          merchantWallet: sourceWallet,
          accountBucket: sourceBucket,
          eventType: "FAILED",
          status: "FAILED",
          source: "Admin Orange Money P2P (x-flag=1)",
          channel: "ADMIN",
          amount: disburseAmount,
          payerPhone: reservation.formattedRecipient,
          gatewayFtxnId: ptxn,
          httpStatus: p2pRes.status || null,
          errorReason: p2pRes.message,
          responsePayload: p2pRes.raw,
          request,
        })

        return NextResponse.json(
          { success: false, error: `Orange Money P2P failed: ${p2pRes.message}` },
          { status: p2pRes.status === 429 ? 429 : 400 }
        )
      }

      return NextResponse.json(
        {
          success: false,
          pendingVerification: true,
          payoutRequestId: reservation.reservedRequest.id,
          externalReferenceId: ptxn,
          error: `Orange Money P2P timed out (${p2pRes.message}). Held as pending verification (Ref: ${ptxn}) to avoid double payment.`,
        },
        { status: 202 }
      )
    }

    if (executionMode === "AFRIMONEY_CASHIN") {
      const sourceBucket = resolveSourceBucketForSector(sellerSector)
      const sourceConfig = getAfriMoneyConfig(
        sourceBucket === PlatformAccountBucket.DELIVERY ? "DELIVERY" : "MAIN"
      )
      const sourceWallet = sourceConfig.merchantMsisdn || ""

      if (
        !sourceConfig.merchantMsisdn ||
        !sourceConfig.merchantPin ||
        !sourceConfig.consumerKey ||
        !sourceConfig.consumerSecret ||
        !sourceConfig.bridgeKey
      ) {
        return NextResponse.json(
          {
            success: false,
            error: `AfriMoney CashIn requires ${sourceBucket} MSISDN, MPIN, OAuth, and Bridge credentials in env. Configure them first or use Manual Disbursement.`,
          },
          { status: 400 }
        )
      }

      // Check existing payout request status first (guards against double-payout on CASHIN_PENDING/DISBURSED).
      if (payoutRequestId) {
        const existingReq = await prisma.sellerPayoutRequest.findUnique({
          where: { id: payoutRequestId },
        })
        if (!existingReq) {
          return NextResponse.json(
            { success: false, error: "Payout request not found." },
            { status: 404 }
          )
        }
        if (existingReq.status === "DISBURSED") {
          return NextResponse.json(
            { success: false, error: "This payout request has already been disbursed." },
            { status: 409 }
          )
        }
        if (existingReq.status === "CASHIN_PENDING" && existingReq.payoutReference) {
          if (pendingResolution === "FORCE_MARK_FAILED") {
            const rb = await rollbackCashInReservation({
              payoutRequestId: existingReq.id,
              wasExistingPendingRequest: true,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              failureNote: `Admin marked pending CashIn ${existingReq.payoutReference} failed after portal check${trimmedNote ? `: ${trimmedNote}` : ""}`,
            })
            return NextResponse.json({
              success: true,
              resetToPending: rb.resetToPending,
              message: rb.resetToPending
                ? `Pending CashIn ${existingReq.payoutReference} marked FAILED. Balance restored and request reset to PENDING.`
                : `Pending CashIn ${existingReq.payoutReference} marked FAILED and balance restored.`,
            })
          }

          if (pendingResolution === "FORCE_CONFIRM_COMPLETED") {
            const manualRef =
              typeof payoutReference === "string" && payoutReference.trim()
                ? payoutReference.trim()
                : ""
            if (!manualRef) {
              return NextResponse.json(
                {
                  success: false,
                  error:
                    "Actual AfriMoney CashIn Transaction ID (e.g. CI...) is required to force-confirm a pending payout.",
                },
                { status: 400 }
              )
            }
            const finalized = await finalizeCashInDisbursement({
              payoutRequestId: existingReq.id,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              finalRef: manualRef,
              trimmedSnapshot,
              trimmedNote:
                trimmedNote || `Confirmed completed via Admin manual portal check (${manualRef})`,
              sourceBucket,
              sourceWallet,
              adminId: session.user.id,
              orderItemId,
              orderId,
              bookingId,
              foodOrderId,
            })
            await notifyPayoutDisbursed({
              sellerSector,
              sellerId,
              amount: existingReq.requestedAmount,
              payoutMethod: "AfriMoney",
              payoutReference: manualRef,
            })
            return NextResponse.json({
              success: true,
              message: `Pending CashIn finalized as DISBURSED (${manualRef}).`,
              data: finalized,
            })
          }

          const latestTxnLog = await prisma.paymentLog
            .findFirst({
              where: {
                payoutRequestId: existingReq.id,
                gateway: "AFRIMONEY",
                gatewayTxnId: { not: null },
              },
              orderBy: { createdAt: "desc" },
              select: { gatewayTxnId: true },
            })
            .catch(() => null)
          const knownTxnId = latestTxnLog?.gatewayTxnId || null

          const rec = await queryAfriMoneyPaymentStatus(
            {
              afriFtxnId: existingReq.payoutReference,
              afriTxnId: knownTxnId,
              preferTxnId: hasRealAfriMoneyReceiptId(knownTxnId, existingReq.payoutReference),
            },
            sourceConfig
          )
          if (rec.parsed.outcome === "COMPLETED") {
            const finalRef = rec.parsed.txnId || existingReq.payoutReference
            const finalized = await finalizeCashInDisbursement({
              payoutRequestId: existingReq.id,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              finalRef,
              trimmedSnapshot,
              trimmedNote: trimmedNote || "Reconciled after previous CashIn timeout",
              sourceBucket,
              sourceWallet,
              adminId: session.user.id,
              orderItemId,
              orderId,
              bookingId,
              foodOrderId,
            })
            await notifyPayoutDisbursed({
              sellerSector,
              sellerId,
              amount: existingReq.requestedAmount,
              payoutMethod: "AfriMoney",
              payoutReference: finalRef,
            })
            await logPaymentEvent({
              paymentSection: "PAYOUT",
              entityId: finalized.payoutRequest.id,
              entityRef: finalRef,
              payoutRequestId: finalized.payoutRequest.id,
              userId: session.user.id,
              gateway: "AFRIMONEY",
              subMethod: "AFRIMONEY_CASHIN",
              merchantWallet: sourceWallet,
              accountBucket: sourceBucket,
              eventType: "DISBURSED",
              status: "DISBURSED",
              previousStatus: "CASHIN_PENDING",
              source: "Admin AfriMoney CashIn Reconcile",
              channel: "ADMIN",
              amount: existingReq.requestedAmount,
              gatewayTxnId: finalRef,
              gatewayFtxnId: existingReq.payoutReference,
              message: `Verified previous pending CashIn (${finalRef}) for ${sellerSector}`,
              request,
            })
            return NextResponse.json({
              success: true,
              message: `Previous pending CashIn confirmed completed! Transaction ID: ${finalRef}.`,
              data: finalized,
            })
          }

          if (rec.parsed.outcome === "FAILED") {
            await rollbackCashInReservation({
              payoutRequestId: existingReq.id,
              wasExistingPendingRequest: true,
              sellerSector,
              sellerId,
              disburseAmount: existingReq.requestedAmount,
              failureNote: `Previous CashIn ${existingReq.payoutReference} failed (${rec.parsed.apiMessage || rec.parsed.rawStatus || "TF"})`,
            })
            return NextResponse.json(
              {
                success: false,
                error:
                  "Previous CashIn attempt failed on AfriMoney. Balance has been restored and request reset to PENDING so you can retry.",
              },
              { status: 400 }
            )
          }

          return NextResponse.json(
            {
              success: false,
              pendingVerification: true,
              error: `A CashIn transfer (${existingReq.payoutReference}) is still pending AfriMoney confirmation. Please verify status shortly rather than sending twice.`,
            },
            { status: 202 }
          )
        }
      }

      // Reserve netBalance & persist CASHIN_PENDING atomically before calling AfriMoney CashIn.
      const externalRef = buildAfriMoneyExternalRef(
        "PAY",
        `${sellerId.slice(-6)}${Date.now()}`,
        true
      )

      const reservation = await prisma.$transaction(async (tx) => {
        // Lock per beneficiary so concurrent requests cannot race past balance/CASHIN_PENDING checks.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${sellerSector}:${sellerId}`}))`

        const inFlightOther = await tx.sellerPayoutRequest.findFirst({
          where: {
            sellerSector,
            sellerId,
            status: "CASHIN_PENDING",
            ...(payoutRequestId ? { id: { not: payoutRequestId } } : {}),
          },
          select: { id: true, payoutReference: true },
        })
        if (inFlightOther) {
          throw new Error(
            `Another CashIn payout (${inFlightOther.payoutReference || inFlightOther.id}) is still CASHIN_PENDING for this beneficiary. Verify it first before initiating another transfer.`
          )
        }

        const wallet = await loadBeneficiaryWalletInfo(tx, sellerSector, sellerId)
        if (wallet.netBalance < disburseAmount) {
          throw new Error(
            `Insufficient balance. Current balance is SLE ${wallet.netBalance.toFixed(
              2
            )}, but disbursement amount is SLE ${disburseAmount.toFixed(2)}.`
          )
        }

        // Prevent draining AfriMoney wallets to pay out Float or Orange Money settled balances.
        const unsettledExternalLiability = await computeUnsettledNonAfriSplitLiabilityTx(tx, {
          sellerSector,
          sellerId,
        })
        const maxAfriMoneyCashIn = Math.max(
          0,
          roundMoney2(wallet.netBalance - unsettledExternalLiability.total)
        )
        if (unsettledExternalLiability.total > 0.01 && disburseAmount > maxAfriMoneyCashIn + 0.01) {
          const breakdownParts: string[] = []
          if (unsettledExternalLiability.floatAmount > 0.01) {
            breakdownParts.push(`SLE ${unsettledExternalLiability.floatAmount.toFixed(2)} Float`)
          }
          if (unsettledExternalLiability.orangeMoneyAmount > 0.01) {
            breakdownParts.push(
              `SLE ${unsettledExternalLiability.orangeMoneyAmount.toFixed(2)} Orange Money`
            )
          }
          throw new Error(
            `AfriMoney-funded payable balance is SLE ${maxAfriMoneyCashIn.toFixed(
              2
            )} (${breakdownParts.join(" + ")} came from non-AfriMoney settlements). Use Bank / Orange Money / Manual Transfer for those payouts or lower the CashIn amount.`
          )
        }

        const candidatePhone =
          (typeof rawRecipientMsisdn === "string" && rawRecipientMsisdn.trim()) ||
          wallet.savedMobileNumber ||
          extractPhoneFromSnapshot(trimmedSnapshot) ||
          wallet.userPhone
        const formattedRecipient = formatSierraLeoneLocalMsisdn(candidatePhone)
        if (!formattedRecipient || formattedRecipient.length < 8) {
          throw new Error(
            "Valid recipient AfriMoney MSISDN is required for CashIn payout (e.g. 077123456)."
          )
        }

        await adjustBeneficiaryNetBalanceTx(tx, sellerSector, sellerId, -disburseAmount)

        const { reservedRequest, wasExistingPendingRequest } = await reservePayoutRequestTx(tx, {
          payoutRequestId,
          sellerSector,
          sellerId,
          disburseAmount,
          payoutReference: externalRef,
          payoutMethod: "AfriMoney",
          payoutChannel: "AFRIMONEY_CASHIN",
          trimmedSnapshot,
          trimmedNote,
          sourceBucket,
          sourceWallet,
        })

        return {
          reservedRequest,
          wasExistingPendingRequest,
          formattedRecipient,
        }
      })

      await logPaymentEvent({
        paymentSection: "PAYOUT",
        entityId: reservation.reservedRequest.id,
        entityRef: externalRef,
        payoutRequestId: reservation.reservedRequest.id,
        userId: session.user.id,
        gateway: "AFRIMONEY",
        subMethod: "AFRIMONEY_CASHIN",
        merchantWallet: sourceWallet,
        accountBucket: sourceBucket,
        eventType: "GATEWAY_REQUESTED",
        status: "CASHIN_PENDING",
        source: "Admin AfriMoney CashIn",
        channel: "ADMIN",
        amount: disburseAmount,
        payerPhone: reservation.formattedRecipient,
        gatewayFtxnId: externalRef,
        message: `Initiating CashIn SLE ${disburseAmount.toFixed(2)} from ${sourceWallet} (${sourceBucket}) to ${reservation.formattedRecipient}`,
        request,
      })

      // Optional pre-check via USERINFOREQ before executing CashIn
      if (skipSubscriberVerify !== true) {
        try {
          const subCheck = await verifyAfriMoneySubscriberForCashIn(
            reservation.formattedRecipient,
            sourceConfig
          )
          if (!subCheck.ok) {
            await rollbackCashInReservation({
              payoutRequestId: reservation.reservedRequest.id,
              wasExistingPendingRequest: reservation.wasExistingPendingRequest,
              sellerSector,
              sellerId,
              disburseAmount,
              failureNote: `Recipient verification failed: ${subCheck.message}`,
            })
            await logPaymentEvent({
              paymentSection: "PAYOUT",
              entityId: reservation.reservedRequest.id,
              entityRef: externalRef,
              payoutRequestId: reservation.reservedRequest.id,
              userId: session.user.id,
              gateway: "AFRIMONEY",
              subMethod: "AFRIMONEY_CASHIN",
              merchantWallet: sourceWallet,
              accountBucket: sourceBucket,
              eventType: "GATEWAY_REJECTED",
              status: "FAILED",
              source: "Admin AfriMoney CashIn",
              channel: "ADMIN",
              amount: disburseAmount,
              payerPhone: reservation.formattedRecipient,
              gatewayFtxnId: externalRef,
              errorReason: subCheck.message,
              request,
            })
            return NextResponse.json(
              { success: false, error: `AfriMoney recipient check failed: ${subCheck.message}` },
              { status: 400 }
            )
          }
        } catch (verifyErr: any) {
          await rollbackCashInReservation({
            payoutRequestId: reservation.reservedRequest.id,
            wasExistingPendingRequest: reservation.wasExistingPendingRequest,
            sellerSector,
            sellerId,
            disburseAmount,
            failureNote: `Recipient verification error: ${verifyErr?.message || "Network error"}`,
          })
          return NextResponse.json(
            {
              success: false,
              error: `Could not verify recipient AfriMoney number (${verifyErr?.message || "Network error"}). Balance restored.`,
            },
            { status: 502 }
          )
        }
      }

      const cashInRes = await initiateAfriMoneyCashIn(
        {
          amount: disburseAmount,
          receiverMsisdn: reservation.formattedRecipient,
          externalReferenceId: externalRef,
          remarks: `${sellerSector} Payout`,
        },
        sourceConfig
      )

      if (cashInRes.success) {
        const finalRef = cashInRes.transactionId || externalRef
        const finalized = await finalizeCashInDisbursement({
          payoutRequestId: reservation.reservedRequest.id,
          sellerSector,
          sellerId,
          disburseAmount,
          finalRef,
          trimmedSnapshot,
          trimmedNote,
          sourceBucket,
          sourceWallet,
          adminId: session.user.id,
          orderItemId,
          orderId,
          bookingId,
          foodOrderId,
        })

        await notifyPayoutDisbursed({
          sellerSector,
          sellerId,
          amount: disburseAmount,
          payoutMethod: "AfriMoney",
          payoutReference: finalRef,
        })

        await logPaymentEvent({
          paymentSection: "PAYOUT",
          entityId: finalized.payoutRequest.id,
          entityRef: finalRef,
          payoutRequestId: finalized.payoutRequest.id,
          orderId: typeof orderId === "string" ? orderId : null,
          foodOrderId: typeof foodOrderId === "string" ? foodOrderId : null,
          hotelBookingId: typeof bookingId === "string" ? bookingId : null,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          subMethod: "AFRIMONEY_CASHIN",
          merchantWallet: sourceWallet,
          accountBucket: sourceBucket,
          eventType: "DISBURSED",
          status: "DISBURSED",
          previousStatus: "CASHIN_PENDING",
          source: "Admin AfriMoney CashIn",
          channel: "ADMIN",
          amount: disburseAmount,
          payerPhone: reservation.formattedRecipient,
          gatewayTxnId: finalRef,
          gatewayFtxnId: externalRef,
          message: `CashIn disbursed SLE ${disburseAmount.toFixed(2)} from ${sourceWallet} (${sourceBucket}) to ${reservation.formattedRecipient} (${finalRef})`,
          responsePayload: cashInRes.raw,
          request,
        })

        return NextResponse.json({
          success: true,
          message: `AfriMoney CashIn of SLE ${disburseAmount.toFixed(
            2
          )} succeeded! Transaction ID: ${finalRef}.`,
          data: finalized,
        })
      }

      if (!cashInRes.isAmbiguous) {
        await rollbackCashInReservation({
          payoutRequestId: reservation.reservedRequest.id,
          wasExistingPendingRequest: reservation.wasExistingPendingRequest,
          sellerSector,
          sellerId,
          disburseAmount,
          failureNote: `AfriMoney CashIn rejected (HTTP ${cashInRes.status}): ${cashInRes.message}`,
        })

        await logPaymentEvent({
          paymentSection: "PAYOUT",
          entityId: reservation.reservedRequest.id,
          entityRef: externalRef,
          payoutRequestId: reservation.reservedRequest.id,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          subMethod: "AFRIMONEY_CASHIN",
          merchantWallet: sourceWallet,
          accountBucket: sourceBucket,
          eventType: "FAILED",
          status: "FAILED",
          source: "Admin AfriMoney CashIn",
          channel: "ADMIN",
          amount: disburseAmount,
          payerPhone: reservation.formattedRecipient,
          gatewayFtxnId: externalRef,
          httpStatus: cashInRes.status || null,
          errorReason: cashInRes.message,
          responsePayload: cashInRes.raw,
          request,
        })

        return NextResponse.json(
          { success: false, error: `AfriMoney CashIn failed: ${cashInRes.message}` },
          { status: 400 }
        )
      }

      // Ambiguous timeout / TI processing / 5xx: run Status Enquiry before holding as CASHIN_PENDING
      const fallbackEnquiry = await queryAfriMoneyPaymentStatus(
        {
          afriFtxnId: externalRef,
          afriTxnId: cashInRes.transactionId || null,
          preferTxnId: hasRealAfriMoneyReceiptId(cashInRes.transactionId, externalRef),
        },
        sourceConfig
      ).catch(() => null)

      if (fallbackEnquiry?.parsed.outcome === "COMPLETED") {
        const finalRef = fallbackEnquiry.parsed.txnId || externalRef
        const finalized = await finalizeCashInDisbursement({
          payoutRequestId: reservation.reservedRequest.id,
          sellerSector,
          sellerId,
          disburseAmount,
          finalRef,
          trimmedSnapshot,
          trimmedNote,
          sourceBucket,
          sourceWallet,
          adminId: session.user.id,
          orderItemId,
          orderId,
          bookingId,
          foodOrderId,
        })
        await notifyPayoutDisbursed({
          sellerSector,
          sellerId,
          amount: disburseAmount,
          payoutMethod: "AfriMoney",
          payoutReference: finalRef,
        })
        return NextResponse.json({
          success: true,
          message: `AfriMoney CashIn confirmed via Status Enquiry! Transaction ID: ${finalRef}.`,
          data: finalized,
        })
      }

      if (fallbackEnquiry?.parsed.outcome === "FAILED") {
        await rollbackCashInReservation({
          payoutRequestId: reservation.reservedRequest.id,
          wasExistingPendingRequest: reservation.wasExistingPendingRequest,
          sellerSector,
          sellerId,
          disburseAmount,
          failureNote: `CashIn timed out and Status Enquiry confirmed failure (${fallbackEnquiry.parsed.rawStatus || "TF"})`,
        })
        return NextResponse.json(
          {
            success: false,
            error: "AfriMoney CashIn timed out and Status Enquiry confirmed failure. Balance restored.",
          },
          { status: 400 }
        )
      }

      await logPaymentEvent({
        paymentSection: "PAYOUT",
        entityId: reservation.reservedRequest.id,
        entityRef: externalRef,
        payoutRequestId: reservation.reservedRequest.id,
        userId: session.user.id,
        gateway: "AFRIMONEY",
        subMethod: "AFRIMONEY_CASHIN",
        merchantWallet: sourceWallet,
        accountBucket: sourceBucket,
        eventType: "HOLD_PENDING",
        status: "CASHIN_PENDING",
        source: "Admin AfriMoney CashIn",
        channel: "ADMIN",
        amount: disburseAmount,
        payerPhone: reservation.formattedRecipient,
        gatewayTxnId: cashInRes.transactionId || null,
        gatewayFtxnId: externalRef,
        gatewayStatusCode: cashInRes.txnStatus || null,
        errorReason: cashInRes.message,
        responsePayload: cashInRes.raw,
        request,
      })

      return NextResponse.json(
        {
          success: false,
          pendingVerification: true,
          payoutRequestId: reservation.reservedRequest.id,
          externalReferenceId: externalRef,
          error: `AfriMoney CashIn timed out (${cashInRes.message}). Request held as CASHIN_PENDING (Ref: ${externalRef}) to prevent double payout — click Disburse / Verify again to check status.`,
        },
        { status: 202 }
      )
    }

    // MANUAL execution mode (Bank Transfer, Orange Money, Float Manual, or Manual AfriMoney)
    const trimmedReference = String(payoutReference).trim()
    const {
      payoutChannel: resolvedPayoutChannel,
      sourceBucket,
      sourceWallet,
    } = resolvePayoutChannelAndSource(sellerSector, trimmedMethod)
    const effectivePayoutChannel =
      typeof body.payoutChannel === "string" && body.payoutChannel.trim()
        ? body.payoutChannel.trim()
        : resolvedPayoutChannel

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${sellerSector}:${sellerId}`}))`

      const inFlightCashIn = await tx.sellerPayoutRequest.findFirst({
        where: {
          sellerSector,
          sellerId,
          status: "CASHIN_PENDING",
        },
        select: { id: true, payoutReference: true },
      })
      if (inFlightCashIn) {
        throw new Error(
          `An AfriMoney CashIn transfer (${inFlightCashIn.payoutReference || inFlightCashIn.id}) is currently pending verification for this beneficiary. Verify its status via AfriMoney CashIn mode first.`
        )
      }

      if (payoutRequestId) {
        const existingReq = await tx.sellerPayoutRequest.findUnique({
          where: { id: payoutRequestId },
          select: { id: true, status: true },
        })
        if (!existingReq) throw new Error("Payout request not found.")
        if (existingReq.status === "DISBURSED") {
          throw new Error("This payout request has already been disbursed.")
        }
      }

      const wallet = await loadBeneficiaryWalletInfo(tx, sellerSector, sellerId)
      const currentBalance = wallet.netBalance

      if (currentBalance < disburseAmount) {
        throw new Error(
          `Insufficient balance. Current balance is SLE ${currentBalance.toFixed(
            2
          )}, but disbursement amount is SLE ${disburseAmount.toFixed(2)}.`
        )
      }

      await adjustBeneficiaryNetBalanceTx(tx, sellerSector, sellerId, -disburseAmount)

      let payoutRequest = null
      const remainingBalance = roundMoney2(currentBalance - disburseAmount)
      const existingPending = payoutRequestId
        ? await tx.sellerPayoutRequest.findUnique({ where: { id: payoutRequestId } })
        : await tx.sellerPayoutRequest.findFirst({
            where: { sellerSector, sellerId, status: "PENDING" },
            orderBy: { requestedAt: "desc" },
          })

      if (existingPending && existingPending.status === "PENDING") {
        if (existingPending.requestedAmount > disburseAmount + 0.01 && remainingBalance > 0.01) {
          const leftoverPending = Math.min(
            roundMoney2(existingPending.requestedAmount - disburseAmount),
            remainingBalance
          )
          await tx.sellerPayoutRequest.update({
            where: { id: existingPending.id },
            data: { requestedAmount: leftoverPending },
          })
          payoutRequest = await tx.sellerPayoutRequest.create({
            data: {
              sellerSector,
              sellerId,
              requestedAmount: disburseAmount,
              status: "DISBURSED",
              payoutReference: trimmedReference,
              payoutMethod: trimmedMethod,
              payoutAccountSnapshot: trimmedSnapshot,
              payoutChannel: effectivePayoutChannel,
              sourceBucket,
              sourceWallet,
              sellerNote: existingPending.sellerNote,
              adminNote: trimmedNote,
              disbursedAt: new Date(),
              disbursedByAdminId: session.user.id,
            },
          })
        } else {
          payoutRequest = await tx.sellerPayoutRequest.update({
            where: { id: existingPending.id },
            data: {
              status: "DISBURSED",
              requestedAmount: disburseAmount,
              payoutReference: trimmedReference,
              payoutMethod: trimmedMethod,
              payoutAccountSnapshot: trimmedSnapshot,
              payoutChannel: effectivePayoutChannel,
              sourceBucket,
              sourceWallet,
              adminNote: trimmedNote,
              disbursedAt: new Date(),
              disbursedByAdminId: session.user.id,
            },
          })
        }
      } else {
        payoutRequest = await tx.sellerPayoutRequest.create({
          data: {
            sellerSector,
            sellerId,
            requestedAmount: disburseAmount,
            status: "DISBURSED",
            payoutReference: trimmedReference,
            payoutMethod: trimmedMethod,
            payoutAccountSnapshot: trimmedSnapshot,
            payoutChannel: effectivePayoutChannel,
            sourceBucket,
            sourceWallet,
            adminNote: trimmedNote,
            disbursedAt: new Date(),
            disbursedByAdminId: session.user.id,
          },
        })
      }

      await markSectorSplitsDisbursedTx(tx, {
        sellerSector,
        sellerId,
        payoutRequestId: payoutRequest.id,
        payoutChannel: effectivePayoutChannel,
        allowCrossGatewayFallback: true,
        transferRef: trimmedReference,
        disburseAmount,
      })

      await reconcileRemainingPendingRequestsTx(tx, {
        sellerSector,
        sellerId,
        remainingBalance,
      })

      await recordDebitAndMarkLinesPaidOutTx(tx, {
        sellerSector,
        sellerId,
        disburseAmount,
        remainingBalance,
        payoutRequestId: payoutRequest.id,
        trimmedReference,
        trimmedMethod,
        trimmedSnapshot,
        trimmedNote,
        orderItemId,
        orderId,
        bookingId,
        foodOrderId,
      })

      return {
        remainingBalance,
        payoutRequest,
      }
    })

    await notifyPayoutDisbursed({
      sellerSector,
      sellerId,
      amount: disburseAmount,
      payoutMethod: trimmedMethod,
      payoutReference: trimmedReference,
    })

    await logPaymentEvent({
      paymentSection: "PAYOUT",
      entityId: result.payoutRequest.id,
      entityRef: trimmedReference,
      payoutRequestId: result.payoutRequest.id,
      orderId: typeof orderId === "string" ? orderId : null,
      foodOrderId: typeof foodOrderId === "string" ? foodOrderId : null,
      hotelBookingId: typeof bookingId === "string" ? bookingId : null,
      userId: session.user.id,
      gateway: "PAYOUT_DISBURSEMENT",
      subMethod: trimmedMethod,
      merchantWallet: sourceWallet,
      accountBucket: sourceBucket,
      eventType: "DISBURSED",
      status: "DISBURSED",
      previousStatus: payoutRequestId ? "PENDING" : null,
      source: "Admin Payout Disbursement",
      channel: "ADMIN",
      amount: disburseAmount,
      gatewayTxnId: trimmedReference,
      message: `Admin disbursed SLE ${disburseAmount.toFixed(
        2
      )} to ${sellerSector} (${sellerId}) via ${trimmedMethod}`,
      requestPayload: {
        payoutRequestId: result.payoutRequest.id,
        sellerSector,
        sellerId,
        payoutMethod: trimmedMethod,
        payoutAccountSnapshot: trimmedSnapshot,
        payoutReference: trimmedReference,
        adminNote: trimmedNote,
        orderItemId: orderItemId || null,
        orderId: orderId || null,
        bookingId: bookingId || null,
        foodOrderId: foodOrderId || null,
      },
      responsePayload: {
        remainingBalance: result.remainingBalance,
        payoutRequestId: result.payoutRequest.id,
        disbursedAt: result.payoutRequest.disbursedAt,
      },
      request,
    })

    return NextResponse.json({
      success: true,
      message: `Payout of SLE ${disburseAmount.toFixed(
        2
      )} successfully disbursed. Transaction ID: ${trimmedReference}.`,
      data: result,
    })
  } catch (error: any) {
    console.error("Admin POST /api/admin/payouts/disburse error:", error)
    return NextResponse.json(
      { success: false, error: error.message || "Failed to disburse payout." },
      { status: 500 }
    )
  }
}
