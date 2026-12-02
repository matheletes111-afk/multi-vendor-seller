import { PaymentChangeRequestStatus, PaymentPartnerType } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import {
  completePartnerPaymentUnlock,
  getPartnerPaymentLockState,
  resolvePartnerContextById,
  resolvePartnerContextByUserId,
} from "@/lib/payment-lock"
import {
  notifyPaymentChangeDecision,
  notifyPaymentChangeRequested,
  notifyPaymentDetailsUpdated,
} from "@/lib/notifications"

export async function finalizePartnerPaymentUnlock(
  requestId: string | null | undefined,
  newDetailsSource: any
) {
  if (!requestId) return null
  const completed = await completePartnerPaymentUnlock(requestId, newDetailsSource)
  if (completed) {
    await notifyPaymentDetailsUpdated(completed.id).catch((err) => {
      console.error("[PaymentChangeRequest] Notify updated error:", err)
    })
  }
  return completed
}

export async function getPartnerPaymentStatusPayload(userId: string) {
  const ctx = await resolvePartnerContextByUserId(userId)
  if (!ctx) {
    return { ok: false as const, status: 404, error: "Partner profile not found." }
  }

  const lockState = await getPartnerPaymentLockState(
    ctx.partnerType,
    ctx.partnerId,
    ctx.isAccepted
  )

  const recentRequests = await prisma.paymentChangeRequest.findMany({
    where: {
      partnerType: ctx.partnerType,
      partnerId: ctx.partnerId,
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: {
      id: true,
      status: true,
      reason: true,
      requesterEmail: true,
      adminNote: true,
      reviewedAt: true,
      unlockExpiresAt: true,
      completedAt: true,
      createdAt: true,
    },
  })

  return {
    ok: true as const,
    partnerType: ctx.partnerType,
    partnerId: ctx.partnerId,
    partnerName: ctx.partnerName,
    currentPayment: ctx.currentSnapshot,
    paymentLock: lockState,
    recentRequests,
  }
}

export async function createPartnerPaymentChangeRequest({
  userId,
  reason,
  requesterEmail,
}: {
  userId: string
  reason: string
  requesterEmail?: string | null
}) {
  const cleanReason = typeof reason === "string" ? reason.trim() : ""
  if (cleanReason.length < 5) {
    return {
      ok: false as const,
      status: 400,
      error: "Please explain why you need to update your payment / agent details (minimum 5 characters).",
    }
  }

  const ctx = await resolvePartnerContextByUserId(userId)
  if (!ctx) {
    return { ok: false as const, status: 404, error: "Partner profile not found." }
  }

  if (!ctx.isAccepted) {
    return {
      ok: false as const,
      status: 400,
      error: "Your account is not yet approved. You can edit payment details directly in Settings or Onboarding.",
    }
  }

  const resolvedEmail =
    (typeof requesterEmail === "string" && requesterEmail.trim()) ||
    ctx.user.email ||
    null

  if (resolvedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedEmail)) {
    return {
      ok: false as const,
      status: 400,
      error: "Please enter a valid contact email address.",
    }
  }

  const lockKey = `payment-req:${ctx.partnerType}:${ctx.partnerId}`
  const txResult = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

    const lockState = await getPartnerPaymentLockState(
      ctx.partnerType,
      ctx.partnerId,
      ctx.isAccepted,
      tx
    )

    if (lockState.lockStatus === "UNLOCKED") {
      return {
        ok: false as const,
        status: 400,
        error: "Your payment settings are already unlocked by Admin. You can update them directly from Settings.",
      }
    }

    if (lockState.lockStatus === "PENDING_REQUEST") {
      return {
        ok: false as const,
        status: 400,
        error: "You already have a pending payment change request awaiting Admin confirmation.",
      }
    }

    const created = await tx.paymentChangeRequest.create({
      data: {
        userId: ctx.user.id,
        partnerType: ctx.partnerType,
        partnerId: ctx.partnerId,
        partnerName: ctx.partnerName,
        status: PaymentChangeRequestStatus.PENDING,
        reason: cleanReason,
        requesterEmail: resolvedEmail,
        requesterPhone: ctx.user.phone || null,
        previousSnapshot: ctx.currentSnapshot as any,
      },
    })

    const updatedLockState = await getPartnerPaymentLockState(
      ctx.partnerType,
      ctx.partnerId,
      ctx.isAccepted,
      tx
    )

    return {
      ok: true as const,
      created,
      updatedLockState,
    }
  })

  if (!txResult.ok) {
    return txResult
  }

  await notifyPaymentChangeRequested(txResult.created.id).catch((err) => {
    console.error("[PaymentChangeRequest] Notify admin error:", err)
  })

  return {
    ok: true as const,
    request: txResult.created,
    paymentLock: txResult.updatedLockState,
    message:
      "Official payment change request submitted. Admin has been notified via email, SMS, and dashboard notification.",
  }
}

export async function createManualAdminUnlock({
  partnerType,
  partnerId,
  adminUserId,
  adminNote,
  unlockHours = 48,
}: {
  partnerType: PaymentPartnerType
  partnerId: string
  adminUserId: string
  adminNote?: string | null
  unlockHours?: number
}) {
  const ctx = await resolvePartnerContextById(partnerType, partnerId)
  if (!ctx) {
    return { ok: false as const, status: 404, error: "Partner record not found." }
  }

  if (!ctx.isAccepted) {
    return {
      ok: false as const,
      status: 400,
      error: "Partner is not yet approved, so payment settings are already editable.",
    }
  }

  const now = new Date()
  const safeHours = Math.min(Math.max(Number(unlockHours) || 48, 1), 168)
  const unlockExpiresAt = new Date(now.getTime() + safeHours * 60 * 60 * 1000)
  const lockKey = `payment-req:${partnerType}:${partnerId}`

  const targetRequest = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

    // Always expire any previously open unlock before issuing a new unlock
    await tx.paymentChangeRequest.updateMany({
      where: {
        partnerType,
        partnerId,
        status: PaymentChangeRequestStatus.APPROVED,
      },
      data: { status: PaymentChangeRequestStatus.EXPIRED },
    })

    const existingPending = await tx.paymentChangeRequest.findFirst({
      where: {
        partnerType,
        partnerId,
        status: PaymentChangeRequestStatus.PENDING,
      },
      orderBy: { createdAt: "desc" },
    })

    if (existingPending) {
      return tx.paymentChangeRequest.update({
        where: { id: existingPending.id },
        data: {
          status: PaymentChangeRequestStatus.APPROVED,
          reviewedByAdminId: adminUserId,
          reviewedAt: now,
          unlockExpiresAt,
          adminNote: adminNote?.trim() || "Approved by Admin",
        },
      })
    }

    return tx.paymentChangeRequest.create({
      data: {
        userId: ctx.user.id,
        partnerType: ctx.partnerType,
        partnerId: ctx.partnerId,
        partnerName: ctx.partnerName,
        status: PaymentChangeRequestStatus.APPROVED,
        reason: adminNote?.trim() || "Official email request confirmed by Admin",
        requesterEmail: ctx.user.email || null,
        requesterPhone: ctx.user.phone || null,
        previousSnapshot: ctx.currentSnapshot as any,
        reviewedByAdminId: adminUserId,
        reviewedAt: now,
        unlockExpiresAt,
        adminNote: adminNote?.trim() || "Unlocked by Admin via partner management",
      },
    })
  })

  await notifyPaymentChangeDecision(targetRequest.id).catch((err) => {
    console.error("[PaymentChangeRequest] Notify partner error:", err)
  })

  return {
    ok: true as const,
    request: targetRequest,
    message: `Payment details unlocked for ${ctx.partnerName} until ${unlockExpiresAt.toLocaleString()}.`,
  }
}
