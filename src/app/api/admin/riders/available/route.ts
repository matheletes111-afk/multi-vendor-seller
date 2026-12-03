import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { hasBackofficeAccess, isProductSeller } from "@/lib/rbac"
import { determineRequiredVehicleForItems, VehicleMatchResult, isRiderVehicleCompatible } from "@/lib/ai-vehicle-matcher"

export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const sessionUser = session.user as any
    const isAdminOrStaff = hasBackofficeAccess(sessionUser)
    const isProdSeller = isProductSeller(sessionUser)
    if (!isAdminOrStaff && !isProdSeller) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const zone = searchParams.get("zone")?.trim()
    const orderId = searchParams.get("orderId")?.trim()
    const requestedSellerId = searchParams.get("sellerId")?.trim()

    let effectiveSellerId = requestedSellerId
    if (!isAdminOrStaff) {
      const ownSeller = await prisma.seller.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      })
      if (!ownSeller) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 })
      }
      effectiveSellerId = ownSeller.id
    }

    let aiVehicleRecommendation: VehicleMatchResult | null = null

    if (orderId) {
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          items: {
            where: {
              productId: { not: null },
              ...(effectiveSellerId ? { sellerId: effectiveSellerId } : {}),
            },
            include: {
              product: { select: { name: true } },
              productVariant: { select: { name: true, weight: true, height: true, width: true, depth: true } },
            },
          },
        },
      })
      if (order && order.items.length > 0) {
        aiVehicleRecommendation = await determineRequiredVehicleForItems(order.items)
      }
    }

    const includeOffline = searchParams.get("includeOffline") === "true"
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000)

    const riders = await prisma.rider.findMany({
      where: {
        isApproved: true,
        isSuspended: false,
        status: "APPROVED",
        onboardingCompleted: true,
        ...(includeOffline ? {} : { isOnline: true, lastLocationUpdate: { gte: tenMinutesAgo } }),
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            phoneCountryCode: true,
            image: true,
          },
        },
        deliveryAssignments: {
          where: {
            status: { in: ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"] },
          },
          select: { id: true, status: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    })

    const availableRiders = riders.map((r) => {
      const isBusy = r.deliveryAssignments.length > 0
      const riderTypes = Array.isArray(r.vehicleTypes) ? (r.vehicleTypes as string[]) : []
      const isVehicleMatch =
        !aiVehicleRecommendation ||
        isRiderVehicleCompatible(r.vehicleTypes, aiVehicleRecommendation.compatibleVehicles)

      return {
        id: r.id,
        userId: r.userId,
        name: r.user?.name || "Rider",
        email: r.user?.email,
        phone: r.user?.phone,
        phoneCountryCode: r.user?.phoneCountryCode || "+232",
        image: r.user?.image || r.profileImage,
        vehicleName: r.vehicleName,
        vehicleNumber: r.vehicleNumber,
        drivingLicenseNo: r.drivingLicenseNo,
        vehicleTypes: riderTypes,
        isVehicleMatch,
        isOnline: Boolean(
          r.isOnline &&
          r.lastLocationUpdate &&
          (Date.now() - new Date(r.lastLocationUpdate).getTime()) < 10 * 60 * 1000
        ),
        isBusy,
        selectedZones: r.selectedZones,
        selectedLocations: r.selectedLocations,
        currentLatitude: r.currentLatitude,
        currentLongitude: r.currentLongitude,
        lastLocationUpdate: r.lastLocationUpdate,
        hasPushToken: Array.isArray(r.deviceTokens) && r.deviceTokens.length > 0,
        deviceTokensCount: Array.isArray(r.deviceTokens) ? r.deviceTokens.length : 0,
      }
    })

    return NextResponse.json({
      success: true,
      riders: availableRiders,
      aiVehicleRecommendation,
    })
  } catch (error: any) {
    console.error("[API] Available riders fetch error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to fetch available riders" },
      { status: 500 }
    )
  }
}
