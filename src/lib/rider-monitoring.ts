import { prisma } from "@/lib/prisma"
import {
  calculateRiderAssignmentFee,
  formatLocalDateKey,
  parseRiderDateRange,
  type ParsedRiderDateRange,
} from "@/lib/rider-delivery-stats"
import { resolveEffectiveZones } from "@/lib/location-zones"

const IN_PROGRESS_STATUSES = new Set([
  "ACCEPTED",
  "AT_PICKUP",
  "PICKED_UP",
  "OUT_FOR_DELIVERY",
])

const ACCEPTED_OR_BEYOND_STATUSES = new Set([
  "ACCEPTED",
  "AT_PICKUP",
  "PICKED_UP",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
])

export interface RiderMonitoringAssignmentRow {
  id: string
  orderId: string
  orderNumber: string
  status: string
  dispatchMode: string
  attemptNumber: number
  offeredAt: string
  expiresAt: string | null
  respondedAt: string | null
  acceptedAt: string | null
  pickedUpAt: string | null
  deliveredAt: string | null
  cancelledAt: string | null
  responseTimeSeconds: number | null
  responseCategory: "PROMPT" | "MODERATE" | "SLOW" | "REJECTED" | "TIMED_OUT" | "CANCELLED" | "PENDING"
  cancellationReason: string | null
  distanceKm: number | null
  deliveryFee: number
  orderValue: number
  totalGenerated: number
  offerLocation: {
    latitude: number | null
    longitude: number | null
  }
  pickupLocation: {
    name: string
    address: string | null
    latitude: number | null
    longitude: number | null
  }
  dropoffLocation: {
    name: string
    address: string | null
    city: string | null
    latitude: number | null
    longitude: number | null
  }
  deliveryLocation: {
    latitude: number | null
    longitude: number | null
  }
}

export interface RiderMonitoringSummaryItem {
  riderId: string
  userId: string
  name: string
  email: string
  phone: string | null
  phoneCountryCode: string
  profileImage: string | null
  status: string
  isApproved: boolean
  isSuspended: boolean
  onboardingCompleted: boolean
  isOnline: boolean
  lastLocationUpdate: string | null
  currentLatitude: number | null
  currentLongitude: number | null
  vehicleTypes: string[]
  vehicleName: string | null
  vehicleNumber: string | null
  selectedZones: string[]
  selectedLocations: string[]
  trips: {
    deliveredCount: number
    inProgressCount: number
    totalTripsCount: number
    totalOffersReceived: number
    acceptedCount: number
    rejectedCount: number
    timedOutCount: number
    postAcceptCancelledCount: number
    nonAcceptanceCount: number
    acceptanceRatePct: number
    nonAcceptanceRatePct: number
    consecutiveMissedOffers: number
    deliberateNonAcceptanceFlag: boolean
  }
  responseMetrics: {
    avgResponseTimeSeconds: number | null
    avgAcceptTimeSeconds: number | null
    fastestAcceptSeconds: number | null
    slowestAcceptSeconds: number | null
    promptAcceptCount: number
  }
  generated: {
    deliveryFees: number
    orderValue: number
    totalGenerated: number
    currency: "NLe"
  }
}

function getEffectiveAssignmentDate(a: any): Date {
  if (a.status === "DELIVERED" && a.deliveredAt) {
    return new Date(a.deliveredAt)
  }
  return new Date(a.offeredAt)
}

function isWithinRange(date: Date, range: ParsedRiderDateRange): boolean {
  const ts = date.getTime()
  if (range.startDate && ts < range.startDate.getTime()) return false
  if (range.endDate && ts > range.endDate.getTime()) return false
  return true
}

export function resolveAssignmentResponseSeconds(a: any): number | null {
  if (typeof a.responseTimeSeconds === "number" && Number.isFinite(a.responseTimeSeconds)) {
    return Math.max(0, Math.round(a.responseTimeSeconds))
  }
  const offeredMs = a.offeredAt ? new Date(a.offeredAt).getTime() : 0
  if (!offeredMs) return null

  if (a.respondedAt) {
    return Math.max(0, Math.round((new Date(a.respondedAt).getTime() - offeredMs) / 1000))
  }
  if (a.acceptedAt && ACCEPTED_OR_BEYOND_STATUSES.has(a.status)) {
    return Math.max(0, Math.round((new Date(a.acceptedAt).getTime() - offeredMs) / 1000))
  }
  if (a.status === "REJECTED" && a.cancelledAt) {
    return Math.max(0, Math.round((new Date(a.cancelledAt).getTime() - offeredMs) / 1000))
  }
  if (a.status === "TIMED_OUT") {
    if (a.expiresAt) {
      return Math.max(0, Math.round((new Date(a.expiresAt).getTime() - offeredMs) / 1000))
    }
    return 60
  }
  return null
}

function resolveResponseCategory(
  status: string,
  responseTimeSeconds: number | null
): RiderMonitoringAssignmentRow["responseCategory"] {
  if (status === "TIMED_OUT") return "TIMED_OUT"
  if (status === "REJECTED") return "REJECTED"
  if (status === "CANCELLED_BY_RIDER" || status === "REASSIGNED_BY_ADMIN" || status === "FAILED") {
    return "CANCELLED"
  }
  if (status === "OFFERED") return "PENDING"
  if (responseTimeSeconds == null) return "MODERATE"
  if (responseTimeSeconds <= 15) return "PROMPT"
  if (responseTimeSeconds <= 35) return "MODERATE"
  return "SLOW"
}

export function computeOrderAmountsForAssignment(a: any): {
  deliveryFee: number
  orderValue: number
  totalGenerated: number
} {
  const assignedItems = (a.order?.items || []).filter((item: any) =>
    a.orderItemId
      ? item.id === a.orderItemId
      : !a.sellerId || item.sellerId === a.sellerId
  )
  const itemsSubtotal = assignedItems.reduce(
    (sum: number, item: any) => sum + (Number(item.subtotalInclGst ?? item.subtotal) || 0),
    0
  )
  const feeFromCalc = calculateRiderAssignmentFee(a)
  const deliveryFee =
    Number(a.deliveryFee) > 0 ? Number(a.deliveryFee) : Number(feeFromCalc || 0)

  const orderValue =
    itemsSubtotal > 0 ? itemsSubtotal : Math.max(0, Number(a.order?.totalAmount || 0) - deliveryFee)

  return {
    deliveryFee: Number(deliveryFee.toFixed(2)),
    orderValue: Number(orderValue.toFixed(2)),
    totalGenerated: Number((orderValue + deliveryFee).toFixed(2)),
  }
}

export function buildMonitoringSummaryForRider(
  riderRecord: any,
  assignments: any[],
  range: ParsedRiderDateRange
): {
  summary: RiderMonitoringSummaryItem
  filteredAssignments: RiderMonitoringAssignmentRow[]
  dailyBreakdown: Array<{
    date: string
    label: string
    deliveredCount: number
    rejectedCount: number
    timedOutCount: number
    deliveryFees: number
    orderValue: number
    totalGenerated: number
    avgResponseTimeSeconds: number | null
  }>
} {
  const user = riderRecord.user || {}
  const effectiveZones = resolveEffectiveZones(
    (riderRecord.selectedZones as string[]) || [],
    (riderRecord.selectedLocations as string[]) || []
  )
  const selectedLocations = Array.isArray(riderRecord.selectedLocations)
    ? (riderRecord.selectedLocations as string[])
    : []

  const filteredRaw = assignments.filter((a) => isWithinRange(getEffectiveAssignmentDate(a), range))

  // Sort chronologically desc for table, asc for consecutive miss calculation
  const sortedAsc = [...filteredRaw].sort(
    (a, b) => new Date(a.offeredAt).getTime() - new Date(b.offeredAt).getTime()
  )

  let deliveredCount = 0
  let inProgressCount = 0
  let acceptedCount = 0
  let rejectedCount = 0
  let timedOutCount = 0
  let postAcceptCancelledCount = 0
  let deliveryFees = 0
  let orderValue = 0

  const allResponseSeconds: number[] = []
  const acceptResponseSeconds: number[] = []
  let promptAcceptCount = 0
  let consecutiveMissedOffers = 0

  const dayMap = new Map<
    string,
    {
      date: string
      label: string
      deliveredCount: number
      rejectedCount: number
      timedOutCount: number
      deliveryFees: number
      orderValue: number
      totalGenerated: number
      responseSamples: number[]
    }
  >()

  for (const a of sortedAsc) {
    const dt = getEffectiveAssignmentDate(a)
    const dayKey = formatLocalDateKey(dt)
    if (!dayMap.has(dayKey)) {
      dayMap.set(dayKey, {
        date: dayKey,
        label: dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        deliveredCount: 0,
        rejectedCount: 0,
        timedOutCount: 0,
        deliveryFees: 0,
        orderValue: 0,
        totalGenerated: 0,
        responseSamples: [],
      })
    }
    const dayBucket = dayMap.get(dayKey)!
    const respSec = resolveAssignmentResponseSeconds(a)

    if (respSec !== null && a.status !== "OFFERED") {
      allResponseSeconds.push(respSec)
      dayBucket.responseSamples.push(respSec)
    }

    if (a.status === "DELIVERED") {
      deliveredCount += 1
      acceptedCount += 1
      consecutiveMissedOffers = 0
      const amounts = computeOrderAmountsForAssignment(a)
      deliveryFees += amounts.deliveryFee
      orderValue += amounts.orderValue
      dayBucket.deliveredCount += 1
      dayBucket.deliveryFees = Number((dayBucket.deliveryFees + amounts.deliveryFee).toFixed(2))
      dayBucket.orderValue = Number((dayBucket.orderValue + amounts.orderValue).toFixed(2))
      dayBucket.totalGenerated = Number((dayBucket.totalGenerated + amounts.totalGenerated).toFixed(2))

      if (respSec !== null) {
        acceptResponseSeconds.push(respSec)
        if (respSec <= 15) promptAcceptCount += 1
      }
    } else if (IN_PROGRESS_STATUSES.has(a.status)) {
      inProgressCount += 1
      acceptedCount += 1
      consecutiveMissedOffers = 0
      if (respSec !== null) {
        acceptResponseSeconds.push(respSec)
        if (respSec <= 15) promptAcceptCount += 1
      }
    } else if (a.status === "REJECTED") {
      rejectedCount += 1
      consecutiveMissedOffers += 1
      dayBucket.rejectedCount += 1
    } else if (a.status === "TIMED_OUT") {
      const reasonLower = String(a.cancellationReason || "").toLowerCase()
      const isSupersedeOrClaimed =
        reasonLower.includes("superseded") ||
        reasonLower.includes("re-dispatch") ||
        reasonLower.includes("claimed by another")
      if (!isSupersedeOrClaimed) {
        timedOutCount += 1
        consecutiveMissedOffers += 1
        dayBucket.timedOutCount += 1
      }
    } else if (a.status === "CANCELLED_BY_RIDER") {
      postAcceptCancelledCount += 1
    }
  }

  const totalDecisionPool = acceptedCount + rejectedCount + timedOutCount
  const nonAcceptanceCount = rejectedCount + timedOutCount
  const acceptanceRatePct =
    totalDecisionPool > 0 ? Number(((acceptedCount / totalDecisionPool) * 100).toFixed(1)) : 100
  const nonAcceptanceRatePct =
    totalDecisionPool > 0
      ? Number(((nonAcceptanceCount / totalDecisionPool) * 100).toFixed(1))
      : 0

  const deliberateNonAcceptanceFlag =
    timedOutCount >= 3 ||
    consecutiveMissedOffers >= 2 ||
    (totalDecisionPool >= 3 && nonAcceptanceRatePct >= 30)

  const avgResponseTimeSeconds =
    allResponseSeconds.length > 0
      ? Math.round(allResponseSeconds.reduce((s, v) => s + v, 0) / allResponseSeconds.length)
      : null
  const avgAcceptTimeSeconds =
    acceptResponseSeconds.length > 0
      ? Math.round(acceptResponseSeconds.reduce((s, v) => s + v, 0) / acceptResponseSeconds.length)
      : null
  const fastestAcceptSeconds =
    acceptResponseSeconds.length > 0 ? Math.min(...acceptResponseSeconds) : null
  const slowestAcceptSeconds =
    acceptResponseSeconds.length > 0 ? Math.max(...acceptResponseSeconds) : null

  const filteredAssignments: RiderMonitoringAssignmentRow[] = [...filteredRaw]
    .sort((a, b) => getEffectiveAssignmentDate(b).getTime() - getEffectiveAssignmentDate(a).getTime())
    .map((a) => {
      const assignedSeller = a.seller || a.order?.seller || null
      const amounts = computeOrderAmountsForAssignment(a)
      const responseTimeSeconds = resolveAssignmentResponseSeconds(a)
      const storeAddress = [
        assignedSeller?.store?.address || assignedSeller?.businessInfo?.street,
        assignedSeller?.store?.city || assignedSeller?.businessInfo?.city,
      ]
        .filter(Boolean)
        .join(", ")
      const dropAddress = [
        a.order?.shippingAddressLine1,
        a.order?.shippingAddressLine2,
        a.order?.shippingCity,
      ]
        .filter(Boolean)
        .join(", ")

      return {
        id: a.id,
        orderId: a.orderId,
        orderNumber: a.order?.orderNumber || a.orderId.slice(-8),
        status: a.status,
        dispatchMode: a.dispatchMode,
        attemptNumber: a.attemptNumber,
        offeredAt: new Date(a.offeredAt).toISOString(),
        expiresAt: a.expiresAt ? new Date(a.expiresAt).toISOString() : null,
        respondedAt: a.respondedAt ? new Date(a.respondedAt).toISOString() : null,
        acceptedAt: a.acceptedAt ? new Date(a.acceptedAt).toISOString() : null,
        pickedUpAt: a.pickedUpAt ? new Date(a.pickedUpAt).toISOString() : null,
        deliveredAt: a.deliveredAt ? new Date(a.deliveredAt).toISOString() : null,
        cancelledAt: a.cancelledAt ? new Date(a.cancelledAt).toISOString() : null,
        responseTimeSeconds,
        responseCategory: resolveResponseCategory(a.status, responseTimeSeconds),
        cancellationReason: a.cancellationReason || null,
        distanceKm: a.distanceKm ?? null,
        deliveryFee: amounts.deliveryFee,
        orderValue: amounts.orderValue,
        totalGenerated: amounts.totalGenerated,
        offerLocation: {
          latitude: a.riderLatitudeAtOffer ?? null,
          longitude: a.riderLongitudeAtOffer ?? null,
        },
        pickupLocation: {
          name:
            assignedSeller?.store?.name ||
            assignedSeller?.businessInfo?.businessName ||
            "Seller Store",
          address: storeAddress || null,
          latitude: a.pickupLatitude ?? a.sellerLatitude ?? assignedSeller?.store?.lat ?? null,
          longitude: a.pickupLongitude ?? a.sellerLongitude ?? assignedSeller?.store?.lng ?? null,
        },
        dropoffLocation: {
          name: a.order?.shippingFullName || a.order?.customer?.name || "Customer",
          address: dropAddress || null,
          city: a.order?.shippingCity || null,
          latitude: a.dropoffLatitude ?? a.order?.shippingLatitude ?? null,
          longitude: a.dropoffLongitude ?? a.order?.shippingLongitude ?? null,
        },
        deliveryLocation: {
          latitude: a.deliveryLatitude ?? null,
          longitude: a.deliveryLongitude ?? null,
        },
      }
    })

  const dailyBreakdown = Array.from(dayMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      label: d.label,
      deliveredCount: d.deliveredCount,
      rejectedCount: d.rejectedCount,
      timedOutCount: d.timedOutCount,
      deliveryFees: d.deliveryFees,
      orderValue: d.orderValue,
      totalGenerated: d.totalGenerated,
      avgResponseTimeSeconds:
        d.responseSamples.length > 0
          ? Math.round(d.responseSamples.reduce((s, v) => s + v, 0) / d.responseSamples.length)
          : null,
    }))

  const summary: RiderMonitoringSummaryItem = {
    riderId: riderRecord.id,
    userId: riderRecord.userId,
    name: user.name || "Unnamed Rider",
    email: user.email || "",
    phone: user.phone || null,
    phoneCountryCode: user.phoneCountryCode || "+232",
    profileImage: riderRecord.profileImage || user.image || null,
    status: riderRecord.status,
    isApproved: Boolean(riderRecord.isApproved),
    isSuspended: Boolean(riderRecord.isSuspended),
    onboardingCompleted: Boolean(riderRecord.onboardingCompleted),
    isOnline: Boolean(riderRecord.isOnline),
    lastLocationUpdate: riderRecord.lastLocationUpdate
      ? new Date(riderRecord.lastLocationUpdate).toISOString()
      : null,
    currentLatitude: riderRecord.currentLatitude ?? null,
    currentLongitude: riderRecord.currentLongitude ?? null,
    vehicleTypes: Array.isArray(riderRecord.vehicleTypes) ? (riderRecord.vehicleTypes as string[]) : [],
    vehicleName: riderRecord.vehicleName || null,
    vehicleNumber: riderRecord.vehicleNumber || null,
    selectedZones: effectiveZones,
    selectedLocations,
    trips: {
      deliveredCount,
      inProgressCount,
      totalTripsCount: deliveredCount + inProgressCount,
      totalOffersReceived: filteredRaw.length,
      acceptedCount,
      rejectedCount,
      timedOutCount,
      postAcceptCancelledCount,
      nonAcceptanceCount,
      acceptanceRatePct,
      nonAcceptanceRatePct,
      consecutiveMissedOffers,
      deliberateNonAcceptanceFlag,
    },
    responseMetrics: {
      avgResponseTimeSeconds,
      avgAcceptTimeSeconds,
      fastestAcceptSeconds,
      slowestAcceptSeconds,
      promptAcceptCount,
    },
    generated: {
      deliveryFees: Number(deliveryFees.toFixed(2)),
      orderValue: Number(orderValue.toFixed(2)),
      totalGenerated: Number((deliveryFees + orderValue).toFixed(2)),
      currency: "NLe",
    },
  }

  return { summary, filteredAssignments, dailyBreakdown }
}

export function resolveMonitoringDateRange(params: {
  period?: string | null
  startDate?: string | null
  endDate?: string | null
}) {
  return parseRiderDateRange({
    period: params.period || "today",
    startDate: params.startDate,
    endDate: params.endDate,
  })
}

export async function fetchRiderAssignmentsForMonitoring(
  riderIds: string[],
  range?: ParsedRiderDateRange
) {
  if (riderIds.length === 0) return []
  const dateFilter = range?.prismaFilter

  return prisma.riderDeliveryAssignment.findMany({
    where: {
      riderId: { in: riderIds },
      ...(dateFilter
        ? {
            OR: [
              { status: "DELIVERED", deliveredAt: dateFilter },
              { status: "DELIVERED", deliveredAt: null, offeredAt: dateFilter },
              { status: { not: "DELIVERED" }, offeredAt: dateFilter },
            ],
          }
        : {}),
    },
    include: {
      seller: {
        include: {
          store: { select: { name: true, address: true, city: true, lat: true, lng: true } },
          businessInfo: { select: { businessName: true, street: true, city: true } },
        },
      },
      order: {
        select: {
          id: true,
          orderNumber: true,
          totalAmount: true,
          shipping: true,
          paymentMethod: true,
          shippingFullName: true,
          shippingAddressLine1: true,
          shippingAddressLine2: true,
          shippingCity: true,
          shippingLatitude: true,
          shippingLongitude: true,
          customer: { select: { id: true, name: true } },
          seller: {
            include: {
              store: { select: { name: true, address: true, city: true, lat: true, lng: true } },
              businessInfo: { select: { businessName: true, street: true, city: true } },
            },
          },
          items: {
            select: {
              id: true,
              sellerId: true,
              subtotal: true,
              subtotalInclGst: true,
              shippingAmount: true,
            },
          },
        },
      },
    },
    orderBy: { offeredAt: "desc" },
  })
}
