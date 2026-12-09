import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { syncRiderStatusToSocket } from "@/lib/order-location"
import { scheduleActivityLog } from "@/lib/activity-logger"

export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id || session.user.role !== "RIDER") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const rider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: {
        id: true,
        isOnline: true,
        currentLatitude: true,
        currentLongitude: true,
        lastLocationUpdate: true,
      },
    })

    if (!rider) {
      return NextResponse.json({ error: "Rider profile not found" }, { status: 404 })
    }

    return NextResponse.json({ success: true, rider })
  } catch (error: any) {
    console.error("[API] Rider status GET error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to fetch status" },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id || session.user.role !== "RIDER") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await req.json().catch(() => ({}))
    const isOnline = Boolean(body.isOnline)

    const previousRider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: { isOnline: true },
    })

    const rider = await prisma.rider.update({
      where: { userId: session.user.id },
      data: {
        isOnline,
        lastLocationUpdate: new Date(),
      },
      select: {
        id: true,
        isOnline: true,
        currentLatitude: true,
        currentLongitude: true,
        lastLocationUpdate: true,
      },
    })

    await syncRiderStatusToSocket({
      riderId: rider.id,
      isOnline: rider.isOnline,
      latitude: rider.currentLatitude,
      longitude: rider.currentLongitude,
    })

    if (previousRider && previousRider.isOnline !== rider.isOnline) {
      scheduleActivityLog({
        request: req,
        actorGroup: ActivityActorGroup.RIDER,
        actorRole: UserRole.RIDER,
        actorUserId: session.user.id,
        actorName: session.user.name,
        actorEmail: session.user.email,
        partnerSector: "RIDER",
        partnerId: rider.id,
        partnerDisplayName: session.user.name || "Rider",
        channel: ActivityChannel.WEB,
        category: ActivityCategory.DELIVERY,
        action: rider.isOnline ? "RIDER_WENT_ONLINE" : "RIDER_WENT_OFFLINE",
        status: ActivityStatus.INFO,
        entityType: "RIDER",
        entityId: rider.id,
        summary: `Rider ${session.user.name || rider.id} went ${rider.isOnline ? "ONLINE" : "OFFLINE"}`,
      })
    }

    return NextResponse.json({ success: true, rider })
  } catch (error: any) {
    console.error("[API] Rider status update error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to update status" },
      { status: 500 }
    )
  }
}
