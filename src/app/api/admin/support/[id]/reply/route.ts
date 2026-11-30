import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { notifySupportTicketAdminReply } from "@/lib/notifications"

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session || session.user?.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized. Admin access required." }, { status: 401 })
    }

    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const { replyMessage, closeTicket = false } = body

    if (!replyMessage || typeof replyMessage !== "string" || !replyMessage.trim()) {
      return NextResponse.json({ error: "Reply message cannot be empty." }, { status: 400 })
    }

    const ticket = await (prisma as any).supportTicket.findFirst({
      where: {
        OR: [{ id }, { ticketId: id }],
      },
    })

    if (!ticket) {
      return NextResponse.json({ error: "Support ticket not found." }, { status: 404 })
    }

    if (ticket.status === "RESOLVED" || ticket.status === "CLOSED") {
      return NextResponse.json(
        { error: "This support ticket is resolved and closed. Please reopen the ticket before sending additional messages." },
        { status: 400 }
      )
    }

    // 1. Create Reply Record
    const replyRecord = await (prisma as any).supportTicketReply.create({
      data: {
        ticketId: ticket.id,
        senderType: "ADMIN",
        senderEmail: session.user?.email || "support@meeemsl.com",
        senderName: session.user?.name || "MEEEM Admin Support",
        message: replyMessage.trim(),
        sentEmail: ticket.source !== "IN_APP", // only true for public email tickets
      },
    })

    // 2. Update Ticket Status
    const newStatus = closeTicket ? "RESOLVED" : "IN_PROGRESS"
    const updatePayload: any = {
      status: newStatus,
      adminLastReadAt: new Date(), // admin just replied = they read it
    }
    if (closeTicket) {
      updatePayload.closedAt = new Date()
      updatePayload.closedBy = session.user?.email || "Admin"
    }

    const updatedTicket = await (prisma as any).supportTicket.update({
      where: { id: ticket.id },
      data: updatePayload,
      include: {
        replies: {
          orderBy: { createdAt: "asc" },
        },
      },
    })

    // 3. Dispatch Mobile FCM Push (all registered users including IN_APP) & Email (PUBLIC tickets)
    const { emailSent } = await notifySupportTicketAdminReply({
      ticket,
      replyMessage,
      isClosed: closeTicket,
    })

    return NextResponse.json({
      success: true,
      message: `Reply sent successfully${closeTicket ? " and ticket marked as closed" : ""}.`,
      ticket: updatedTicket,
      reply: replyRecord,
      emailSent,
    })
  } catch (error: any) {
    console.error("Error replying to support ticket:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to send support ticket reply." },
      { status: 500 }
    )
  }
}
