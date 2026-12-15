import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const rawLimit = Number.parseInt(searchParams.get("limit") || "20", 10)
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 20

    const [notifications, unreadCount] = await Promise.all([
      prisma.inAppNotification.findMany({
        where: { userId: session.user.id },
        orderBy: { createdAt: "desc" },
        take: limit,
      }),
      prisma.inAppNotification.count({
        where: { userId: session.user.id, isRead: false },
      }),
    ])

    return NextResponse.json({
      success: true,
      notifications,
      unreadCount,
    })
  } catch (error: any) {
    console.error("[Notifications GET] Error:", error?.message || error)
    return NextResponse.json(
      { success: false, error: "Failed to load notifications" },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  const { id, markAll } = body
  const now = new Date()

  if (markAll) {
    await prisma.inAppNotification.updateMany({
      where: { userId: session.user.id, isRead: false },
      data: { isRead: true, readAt: now },
    })
  } else if (id && typeof id === "string") {
    await prisma.inAppNotification.updateMany({
      where: { id, userId: session.user.id, isRead: false },
      data: { isRead: true, readAt: now },
    })
  }

  const unreadCount = await prisma.inAppNotification.count({
    where: { userId: session.user.id, isRead: false },
  })

  return NextResponse.json({ success: true, unreadCount })
}
