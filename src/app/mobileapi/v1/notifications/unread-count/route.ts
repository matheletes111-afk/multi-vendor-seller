import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { verifyMobileAccessToken } from "@/lib/mobile-jwt"

export async function GET(request: NextRequest) {
  try {
    const authResult = await getMobileCustomerAuth(request)
    if (!authResult.ok || !authResult.userId) {
      const authHeader = request.headers.get("Authorization") || request.headers.get("authorization")
      if (authHeader?.startsWith("Bearer ")) {
        const payload = verifyMobileAccessToken(authHeader.slice(7).trim())
        if (payload?.userId) {
          const inAppUnread = await prisma.inAppNotification.count({
            where: { userId: payload.userId, isRead: false },
          })
          return NextResponse.json({
            success: true,
            data: {
              unread_count: inAppUnread,
              in_app_unread_count: inAppUnread,
              has_critical: false,
            },
          })
        }
      }
      return NextResponse.json({
        success: true,
        data: {
          unread_count: 0,
          in_app_unread_count: 0,
          has_critical: false,
        },
      })
    }

    const userId = authResult.userId

    const [activeProductOrders, activeFoodOrders, activeHotelBookings, inAppUnread] = await Promise.all([
      prisma.order.count({
        where: {
          customerId: userId,
          status: { in: ["CONFIRMED", "PROCESSING", "SHIPPED", "OUT_FOR_DELIVERY"] },
        },
      }),
      prisma.foodOrder.count({
        where: {
          customerId: userId,
          status: { in: ["CONFIRMED", "PROCESSING", "OUT_FOR_DELIVERY"] },
        },
      }),
      prisma.hotelBooking.count({
        where: {
          userId,
          status: { in: ["PENDING", "CONFIRMED"] },
        },
      }),
      prisma.inAppNotification.count({
        where: { userId, isRead: false },
      }),
    ])

    const totalUnreadCount =
      activeProductOrders + activeFoodOrders + activeHotelBookings + inAppUnread

    return NextResponse.json({
      success: true,
      data: {
        unread_count: totalUnreadCount,
        in_app_unread_count: inAppUnread,
        has_critical: false,
      },
    })
  } catch (error) {
    console.error("Notifications unread count API error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
