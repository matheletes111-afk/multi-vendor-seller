import { NextRequest, NextResponse } from "next/server"
import { PaymentChangeRequestStatus } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePaymentRequests } from "@/lib/rbac"
import { notifyPaymentChangeDecision } from "@/lib/notifications"

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user?.id || !canManagePaymentRequests(session.user as any)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await context.params
  const body = await request.json().catch(() => ({}))
  const action = String(body.action || "").toLowerCase()
  const adminNote = typeof body.adminNote === "string" ? body.adminNote.trim() : null
  const unlockHours = Math.min(Math.max(Number(body.unlockHours) || 48, 1), 168)

  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "Invalid action. Use 'approve' or 'reject'." }, { status: 400 })
  }

  if (action === "reject" && !adminNote) {
    return NextResponse.json(
      { error: "Please provide a reason / note when rejecting a payment change request." },
      { status: 400 }
    )
  }

  const now = new Date()
  const unlockExpiresAt =
    action === "approve" ? new Date(now.getTime() + unlockHours * 60 * 60 * 1000) : null

  const txResult = await prisma.$transaction(async (tx) => {
    const existing = await tx.paymentChangeRequest.findUnique({ where: { id } })
    if (!existing) {
      return { ok: false as const, status: 404, error: "Request not found." }
    }

    const lockKey = `payment-req:${existing.partnerType}:${existing.partnerId}`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`

    if (action === "approve") {
      await tx.paymentChangeRequest.updateMany({
        where: {
          partnerType: existing.partnerType,
          partnerId: existing.partnerId,
          status: PaymentChangeRequestStatus.APPROVED,
          id: { not: id },
        },
        data: { status: PaymentChangeRequestStatus.EXPIRED },
      })
    }

    const updatedCount = await tx.paymentChangeRequest.updateMany({
      where: {
        id,
        status: PaymentChangeRequestStatus.PENDING,
      },
      data: {
        status:
          action === "approve"
            ? PaymentChangeRequestStatus.APPROVED
            : PaymentChangeRequestStatus.REJECTED,
        reviewedByAdminId: session.user.id,
        reviewedAt: now,
        unlockExpiresAt,
        adminNote: adminNote || (action === "approve" ? "Approved by Admin" : null),
      },
    })

    if (updatedCount.count === 0) {
      const latest = await tx.paymentChangeRequest.findUnique({ where: { id } })
      return {
        ok: false as const,
        status: 400,
        error: latest
          ? `This request has already been processed (${latest.status}).`
          : "Request not found.",
      }
    }

    const updated = await tx.paymentChangeRequest.findUnique({ where: { id } })
    return { ok: true as const, updated }
  })

  if (!txResult.ok || !txResult.updated) {
    return NextResponse.json({ error: txResult.error }, { status: txResult.status })
  }

  await notifyPaymentChangeDecision(txResult.updated.id).catch((err) => {
    console.error("[AdminDecision] Failed to dispatch partner notification:", err)
  })

  return NextResponse.json({
    success: true,
    message:
      action === "approve"
        ? `Request approved. Partner can now update payment details once until ${unlockExpiresAt?.toLocaleString()}.`
        : "Request rejected and partner notified.",
    request: txResult.updated,
  })
}
