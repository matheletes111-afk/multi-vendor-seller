import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import { notifySellerAccountStatus } from "@/lib/notifications"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  
  if (!session?.user || !isAdmin(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 })
  }

  try {
    const { id } = await params

    const seller = await prisma.seller.findUnique({
      where: { id },
      include: { user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } } }
    })

    if (!seller) {
      return NextResponse.json({ error: "Seller not found" }, { status: 404 })
    }

    await prisma.seller.update({
      where: { id },
      data: { isSuspended: true },
    })

    // ── Send Notification (Email + SMS + Mobile Push) ─────────────────────────
    try {
      await notifySellerAccountStatus({
        userId: seller.userId,
        name: seller.user?.name ?? "Seller",
        email: seller.user?.email,
        phone: seller.user?.phone,
        phoneCountryCode: seller.user?.phoneCountryCode,
        action: "SUSPEND",
      })
    } catch (emailErr) {
      console.error("Failed to send seller suspension notification:", emailErr)
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: "Failed to suspend seller" }, { status: 500 })
  }
}

