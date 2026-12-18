import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isSuperAdmin } from "@/lib/rbac"
import {
  buildMonitoringSummaryForRider,
  fetchRiderAssignmentsForMonitoring,
  resolveMonitoringDateRange,
} from "@/lib/rider-monitoring"

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isSuperAdmin(session.user)) {
      return NextResponse.json(
        { error: "Forbidden: Super Admin access required." },
        { status: 403 }
      )
    }

    const { id } = await context.params
    const { searchParams } = new URL(request.url)
    const period = searchParams.get("period") || "today"
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const statusFilter = (searchParams.get("status") || "ALL").toUpperCase()

    const parsedRange = resolveMonitoringDateRange({ period, startDate, endDate })
    if (!parsedRange.ok) {
      return NextResponse.json({ error: parsedRange.error }, { status: 400 })
    }

    const riderRecord = await prisma.rider.findFirst({
      where: {
        OR: [{ id }, { userId: id }],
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
      },
    })

    if (!riderRecord) {
      return NextResponse.json({ error: "Rider not found" }, { status: 404 })
    }

    const assignments = await fetchRiderAssignmentsForMonitoring(
      [riderRecord.id],
      parsedRange
    )
    const built = buildMonitoringSummaryForRider(riderRecord, assignments, parsedRange)

    const trips =
      statusFilter && statusFilter !== "ALL"
        ? built.filteredAssignments.filter((t) => {
            if (statusFilter === "NON_ACCEPTED") {
              return t.status === "REJECTED" || t.status === "TIMED_OUT"
            }
            if (statusFilter === "IN_PROGRESS") {
              return ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(t.status)
            }
            return t.status === statusFilter
          })
        : built.filteredAssignments

    return NextResponse.json({
      success: true,
      range: {
        period: parsedRange.period,
        label: parsedRange.label,
        startDate: parsedRange.startDate?.toISOString() ?? null,
        endDate: parsedRange.endDate?.toISOString() ?? null,
      },
      rider: built.summary,
      dailyBreakdown: built.dailyBreakdown,
      trips,
    })
  } catch (error: any) {
    console.error("[SUPER_ADMIN_SINGLE_RIDER_MONITORING_GET]", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load rider monitoring details." },
      { status: 500 }
    )
  }
}
