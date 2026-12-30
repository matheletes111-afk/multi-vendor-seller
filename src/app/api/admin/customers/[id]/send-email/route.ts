import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { sendAdminCustomCustomerEmail } from "@/lib/email"
import { sendPushNotificationToUser } from "@/lib/firebase-messaging"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { requireAdminCustomerAccess } from "@/lib/admin-customer-helpers"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse
    const session = access.session!

    const { id } = await params
    const body = await request.json().catch(() => ({}))
    const subject = typeof body.subject === "string" ? body.subject.trim() : ""
    const message = typeof body.message === "string" ? body.message.trim() : ""
    const ctaText = typeof body.ctaText === "string" ? body.ctaText.trim() : ""
    const ctaUrl = typeof body.ctaUrl === "string" ? body.ctaUrl.trim() : ""
    const sendInAppNotification = body.sendInAppNotification !== false

    if (!subject) {
      return NextResponse.json({ error: "Email subject is required." }, { status: 400 })
    }
    if (!message) {
      return NextResponse.json({ error: "Email message is required." }, { status: 400 })
    }

    const customer = await prisma.user.findFirst({
      where: { id, role: UserRole.CUSTOMER },
      select: { id: true, name: true, email: true },
    })

    if (!customer) {
      return NextResponse.json({ error: "Customer not found." }, { status: 404 })
    }

    if (!customer.email || !customer.email.trim()) {
      return NextResponse.json(
        { error: "This customer does not have an email address on file." },
        { status: 400 }
      )
    }

    const result = await sendAdminCustomCustomerEmail({
      to: customer.email.trim(),
      customerName: customer.name,
      subject,
      message,
      campaignLabel: "Direct Message",
      ctaText: ctaText || null,
      ctaUrl: ctaUrl || null,
      adminName: session.user.name || "Admin",
    })

    if (!result.success) {
      return NextResponse.json(
        { error: result.error?.message || "Failed to send email to customer." },
        { status: 500 }
      )
    }

    let inAppNotified = false
    if (sendInAppNotification) {
      try {
        await prisma.inAppNotification.create({
          data: {
            userId: customer.id,
            title: subject,
            body: message.length > 240 ? `${message.slice(0, 237)}...` : message,
            type: "ADMIN_MESSAGE",
            link: "/customer",
          },
        })
        inAppNotified = true
        await sendPushNotificationToUser(customer.id, {
          title: subject,
          body: message.length > 120 ? `${message.slice(0, 117)}...` : message,
        }).catch(() => {})
      } catch {
        // Non-blocking
      }
    }

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      actorUserId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      channel: ActivityChannel.ADMIN_PANEL,
      category: ActivityCategory.ADMIN_GOVERNANCE,
      action: "CUSTOMER_DIRECT_EMAIL_SENT",
      status: ActivityStatus.SUCCESS,
      entityType: "USER",
      entityId: customer.id,
      entityRef: customer.email,
      summary: `Admin sent direct email "${subject}" to customer ${customer.email}`,
      details: { inAppNotified },
    })

    return NextResponse.json({
      success: true,
      sentTo: customer.email.trim(),
      inAppNotified,
    })
  } catch (error: any) {
    console.error("[Admin Customer Direct Email] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to send customer email" },
      { status: 500 }
    )
  }
}
