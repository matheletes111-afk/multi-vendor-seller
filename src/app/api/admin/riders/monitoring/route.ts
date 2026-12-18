import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isSuperAdmin } from "@/lib/rbac"
import {
  buildMonitoringSummaryForRider,
  fetchRiderAssignmentsForMonitoring,
  resolveMonitoringDateRange,
} from "@/lib/rider-monitoring"

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !isSuperAdmin(session.user)) {
      return NextResponse.json(
        { error: "Forbidden: Super Admin access required." },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const period = searchParams.get("period") || "today"
    const startDate = searchParams.get("startDate")
    const endDate = searchParams.get("endDate")
    const search = (searchParams.get("search") || "").trim().toLowerCase()
    const zone = (searchParams.get("zone") || "ALL").trim()
    const sortBy = (searchParams.get("sortBy") || "trips").toLowerCase()
    const onlyFlagged = searchParams.get("flagged") === "true"

    const parsedRange = resolveMonitoringDateRange({ period, startDate, endDate })
    if (!parsedRange.ok) {
      return NextResponse.json({ error: parsedRange.error }, { status: 400 })
    }

    const ridersRaw = await prisma.rider.findMany({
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
      orderBy: { createdAt: "desc" },
    })

    const allAssignments = await fetchRiderAssignmentsForMonitoring(
      ridersRaw.map((r) => r.id),
      parsedRange
    )

    const assignmentsByRider = new Map<string, any[]>()
    for (const a of allAssignments) {
      const list = assignmentsByRider.get(a.riderId) || []
      list.push(a)
      assignmentsByRider.set(a.riderId, list)
    }

    let items = ridersRaw.map((rider) => {
      const riderAssignments = assignmentsByRider.get(rider.id) || []
      return buildMonitoringSummaryForRider(rider, riderAssignments, parsedRange).summary
    })

    if (search) {
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(search) ||
          item.email.toLowerCase().includes(search) ||
          (item.phone || "").toLowerCase().includes(search) ||
          (item.vehicleNumber || "").toLowerCase().includes(search)
      )
    }

    if (zone && zone !== "ALL") {
      items = items.filter((item) => item.selectedZones.includes(zone))
    }

    if (onlyFlagged) {
      items = items.filter((item) => item.trips.deliberateNonAcceptanceFlag)
    }

    items.sort((a, b) => {
      if (sortBy === "generated") {
        return b.generated.totalGenerated - a.generated.totalGenerated
      }
      if (sortBy === "fees") {
        return b.generated.deliveryFees - a.generated.deliveryFees
      }
      if (sortBy === "responsetime") {
        const aTime = a.responseMetrics.avgResponseTimeSeconds ?? Number.MAX_SAFE_INTEGER
        const bTime = b.responseMetrics.avgResponseTimeSeconds ?? Number.MAX_SAFE_INTEGER
        return aTime - bTime
      }
      if (sortBy === "nonacceptance") {
        return b.trips.nonAcceptanceCount - a.trips.nonAcceptanceCount
      }
      return b.trips.deliveredCount - a.trips.deliveredCount
    })

    const allResponseSamples = items
      .map((i) => i.responseMetrics.avgResponseTimeSeconds)
      .filter((v): v is number => v !== null)

    const totalAccepted = items.reduce((s, i) => s + i.trips.acceptedCount, 0)
    const totalNonAccepted = items.reduce((s, i) => s + i.trips.nonAcceptanceCount, 0)
    const totalDecision = totalAccepted + totalNonAccepted

    const overview = {
      totalRiders: items.length,
      activeRidersWithTrips: items.filter((i) => i.trips.totalTripsCount > 0).length,
      totalDeliveredTrips: items.reduce((s, i) => s + i.trips.deliveredCount, 0),
      totalInProgressTrips: items.reduce((s, i) => s + i.trips.inProgressCount, 0),
      totalOffersSent: items.reduce((s, i) => s + i.trips.totalOffersReceived, 0),
      totalAccepted,
      totalRejected: items.reduce((s, i) => s + i.trips.rejectedCount, 0),
      totalTimedOut: items.reduce((s, i) => s + i.trips.timedOutCount, 0),
      totalNonAcceptance: totalNonAccepted,
      flaggedRidersCount: items.filter((i) => i.trips.deliberateNonAcceptanceFlag).length,
      fleetAcceptanceRatePct:
        totalDecision > 0 ? Number(((totalAccepted / totalDecision) * 100).toFixed(1)) : 100,
      fleetAvgResponseTimeSeconds:
        allResponseSamples.length > 0
          ? Math.round(allResponseSamples.reduce((s, v) => s + v, 0) / allResponseSamples.length)
          : null,
      totalDeliveryFeesGenerated: Number(
        items.reduce((s, i) => s + i.generated.deliveryFees, 0).toFixed(2)
      ),
      totalOrderValueGenerated: Number(
        items.reduce((s, i) => s + i.generated.orderValue, 0).toFixed(2)
      ),
      totalGenerated: Number(
        items.reduce((s, i) => s + i.generated.totalGenerated, 0).toFixed(2)
      ),
      currency: "NLe",
    }

    return NextResponse.json({
      success: true,
      range: {
        period: parsedRange.period,
        label: parsedRange.label,
        startDate: parsedRange.startDate?.toISOString() ?? null,
        endDate: parsedRange.endDate?.toISOString() ?? null,
      },
      overview,
      riders: items,
    })
  } catch (error: any) {
    console.error("[SUPER_ADMIN_RIDER_MONITORING_GET]", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load rider monitoring data." },
      { status: 500 }
    )
  }
}
