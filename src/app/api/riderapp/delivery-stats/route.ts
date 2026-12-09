import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { getRiderDeliveryStats, parseRiderDateRange } from "@/lib/rider-delivery-stats"

/**
 * GET /api/riderapp/delivery-stats
 * Query params:
 *   - period: all | today | yesterday | week | this_week | month | last_30_days | custom
 *   - startDate: YYYY-MM-DD or ISO datetime
 *   - endDate: YYYY-MM-DD or ISO datetime
 *   - includeBreakdown: true | false (default: true)
 */
export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id || session.user.role !== "RIDER") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const rider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: { id: true },
    })

    if (!rider) {
      return NextResponse.json({ error: "Rider profile not found" }, { status: 404 })
    }

    const { searchParams } = new URL(req.url)
    const period = searchParams.get("period")
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const includeBreakdown = searchParams.get("includeBreakdown") !== "false"

    // Default to `week` when neither period nor custom dates are requested
    const parsedRange = parseRiderDateRange({
      period: period || (startDate || endDate ? "custom" : "week"),
      startDate,
      endDate,
    })

    if (!parsedRange.ok) {
      return NextResponse.json({ success: false, error: parsedRange.error }, { status: 400 })
    }

    const stats = await getRiderDeliveryStats(rider.id, {
      selectedRange: parsedRange,
      includeBreakdown,
    })

    return NextResponse.json({
      success: true,
      filters: {
        period: parsedRange.period,
        startDate: parsedRange.startDate ? parsedRange.startDate.toISOString() : null,
        endDate: parsedRange.endDate ? parsedRange.endDate.toISOString() : null,
        isCustom: parsedRange.isCustom,
      },
      summary: {
        daily: stats.daily,
        weekly: stats.weekly,
        thisWeek: stats.thisWeek,
        monthly: stats.monthly,
        last30Days: stats.last30Days,
        allTime: stats.allTime,
        custom: stats.custom,
      },
      selectedRange: stats.selectedRange,
      dailyBreakdown: stats.dailyBreakdown,
      currency: stats.currency,
      generatedAt: stats.generatedAt,
    })
  } catch (error: any) {
    console.error("[API] Rider delivery-stats GET error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load rider delivery statistics." },
      { status: 500 }
    )
  }
}
