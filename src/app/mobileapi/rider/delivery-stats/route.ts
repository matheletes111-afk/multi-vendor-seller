import { NextRequest, NextResponse } from "next/server"
import { getMobileRiderAuth } from "../../_helpers/rider-auth"
import { getRiderDeliveryStats, parseRiderDateRange } from "@/lib/rider-delivery-stats"

/**
 * GET /mobileapi/rider/delivery-stats
 * Query params:
 *   - period: all | today | yesterday | week | this_week | month | last_30_days | custom
 *   - startDate: YYYY-MM-DD or ISO datetime
 *   - endDate: YYYY-MM-DD or ISO datetime
 *   - includeBreakdown: true | false (default: true)
 */
export async function GET(request: NextRequest) {
  const authResult = await getMobileRiderAuth(request)
  if (!authResult.ok) {
    if (authResult.error === "forbidden") {
      return NextResponse.json(
        { success: false, error: "Access denied. Riders only." },
        { status: 403 }
      )
    }
    if (authResult.error === "suspended") {
      return NextResponse.json(
        { success: false, error: "Rider account is suspended." },
        { status: 403 }
      )
    }
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }

  try {
    const { searchParams } = new URL(request.url)
    const period = searchParams.get("period")
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const includeBreakdown = searchParams.get("includeBreakdown") !== "false"

    const parsedRange = parseRiderDateRange({
      period: period || (startDate || endDate ? "custom" : "week"),
      startDate,
      endDate,
    })

    if (!parsedRange.ok) {
      return NextResponse.json({ success: false, error: parsedRange.error }, { status: 400 })
    }

    const stats = await getRiderDeliveryStats(authResult.rider.id, {
      selectedRange: parsedRange,
      includeBreakdown,
    })

    return NextResponse.json({
      success: true,
      data: {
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
      },
    })
  } catch (error: any) {
    console.error("[Mobile API] Rider delivery-stats GET error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load rider delivery statistics." },
      { status: 500 }
    )
  }
}
