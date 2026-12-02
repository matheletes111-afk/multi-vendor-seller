import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { verifyMobileAccessToken } from "@/lib/mobile-jwt"

export const dynamic = "force-dynamic"

function getMobileUserId(request: NextRequest): string | null {
  const authHeader = request.headers.get("Authorization") || request.headers.get("authorization")
  if (!authHeader?.startsWith("Bearer ")) return null
  const token = authHeader.slice(7).trim()
  const payload = verifyMobileAccessToken(token)
  return payload?.userId || null
}

export async function GET(request: NextRequest) {
  const userId = getMobileUserId(request)
  if (!userId) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const rawLimit = Number.parseInt(searchParams.get("limit") || "30", 10)
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 30

  const [notifications, unreadCount] = await Promise.all([
    prisma.inAppNotification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
    prisma.inAppNotification.count({
      where: { userId, isRead: false },
    }),
  ])

  return NextResponse.json({
    success: true,
    data: {
      notifications,
      unread_count: unreadCount,
    },
  })
}

export async function POST(request: NextRequest) {
  const userId = getMobileUserId(request)
  if (!userId) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  const { id, markAll } = body
  const now = new Date()

  if (markAll) {
    await prisma.inAppNotification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: now },
    })
  } else if (id && typeof id === "string") {
    await prisma.inAppNotification.updateMany({
      where: { id, userId, isRead: false },
      data: { isRead: true, readAt: now },
    })
  }

  const unreadCount = await prisma.inAppNotification.count({
    where: { userId, isRead: false },
  })

  return NextResponse.json({
    success: true,
    data: { unread_count: unreadCount },
  })
}
