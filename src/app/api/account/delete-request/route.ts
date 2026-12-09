import { NextResponse } from "next/server"
import { ActivityCategory, ActivityStatus, UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { resolveActorGroupFromRole, resolvePartnerSectorFromRole, scheduleActivityLog } from "@/lib/activity-logger"

export async function POST(req: Request) {
  try {
    const session = await auth()
    const body = await req.json().catch(() => ({}))
    const { role, panelSlug, reason, feedback, panelSettingsUrl } = body

    if (!reason) {
      return NextResponse.json(
        { error: "Reason for deletion is required." },
        { status: 400 }
      )
    }

    const ticketId = `DEL-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`
    const requestTimestamp = new Date().toISOString()

    const requestRecord = {
      ticketId,
      timestamp: requestTimestamp,
      userId: session?.user?.id || "guest-or-unauthenticated",
      userEmail: session?.user?.email || "not-provided",
      role: role || "CUSTOMER",
      panelSlug: panelSlug || "customer",
      reason,
      feedback: feedback || "",
      panelSettingsUrl: panelSettingsUrl || "",
      status: "PENDING_REVIEW",
    }

    console.log("[ACCOUNT_DELETION_REQUEST]", JSON.stringify(requestRecord, null, 2))

    const reqRole = (Object.values(UserRole).includes(requestRecord.role as UserRole)
      ? (requestRecord.role as UserRole)
      : (session?.user?.role as UserRole | undefined) || UserRole.CUSTOMER)
    scheduleActivityLog({
      request: req,
      actorGroup: resolveActorGroupFromRole(reqRole),
      actorRole: reqRole,
      actorUserId: session?.user?.id || null,
      actorName: session?.user?.name || null,
      actorEmail: session?.user?.email || null,
      partnerSector: resolvePartnerSectorFromRole(reqRole),
      category: ActivityCategory.ACCOUNT,
      action: "ACCOUNT_DELETION_REQUESTED",
      status: ActivityStatus.INFO,
      entityType: "USER",
      entityId: session?.user?.id || null,
      entityRef: ticketId,
      summary: `${session?.user?.email || reqRole} submitted account deletion request [${ticketId}]`,
      details: { panelSlug: requestRecord.panelSlug, reason },
    })

    return NextResponse.json({
      success: true,
      message: "Account deletion request received successfully.",
      ticketId,
      scheduledReviewDate: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
    })
  } catch (error: any) {
    console.error("[ACCOUNT_DELETION_ERROR]", error)
    return NextResponse.json(
      { error: "Internal server error processing deletion request." },
      { status: 500 }
    )
  }
}
