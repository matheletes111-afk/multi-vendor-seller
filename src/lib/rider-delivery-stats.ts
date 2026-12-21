import { prisma } from "@/lib/prisma"
import { isPrepaidGatewayMethod } from "@/lib/platform-split-ledger"

export type RiderStatsPeriod =
  | "all"
  | "today"
  | "yesterday"
  | "week"
  | "this_week"
  | "month"
  | "last_30_days"
  | "custom"

export interface DeliveryBucketStats {
  label: string
  period: string
  deliveredCount: number
  inProgressCount: number
  offeredCount: number
  cancelledCount: number
  totalAssignedCount: number
  earnings: number
  prepaidEarnings: number
  codEarnings: number
  startDate: string | null
  endDate: string | null
}

export interface DailyBreakdownPoint {
  date: string // YYYY-MM-DD
  label: string
  deliveredCount: number
  inProgressCount: number
  offeredCount: number
  cancelledCount: number
  earnings: number
}

export interface RiderDeliveryStatsPayload {
  daily: DeliveryBucketStats
  weekly: DeliveryBucketStats
  thisWeek: DeliveryBucketStats
  monthly: DeliveryBucketStats
  last30Days: DeliveryBucketStats
  allTime: DeliveryBucketStats
  custom: DeliveryBucketStats | null
  selectedRange: DeliveryBucketStats
  dailyBreakdown: DailyBreakdownPoint[]
  currency: "NLe"
  generatedAt: string
}

export interface ParsedRiderDateRange {
  ok: true
  period: RiderStatsPeriod
  isCustom: boolean
  label: string
  startDate: Date | null
  endDate: Date | null
  prismaFilter: { gte?: Date; lte?: Date } | undefined
}

export interface ParsedRiderDateRangeError {
  ok: false
  error: string
}

const ACTIVE_STATUSES = new Set([
  "ACCEPTED",
  "AT_PICKUP",
  "PICKED_UP",
  "OUT_FOR_DELIVERY",
])

const CANCELLED_STATUSES = new Set([
  "REJECTED",
  "TIMED_OUT",
  "CANCELLED_BY_RIDER",
  "REASSIGNED_BY_ADMIN",
])

export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function formatDayLabel(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })
}

function parseBoundaryDate(input: string, bound: "start" | "end"): Date | null {
  const trimmed = input.trim()
  if (!trimmed) return null

  // Match plain calendar date YYYY-MM-DD so server local calendar boundaries stay aligned
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1])
    const month = Number(dateOnlyMatch[2]) - 1
    const day = Number(dateOnlyMatch[3])
    const dt =
      bound === "start"
        ? new Date(year, month, day, 0, 0, 0, 0)
        : new Date(year, month, day, 23, 59, 59, 999)
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== year ||
      dt.getMonth() !== month ||
      dt.getDate() !== day
    ) {
      return null
    }
    return dt
  }

  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed
}

/**
 * Parses standard preset periods (`today`, `yesterday`, `week`, `this_week`, `month`, `last_30_days`, `all`)
 * as well as custom `startDate` / `endDate` query parameters consistently for Web & Mobile APIs.
 */
export function parseRiderDateRange(params: {
  period?: string | null
  startDate?: string | null
  endDate?: string | null
  now?: Date
}): ParsedRiderDateRange | ParsedRiderDateRangeError {
  const now = params.now ? new Date(params.now) : new Date()
  const rawPeriod = (params.period || "all").trim().toLowerCase()
  const rawStart = params.startDate?.trim() || ""
  const rawEnd = params.endDate?.trim() || ""

  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999
  )

  if (rawPeriod === "custom" || rawStart.length > 0 || rawEnd.length > 0) {
    let start: Date | null = null
    let end: Date | null = null

    if (rawStart) {
      start = parseBoundaryDate(rawStart, "start")
      if (!start) {
        return {
          ok: false,
          error: "Invalid startDate format. Expected YYYY-MM-DD or valid ISO-8601 date.",
        }
      }
    }

    if (rawEnd) {
      end = parseBoundaryDate(rawEnd, "end")
      if (!end) {
        return {
          ok: false,
          error: "Invalid endDate format. Expected YYYY-MM-DD or valid ISO-8601 date.",
        }
      }
    }

    if (!start && !end) {
      return {
        ok: false,
        error: "Custom period requires at least one of startDate or endDate.",
      }
    }

    if (start && end && start.getTime() > end.getTime()) {
      return {
        ok: false,
        error: "Invalid date range: startDate cannot be after endDate.",
      }
    }

    const prismaFilter: { gte?: Date; lte?: Date } = {}
    if (start) prismaFilter.gte = start
    if (end) prismaFilter.lte = end

    const startLabel = start ? formatLocalDateKey(start) : "Start"
    const endLabel = end ? formatLocalDateKey(end) : "Now"

    return {
      ok: true,
      period: "custom",
      isCustom: true,
      label: `Custom (${startLabel} to ${endLabel})`,
      startDate: start,
      endDate: end,
      prismaFilter,
    }
  }

  if (rawPeriod === "today" || rawPeriod === "daily") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
    return {
      ok: true,
      period: "today",
      isCustom: false,
      label: "Daily (Today)",
      startDate: start,
      endDate: endOfToday,
      prismaFilter: { gte: start, lte: endOfToday },
    }
  }

  if (rawPeriod === "yesterday") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0)
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999)
    return {
      ok: true,
      period: "yesterday",
      isCustom: false,
      label: "Yesterday",
      startDate: start,
      endDate: end,
      prismaFilter: { gte: start, lte: end },
    }
  }

  if (rawPeriod === "week" || rawPeriod === "weekly") {
    // Today + previous 6 days = 7 full calendar days
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0)
    return {
      ok: true,
      period: "week",
      isCustom: false,
      label: "Weekly (Last 7 Days)",
      startDate: start,
      endDate: endOfToday,
      prismaFilter: { gte: start, lte: endOfToday },
    }
  }

  if (rawPeriod === "this_week") {
    const dayOfWeek = now.getDay() // 0 = Sun, 1 = Mon ...
    const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1
    const start = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - diffToMonday,
      0,
      0,
      0,
      0
    )
    return {
      ok: true,
      period: "this_week",
      isCustom: false,
      label: "This Week (Mon-Today)",
      startDate: start,
      endDate: endOfToday,
      prismaFilter: { gte: start, lte: endOfToday },
    }
  }

  if (rawPeriod === "month" || rawPeriod === "monthly") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
    return {
      ok: true,
      period: "month",
      isCustom: false,
      label: "Monthly (This Month)",
      startDate: start,
      endDate: endOfToday,
      prismaFilter: { gte: start, lte: endOfToday },
    }
  }

  if (rawPeriod === "last_30_days" || rawPeriod === "30days") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 0, 0, 0, 0)
    return {
      ok: true,
      period: "last_30_days",
      isCustom: false,
      label: "Last 30 Days",
      startDate: start,
      endDate: endOfToday,
      prismaFilter: { gte: start, lte: endOfToday },
    }
  }

  if (rawPeriod === "all" || rawPeriod === "") {
    return {
      ok: true,
      period: "all",
      isCustom: false,
      label: "All Time",
      startDate: null,
      endDate: null,
      prismaFilter: undefined,
    }
  }

  return {
    ok: false,
    error: `Unsupported period "${params.period}". Allowed: all, today, yesterday, week, this_week, month, last_30_days, custom.`,
  }
}

/**
 * Builds a Prisma WHERE fragment for `RiderDeliveryAssignment` date filtering,
 * using `deliveredAt` (with fallback to `offeredAt`) for completed deliveries and `offeredAt` otherwise.
 */
export function buildRiderAssignmentDateWhere(
  dateFilter: { gte?: Date; lte?: Date } | undefined,
  scope: "completed" | "all" | "offered_only"
): Record<string, any> | undefined {
  if (!dateFilter || (!dateFilter.gte && !dateFilter.lte)) {
    return undefined
  }
  if (scope === "completed") {
    return {
      OR: [
        { deliveredAt: dateFilter },
        { AND: [{ deliveredAt: null }, { offeredAt: dateFilter }] },
      ],
    }
  }
  if (scope === "all") {
    return {
      OR: [
        { status: "DELIVERED", deliveredAt: dateFilter },
        { status: "DELIVERED", deliveredAt: null, offeredAt: dateFilter },
        { status: { not: "DELIVERED" }, offeredAt: dateFilter },
      ],
    }
  }
  return { offeredAt: dateFilter }
}

export interface RiderAssignmentStatsInput {
  id: string
  status: string
  sellerId: string | null
  orderItemId: string | null
  offeredAt: Date
  deliveredAt: Date | null
  order: {
    paymentMethod: string | null
    shipping: number | null
    items: Array<{
      id: string
      sellerId: string | null
      shippingAmount: number | null
    }>
  } | null
}

/**
 * Shared delivery fee calculator matching rider settings, revenue, and orders APIs.
 */
export function calculateRiderAssignmentFee(a: RiderAssignmentStatsInput): number {
  const assignedItems = (a.order?.items || []).filter((item) =>
    a.orderItemId
      ? item.id === a.orderItemId
      : !a.sellerId || item.sellerId === a.sellerId
  )
  const itemsShippingSum = assignedItems.reduce(
    (sum, item) => sum + (Number(item.shippingAmount) || 0),
    0
  )
  return itemsShippingSum > 0 ? itemsShippingSum : Number(a.order?.shipping || 0)
}

function isPrepaidPayment(paymentMethod: string | null | undefined): boolean {
  return isPrepaidGatewayMethod(paymentMethod)
}

function getEffectiveAssignmentDate(a: RiderAssignmentStatsInput): Date {
  if (a.status === "DELIVERED" && a.deliveredAt) {
    return new Date(a.deliveredAt)
  }
  return new Date(a.offeredAt)
}

function isInDateWindow(dt: Date, start: Date | null, end: Date | null): boolean {
  const t = dt.getTime()
  if (start && t < start.getTime()) return false
  if (end && t > end.getTime()) return false
  return true
}

function computeBucket(
  assignments: RiderAssignmentStatsInput[],
  meta: {
    label: string
    period: string
    startDate: Date | null
    endDate: Date | null
  }
): DeliveryBucketStats {
  let deliveredCount = 0
  let inProgressCount = 0
  let offeredCount = 0
  let cancelledCount = 0
  let totalAssignedCount = 0
  let earnings = 0
  let prepaidEarnings = 0
  let codEarnings = 0

  for (const a of assignments) {
    const dt = getEffectiveAssignmentDate(a)
    if (!isInDateWindow(dt, meta.startDate, meta.endDate)) {
      continue
    }

    totalAssignedCount += 1

    if (a.status === "DELIVERED") {
      deliveredCount += 1
      const fee = calculateRiderAssignmentFee(a)
      earnings += fee
      if (isPrepaidPayment(a.order?.paymentMethod)) {
        prepaidEarnings += fee
      } else {
        codEarnings += fee
      }
    } else if (ACTIVE_STATUSES.has(a.status)) {
      inProgressCount += 1
    } else if (a.status === "OFFERED") {
      offeredCount += 1
    } else if (CANCELLED_STATUSES.has(a.status)) {
      cancelledCount += 1
    }
  }

  return {
    label: meta.label,
    period: meta.period,
    deliveredCount,
    inProgressCount,
    offeredCount,
    cancelledCount,
    totalAssignedCount,
    earnings: Number(earnings.toFixed(2)),
    prepaidEarnings: Number(prepaidEarnings.toFixed(2)),
    codEarnings: Number(codEarnings.toFixed(2)),
    startDate: meta.startDate ? meta.startDate.toISOString() : null,
    endDate: meta.endDate ? meta.endDate.toISOString() : null,
  }
}

function buildDailyBreakdown(
  assignments: RiderAssignmentStatsInput[],
  rangeStart: Date | null,
  rangeEnd: Date | null,
  now: Date
): DailyBreakdownPoint[] {
  const defaultEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  const effectiveEnd = rangeEnd || defaultEnd
  // If no explicit start is provided (e.g. `period=all`), default the timeline chart to the last 30 days
  const effectiveStart =
    rangeStart ||
    new Date(
      effectiveEnd.getFullYear(),
      effectiveEnd.getMonth(),
      effectiveEnd.getDate() - 29,
      0,
      0,
      0,
      0
    )

  const pointMap = new Map<string, DailyBreakdownPoint>()

  const startDay = new Date(
    effectiveStart.getFullYear(),
    effectiveStart.getMonth(),
    effectiveStart.getDate()
  )
  const endDay = new Date(
    effectiveEnd.getFullYear(),
    effectiveEnd.getMonth(),
    effectiveEnd.getDate()
  )
  const totalDays =
    Math.floor((endDay.getTime() - startDay.getTime()) / (24 * 60 * 60 * 1000)) + 1

  // Fill every calendar day for windows up to 120 days so UI charts/lists show zero-count days too
  if (totalDays > 0 && totalDays <= 120) {
    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i)
      const key = formatLocalDateKey(d)
      pointMap.set(key, {
        date: key,
        label: formatDayLabel(d),
        deliveredCount: 0,
        inProgressCount: 0,
        offeredCount: 0,
        cancelledCount: 0,
        earnings: 0,
      })
    }
  }

  for (const a of assignments) {
    const dt = getEffectiveAssignmentDate(a)
    if (!isInDateWindow(dt, rangeStart, rangeEnd)) continue

    const key = formatLocalDateKey(dt)
    let point = pointMap.get(key)
    if (!point) {
      point = {
        date: key,
        label: formatDayLabel(dt),
        deliveredCount: 0,
        inProgressCount: 0,
        offeredCount: 0,
        cancelledCount: 0,
        earnings: 0,
      }
      pointMap.set(key, point)
    }

    if (a.status === "DELIVERED") {
      point.deliveredCount += 1
      point.earnings = Number((point.earnings + calculateRiderAssignmentFee(a)).toFixed(2))
    } else if (ACTIVE_STATUSES.has(a.status)) {
      point.inProgressCount += 1
    } else if (a.status === "OFFERED") {
      point.offeredCount += 1
    } else if (CANCELLED_STATUSES.has(a.status)) {
      point.cancelledCount += 1
    }
  }

  return Array.from(pointMap.values()).sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Computes Daily, Weekly, Monthly, All-Time, and optional Custom date-range delivery stats
 * from an already-fetched array of rider assignments (zero extra DB queries).
 */
export function computeRiderDeliveryStatsFromAssignments(
  assignments: RiderAssignmentStatsInput[],
  options?: {
    selectedRange?: ParsedRiderDateRange
    includeBreakdown?: boolean
    now?: Date
  }
): RiderDeliveryStatsPayload {
  const now = options?.now ? new Date(options.now) : new Date()
  const includeBreakdown = options?.includeBreakdown !== false

  const dailyRange = parseRiderDateRange({ period: "today", now }) as ParsedRiderDateRange
  const weeklyRange = parseRiderDateRange({ period: "week", now }) as ParsedRiderDateRange
  const thisWeekRange = parseRiderDateRange({ period: "this_week", now }) as ParsedRiderDateRange
  const monthlyRange = parseRiderDateRange({ period: "month", now }) as ParsedRiderDateRange
  const last30DaysRange = parseRiderDateRange({
    period: "last_30_days",
    now,
  }) as ParsedRiderDateRange
  const allTimeRange = parseRiderDateRange({ period: "all", now }) as ParsedRiderDateRange

  const daily = computeBucket(assignments, dailyRange)
  const weekly = computeBucket(assignments, weeklyRange)
  const thisWeek = computeBucket(assignments, thisWeekRange)
  const monthly = computeBucket(assignments, monthlyRange)
  const last30Days = computeBucket(assignments, last30DaysRange)
  const allTime = computeBucket(assignments, allTimeRange)

  const selectedParsed = options?.selectedRange || dailyRange
  const custom = selectedParsed.isCustom ? computeBucket(assignments, selectedParsed) : null

  const selectedRange =
    selectedParsed.period === "today"
      ? daily
      : selectedParsed.period === "week"
        ? weekly
        : selectedParsed.period === "this_week"
          ? thisWeek
          : selectedParsed.period === "month"
            ? monthly
            : selectedParsed.period === "last_30_days"
              ? last30Days
              : selectedParsed.period === "all"
                ? allTime
                : custom || computeBucket(assignments, selectedParsed)

  const dailyBreakdown = includeBreakdown
    ? buildDailyBreakdown(assignments, selectedParsed.startDate, selectedParsed.endDate, now)
    : []

  return {
    daily,
    weekly,
    thisWeek,
    monthly,
    last30Days,
    allTime,
    custom,
    selectedRange,
    dailyBreakdown,
    currency: "NLe",
    generatedAt: now.toISOString(),
  }
}

/**
 * Queries all assignments for the rider and returns full Daily, Weekly, Monthly,
 * All-Time, and optional Custom Range delivery statistics.
 */
export async function getRiderDeliveryStats(
  riderId: string,
  options?: {
    selectedRange?: ParsedRiderDateRange
    includeBreakdown?: boolean
    now?: Date
  }
): Promise<RiderDeliveryStatsPayload> {
  const assignments = await prisma.riderDeliveryAssignment.findMany({
    where: { riderId },
    select: {
      id: true,
      status: true,
      sellerId: true,
      orderItemId: true,
      offeredAt: true,
      deliveredAt: true,
      order: {
        select: {
          paymentMethod: true,
          shipping: true,
          items: {
            select: {
              id: true,
              sellerId: true,
              shippingAmount: true,
            },
          },
        },
      },
    },
  })

  return computeRiderDeliveryStatsFromAssignments(assignments, options)
}

/**
 * Computes the accurate package Order Amount for a rider delivery assignment.
 * On single-seller orders, preserves the exact order totalAmount; on multi-vendor orders,
 * sums only the items belonging to this rider's seller package plus its delivery fee.
 */
export function computeAssignmentPackageOrderAmount(
  assignment: any,
  assignedItems: any[]
): number {
  const allItems = Array.isArray(assignment?.order?.items) ? assignment.order.items : []
  const isFullOrderForRider =
    allItems.length > 0 && assignedItems.length === allItems.length

  if (isFullOrderForRider && Number(assignment?.order?.totalAmount || 0) > 0) {
    return Number(Number(assignment.order.totalAmount).toFixed(2))
  }

  if (assignedItems.length > 0) {
    const itemsSubtotal = assignedItems.reduce(
      (sum: number, item: any) =>
        sum + (Number(item.subtotalInclGst ?? item.subtotal ?? (Number(item.price || 0) * Number(item.quantity || 1))) || 0),
      0
    )
    const itemsShipping = assignedItems.reduce(
      (sum: number, item: any) => sum + (Number(item.shippingAmount) || 0),
      0
    )
    const fee =
      itemsShipping > 0
        ? itemsShipping
        : Number(assignment?.deliveryFee || calculateRiderAssignmentFee(assignment) || 0)
    return Number((itemsSubtotal + fee).toFixed(2))
  }

  return Number(Number(assignment?.order?.totalAmount || 0).toFixed(2))
}
