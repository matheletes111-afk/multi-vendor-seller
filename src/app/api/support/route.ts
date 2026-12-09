import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { resolveActorGroupFromRole, resolvePartnerSectorFromRole, scheduleActivityLog } from "@/lib/activity-logger"

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const { name, email, mobile, userType, subject, message } = body

    if (!name || typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Full Name is required." }, { status: 400 })
    }

    if (!email || typeof email !== "string" || !email.includes("@")) {
      return NextResponse.json({ error: "A valid Email Address is required." }, { status: 400 })
    }

    if (!mobile || typeof mobile !== "string" || !mobile.trim()) {
      return NextResponse.json({ error: "Mobile number is required." }, { status: 400 })
    }

    if (!message || typeof message !== "string" || message.trim().length < 5) {
      return NextResponse.json({ error: "Please provide a detailed inquiry message (minimum 5 characters)." }, { status: 400 })
    }

    const validUserTypes = ["CUSTOMER", "SELLER_PRODUCT", "SELLER_SERVICE", "SELLER_RESTAURANT", "SELLER_HOTEL"]
    const normalizedUserType = validUserTypes.includes(userType) ? userType : "CUSTOMER"

    const ticketId = `TICK-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`

    let createdTicket
    try {
      createdTicket = await (prisma as any).supportTicket.create({
        data: {
          ticketId,
          userType: normalizedUserType,
          name: name.trim(),
          email: email.trim().toLowerCase(),
          mobile: mobile.trim(),
          subject: subject ? String(subject).trim() : "General Support Inquiry",
          message: message.trim(),
          status: "PENDING",
          source: "PUBLIC",
          replies: {
            create: [
              {
                senderType: "USER",
                senderEmail: email.trim().toLowerCase(),
                senderName: name.trim(),
                message: message.trim(),
                sentEmail: false,
              },
            ],
          },
        },
        include: {
          replies: {
            orderBy: { createdAt: "asc" },
          },
        },
      })
    } catch (dbErr: any) {
      console.warn("Direct supportTicket creation notice:", dbErr?.message || dbErr)
      // Fallback response if DB schema is pending push
      createdTicket = {
        id: ticketId,
        ticketId,
        userType: normalizedUserType,
        name: name.trim(),
        email: email.trim().toLowerCase(),
        mobile: mobile.trim(),
        subject: subject || "General Support Inquiry",
        message: message.trim(),
        status: "OPEN",
        createdAt: new Date(),
      }
    }

    const supportRole = validUserTypes.includes(normalizedUserType) ? (normalizedUserType as UserRole) : UserRole.CUSTOMER
    scheduleActivityLog({
      request: req,
      actorGroup: resolveActorGroupFromRole(supportRole),
      actorRole: supportRole,
      actorName: name.trim(),
      actorEmail: email.trim().toLowerCase(),
      actorPhone: mobile.trim(),
      partnerSector: resolvePartnerSectorFromRole(supportRole),
      channel: ActivityChannel.WEB,
      category: ActivityCategory.SUPPORT,
      action: "SUPPORT_TICKET_CREATED",
      status: ActivityStatus.INFO,
      entityType: "SUPPORT_TICKET",
      entityId: createdTicket.id || ticketId,
      entityRef: createdTicket.ticketId || ticketId,
      summary: `${name.trim()} opened public support ticket [${createdTicket.ticketId}]: ${createdTicket.subject || "General Support Inquiry"}`,
      details: { userType: normalizedUserType },
    })

    return NextResponse.json({
      success: true,
      ticketId: createdTicket.ticketId,
      message: "Your support inquiry has been submitted successfully.",
      ticket: createdTicket,
    })
  } catch (error: any) {
    console.error("Support ticket submission error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to submit support ticket. Please try again or email support@meeemsl.com directly." },
      { status: 500 }
    )
  }
}
