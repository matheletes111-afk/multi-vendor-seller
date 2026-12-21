import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import {
  PaymentGateway,
  PlatformAccountBucket,
  PlatformSplitSettlementState,
  PlatformSplitSourceType,
  Prisma,
} from "@prisma/client"
import {
  buildAfriMoneyExternalRef,
  getAfriMoneyBucketMsisdn,
  getAfriMoneyConfig,
  hasRealAfriMoneyReceiptId,
  initiateAfriMoneyC2CTransfer,
  queryAfriMoneyMerchantBalance,
  queryAfriMoneyPaymentStatus,
} from "@/lib/afrimoney"
import { logPaymentEvent } from "@/lib/payment-logger"
import { roundMoney2 } from "@/lib/platform-split-ledger"
import {
  buildOrangeMoneyPtxn,
  getOrangeMoneyBucketMsisdn,
  getOrangeMoneyConfig,
  initiateOrangeMoneyP2PTransfer,
  queryOrangeMoneyCellcubeStatus,
} from "@/lib/orangemoney"

export const dynamic = "force-dynamic"

type SweepTarget = "PRIVATE" | "DELIVERY"
type C2CTestTarget = "PRIVATE" | "DELIVERY" | "GENERAL"
type SweepMode = "AUTO" | "C2C_API" | "MANUAL" | "C2C_TEST"

type SweepGatewayDiagnostics = {
  httpStatus?: number | null
  durationMs?: number | null
  gatewayStatusCode?: string | null
  sanitizedRequest?: Record<string, any> | null
  rawResponse?: any
}

async function finalizeSweepBatchCompleted(params: {
  batchId: string
  sweepRef: string
  externalTransferId: string
  note?: string | null
}) {
  const now = new Date()
  return prisma.$transaction(async (tx) => {
    const updatedBatch = await tx.platformWalletSweepBatch.update({
      where: { id: params.batchId },
      data: {
        status: "COMPLETED",
        externalTransferId: params.externalTransferId || params.sweepRef,
        ...(params.note ? { note: params.note } : {}),
      },
    })
    await tx.platformSplitLedger.updateMany({
      where: { sweepBatchId: params.batchId, payoutRequestId: null },
      data: {
        settlementState: PlatformSplitSettlementState.SWEPT,
        transferRef: params.externalTransferId || params.sweepRef,
        sweptAt: now,
      },
    })
    await tx.platformSplitLedger.updateMany({
      where: { sweepBatchId: params.batchId, payoutRequestId: { not: null } },
      data: {
        settlementState: PlatformSplitSettlementState.DISBURSED,
        sweptAt: now,
      },
    })
    return updatedBatch
  })
}

async function releasePendingSweepBatchAsFailed(params: {
  batchId: string
  errorNote: string
}) {
  return prisma.$transaction(async (tx) => {
    await tx.platformSplitLedger.updateMany({
      where: {
        sweepBatchId: params.batchId,
        settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
      },
      data: {
        sweepBatchId: null,
      },
    })
    return tx.platformWalletSweepBatch.update({
      where: { id: params.batchId },
      data: {
        status: "FAILED",
        note: params.errorNote.slice(0, 500),
      },
    })
  })
}

async function reconcilePendingSweepBatch(
  batch: Prisma.PlatformWalletSweepBatchGetPayload<Record<string, never>>
) {
  const mainConfig = getAfriMoneyConfig("MAIN")
  const enquiry = await queryAfriMoneyPaymentStatus(
    {
      afriFtxnId: batch.sweepRef,
      afriTxnId: batch.externalTransferId,
      preferTxnId: hasRealAfriMoneyReceiptId(batch.externalTransferId, batch.sweepRef),
    },
    mainConfig
  )

  if (enquiry.parsed.outcome === "COMPLETED") {
    const extId = enquiry.parsed.txnId || batch.externalTransferId || batch.sweepRef
    const finalized = await finalizeSweepBatchCompleted({
      batchId: batch.id,
      sweepRef: batch.sweepRef,
      externalTransferId: extId,
      note: `Verified completed via AfriMoney Status Enquiry (${enquiry.matchedBy})`,
    })
    return {
      resolved: true as const,
      outcome: "COMPLETED" as const,
      batch: { ...finalized, totalAmount: Number(finalized.totalAmount) },
    }
  }

  if (enquiry.parsed.outcome === "FAILED") {
    await releasePendingSweepBatchAsFailed({
      batchId: batch.id,
      errorNote: `AfriMoney Status Enquiry confirmed failure (${enquiry.parsed.apiMessage || enquiry.parsed.rawStatus || "TF"})`,
    })
    return {
      resolved: true as const,
      outcome: "FAILED" as const,
      batch: null,
    }
  }

  return {
    resolved: false as const,
    outcome: "PENDING" as const,
    batch: { ...batch, totalAmount: Number(batch.totalAmount) },
  }
}

async function promoteDueHotelCommissionsForSweepTx(): Promise<number> {
  const heldRows = await prisma.platformSplitLedger.findMany({
    where: {
      bucket: PlatformAccountBucket.PRIVATE,
      gateway: PaymentGateway.AFRIMONEY,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      settlementState: PlatformSplitSettlementState.ALLOCATED,
      payoutRequestId: null,
      sweepBatchId: null,
      hotelBookingId: { not: null },
    },
    select: { hotelBookingId: true },
  })
  const bookingIds = Array.from(
    new Set(heldRows.map((r) => r.hotelBookingId).filter((id): id is string => Boolean(id)))
  )
  if (bookingIds.length === 0) return 0

  const dueBookings = await prisma.hotelBooking.findMany({
    where: {
      id: { in: bookingIds },
      status: "CONFIRMED",
      checkIn: { lte: new Date() },
    },
    select: { id: true },
  })
  const dueIds = dueBookings.map((b) => b.id)
  if (dueIds.length === 0) return 0

  const res = await prisma.platformSplitLedger.updateMany({
    where: {
      bucket: PlatformAccountBucket.PRIVATE,
      gateway: PaymentGateway.AFRIMONEY,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      settlementState: PlatformSplitSettlementState.ALLOCATED,
      payoutRequestId: null,
      sweepBatchId: null,
      hotelBookingId: { in: dueIds },
    },
    data: {
      settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
    },
  })
  return res.count
}

async function executeSweepForBucket(params: {
  toBucket: SweepTarget
  adminId: string | null
  mode: SweepMode
  externalTransferId?: string | null
  note?: string | null
  pendingBatchAction?: "CONFIRM_COMPLETED" | "MARK_FAILED_RELEASE" | null
}) {
  const fromBucket = PlatformAccountBucket.MAIN
  const toBucketEnum =
    params.toBucket === "DELIVERY"
      ? PlatformAccountBucket.DELIVERY
      : PlatformAccountBucket.PRIVATE
  const fromWallet = getAfriMoneyBucketMsisdn("MAIN")
  const toWallet = getAfriMoneyBucketMsisdn(params.toBucket)
  const mainConfig = getAfriMoneyConfig("MAIN")

  // Reconcile any previously ambiguous PENDING sweep batch before starting a new C2C transfer.
  const existingPending = await prisma.platformWalletSweepBatch.findFirst({
    where: {
      fromBucket,
      toBucket: toBucketEnum,
      gateway: PaymentGateway.AFRIMONEY,
      status: "PENDING",
    },
    orderBy: { createdAt: "desc" },
  })

  if (existingPending) {
    if (params.pendingBatchAction === "MARK_FAILED_RELEASE") {
      await releasePendingSweepBatchAsFailed({
        batchId: existingPending.id,
        errorNote: `Admin released pending sweep batch after portal check${params.note?.trim() ? `: ${params.note.trim()}` : ""}`,
      })
      return {
        swept: false,
        releasedPendingBatch: true,
        toBucket: params.toBucket,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
        message: `Pending sweep batch ${existingPending.sweepRef} marked FAILED and entries released back to READY_FOR_SWEEP.`,
      }
    }

    if (params.pendingBatchAction === "CONFIRM_COMPLETED") {
      const extRef = params.externalTransferId?.trim() || existingPending.externalTransferId || ""
      if (!extRef) {
        return {
          swept: false,
          failed: true,
          pendingVerification: true,
          toBucket: params.toBucket,
          entryCount: existingPending.entryCount,
          totalAmount: Number(existingPending.totalAmount),
          batch: { ...existingPending, totalAmount: Number(existingPending.totalAmount) },
          message: `Actual AfriMoney C2C transaction reference (e.g. PP...) is required to confirm pending batch ${existingPending.sweepRef}.`,
        }
      }
      const finalized = await finalizeSweepBatchCompleted({
        batchId: existingPending.id,
        sweepRef: existingPending.sweepRef,
        externalTransferId: extRef,
        note: `Confirmed completed via Admin portal verification (${extRef})`,
      })
      return {
        swept: true,
        reconciledFromPending: true,
        toBucket: params.toBucket,
        batch: { ...finalized, totalAmount: Number(finalized.totalAmount) },
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
      }
    }

    const rec = await reconcilePendingSweepBatch(existingPending)
    if (!rec.resolved) {
      return {
        swept: false,
        pendingVerification: true,
        toBucket: params.toBucket,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
        batch: rec.batch,
        message: `Previous C2C batch ${existingPending.sweepRef} is still awaiting AfriMoney confirmation. Verify status or resolve with actual PP... reference before starting another transfer.`,
      }
    }
    if (rec.outcome === "COMPLETED" && rec.batch) {
      return {
        swept: true,
        reconciledFromPending: true,
        toBucket: params.toBucket,
        batch: rec.batch,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
      }
    }
  }

  // Promote eligible Hotel commission rows whose stay check-in has begun before building PRIVATE batch.
  if (params.toBucket === "PRIVATE") {
    await promoteDueHotelCommissionsForSweepTx().catch(() => 0)
  }

  const canRunLiveC2C = Boolean(
    mainConfig.merchantMsisdn &&
      mainConfig.merchantPin &&
      mainConfig.consumerKey &&
      mainConfig.consumerSecret &&
      mainConfig.bridgeKey
  )

  // Never silently downgrade AUTO / C2C_API to MANUAL when MPIN is missing (#2).
  const resolvedMode: "C2C_API" | "MANUAL" =
    params.mode === "MANUAL" ? "MANUAL" : "C2C_API"

  if (resolvedMode === "C2C_API" && !canRunLiveC2C) {
    return {
      swept: false,
      failed: params.adminId !== "SYSTEM_DAILY_BATCH",
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message:
        "Live AfriMoney C2C_API cannot run: AFRIMONEY_MAIN_PIN / OAuth / Bridge credentials are not yet configured.",
    }
  }

  if (resolvedMode === "MANUAL") {
    const cleanExtRef = params.externalTransferId?.trim() || ""
    if (!cleanExtRef) {
      return {
        swept: false,
        failed: true,
        toBucket: params.toBucket,
        entryCount: 0,
        totalAmount: 0,
        message: `Manual sweep for ${params.toBucket} requires the actual AfriMoney C2C Transaction Reference (e.g. PP...).`,
      }
    }

    return prisma.$transaction(async (tx) => {
      const eligible = await tx.platformSplitLedger.findMany({
        where: {
          bucket: toBucketEnum,
          gateway: PaymentGateway.AFRIMONEY,
          settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
          sweepBatchId: null,
        },
        orderBy: { createdAt: "asc" },
        select: { id: true, splitAmount: true },
      })

      if (eligible.length === 0) {
        return {
          swept: false,
          toBucket: params.toBucket,
          entryCount: 0,
          totalAmount: 0,
          message: `No READY_FOR_SWEEP AfriMoney entries pending for ${params.toBucket}`,
        }
      }

      const totalAmount = roundMoney2(
        eligible.reduce((acc, row) => acc + Number(row.splitAmount), 0)
      )
      if (totalAmount <= 0) {
        return {
          swept: false,
          toBucket: params.toBucket,
          entryCount: eligible.length,
          totalAmount,
          message: `Net sweepable amount for ${params.toBucket} is ${totalAmount.toFixed(2)} SLE (must be > 0 before sweeping)`,
        }
      }

      const now = new Date()
      const sweepRef = buildAfriMoneyExternalRef(
        "SWP",
        `${params.toBucket.slice(0, 3)}${now.getTime()}`,
        true
      )

      const batch = await tx.platformWalletSweepBatch.create({
        data: {
          sweepRef,
          fromBucket,
          toBucket: toBucketEnum,
          fromWallet,
          toWallet,
          gateway: PaymentGateway.AFRIMONEY,
          totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
          entryCount: eligible.length,
          mode: "MANUAL",
          externalTransferId: cleanExtRef,
          status: "COMPLETED",
          initiatedByAdminId: params.adminId,
          note:
            params.note?.trim() ||
            `Batch sweep MAIN (${fromWallet}) -> ${params.toBucket} (${toWallet}) [Manual Ref]`,
        },
      })

      await tx.platformSplitLedger.updateMany({
        where: {
          id: { in: eligible.map((e) => e.id) },
          settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
          sweepBatchId: null,
        },
        data: {
          settlementState: PlatformSplitSettlementState.SWEPT,
          sweepBatchId: batch.id,
          transferRef: cleanExtRef,
          sweptAt: now,
        },
      })

      return {
        swept: true,
        toBucket: params.toBucket,
        batch: {
          ...batch,
          totalAmount: Number(batch.totalAmount),
        },
        entryCount: eligible.length,
        totalAmount,
      }
    })
  }

  // Live C2C_API flow: reserve eligible entries with a PENDING batch before calling AfriMoney.
  const reserved = await prisma.$transaction(async (tx) => {
    const eligible = await tx.platformSplitLedger.findMany({
      where: {
        bucket: toBucketEnum,
        gateway: PaymentGateway.AFRIMONEY,
        settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
        sweepBatchId: null,
      },
      orderBy: { createdAt: "asc" },
      select: { id: true, splitAmount: true },
    })

    if (eligible.length === 0) {
      return { kind: "EMPTY" as const }
    }

    const totalAmount = roundMoney2(
      eligible.reduce((acc, row) => acc + Number(row.splitAmount), 0)
    )
    if (totalAmount <= 0) {
      return {
        kind: "NON_POSITIVE" as const,
        entryCount: eligible.length,
        totalAmount,
      }
    }

    const sweepRef = buildAfriMoneyExternalRef(
      "SWP",
      `${params.toBucket.slice(0, 3)}${Date.now()}`,
      true
    )

    const batch = await tx.platformWalletSweepBatch.create({
      data: {
        sweepRef,
        fromBucket,
        toBucket: toBucketEnum,
        fromWallet,
        toWallet,
        gateway: PaymentGateway.AFRIMONEY,
        totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
        entryCount: eligible.length,
        mode: "C2C_API",
        status: "PENDING",
        initiatedByAdminId: params.adminId,
        note:
          params.note?.trim() ||
          `Live C2C sweep MAIN (${fromWallet}) -> ${params.toBucket} (${toWallet})`,
      },
    })

    await tx.platformSplitLedger.updateMany({
      where: {
        id: { in: eligible.map((e) => e.id) },
        settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
        sweepBatchId: null,
      },
      data: {
        sweepBatchId: batch.id,
      },
    })

    return {
      kind: "RESERVED" as const,
      batch,
      totalAmount,
      entryCount: eligible.length,
    }
  })

  if (reserved.kind === "EMPTY") {
    return {
      swept: false,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: `No READY_FOR_SWEEP AfriMoney entries pending for ${params.toBucket}`,
    }
  }

  if (reserved.kind === "NON_POSITIVE") {
    return {
      swept: false,
      toBucket: params.toBucket,
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      message: `Net sweepable amount for ${params.toBucket} is ${reserved.totalAmount.toFixed(2)} SLE (must be > 0 before sweeping)`,
    }
  }

  const c2cRes = await initiateAfriMoneyC2CTransfer(
    {
      amount: reserved.totalAmount,
      toWalletRole: params.toBucket,
      externalReferenceId: reserved.batch.sweepRef,
      remarks: params.note?.trim() || `MEEEM Sweep ${params.toBucket}`,
    },
    mainConfig
  )

  if (c2cRes.success) {
    const extId = c2cRes.transactionId || reserved.batch.sweepRef
    const finalized = await finalizeSweepBatchCompleted({
      batchId: reserved.batch.id,
      sweepRef: reserved.batch.sweepRef,
      externalTransferId: extId,
      note: c2cRes.message || reserved.batch.note,
    })
    return {
      swept: true,
      toBucket: params.toBucket,
      batch: {
        ...finalized,
        totalAmount: Number(finalized.totalAmount),
      },
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      gatewayDiagnostics: {
        httpStatus: c2cRes.status,
        durationMs: c2cRes.durationMs ?? null,
        gatewayStatusCode: c2cRes.txnStatus ?? null,
        sanitizedRequest: c2cRes.sanitizedRequest ?? null,
        rawResponse: c2cRes.raw ?? null,
      } as SweepGatewayDiagnostics,
    }
  }

  if (!c2cRes.isAmbiguous) {
    const failedBatch = await releasePendingSweepBatchAsFailed({
      batchId: reserved.batch.id,
      errorNote: `AfriMoney C2C failed (HTTP ${c2cRes.status}): ${c2cRes.message}`,
    })
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      batch: { ...failedBatch, totalAmount: Number(failedBatch.totalAmount) },
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      message: c2cRes.message || "AfriMoney C2C transfer rejected.",
      gatewayDiagnostics: {
        httpStatus: c2cRes.status,
        durationMs: c2cRes.durationMs ?? null,
        gatewayStatusCode: c2cRes.txnStatus ?? null,
        sanitizedRequest: c2cRes.sanitizedRequest ?? null,
        rawResponse: c2cRes.raw ?? null,
      } as SweepGatewayDiagnostics,
    }
  }

  // Timeout / TI processing / 5xx: persist any gateway transactionId before checking status enquiry.
  let pendingBatch = reserved.batch
  if (c2cRes.transactionId) {
    pendingBatch = await prisma.platformWalletSweepBatch
      .update({
        where: { id: reserved.batch.id },
        data: { externalTransferId: c2cRes.transactionId },
      })
      .catch(() => reserved.batch)
  }

  const rec = await reconcilePendingSweepBatch(pendingBatch)
  if (rec.resolved && rec.outcome === "COMPLETED" && rec.batch) {
    return {
      swept: true,
      reconciledFromPending: true,
      toBucket: params.toBucket,
      batch: rec.batch,
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
    }
  }

  if (rec.resolved && rec.outcome === "FAILED") {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      message: "AfriMoney C2C timed out and Status Enquiry confirmed failure.",
    }
  }

  return {
    swept: false,
    pendingVerification: true,
    toBucket: params.toBucket,
    entryCount: reserved.entryCount,
    totalAmount: reserved.totalAmount,
    batch: {
      ...reserved.batch,
      totalAmount: Number(reserved.batch.totalAmount),
    },
    message: `AfriMoney C2C timed out (${c2cRes.message}). Batch ${reserved.batch.sweepRef} held as PENDING until verified via Status Enquiry.`,
    gatewayDiagnostics: {
      httpStatus: c2cRes.status,
      durationMs: c2cRes.durationMs ?? null,
      gatewayStatusCode: c2cRes.txnStatus ?? null,
      sanitizedRequest: c2cRes.sanitizedRequest ?? null,
      rawResponse: c2cRes.raw ?? null,
    } as SweepGatewayDiagnostics,
  }
}

async function promoteDueOrangeHotelCommissionsForSweepTx(): Promise<number> {
  const now = new Date()
  const pendingAllocations = await prisma.platformSplitLedger.findMany({
    where: {
      bucket: PlatformAccountBucket.PRIVATE,
      gateway: PaymentGateway.ORANGE_MONEY,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      settlementState: PlatformSplitSettlementState.ALLOCATED,
      payoutRequestId: null,
      sweepBatchId: null,
      hotelBookingId: { not: null },
    },
    select: { hotelBookingId: true },
  })
  const bookingIds = Array.from(
    new Set(pendingAllocations.map((r) => r.hotelBookingId).filter((v): v is string => Boolean(v)))
  )
  if (bookingIds.length === 0) return 0

  const dueBookings = await prisma.hotelBooking.findMany({
    where: {
      id: { in: bookingIds },
      paymentStatus: "COMPLETED",
      status: { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "COMPLETED"] },
      checkIn: { lte: now },
    },
    select: { id: true },
  })
  const dueIds = dueBookings.map((b) => b.id)
  if (dueIds.length === 0) return 0

  const res = await prisma.platformSplitLedger.updateMany({
    where: {
      bucket: PlatformAccountBucket.PRIVATE,
      gateway: PaymentGateway.ORANGE_MONEY,
      sourceType: PlatformSplitSourceType.HOTEL_BOOKING,
      settlementState: PlatformSplitSettlementState.ALLOCATED,
      payoutRequestId: null,
      sweepBatchId: null,
      hotelBookingId: { in: dueIds },
    },
    data: {
      settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
    },
  })
  return res.count
}

async function reconcilePendingOrangeSweepBatch(
  batch: Prisma.PlatformWalletSweepBatchGetPayload<Record<string, never>>
) {
  const mainConfig = getOrangeMoneyConfig("MAIN")
  const statusRes = await queryOrangeMoneyCellcubeStatus(batch.sweepRef, mainConfig)
  if (statusRes.outcome === "COMPLETED") {
    const extId = statusRes.transactionId || batch.externalTransferId || batch.sweepRef
    const finalized = await finalizeSweepBatchCompleted({
      batchId: batch.id,
      sweepRef: batch.sweepRef,
      externalTransferId: extId,
      note: `Verified completed via Orange Cellcube status (${statusRes.statusCode ?? "200"})`,
    })
    return {
      resolved: true as const,
      outcome: "COMPLETED" as const,
      batch: { ...finalized, totalAmount: Number(finalized.totalAmount) },
    }
  }
  if (statusRes.outcome === "FAILED") {
    const failed = await releasePendingSweepBatchAsFailed({
      batchId: batch.id,
      errorNote: `Orange Cellcube status confirmed failure (${statusRes.message})`,
    })
    return {
      resolved: true as const,
      outcome: "FAILED" as const,
      batch: { ...failed, totalAmount: Number(failed.totalAmount) },
    }
  }
  return {
    resolved: false as const,
    outcome: "PENDING" as const,
    batch: { ...batch, totalAmount: Number(batch.totalAmount) },
  }
}

async function executeOrangeSweepForBucket(params: {
  toBucket: SweepTarget
  adminId: string | null
  mode: SweepMode
  externalTransferId?: string | null
  note?: string | null
  pendingBatchAction?: "CONFIRM_COMPLETED" | "MARK_FAILED_RELEASE" | null
}) {
  const fromBucket = PlatformAccountBucket.MAIN
  const toBucketEnum =
    params.toBucket === "DELIVERY" ? PlatformAccountBucket.DELIVERY : PlatformAccountBucket.PRIVATE
  const mainConfig = getOrangeMoneyConfig("MAIN")
  const fromWallet = getOrangeMoneyBucketMsisdn("MAIN")
  const toWallet =
    mainConfig.env === "sandbox"
      ? mainConfig.p2pTestReceiverMsisdn || getOrangeMoneyBucketMsisdn(params.toBucket)
      : getOrangeMoneyBucketMsisdn(params.toBucket)

  const existingPending = await prisma.platformWalletSweepBatch.findFirst({
    where: {
      fromBucket,
      toBucket: toBucketEnum,
      gateway: PaymentGateway.ORANGE_MONEY,
      status: "PENDING",
    },
    orderBy: { createdAt: "desc" },
  })

  if (existingPending) {
    if (params.pendingBatchAction === "MARK_FAILED_RELEASE") {
      await releasePendingSweepBatchAsFailed({
        batchId: existingPending.id,
        errorNote: `Admin released pending Orange P2P batch${params.note?.trim() ? `: ${params.note.trim()}` : ""}`,
      })
      return {
        swept: false,
        releasedPendingBatch: true,
        toBucket: params.toBucket,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
        message: `Pending Orange P2P batch ${existingPending.sweepRef} marked FAILED and entries released.`,
      }
    }

    if (params.pendingBatchAction === "CONFIRM_COMPLETED") {
      const extRef = params.externalTransferId?.trim() || existingPending.externalTransferId || ""
      if (!extRef) {
        return {
          swept: false,
          failed: true,
          pendingVerification: true,
          toBucket: params.toBucket,
          entryCount: existingPending.entryCount,
          totalAmount: Number(existingPending.totalAmount),
          batch: { ...existingPending, totalAmount: Number(existingPending.totalAmount) },
          message: `Actual Orange Money transfer reference is required to confirm batch ${existingPending.sweepRef}.`,
        }
      }
      const finalized = await finalizeSweepBatchCompleted({
        batchId: existingPending.id,
        sweepRef: existingPending.sweepRef,
        externalTransferId: extRef,
        note: `Confirmed completed via Admin portal verification (${extRef})`,
      })
      return {
        swept: true,
        reconciledFromPending: true,
        toBucket: params.toBucket,
        batch: { ...finalized, totalAmount: Number(finalized.totalAmount) },
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
      }
    }

    const rec = await reconcilePendingOrangeSweepBatch(existingPending)
    if (!rec.resolved) {
      return {
        swept: false,
        pendingVerification: true,
        toBucket: params.toBucket,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
        batch: rec.batch,
        message: `Previous Orange P2P batch ${existingPending.sweepRef} is still PENDING verification.`,
      }
    }
    if (rec.outcome === "COMPLETED" && rec.batch) {
      return {
        swept: true,
        reconciledFromPending: true,
        toBucket: params.toBucket,
        batch: rec.batch,
        entryCount: existingPending.entryCount,
        totalAmount: Number(existingPending.totalAmount),
      }
    }
  }

  if (params.toBucket === "PRIVATE") {
    await promoteDueOrangeHotelCommissionsForSweepTx().catch(() => 0)
  }

  const canRunLiveP2P = Boolean(
    mainConfig.bridgeUrl && mainConfig.channelPin && mainConfig.channelMsisdn
  )
  const resolvedMode: "C2C_API" | "MANUAL" = params.mode === "MANUAL" ? "MANUAL" : "C2C_API"

  if (resolvedMode === "C2C_API" && !canRunLiveP2P) {
    return {
      swept: false,
      failed: params.adminId !== "SYSTEM_DAILY_BATCH",
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message:
        "Live Orange Money P2P cannot run: Cellcube VPN bridge URL or Channel PIN (ORANGEMONEY_MAIN_PIN / ORANGEMONEY_BRIDGE_URL) is not configured yet.",
    }
  }

  if (resolvedMode === "MANUAL") {
    const cleanExtRef = params.externalTransferId?.trim() || ""
    if (!cleanExtRef) {
      return {
        swept: false,
        failed: true,
        toBucket: params.toBucket,
        entryCount: 0,
        totalAmount: 0,
        message: `Manual Orange sweep for ${params.toBucket} requires the transfer reference.`,
      }
    }

    return prisma.$transaction(async (tx) => {
      const eligible = await tx.platformSplitLedger.findMany({
        where: {
          bucket: toBucketEnum,
          gateway: PaymentGateway.ORANGE_MONEY,
          settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
          sweepBatchId: null,
        },
        orderBy: { createdAt: "asc" },
        select: { id: true, splitAmount: true },
      })
      if (eligible.length === 0) {
        return {
          swept: false,
          toBucket: params.toBucket,
          entryCount: 0,
          totalAmount: 0,
          message: `No READY_FOR_SWEEP Orange Money entries pending for ${params.toBucket}`,
        }
      }
      const totalAmount = roundMoney2(eligible.reduce((acc, row) => acc + Number(row.splitAmount), 0))
      if (totalAmount <= 0) {
        return {
          swept: false,
          toBucket: params.toBucket,
          entryCount: eligible.length,
          totalAmount,
          message: `Net sweepable amount for ${params.toBucket} is ${totalAmount.toFixed(2)} SLE (must be > 0)`,
        }
      }
      const now = new Date()
      const sweepRef = buildOrangeMoneyPtxn("OMM")
      const batch = await tx.platformWalletSweepBatch.create({
        data: {
          sweepRef,
          fromBucket,
          toBucket: toBucketEnum,
          fromWallet,
          toWallet,
          gateway: PaymentGateway.ORANGE_MONEY,
          totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
          entryCount: eligible.length,
          mode: "MANUAL",
          externalTransferId: cleanExtRef,
          status: "COMPLETED",
          initiatedByAdminId: params.adminId,
          note:
            params.note?.trim() ||
            `Orange Manual sweep MAIN (${fromWallet}) -> ${params.toBucket} (${toWallet})`,
        },
      })
      await tx.platformSplitLedger.updateMany({
        where: {
          id: { in: eligible.map((e) => e.id) },
          settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
          sweepBatchId: null,
        },
        data: {
          settlementState: PlatformSplitSettlementState.SWEPT,
          sweepBatchId: batch.id,
          transferRef: cleanExtRef,
          sweptAt: now,
        },
      })
      return {
        swept: true,
        toBucket: params.toBucket,
        batch: { ...batch, totalAmount: Number(batch.totalAmount) },
        entryCount: eligible.length,
        totalAmount,
      }
    })
  }

  const reserved = await prisma.$transaction(async (tx) => {
    const eligible = await tx.platformSplitLedger.findMany({
      where: {
        bucket: toBucketEnum,
        gateway: PaymentGateway.ORANGE_MONEY,
        settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
        sweepBatchId: null,
      },
      orderBy: { createdAt: "asc" },
      select: { id: true, splitAmount: true },
    })
    if (eligible.length === 0) return { kind: "EMPTY" as const }
    const totalAmount = roundMoney2(eligible.reduce((acc, row) => acc + Number(row.splitAmount), 0))
    if (totalAmount <= 0) {
      return { kind: "NON_POSITIVE" as const, entryCount: eligible.length, totalAmount }
    }
    const sweepRef = buildOrangeMoneyPtxn("OMP")
    const batch = await tx.platformWalletSweepBatch.create({
      data: {
        sweepRef,
        fromBucket,
        toBucket: toBucketEnum,
        fromWallet,
        toWallet,
        gateway: PaymentGateway.ORANGE_MONEY,
        totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
        entryCount: eligible.length,
        mode: "C2C_API",
        status: "PENDING",
        initiatedByAdminId: params.adminId,
        note:
          params.note?.trim() ||
          `Live Orange P2P sweep MAIN (${fromWallet}) -> ${params.toBucket} (${toWallet})`,
      },
    })
    await tx.platformSplitLedger.updateMany({
      where: {
        id: { in: eligible.map((e) => e.id) },
        settlementState: PlatformSplitSettlementState.READY_FOR_SWEEP,
        sweepBatchId: null,
      },
      data: { sweepBatchId: batch.id },
    })
    return { kind: "RESERVED" as const, batch, totalAmount, entryCount: eligible.length }
  })

  if (reserved.kind === "EMPTY") {
    return {
      swept: false,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: `No READY_FOR_SWEEP Orange Money entries pending for ${params.toBucket}`,
    }
  }
  if (reserved.kind === "NON_POSITIVE") {
    return {
      swept: false,
      toBucket: params.toBucket,
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      message: `Net sweepable amount for ${params.toBucket} is ${reserved.totalAmount.toFixed(2)} SLE (must be > 0)`,
    }
  }

  const p2pRes = await initiateOrangeMoneyP2PTransfer(
    {
      amount: reserved.totalAmount,
      toWalletRole: params.toBucket,
      externalReferenceId: reserved.batch.sweepRef,
    },
    mainConfig
  )

  const gatewayDiagnostics: SweepGatewayDiagnostics = {
    httpStatus: p2pRes.status,
    durationMs: p2pRes.durationMs,
    gatewayStatusCode: String(p2pRes.status),
    sanitizedRequest: p2pRes.sanitizedRequest ?? null,
    rawResponse: p2pRes.raw ?? null,
  }

  if (p2pRes.success) {
    const extId = p2pRes.transactionId || reserved.batch.sweepRef
    const finalized = await finalizeSweepBatchCompleted({
      batchId: reserved.batch.id,
      sweepRef: reserved.batch.sweepRef,
      externalTransferId: extId,
      note: p2pRes.message || reserved.batch.note,
    })
    return {
      swept: true,
      toBucket: params.toBucket,
      batch: { ...finalized, totalAmount: Number(finalized.totalAmount) },
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      gatewayDiagnostics,
    }
  }

  if (!p2pRes.isAmbiguous) {
    const failedBatch = await releasePendingSweepBatchAsFailed({
      batchId: reserved.batch.id,
      errorNote: p2pRes.cooldownBlocked
        ? `Orange P2P deferred (60s MSISDN cooldown): ${p2pRes.message}`
        : `Orange P2P failed (HTTP ${p2pRes.status}): ${p2pRes.message}`,
    })
    return {
      swept: false,
      failed: !p2pRes.cooldownBlocked,
      ...(p2pRes.cooldownBlocked
        ? { cooldownBlocked: true, waitSeconds: p2pRes.waitSeconds }
        : {}),
      toBucket: params.toBucket,
      batch: { ...failedBatch, totalAmount: Number(failedBatch.totalAmount) },
      entryCount: reserved.entryCount,
      totalAmount: reserved.totalAmount,
      message: p2pRes.message || "Orange Money P2P transfer rejected.",
      gatewayDiagnostics,
    }
  }

  return {
    swept: false,
    pendingVerification: true,
    toBucket: params.toBucket,
    entryCount: reserved.entryCount,
    totalAmount: reserved.totalAmount,
    batch: { ...reserved.batch, totalAmount: Number(reserved.batch.totalAmount) },
    message: `Orange P2P timed out or status unknown (${p2pRes.message}). Batch ${reserved.batch.sweepRef} held as PENDING until verified.`,
    gatewayDiagnostics,
  }
}

async function executeOrangeP2PTestTransfer(params: {
  toBucket: C2CTestTarget
  amount: number
  adminId: string | null
  note?: string | null
}) {
  if (!params.adminId || params.adminId === "SYSTEM_DAILY_BATCH") {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: "Orange P2P test transfer requires an authorized Admin session.",
    }
  }

  const normalizedAmount = roundMoney2(params.amount)
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0 || normalizedAmount > 500) {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: "Small-amount P2P test must be between 0.01 and 500.00 SLE.",
    }
  }

  const mainConfig = getOrangeMoneyConfig("MAIN")
  const canRunLiveP2P = Boolean(
    mainConfig.bridgeUrl && mainConfig.channelPin && mainConfig.channelMsisdn
  )
  if (!canRunLiveP2P) {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: normalizedAmount,
      message:
        "Live Orange Money P2P cannot run: Cellcube bridge URL, MAIN PIN, or MSISDN is missing in environment.",
    }
  }

  const fromBucket = PlatformAccountBucket.MAIN
  const toBucketEnum =
    params.toBucket === "DELIVERY"
      ? PlatformAccountBucket.DELIVERY
      : params.toBucket === "GENERAL"
      ? PlatformAccountBucket.GENERAL
      : PlatformAccountBucket.PRIVATE
  const fromWallet = getOrangeMoneyBucketMsisdn("MAIN")
  const toWallet =
    mainConfig.env === "sandbox"
      ? mainConfig.p2pTestReceiverMsisdn || getOrangeMoneyBucketMsisdn(params.toBucket)
      : getOrangeMoneyBucketMsisdn(params.toBucket)

  const sweepRef = buildOrangeMoneyPtxn("OMT")
  const testBatch = await prisma.platformWalletSweepBatch.create({
    data: {
      sweepRef,
      fromBucket,
      toBucket: toBucketEnum,
      fromWallet,
      toWallet,
      gateway: PaymentGateway.ORANGE_MONEY,
      totalAmount: new Prisma.Decimal(normalizedAmount.toFixed(2)),
      entryCount: 0,
      mode: "C2C_TEST",
      status: "PENDING",
      initiatedByAdminId: params.adminId,
      note: params.note?.trim()
        ? `[P2P TEST] ${params.note.trim()}`
        : `[P2P TEST] Orange P2P test ${fromWallet} -> ${params.toBucket} (${toWallet})`,
    },
  })

  const p2pRes = await initiateOrangeMoneyP2PTransfer(
    {
      amount: normalizedAmount,
      toWalletRole: params.toBucket,
      externalReferenceId: sweepRef,
    },
    mainConfig
  )

  const gatewayDiagnostics: SweepGatewayDiagnostics = {
    httpStatus: p2pRes.status,
    durationMs: p2pRes.durationMs,
    gatewayStatusCode: String(p2pRes.status),
    sanitizedRequest: p2pRes.sanitizedRequest ?? null,
    rawResponse: p2pRes.raw ?? null,
  }

  if (p2pRes.success) {
    const extId = p2pRes.transactionId || sweepRef
    const completedBatch = await prisma.platformWalletSweepBatch.update({
      where: { id: testBatch.id },
      data: {
        status: "COMPLETED",
        externalTransferId: extId,
        note: `[P2P TEST] ${p2pRes.message || "Completed"}`,
      },
    })
    return {
      swept: true,
      isTestTransfer: true,
      toBucket: params.toBucket,
      batch: { ...completedBatch, totalAmount: Number(completedBatch.totalAmount) },
      entryCount: 0,
      totalAmount: normalizedAmount,
      message: p2pRes.message || `Orange P2P test completed (${extId})`,
      gatewayDiagnostics,
    }
  }

  const failedBatch = await prisma.platformWalletSweepBatch.update({
    where: { id: testBatch.id },
    data: {
      status: p2pRes.isAmbiguous ? "PENDING" : "FAILED",
      note: `[P2P TEST ${p2pRes.isAmbiguous ? "PENDING" : "FAILED"}] (HTTP ${p2pRes.status}): ${p2pRes.message}`.slice(
        0,
        500
      ),
    },
  })
  return {
    swept: false,
    failed: !p2pRes.isAmbiguous && !p2pRes.cooldownBlocked,
    ...(p2pRes.cooldownBlocked
      ? { cooldownBlocked: true, waitSeconds: p2pRes.waitSeconds }
      : {}),
    pendingVerification: p2pRes.isAmbiguous,
    isTestTransfer: true,
    toBucket: params.toBucket,
    batch: { ...failedBatch, totalAmount: Number(failedBatch.totalAmount) },
    entryCount: 0,
    totalAmount: normalizedAmount,
    message: p2pRes.message || "Orange P2P test transfer failed.",
    gatewayDiagnostics,
  }
}

async function executeC2CTestTransfer(params: {
  toBucket: C2CTestTarget
  amount: number
  adminId: string | null
  note?: string | null
}) {
  if (!params.adminId || params.adminId === "SYSTEM_DAILY_BATCH") {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: "C2C test transfer can only be initiated by an authorized Admin user.",
    }
  }

  const normalizedAmount = roundMoney2(params.amount)
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0 || normalizedAmount > 500) {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: "Small-amount C2C test must be between 0.01 and 500.00 SLE.",
    }
  }

  const mainConfig = getAfriMoneyConfig("MAIN")
  const canRunLiveC2C = Boolean(
    mainConfig.merchantMsisdn &&
      mainConfig.merchantPin &&
      mainConfig.consumerKey &&
      mainConfig.consumerSecret &&
      mainConfig.bridgeKey
  )
  if (!canRunLiveC2C) {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: 0,
      message: "Live AfriMoney C2C cannot run: MAIN PIN / OAuth / Bridge credentials are missing.",
    }
  }

  const fromBucket = PlatformAccountBucket.MAIN
  const toBucketEnum =
    params.toBucket === "DELIVERY"
      ? PlatformAccountBucket.DELIVERY
      : params.toBucket === "GENERAL"
      ? PlatformAccountBucket.GENERAL
      : PlatformAccountBucket.PRIVATE
  const fromWallet = getAfriMoneyBucketMsisdn("MAIN")
  const toWallet = getAfriMoneyBucketMsisdn(params.toBucket)

  const liveMainBal = await queryAfriMoneyMerchantBalance("MAIN").catch(() => null)
  if (
    liveMainBal?.ok &&
    typeof liveMainBal.balance === "number" &&
    normalizedAmount > liveMainBal.balance
  ) {
    return {
      swept: false,
      failed: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: normalizedAmount,
      message: `Requested test amount (${normalizedAmount.toFixed(2)} SLE) exceeds live MAIN (${fromWallet}) balance (${liveMainBal.balance.toFixed(2)} SLE).`,
    }
  }

  const sweepRef = buildAfriMoneyExternalRef(
    "SWP",
    `${params.toBucket.slice(0, 3)}${Date.now()}`,
    true
  )
  const testBatch = await prisma.platformWalletSweepBatch.create({
    data: {
      sweepRef,
      fromBucket,
      toBucket: toBucketEnum,
      fromWallet,
      toWallet,
      gateway: PaymentGateway.AFRIMONEY,
      totalAmount: new Prisma.Decimal(normalizedAmount.toFixed(2)),
      entryCount: 0,
      mode: "C2C_TEST",
      status: "PENDING",
      initiatedByAdminId: params.adminId,
      note: params.note?.trim()
        ? `[C2C TEST] ${params.note.trim()}`
        : `[C2C TEST] Live small-amount C2C test MAIN (${fromWallet}) -> ${params.toBucket} (${toWallet})`,
    },
  })

  const c2cRes = await initiateAfriMoneyC2CTransfer(
    {
      amount: normalizedAmount,
      toWalletRole: params.toBucket,
      externalReferenceId: sweepRef,
      remarks: params.note?.trim() || `MEEEM C2C Test ${params.toBucket}`,
    },
    mainConfig
  )

  const gatewayDiagnostics: SweepGatewayDiagnostics = {
    httpStatus: c2cRes.status,
    durationMs: c2cRes.durationMs ?? null,
    gatewayStatusCode: c2cRes.txnStatus ?? null,
    sanitizedRequest: c2cRes.sanitizedRequest ?? null,
    rawResponse: c2cRes.raw ?? null,
  }

  if (c2cRes.success) {
    const extId = c2cRes.transactionId || sweepRef
    const completedBatch = await prisma.platformWalletSweepBatch.update({
      where: { id: testBatch.id },
      data: {
        status: "COMPLETED",
        externalTransferId: extId,
        note: `[C2C TEST] ${c2cRes.message || "Completed"}`,
      },
    })
    return {
      swept: true,
      isTestTransfer: true,
      toBucket: params.toBucket,
      batch: { ...completedBatch, totalAmount: Number(completedBatch.totalAmount) },
      entryCount: 0,
      totalAmount: normalizedAmount,
      message: c2cRes.message || `C2C test transfer completed (${extId})`,
      gatewayDiagnostics,
    }
  }

  if (!c2cRes.isAmbiguous) {
    const failedBatch = await prisma.platformWalletSweepBatch.update({
      where: { id: testBatch.id },
      data: {
        status: "FAILED",
        note: `[C2C TEST FAILED] (HTTP ${c2cRes.status}): ${c2cRes.message}`.slice(0, 500),
      },
    })
    return {
      swept: false,
      failed: true,
      isTestTransfer: true,
      toBucket: params.toBucket,
      batch: { ...failedBatch, totalAmount: Number(failedBatch.totalAmount) },
      entryCount: 0,
      totalAmount: normalizedAmount,
      message: c2cRes.message || "AfriMoney C2C test transfer rejected.",
      gatewayDiagnostics,
    }
  }

  let pendingBatch = testBatch
  if (c2cRes.transactionId) {
    pendingBatch = await prisma.platformWalletSweepBatch
      .update({
        where: { id: testBatch.id },
        data: { externalTransferId: c2cRes.transactionId },
      })
      .catch(() => testBatch)
  }

  const rec = await reconcilePendingSweepBatch(pendingBatch)
  if (rec.resolved && rec.outcome === "COMPLETED" && rec.batch) {
    return {
      swept: true,
      isTestTransfer: true,
      reconciledFromPending: true,
      toBucket: params.toBucket,
      batch: rec.batch,
      entryCount: 0,
      totalAmount: normalizedAmount,
      gatewayDiagnostics,
    }
  }

  if (rec.resolved && rec.outcome === "FAILED") {
    return {
      swept: false,
      failed: true,
      isTestTransfer: true,
      toBucket: params.toBucket,
      entryCount: 0,
      totalAmount: normalizedAmount,
      message: "AfriMoney C2C test timed out and Status Enquiry confirmed failure.",
      gatewayDiagnostics,
    }
  }

  return {
    swept: false,
    pendingVerification: true,
    isTestTransfer: true,
    toBucket: params.toBucket,
    batch: { ...pendingBatch, totalAmount: Number(pendingBatch.totalAmount) },
    entryCount: 0,
    totalAmount: normalizedAmount,
    message: `C2C test batch ${sweepRef} is PENDING verification via Status Enquiry.`,
    gatewayDiagnostics,
  }
}

async function logSweepAuditEvent(
  res: any,
  channel: "ADMIN" | "SYSTEM",
  adminId: string | null,
  request?: NextRequest,
  gatewayOverride?: "AFRIMONEY" | "ORANGE_MONEY"
) {
  const userId = adminId && adminId !== "SYSTEM_DAILY_BATCH" ? adminId : null
  const diag = (res.gatewayDiagnostics || {}) as SweepGatewayDiagnostics
  const isOrange = gatewayOverride === "ORANGE_MONEY" || res.batch?.gateway === "ORANGE_MONEY"
  const gw = isOrange ? "ORANGE_MONEY" : "AFRIMONEY"
  const isTest = res.isTestTransfer || res.batch?.mode === "C2C_TEST"
  const sourceLabel =
    channel === "SYSTEM"
      ? `${isOrange ? "Orange " : ""}Daily Automated Wallet Sweep`
      : isTest
      ? `${isOrange ? "Orange P2P" : "Admin C2C"} Test Transfer`
      : `${isOrange ? "Orange P2P" : "Admin Wallet"} Sweep`

  if (res.swept && res.batch) {
    await logPaymentEvent({
      paymentSection: "PAYOUT",
      correlationKey: `SWEEP:${res.batch.sweepRef}`,
      entityId: res.batch.id,
      entityRef: res.batch.sweepRef,
      userId,
      gateway: gw,
      subMethod: res.batch.mode,
      merchantWallet: res.batch.toWallet,
      accountBucket: res.batch.toBucket as PlatformAccountBucket,
      eventType: "DISBURSED",
      status: "COMPLETED",
      source: sourceLabel,
      channel,
      amount: res.totalAmount,
      gatewayTxnId: isOrange ? undefined : (res.batch.externalTransferId || res.batch.sweepRef),
      gatewayFtxnId: isOrange ? undefined : res.batch.sweepRef,
      omOrderId: isOrange ? res.batch.sweepRef : undefined,
      omTxnId: isOrange ? (res.batch.externalTransferId || res.batch.sweepRef) : undefined,
      httpStatus: diag.httpStatus ?? null,
      gatewayStatusCode: diag.gatewayStatusCode ?? null,
      durationMs: diag.durationMs ?? null,
      message: `${isTest ? "[C2C TEST] " : ""}Transferred ${res.totalAmount.toFixed(2)} SLE from MAIN (${res.batch.fromWallet}) to ${res.batch.toBucket} (${res.batch.toWallet}) via ${res.batch.mode}`,
      requestPayload: {
        sweepBatchId: res.batch.id,
        entryCount: res.entryCount,
        mode: res.batch.mode,
        ...(diag.sanitizedRequest ? { gatewayPayload: diag.sanitizedRequest } : {}),
      },
      responsePayload: diag.rawResponse ?? undefined,
      request,
    })
    return
  }

  if (res.failed || res.pendingVerification) {
    const batch = res.batch
    await logPaymentEvent({
      paymentSection: "PAYOUT",
      correlationKey: batch?.sweepRef
        ? `SWEEP:${batch.sweepRef}`
        : `SWEEP:${res.toBucket}:${Date.now()}`,
      entityId: batch?.id || null,
      entityRef: batch?.sweepRef || res.toBucket,
      userId,
      gateway: gw,
      subMethod: batch?.mode || null,
      merchantWallet: isOrange
        ? getOrangeMoneyBucketMsisdn(res.toBucket)
        : getAfriMoneyBucketMsisdn(res.toBucket),
      accountBucket:
        res.toBucket === "DELIVERY"
          ? PlatformAccountBucket.DELIVERY
          : res.toBucket === "GENERAL"
          ? PlatformAccountBucket.GENERAL
          : PlatformAccountBucket.PRIVATE,
      eventType: res.pendingVerification ? "HOLD_PENDING" : "FAILED",
      status: res.pendingVerification ? "PENDING" : "FAILED",
      source: sourceLabel,
      channel,
      amount: res.totalAmount,
      gatewayFtxnId: isOrange ? undefined : (batch?.sweepRef || null),
      omOrderId: isOrange ? (batch?.sweepRef || null) : undefined,
      httpStatus: diag.httpStatus ?? null,
      gatewayStatusCode: diag.gatewayStatusCode ?? null,
      durationMs: diag.durationMs ?? null,
      errorReason: res.message,
      requestPayload: {
        ...(batch?.id ? { sweepBatchId: batch.id } : {}),
        entryCount: res.entryCount ?? 0,
        mode: batch?.mode || "C2C_API",
        ...(diag.sanitizedRequest ? { gatewayPayload: diag.sanitizedRequest } : {}),
      },
      responsePayload: diag.rawResponse ?? undefined,
      request,
    })
  }
}

async function authorizeSweep(request: NextRequest): Promise<{
  ok: boolean
  adminId: string | null
}> {
  const session = await auth().catch(() => null)
  if (session?.user && canManagePayouts(session.user)) {
    return { ok: true, adminId: session.user.id }
  }
  const cronSecret = process.env.CRON_SECRET?.trim() || ""
  const authHeader = request.headers.get("authorization")?.trim() || ""
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return { ok: true, adminId: "SYSTEM_DAILY_BATCH" }
  }
  return { ok: false, adminId: null }
}

/**
 * POST /api/admin/payouts/sweep
 * Admin On-Demand "Sweep Now" (live C2C_API or manual ref fallback) per Decision D4.
 */
export async function POST(request: NextRequest) {
  try {
    const authRes = await authorizeSweep(request)
    if (!authRes.ok) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json().catch(() => ({}))
    const rawGateway = String(body?.gateway || "AFRIMONEY").trim().toUpperCase()
    const targetGateway: "AFRIMONEY" | "ORANGE_MONEY" =
      rawGateway === "ORANGE_MONEY" ? "ORANGE_MONEY" : "AFRIMONEY"
    const rawTarget = String(body?.toBucket || "ALL").toUpperCase()
    const rawMode = String(body?.mode || "AUTO").toUpperCase()
    const mode: SweepMode =
      rawMode === "C2C_API" || rawMode === "MANUAL" || rawMode === "C2C_TEST"
        ? rawMode
        : "AUTO"

    if (mode === "C2C_TEST") {
      if (authRes.adminId === "SYSTEM_DAILY_BATCH") {
        return NextResponse.json({ error: "C2C_TEST requires an interactive Admin session" }, { status: 403 })
      }
      const testTarget: C2CTestTarget =
        rawTarget === "DELIVERY"
          ? "DELIVERY"
          : rawTarget === "GENERAL"
          ? "GENERAL"
          : "PRIVATE"
      const testAmount = Number(body?.amount)
      const note = typeof body?.note === "string" ? body.note : null
      const testRes =
        targetGateway === "ORANGE_MONEY"
          ? await executeOrangeP2PTestTransfer({
              toBucket: testTarget,
              amount: testAmount,
              adminId: authRes.adminId,
              note,
            })
          : await executeC2CTestTransfer({
              toBucket: testTarget,
              amount: testAmount,
              adminId: authRes.adminId,
              note,
            })
      await logSweepAuditEvent(testRes, "ADMIN", authRes.adminId, request, targetGateway)
      return NextResponse.json({
        success: true,
        results: [testRes],
      })
    }
    const externalTransferId =
      typeof body?.externalTransferId === "string" ? body.externalTransferId.trim() : ""
    const privateTransferRef =
      typeof body?.privateTransferRef === "string" ? body.privateTransferRef.trim() : ""
    const deliveryTransferRef =
      typeof body?.deliveryTransferRef === "string" ? body.deliveryTransferRef.trim() : ""
    const note = typeof body?.note === "string" ? body.note : null
    const rawPendingAction =
      typeof body?.pendingBatchAction === "string"
        ? body.pendingBatchAction.trim().toUpperCase()
        : ""
    const pendingBatchAction =
      rawPendingAction === "CONFIRM_COMPLETED" || rawPendingAction === "MARK_FAILED_RELEASE"
        ? (rawPendingAction as "CONFIRM_COMPLETED" | "MARK_FAILED_RELEASE")
        : null

    const targets: SweepTarget[] =
      rawTarget === "PRIVATE"
        ? ["PRIVATE"]
        : rawTarget === "DELIVERY"
        ? ["DELIVERY"]
        : ["PRIVATE", "DELIVERY"]

    const channel = authRes.adminId === "SYSTEM_DAILY_BATCH" ? "SYSTEM" : "ADMIN"
    const results = []
    for (const t of targets) {
      const targetRef =
        t === "PRIVATE"
          ? privateTransferRef ||
            (targets.length === 1
              ? externalTransferId
              : externalTransferId
              ? `${externalTransferId}_PRI`
              : "")
          : deliveryTransferRef ||
            (targets.length === 1
              ? externalTransferId
              : externalTransferId
              ? `${externalTransferId}_DEL`
              : "")

      const res =
        targetGateway === "ORANGE_MONEY"
          ? await executeOrangeSweepForBucket({
              toBucket: t,
              adminId: authRes.adminId,
              mode,
              externalTransferId: targetRef || null,
              note,
              pendingBatchAction,
            })
          : await executeSweepForBucket({
              toBucket: t,
              adminId: authRes.adminId,
              mode,
              externalTransferId: targetRef || null,
              note,
              pendingBatchAction,
            })
      await logSweepAuditEvent(res, channel, authRes.adminId, request, targetGateway)
      results.push(res)
    }

    return NextResponse.json({
      success: true,
      results,
    })
  } catch (error: any) {
    console.error("[Admin Payout Sweep POST] Error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to execute wallet sweep" },
      { status: 500 }
    )
  }
}

/**
 * GET /api/admin/payouts/sweep
 * Supports automated daily batch scheduler with CRON_SECRET bearer header.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim() || ""
  const authHeader = request.headers.get("authorization")?.trim() || ""
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const rawCronGw = (request.nextUrl.searchParams.get("gateway") || "AFRIMONEY").toUpperCase()
  const cronGateway: "AFRIMONEY" | "ORANGE_MONEY" =
    rawCronGw === "ORANGE_MONEY" ? "ORANGE_MONEY" : "AFRIMONEY"
  const rawCronBucket = (request.nextUrl.searchParams.get("toBucket") || "ALL").toUpperCase()
  const cronTargets: SweepTarget[] =
    rawCronBucket === "PRIVATE"
      ? ["PRIVATE"]
      : rawCronBucket === "DELIVERY"
      ? ["DELIVERY"]
      : ["PRIVATE", "DELIVERY"]

  const results = []
  for (const t of cronTargets) {
    const res =
      cronGateway === "ORANGE_MONEY"
        ? await executeOrangeSweepForBucket({
            toBucket: t,
            adminId: "SYSTEM_DAILY_BATCH",
            mode: "C2C_API",
            note: "Automated daily Orange P2P batch sweep (D4)",
          })
        : await executeSweepForBucket({
            toBucket: t,
            adminId: "SYSTEM_DAILY_BATCH",
            mode: "C2C_API",
            note: "Automated daily batch sweep (D4)",
          })
    await logSweepAuditEvent(res, "SYSTEM", "SYSTEM_DAILY_BATCH", request, cronGateway)
    results.push(res)
  }

  return NextResponse.json({
    success: true,
    gateway: cronGateway,
    results,
  })
}
