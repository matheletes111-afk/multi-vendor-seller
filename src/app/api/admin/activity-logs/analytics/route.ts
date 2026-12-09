import { NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, Prisma } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canAccessModule, hasBackofficeAccess } from "@/lib/rbac"
import { resolveExtendedDateFilter } from "@/lib/admin-date-filters"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user || !hasBackofficeAccess(session.user)) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    if (!canAccessModule(session.user, "activity-logs")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const timeframe = (searchParams.get("timeframe") || "monthly").toLowerCase()
    const dateFilter = resolveExtendedDateFilter(searchParams)
    const dateWhere: Prisma.PlatformActivityLogWhereInput = dateFilter ? { createdAt: dateFilter } : {}
    const isSingleDay =
      timeframe === "today" ||
      timeframe === "daily" ||
      timeframe === "specific" ||
      Boolean(searchParams.get("specificDate"))

    // 1. Trend Series + Panel & Category Breakdown
    const [
      rawLogsForTrend,
      byRole,
      byCategory,
      topPartnersRaw,
      topCustomersRaw,
      approvedSellers,
      approvedHotelSellers,
      approvedRestSellers,
      activePartnerKeys,
    ] = await Promise.all([
      prisma.platformActivityLog.findMany({
        where: dateWhere,
        select: { createdAt: true, actorGroup: true },
        orderBy: { createdAt: "asc" },
        take: 25000,
      }),
      prisma.platformActivityLog.groupBy({
        by: ["actorRole"],
        where: dateWhere,
        _count: { _all: true },
      }),
      prisma.platformActivityLog.groupBy({
        by: ["category"],
        where: dateWhere,
        _count: { _all: true },
      }),
      prisma.platformActivityLog.groupBy({
        by: ["partnerId"],
        where: { ...dateWhere, actorGroup: ActivityActorGroup.PARTNER, partnerId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { partnerId: "desc" } },
        take: 15,
      }),
      prisma.platformActivityLog.groupBy({
        by: ["actorUserId"],
        where: { ...dateWhere, actorGroup: ActivityActorGroup.CUSTOMER, actorUserId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { actorUserId: "desc" } },
        take: 15,
      }),
      prisma.seller.findMany({
        where: { isApproved: true, isSuspended: false },
        select: {
          id: true,
          type: true,
          store: { select: { name: true } },
          businessInfo: { select: { businessName: true } },
          user: { select: { name: true, email: true, phone: true } },
        },
        take: 2000,
      }),
      prisma.hotelSeller.findMany({
        where: { isApproved: true, isSuspended: false },
        select: {
          id: true,
          businessInfo: { select: { businessName: true } },
          user: { select: { name: true, email: true, phone: true } },
        },
        take: 1000,
      }),
      prisma.restaurantSeller.findMany({
        where: { isApproved: true, isSuspended: false },
        select: {
          id: true,
          businessInfo: { select: { businessName: true } },
          user: { select: { name: true, email: true, phone: true } },
        },
        take: 1000,
      }),
      prisma.platformActivityLog.findMany({
        where: { ...dateWhere, actorGroup: ActivityActorGroup.PARTNER, partnerId: { not: null } },
        distinct: ["partnerId"],
        select: { partnerId: true },
      }),
    ])

    // Resolve canonical display details for grouped top Partners & Customers (avoids groupBy fragmentation)
    const partnerLookup = new Map<string, { name: string; sector: string }>()
    for (const s of approvedSellers) {
      partnerLookup.set(s.id, {
        name: s.store?.name || s.businessInfo?.businessName || s.user?.name || "Seller",
        sector: s.type,
      })
    }
    for (const hs of approvedHotelSellers) {
      partnerLookup.set(hs.id, {
        name: hs.businessInfo?.businessName || hs.user?.name || "Hotel Partner",
        sector: "HOTEL",
      })
    }
    for (const rs of approvedRestSellers) {
      partnerLookup.set(rs.id, {
        name: rs.businessInfo?.businessName || rs.user?.name || "Restaurant Partner",
        sector: "RESTAURANT",
      })
    }

    const topPartnerIds = topPartnersRaw
      .map((p) => p.partnerId)
      .filter((id): id is string => Boolean(id))
    const unresolvedPartnerIds = topPartnerIds.filter((id) => !partnerLookup.has(id))
    const topCustomerIds = topCustomersRaw
      .map((c) => c.actorUserId)
      .filter((id): id is string => Boolean(id))

    const [fallbackPartnerLogs, topCustomerUsers] = await Promise.all([
      unresolvedPartnerIds.length > 0
        ? prisma.platformActivityLog.findMany({
            where: { partnerId: { in: unresolvedPartnerIds } },
            select: { partnerId: true, partnerDisplayName: true, partnerSector: true, actorName: true },
            orderBy: { createdAt: "desc" },
          })
        : Promise.resolve([]),
      topCustomerIds.length > 0
        ? prisma.user.findMany({
            where: { id: { in: topCustomerIds } },
            select: { id: true, name: true, email: true, phone: true },
          })
        : Promise.resolve([]),
    ])

    for (const log of fallbackPartnerLogs) {
      if (log.partnerId && !partnerLookup.has(log.partnerId)) {
        partnerLookup.set(log.partnerId, {
          name: log.partnerDisplayName || log.actorName || "Partner",
          sector: log.partnerSector || "PARTNER",
        })
      }
    }
    const customerLookup = new Map(topCustomerUsers.map((u) => [u.id, u]))

    // Build trend buckets using consistent local date components (matching admin-date-filters.ts)
    const useMonthlyBuckets = timeframe === "365days" || timeframe === "yearly" || timeframe === "all"
    const bucketMap = new Map<
      string,
      { key: string; label: string; partner: number; customer: number; rider: number; admin: number; total: number }
    >()

    for (const row of rawLogsForTrend) {
      const d = new Date(row.createdAt)
      const yr = d.getFullYear()
      const mo = String(d.getMonth() + 1).padStart(2, "0")
      const dy = String(d.getDate()).padStart(2, "0")
      const localYmd = `${yr}-${mo}-${dy}`

      let key: string
      let label: string
      if (isSingleDay) {
        const hr = String(d.getHours()).padStart(2, "0")
        key = `${localYmd}-${hr}`
        label = `${hr}:00`
      } else if (useMonthlyBuckets) {
        key = `${yr}-${mo}`
        label = d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
      } else {
        key = localYmd
        label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
      }

      let b = bucketMap.get(key)
      if (!b) {
        b = { key, label, partner: 0, customer: 0, rider: 0, admin: 0, total: 0 }
        bucketMap.set(key, b)
      }
      b.total += 1
      if (row.actorGroup === "PARTNER") b.partner += 1
      else if (row.actorGroup === "CUSTOMER") b.customer += 1
      else if (row.actorGroup === "RIDER") b.rider += 1
      else if (row.actorGroup === "ADMIN") b.admin += 1
    }

    const activePartnerSet = new Set(activePartnerKeys.map((p) => p.partnerId).filter(Boolean))
    const dormantApprovedPartners: Array<{
      partnerId: string
      name: string
      sector: string
      email: string | null
      phone: string | null
    }> = []

    for (const s of approvedSellers) {
      if (!activePartnerSet.has(s.id)) {
        dormantApprovedPartners.push({
          partnerId: s.id,
          name: s.store?.name || s.businessInfo?.businessName || s.user?.name || "Seller",
          sector: s.type,
          email: s.user?.email || null,
          phone: s.user?.phone || null,
        })
      }
    }
    for (const hs of approvedHotelSellers) {
      if (!activePartnerSet.has(hs.id)) {
        dormantApprovedPartners.push({
          partnerId: hs.id,
          name: hs.businessInfo?.businessName || hs.user?.name || "Hotel Partner",
          sector: "HOTEL",
          email: hs.user?.email || null,
          phone: hs.user?.phone || null,
        })
      }
    }
    for (const rs of approvedRestSellers) {
      if (!activePartnerSet.has(rs.id)) {
        dormantApprovedPartners.push({
          partnerId: rs.id,
          name: rs.businessInfo?.businessName || rs.user?.name || "Restaurant Partner",
          sector: "RESTAURANT",
          email: rs.user?.email || null,
          phone: rs.user?.phone || null,
        })
      }
    }

    // 2. Rider Performance Scorecard ("Which Riders Are Doing Good Jobs")
    // Strictly align live online status with /admin/riders/live-track (10-min GPS heartbeat OR active delivery)
    const assignmentDateWhere = dateFilter ? { offeredAt: dateFilter } : {}
    const RIDER_HEARTBEAT_TTL_MS = 10 * 60 * 1000
    const nowMs = Date.now()
    const [allRiders, riderAssignments] = await Promise.all([
      prisma.rider.findMany({
        select: {
          id: true,
          userId: true,
          isApproved: true,
          isSuspended: true,
          status: true,
          onboardingCompleted: true,
          isOnline: true,
          lastLocationUpdate: true,
          vehicleName: true,
          vehicleNumber: true,
          user: { select: { name: true, phone: true, email: true } },
          deliveryAssignments: {
            where: {
              status: { in: ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"] },
            },
            select: { id: true },
            take: 1,
          },
        },
      }),
      prisma.riderDeliveryAssignment.findMany({
        where: assignmentDateWhere,
        select: {
          riderId: true,
          status: true,
          offeredAt: true,
          acceptedAt: true,
          pickedUpAt: true,
          deliveredAt: true,
          deliveryProofImage: true,
          deliveryFee: true,
          codAmountCollected: true,
        },
      }),
    ])

    const riderStatsMap = new Map<
      string,
      {
        riderId: string
        userId: string
        name: string
        phone: string | null
        vehicleName: string | null
        vehicleNumber: string | null
        isOnline: boolean
        operationalStatus: "FREE" | "ON_DELIVERY" | "OFFLINE"
        lastLocationUpdate: string | null
        isApproved: boolean
        isSuspended: boolean
        offeredCount: number
        acceptedCount: number
        rejectedCount: number
        timedOutCount: number
        cancelledCount: number
        deliveredCount: number
        proofCount: number
        totalDeliveryFees: number
        totalCodCollected: number
        acceptSecSum: number
        acceptSecSamples: number
        pickupMinSum: number
        pickupMinSamples: number
        deliveryMinSum: number
        deliveryMinSamples: number
      }
    >()

    for (const r of allRiders) {
      const isBusy = (r.deliveryAssignments?.length ?? 0) > 0
      const lastUpdateMs = r.lastLocationUpdate ? new Date(r.lastLocationUpdate).getTime() : 0
      const isLocationRecent = lastUpdateMs > 0 && nowMs - lastUpdateMs < RIDER_HEARTBEAT_TTL_MS
      const isEligible = Boolean(r.isApproved && !r.isSuspended && r.status === "APPROVED" && r.onboardingCompleted)

      let operationalStatus: "FREE" | "ON_DELIVERY" | "OFFLINE" = "OFFLINE"
      if (isEligible && r.isOnline) {
        if (isBusy) operationalStatus = "ON_DELIVERY"
        else if (isLocationRecent) operationalStatus = "FREE"
      }

      riderStatsMap.set(r.id, {
        riderId: r.id,
        userId: r.userId,
        name: r.user?.name || "Rider",
        phone: r.user?.phone || null,
        vehicleName: r.vehicleName || null,
        vehicleNumber: r.vehicleNumber || null,
        isOnline: operationalStatus !== "OFFLINE",
        operationalStatus,
        lastLocationUpdate: r.lastLocationUpdate ? r.lastLocationUpdate.toISOString() : null,
        isApproved: r.isApproved,
        isSuspended: r.isSuspended,
        offeredCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        timedOutCount: 0,
        cancelledCount: 0,
        deliveredCount: 0,
        proofCount: 0,
        totalDeliveryFees: 0,
        totalCodCollected: 0,
        acceptSecSum: 0,
        acceptSecSamples: 0,
        pickupMinSum: 0,
        pickupMinSamples: 0,
        deliveryMinSum: 0,
        deliveryMinSamples: 0,
      })
    }

    for (const a of riderAssignments) {
      const st = riderStatsMap.get(a.riderId)
      if (!st) continue
      st.offeredCount += 1
      if (a.acceptedAt) {
        st.acceptedCount += 1
        const diffSec = (a.acceptedAt.getTime() - a.offeredAt.getTime()) / 1000
        if (diffSec >= 0 && diffSec < 3600) {
          st.acceptSecSum += diffSec
          st.acceptSecSamples += 1
        }
      }
      if (a.pickedUpAt && a.acceptedAt) {
        const diffMin = (a.pickedUpAt.getTime() - a.acceptedAt.getTime()) / 60000
        if (diffMin >= 0 && diffMin < 1440) {
          st.pickupMinSum += diffMin
          st.pickupMinSamples += 1
        }
      }
      if (a.status === "REJECTED") st.rejectedCount += 1
      else if (a.status === "TIMED_OUT") st.timedOutCount += 1
      else if (a.status === "CANCELLED_BY_RIDER" || a.status === "FAILED") st.cancelledCount += 1
      else if (a.status === "DELIVERED") {
        st.deliveredCount += 1
        if (a.deliveryProofImage) st.proofCount += 1
        st.totalDeliveryFees += Number(a.deliveryFee || 0)
        st.totalCodCollected += Number(a.codAmountCollected || 0)
        if (a.deliveredAt && a.acceptedAt) {
          const delMin = (a.deliveredAt.getTime() - a.acceptedAt.getTime()) / 60000
          if (delMin >= 0 && delMin < 2880) {
            st.deliveryMinSum += delMin
            st.deliveryMinSamples += 1
          }
        }
      }
    }

    const riderPerformance = Array.from(riderStatsMap.values())
      .map((s) => {
        const acceptanceRate = s.offeredCount > 0 ? Math.round((s.acceptedCount / s.offeredCount) * 100) : 0
        const completionRate = s.acceptedCount > 0 ? Math.round((s.deliveredCount / s.acceptedCount) * 100) : 0
        const proofRate = s.deliveredCount > 0 ? Math.round((s.proofCount / s.deliveredCount) * 100) : 0
        return {
          riderId: s.riderId,
          userId: s.userId,
          name: s.name,
          phone: s.phone,
          vehicleName: s.vehicleName,
          vehicleNumber: s.vehicleNumber,
          isOnline: s.isOnline,
          operationalStatus: s.operationalStatus,
          lastLocationUpdate: s.lastLocationUpdate,
          isApproved: s.isApproved,
          isSuspended: s.isSuspended,
          offeredCount: s.offeredCount,
          acceptedCount: s.acceptedCount,
          rejectedCount: s.rejectedCount,
          timedOutCount: s.timedOutCount,
          cancelledCount: s.cancelledCount,
          deliveredCount: s.deliveredCount,
          acceptanceRate,
          completionRate,
          proofRate,
          avgAcceptSec: s.acceptSecSamples > 0 ? Math.round(s.acceptSecSum / s.acceptSecSamples) : null,
          avgPickupMin: s.pickupMinSamples > 0 ? Math.round(s.pickupMinSum / s.pickupMinSamples) : null,
          avgDeliveryMin: s.deliveryMinSamples > 0 ? Math.round(s.deliveryMinSum / s.deliveryMinSamples) : null,
          totalDeliveryFees: Math.round(s.totalDeliveryFees * 100) / 100,
          totalCodCollected: Math.round(s.totalCodCollected * 100) / 100,
        }
      })
      .sort((a, b) => b.deliveredCount - a.deliveredCount || b.completionRate - a.completionRate || b.offeredCount - a.offeredCount)

    // 3. Most Sold & Least Sold Items across all 4 Sectors (excluding CANCELLED / REFUNDED)
    const orderCreatedWhere = dateFilter ? { createdAt: dateFilter } : {}
    const [
      allProducts,
      productOrderItems,
      allServices,
      serviceOrderItems,
      allFoods,
      foodOrderItems,
      allHotels,
      hotelBookings,
    ] = await Promise.all([
      prisma.product.findMany({
        where: { isDeleted: false },
        select: {
          id: true,
          name: true,
          isActive: true,
          category: { select: { name: true } },
          seller: { select: { store: { select: { name: true } }, businessInfo: { select: { businessName: true } } } },
        },
      }),
      prisma.orderItem.findMany({
        where: {
          productId: { not: null },
          itemStatus: { notIn: ["CANCELLED", "REFUNDED"] },
          order: { status: { notIn: ["CANCELLED", "REFUNDED"] }, ...orderCreatedWhere },
        },
        select: { productId: true, orderId: true, quantity: true, subtotal: true, subtotalInclGst: true },
      }),
      prisma.service.findMany({
        where: { isDeleted: false },
        select: {
          id: true,
          name: true,
          isActive: true,
          serviceCategory: { select: { name: true } },
          seller: { select: { store: { select: { name: true } }, businessInfo: { select: { businessName: true } } } },
        },
      }),
      prisma.orderItem.findMany({
        where: {
          serviceId: { not: null },
          itemStatus: { notIn: ["CANCELLED", "REFUNDED"] },
          order: { status: { notIn: ["CANCELLED", "REFUNDED"] }, ...orderCreatedWhere },
        },
        select: { serviceId: true, orderId: true, quantity: true, subtotal: true, subtotalInclGst: true },
      }),
      prisma.foodItem.findMany({
        where: { isDeleted: false },
        select: {
          id: true,
          name: true,
          category: true,
          isActive: true,
          restaurantSeller: { select: { businessInfo: { select: { businessName: true } } } },
        },
      }),
      prisma.foodOrderItem.findMany({
        where: {
          order: { status: { notIn: ["CANCELLED", "REFUNDED"] }, ...orderCreatedWhere },
        },
        select: { foodItemId: true, orderId: true, quantity: true, subtotal: true },
      }),
      prisma.hotel.findMany({
        where: { isDeleted: false },
        select: {
          id: true,
          name: true,
          city: true,
          isActive: true,
          hotelSeller: { select: { businessInfo: { select: { businessName: true } } } },
        },
      }),
      prisma.hotelBooking.findMany({
        where: {
          status: { not: "CANCELLED" },
          ...orderCreatedWhere,
        },
        select: { id: true, hotelId: true, numberOfRooms: true, totalPrice: true },
      }),
    ])

    function rankSales<T extends { id: string; name: string; partnerName: string; category: string; isActive: boolean }>(
      catalog: T[],
      entries: Array<{ id: string | null; orderId?: string; units: number; revenue: number }>
    ) {
      const agg = new Map<string, { units: number; orderIds: Set<string>; fallbackOrders: number; revenue: number }>()
      for (const e of entries) {
        if (!e.id) continue
        const cur = agg.get(e.id) || { units: 0, orderIds: new Set<string>(), fallbackOrders: 0, revenue: 0 }
        cur.units += e.units
        if (e.orderId) cur.orderIds.add(e.orderId)
        else cur.fallbackOrders += 1
        cur.revenue += e.revenue
        agg.set(e.id, cur)
      }
      const rows = catalog.map((item) => {
        const s = agg.get(item.id)
        const ordersCount = s ? (s.orderIds.size > 0 ? s.orderIds.size : s.fallbackOrders) : 0
        return {
          id: item.id,
          name: item.name,
          partnerName: item.partnerName,
          category: item.category,
          isActive: item.isActive,
          unitsSold: s?.units ?? 0,
          ordersCount,
          revenue: Math.round((s?.revenue ?? 0) * 100) / 100,
        }
      })
      const mostSold = [...rows]
        .filter((r) => r.unitsSold > 0)
        .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue)
        .slice(0, 20)

      const mostIds = new Set(mostSold.map((m) => m.id))
      const nonTopRows = rows.filter((r) => !mostIds.has(r.id))
      const leastPool =
        nonTopRows.length > 0
          ? nonTopRows
          : rows.length > 1
            ? rows.filter(
                (r) => !mostSold.slice(0, Math.ceil(mostSold.length / 2)).some((m) => m.id === r.id)
              )
            : []

      const leastSold = [...leastPool]
        .sort((a, b) => a.unitsSold - b.unitsSold || a.revenue - b.revenue)
        .slice(0, 20)

      return {
        totalActiveItems: rows.length,
        itemsWithSales: rows.filter((r) => r.unitsSold > 0).length,
        itemsWithZeroSales: rows.filter((r) => r.unitsSold === 0).length,
        mostSold,
        leastSold,
      }
    }

    const itemSales = {
      PRODUCT: rankSales(
        allProducts.map((p) => ({
          id: p.id,
          name: p.name,
          partnerName: p.seller?.store?.name || p.seller?.businessInfo?.businessName || "Product Seller",
          category: p.category?.name || "Uncategorized",
          isActive: p.isActive,
        })),
        productOrderItems.map((i) => ({
          id: i.productId,
          orderId: i.orderId,
          units: i.quantity,
          revenue: Number(i.subtotalInclGst ?? i.subtotal ?? 0),
        }))
      ),
      SERVICE: rankSales(
        allServices.map((s) => ({
          id: s.id,
          name: s.name,
          partnerName: s.seller?.store?.name || s.seller?.businessInfo?.businessName || "Service Seller",
          category: s.serviceCategory?.name || "Service",
          isActive: s.isActive,
        })),
        serviceOrderItems.map((i) => ({
          id: i.serviceId,
          orderId: i.orderId,
          units: i.quantity,
          revenue: Number(i.subtotalInclGst ?? i.subtotal ?? 0),
        }))
      ),
      RESTAURANT: rankSales(
        allFoods.map((f) => ({
          id: f.id,
          name: f.name,
          partnerName: f.restaurantSeller?.businessInfo?.businessName || "Restaurant",
          category: f.category || "Food",
          isActive: f.isActive,
        })),
        foodOrderItems.map((i) => ({
          id: i.foodItemId,
          orderId: i.orderId,
          units: i.quantity,
          revenue: Number(i.subtotal ?? 0),
        }))
      ),
      HOTEL: rankSales(
        allHotels.map((h) => ({
          id: h.id,
          name: h.name,
          partnerName: h.hotelSeller?.businessInfo?.businessName || h.name,
          category: h.city || "Hotel",
          isActive: h.isActive,
        })),
        hotelBookings.map((b) => ({
          id: b.hotelId,
          orderId: b.id,
          units: b.numberOfRooms || 1,
          revenue: Number(b.totalPrice ?? 0),
        }))
      ),
    }

    return NextResponse.json({
      success: true,
      trendSeries: Array.from(bucketMap.values()).sort((a, b) => a.key.localeCompare(b.key)),
      byRole: byRole.map((r) => ({ role: r.actorRole || "SYSTEM", count: r._count._all })),
      byCategory: byCategory.map((c) => ({ category: c.category, count: c._count._all })),
      topActivePartners: topPartnersRaw
        .filter((p): p is typeof p & { partnerId: string } => Boolean(p.partnerId))
        .map((p) => {
          const info = partnerLookup.get(p.partnerId)
          return {
            partnerId: p.partnerId,
            name: info?.name || "Partner",
            sector: info?.sector || "PARTNER",
            count: p._count._all,
          }
        }),
      dormantApprovedPartners: dormantApprovedPartners.slice(0, 50),
      topActiveCustomers: topCustomersRaw
        .filter((c): c is typeof c & { actorUserId: string } => Boolean(c.actorUserId))
        .map((c) => {
          const u = customerLookup.get(c.actorUserId)
          return {
            userId: c.actorUserId,
            name: u?.name || u?.email || u?.phone || "Customer",
            email: u?.email || null,
            count: c._count._all,
          }
        }),
      riderPerformance,
      itemSales,
    })
  } catch (error: any) {
    console.error("[Admin Activity Analytics GET Error]:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to load activity analytics" },
      { status: 500 }
    )
  }
}
