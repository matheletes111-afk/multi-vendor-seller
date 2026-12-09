import fs from "fs"
import path from "path"
import {
  ActivityActorGroup,
  ActivityCategory,
  ActivityChannel,
  ActivityStatus,
  Prisma,
  PrismaClient,
  UserRole,
} from "@prisma/client"

if (!process.env.DATABASE_URL) {
  const envPath = path.resolve(process.cwd(), ".env")
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "").trim()
      }
    }
  }
}

const prisma = new PrismaClient()

type LogRow = Prisma.PlatformActivityLogCreateManyInput

const BATCH_SIZE = 300

async function insertBatches(rows: LogRow[]): Promise<number> {
  let inserted = 0
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE)
    const res = await prisma.platformActivityLog.createMany({
      data: chunk,
      skipDuplicates: true,
    })
    inserted += res.count
  }
  return inserted
}

async function main() {
  console.log("🚀 Starting idempotent backfill for PlatformActivityLog...")
  const rows: LogRow[] = []

  // 1. Product & Service Sellers
  const sellers = await prisma.seller.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true, role: true } },
      store: { select: { name: true } },
      businessInfo: { select: { businessName: true } },
    },
  })
  for (const s of sellers) {
    const storeName = s.store?.name || s.businessInfo?.businessName || s.user?.name || "Partner"
    const sector = s.type === "SERVICE" ? "SERVICE" : "PRODUCT"
    rows.push({
      backfillKey: `seller:reg:${s.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: s.user?.role ?? (s.type === "SERVICE" ? UserRole.SELLER_SERVICE : UserRole.SELLER_PRODUCT),
      actorUserId: s.userId,
      actorName: s.user?.name ?? null,
      actorEmail: s.user?.email ?? null,
      actorPhone: s.user?.phone ?? null,
      partnerSector: sector,
      partnerId: s.id,
      partnerDisplayName: storeName,
      category: ActivityCategory.ONBOARDING,
      action: "PARTNER_REGISTERED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "SELLER",
      entityId: s.id,
      entityRef: storeName,
      summary: `${storeName} (${sector} Partner) registered on platform`,
      createdAt: s.createdAt,
    })
    if (s.isApproved) {
      rows.push({
        backfillKey: `seller:app:${s.id}`,
        isBackfilled: true,
        actorGroup: ActivityActorGroup.ADMIN,
        actorRole: UserRole.ADMIN,
        partnerSector: sector,
        partnerId: s.id,
        partnerDisplayName: storeName,
        category: ActivityCategory.ONBOARDING,
        action: "SELLER_APPROVE",
        status: ActivityStatus.SUCCESS,
        channel: ActivityChannel.ADMIN_PANEL,
        entityType: "SELLER",
        entityId: s.userId,
        entityRef: storeName,
        summary: `Admin approved partner ${storeName}`,
        createdAt: s.updatedAt,
      })
    }
  }

  // 2. Hotel Sellers
  const hotelSellers = await prisma.hotelSeller.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      businessInfo: { select: { businessName: true } },
    },
  })
  for (const hs of hotelSellers) {
    const storeName = hs.businessInfo?.businessName || hs.user?.name || "Hotel Partner"
    rows.push({
      backfillKey: `hotelSeller:reg:${hs.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_HOTEL,
      actorUserId: hs.userId,
      actorName: hs.user?.name ?? null,
      actorEmail: hs.user?.email ?? null,
      actorPhone: hs.user?.phone ?? null,
      partnerSector: "HOTEL",
      partnerId: hs.id,
      partnerDisplayName: storeName,
      category: ActivityCategory.ONBOARDING,
      action: "PARTNER_REGISTERED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "SELLER",
      entityId: hs.id,
      entityRef: storeName,
      summary: `${storeName} (HOTEL Partner) registered on platform`,
      createdAt: hs.createdAt,
    })
  }

  // 3. Restaurant Sellers
  const restSellers = await prisma.restaurantSeller.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      businessInfo: { select: { businessName: true } },
    },
  })
  for (const rs of restSellers) {
    const storeName = rs.businessInfo?.businessName || rs.user?.name || "Restaurant Partner"
    rows.push({
      backfillKey: `restSeller:reg:${rs.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_RESTAURANT,
      actorUserId: rs.userId,
      actorName: rs.user?.name ?? null,
      actorEmail: rs.user?.email ?? null,
      actorPhone: rs.user?.phone ?? null,
      partnerSector: "RESTAURANT",
      partnerId: rs.id,
      partnerDisplayName: storeName,
      category: ActivityCategory.ONBOARDING,
      action: "PARTNER_REGISTERED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "SELLER",
      entityId: rs.id,
      entityRef: storeName,
      summary: `${storeName} (RESTAURANT Partner) registered on platform`,
      createdAt: rs.createdAt,
    })
  }

  // 4. Riders
  const riders = await prisma.rider.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
    },
  })
  for (const r of riders) {
    const name = r.user?.name || r.vehicleNumber || "Rider"
    rows.push({
      backfillKey: `rider:reg:${r.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.RIDER,
      actorRole: UserRole.RIDER,
      actorUserId: r.userId,
      actorName: r.user?.name ?? null,
      actorEmail: r.user?.email ?? null,
      actorPhone: r.user?.phone ?? null,
      partnerSector: "RIDER",
      partnerId: r.id,
      partnerDisplayName: name,
      category: ActivityCategory.ONBOARDING,
      action: "RIDER_REGISTERED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.MOBILE_APP,
      entityType: "RIDER",
      entityId: r.id,
      entityRef: name,
      summary: `Rider ${name} registered`,
      createdAt: r.createdAt,
    })
  }

  // Canonical partner lookup maps for downstream payout, review, return and ticket enrichment
  const sellerLookup = new Map(
    sellers.map((s) => {
      const displayName = s.store?.name || s.businessInfo?.businessName || s.user?.name || "Partner"
      const sector = s.type === "SERVICE" ? "SERVICE" : "PRODUCT"
      const role = s.user?.role ?? (sector === "SERVICE" ? UserRole.SELLER_SERVICE : UserRole.SELLER_PRODUCT)
      return [
        s.id,
        {
          userId: s.userId,
          displayName,
          sector,
          role,
          userName: s.user?.name ?? null,
          userEmail: s.user?.email ?? null,
          userPhone: s.user?.phone ?? null,
        },
      ]
    })
  )
  const hotelLookup = new Map(
    hotelSellers.map((hs) => [
      hs.id,
      {
        userId: hs.userId,
        displayName: hs.businessInfo?.businessName || hs.user?.name || "Hotel Partner",
        userName: hs.user?.name ?? null,
        userEmail: hs.user?.email ?? null,
        userPhone: hs.user?.phone ?? null,
      },
    ])
  )
  const restLookup = new Map(
    restSellers.map((rs) => [
      rs.id,
      {
        userId: rs.userId,
        displayName: rs.businessInfo?.businessName || rs.user?.name || "Restaurant Partner",
        userName: rs.user?.name ?? null,
        userEmail: rs.user?.email ?? null,
        userPhone: rs.user?.phone ?? null,
      },
    ])
  )
  const riderLookup = new Map(
    riders.map((r) => [
      r.id,
      {
        userId: r.userId,
        displayName: r.user?.name || r.vehicleNumber || "Rider",
        userName: r.user?.name ?? null,
        userEmail: r.user?.email ?? null,
        userPhone: r.user?.phone ?? null,
      },
    ])
  )

  // 5. Product & Service Orders
  const orders = await prisma.order.findMany({
    include: {
      customer: { select: { id: true, name: true, email: true, phone: true } },
      items: {
        select: {
          serviceId: true,
          sellerId: true,
          seller: { select: { store: { select: { name: true } } } },
        },
      },
    },
  })
  for (const o of orders) {
    const isService = o.items.some((i) => Boolean(i.serviceId))
    const firstSeller = o.items.find((i) => i.sellerId)
    rows.push({
      backfillKey: `order:${o.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: o.customerId,
      actorName: o.customer?.name ?? null,
      actorEmail: o.customer?.email ?? null,
      actorPhone: o.customer?.phone ?? null,
      partnerSector: isService ? "SERVICE" : "PRODUCT",
      partnerId: firstSeller?.sellerId || o.sellerId || null,
      partnerDisplayName: firstSeller?.seller?.store?.name || null,
      category: ActivityCategory.ORDER,
      action: isService ? "SERVICE_ORDER_PLACED" : "ORDER_PLACED",
      status: o.status === "CANCELLED" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "ORDER",
      entityId: o.id,
      entityRef: o.orderNumber,
      summary: `Customer ${o.customer?.name || "Customer"} placed ${isService ? "Service " : ""}Order #${o.orderNumber} (${o.totalAmount})`,
      details: { orderNumber: o.orderNumber, totalAmount: o.totalAmount, status: o.status },
      createdAt: o.createdAt,
    })
  }

  // 6. Food Orders
  const foodOrders = await prisma.foodOrder.findMany({
    include: {
      customer: { select: { id: true, name: true, email: true, phone: true } },
      restaurantSeller: { include: { businessInfo: { select: { businessName: true } } } },
    },
  })
  for (const fo of foodOrders) {
    rows.push({
      backfillKey: `foodOrder:${fo.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: fo.customerId,
      actorName: fo.customer?.name ?? null,
      actorEmail: fo.customer?.email ?? null,
      actorPhone: fo.customer?.phone ?? null,
      partnerSector: "RESTAURANT",
      partnerId: fo.restaurantSellerId,
      partnerDisplayName: fo.restaurantSeller?.businessInfo?.businessName || null,
      category: ActivityCategory.ORDER,
      action: "FOOD_ORDER_PLACED",
      status: fo.status === "CANCELLED" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "FOOD_ORDER",
      entityId: fo.id,
      entityRef: fo.orderNumber,
      summary: `Customer ${fo.customer?.name || "Customer"} placed Food Order #${fo.orderNumber} (${fo.totalAmount})`,
      details: { orderNumber: fo.orderNumber, totalAmount: fo.totalAmount, status: fo.status },
      createdAt: fo.createdAt,
    })
  }

  // 7. Hotel Bookings
  const bookings = await prisma.hotelBooking.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      hotel: { select: { id: true, name: true, hotelSellerId: true } },
      room: { select: { name: true } },
    },
  })
  for (const b of bookings) {
    rows.push({
      backfillKey: `booking:${b.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: b.userId,
      actorName: b.user?.name ?? b.guestName,
      actorEmail: b.user?.email ?? null,
      actorPhone: b.user?.phone ?? b.guestPhone,
      partnerSector: "HOTEL",
      partnerId: b.hotel?.hotelSellerId ?? null,
      partnerDisplayName: b.hotel?.name ?? null,
      category: ActivityCategory.BOOKING,
      action: "HOTEL_BOOKING_CREATED",
      status: b.status === "CANCELLED" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "HOTEL_BOOKING",
      entityId: b.id,
      entityRef: `${b.hotel?.name || "Hotel"} (${b.room?.name || "Room"})`,
      summary: `Customer ${b.user?.name || b.guestName} booked ${b.room?.name || "Room"} at ${b.hotel?.name || "Hotel"} (${b.totalPrice})`,
      details: { totalPrice: b.totalPrice, status: b.status },
      createdAt: b.createdAt,
    })
  }

  // 8. Return / Exchange Requests
  const returns = await prisma.returnRequest.findMany({
    include: {
      orderItem: { select: { productNameSnapshot: true, order: { select: { orderNumber: true } } } },
    },
  })
  const returnCustomerIds = Array.from(new Set(returns.map((rr) => rr.customerId).filter(Boolean)))
  const returnCustomerUsers = returnCustomerIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: returnCustomerIds } },
        select: { id: true, name: true, email: true, phone: true },
      })
    : []
  const returnCustomerMap = new Map(returnCustomerUsers.map((u) => [u.id, u]))
  for (const rr of returns) {
    const cust = returnCustomerMap.get(rr.customerId)
    const sellerInfo = rr.sellerId ? sellerLookup.get(rr.sellerId) : undefined
    rows.push({
      backfillKey: `return:${rr.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: rr.customerId,
      actorName: cust?.name ?? null,
      actorEmail: cust?.email ?? null,
      actorPhone: cust?.phone ?? null,
      partnerSector: sellerInfo?.sector ?? "PRODUCT",
      partnerId: rr.sellerId,
      partnerDisplayName: sellerInfo?.displayName ?? null,
      category: ActivityCategory.RETURN_EXCHANGE,
      action: rr.resolutionType === "EXCHANGE" ? "EXCHANGE_REQUESTED" : "RETURN_REQUESTED",
      status: ActivityStatus.INFO,
      channel: ActivityChannel.WEB,
      entityType: "RETURN_REQUEST",
      entityId: rr.id,
      entityRef: rr.orderItem?.order?.orderNumber || rr.orderId,
      summary: `${rr.resolutionType} requested for "${rr.orderItem?.productNameSnapshot || "Item"}"`,
      details: { status: rr.status, reason: rr.reason },
      createdAt: rr.createdAt,
    })
  }

  // 9. Reviews (Product/Service, Food, Hotel)
  const reviews = await prisma.review.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      product: { select: { name: true, sellerId: true } },
      service: { select: { name: true, sellerId: true } },
    },
  })
  for (const rev of reviews) {
    const targetName = rev.product?.name || rev.service?.name || "Item"
    const pId = rev.product?.sellerId || rev.service?.sellerId || null
    const sInfo = pId ? sellerLookup.get(pId) : undefined
    rows.push({
      backfillKey: `rev:${rev.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: rev.userId,
      actorName: rev.user?.name ?? null,
      actorEmail: rev.user?.email ?? null,
      actorPhone: rev.user?.phone ?? null,
      partnerSector: rev.serviceId ? "SERVICE" : sInfo?.sector ?? "PRODUCT",
      partnerId: pId,
      partnerDisplayName: sInfo?.displayName ?? null,
      category: ActivityCategory.REVIEW,
      action: "REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "REVIEW",
      entityId: rev.id,
      entityRef: targetName,
      summary: `Customer left ${rev.rating}★ review on "${targetName}"${rev.comment ? `: "${rev.comment.slice(0, 80)}"` : ""}`,
      rating: rev.rating,
      details: { comment: rev.comment },
      createdAt: rev.createdAt,
    })
  }

  const foodReviews = await prisma.foodReview.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      foodItem: { select: { name: true, restaurantSellerId: true } },
    },
  })
  for (const fr of foodReviews) {
    const rsId = fr.foodItem?.restaurantSellerId ?? null
    rows.push({
      backfillKey: `foodRev:${fr.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: fr.userId,
      actorName: fr.user?.name ?? null,
      actorEmail: fr.user?.email ?? null,
      actorPhone: fr.user?.phone ?? null,
      partnerSector: "RESTAURANT",
      partnerId: rsId,
      partnerDisplayName: rsId ? restLookup.get(rsId)?.displayName ?? null : null,
      category: ActivityCategory.REVIEW,
      action: "FOOD_REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "FOOD_REVIEW",
      entityId: fr.id,
      entityRef: fr.foodItem?.name || "Food",
      summary: `Customer left ${fr.rating}★ food review on "${fr.foodItem?.name || "Food"}"`,
      rating: fr.rating,
      details: { comment: fr.comment },
      createdAt: fr.createdAt,
    })
  }

  const hotelReviews = await prisma.hotelReview.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      hotel: { select: { name: true, hotelSellerId: true } },
    },
  })
  for (const hr of hotelReviews) {
    rows.push({
      backfillKey: `hotelRev:${hr.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: hr.userId,
      actorName: hr.user?.name ?? null,
      actorEmail: hr.user?.email ?? null,
      actorPhone: hr.user?.phone ?? null,
      partnerSector: "HOTEL",
      partnerId: hr.hotel?.hotelSellerId ?? null,
      partnerDisplayName: hr.hotel?.name ?? null,
      category: ActivityCategory.REVIEW,
      action: "HOTEL_REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      channel: ActivityChannel.WEB,
      entityType: "HOTEL_REVIEW",
      entityId: hr.id,
      entityRef: hr.hotel?.name || "Hotel",
      summary: `Customer left ${hr.rating}★ hotel review on "${hr.hotel?.name || "Hotel"}"`,
      rating: hr.rating,
      details: { comment: hr.comment },
      createdAt: hr.createdAt,
    })
  }

  // 10. Rider Delivery Assignments
  const assignments = await prisma.riderDeliveryAssignment.findMany({
    include: {
      rider: { include: { user: { select: { id: true, name: true, email: true, phone: true } } } },
      order: { select: { orderNumber: true } },
    },
  })
  for (const a of assignments) {
    const riderName = a.rider?.user?.name || "Rider"
    const orderNum = a.order?.orderNumber || a.orderId
    rows.push({
      backfillKey: `deliv:offer:${a.id}`,
      isBackfilled: true,
      actorGroup: ActivityActorGroup.RIDER,
      actorRole: UserRole.RIDER,
      actorUserId: a.rider?.userId ?? null,
      actorName: riderName,
      actorEmail: a.rider?.user?.email ?? null,
      actorPhone: a.rider?.user?.phone ?? null,
      partnerSector: "RIDER",
      partnerId: a.riderId,
      partnerDisplayName: riderName,
      category: ActivityCategory.DELIVERY,
      action: "DELIVERY_OFFERED",
      status: ActivityStatus.INFO,
      channel: ActivityChannel.SYSTEM,
      entityType: "ORDER",
      entityId: a.orderId,
      entityRef: orderNum,
      summary: `Delivery offer sent to rider ${riderName} for Order #${orderNum}`,
      createdAt: a.offeredAt,
    })

    if (a.acceptedAt) {
      rows.push({
        backfillKey: `deliv:acc:${a.id}`,
        isBackfilled: true,
        actorGroup: ActivityActorGroup.RIDER,
        actorRole: UserRole.RIDER,
        actorUserId: a.rider?.userId ?? null,
        actorName: riderName,
        partnerSector: "RIDER",
        partnerId: a.riderId,
        partnerDisplayName: riderName,
        category: ActivityCategory.DELIVERY,
        action: "DELIVERY_ACCEPTED",
        status: ActivityStatus.SUCCESS,
        channel: ActivityChannel.MOBILE_APP,
        entityType: "ORDER",
        entityId: a.orderId,
        entityRef: orderNum,
        summary: `Rider ${riderName} accepted Order #${orderNum}`,
        createdAt: a.acceptedAt,
      })
    }
    if (a.deliveredAt) {
      rows.push({
        backfillKey: `deliv:del:${a.id}`,
        isBackfilled: true,
        actorGroup: ActivityActorGroup.RIDER,
        actorRole: UserRole.RIDER,
        actorUserId: a.rider?.userId ?? null,
        actorName: riderName,
        partnerSector: "RIDER",
        partnerId: a.riderId,
        partnerDisplayName: riderName,
        category: ActivityCategory.DELIVERY,
        action: "DELIVERY_COMPLETED",
        status: ActivityStatus.SUCCESS,
        channel: ActivityChannel.MOBILE_APP,
        entityType: "ORDER",
        entityId: a.orderId,
        entityRef: orderNum,
        summary: `Rider ${riderName} delivered Order #${orderNum}`,
        details: { deliveryFee: a.deliveryFee, codAmountCollected: a.codAmountCollected },
        createdAt: a.deliveredAt,
      })
    } else if (a.cancelledAt || a.status === "REJECTED" || a.status === "TIMED_OUT") {
      rows.push({
        backfillKey: `deliv:end:${a.id}`,
        isBackfilled: true,
        actorGroup: ActivityActorGroup.RIDER,
        actorRole: UserRole.RIDER,
        actorUserId: a.rider?.userId ?? null,
        actorName: riderName,
        partnerSector: "RIDER",
        partnerId: a.riderId,
        partnerDisplayName: riderName,
        category: ActivityCategory.DELIVERY,
        action:
          a.status === "REJECTED"
            ? "DELIVERY_REJECTED"
            : a.status === "TIMED_OUT"
            ? "DELIVERY_TIMED_OUT"
            : "DELIVERY_CANCELLED_BY_RIDER",
        status: ActivityStatus.FAILED,
        channel: ActivityChannel.MOBILE_APP,
        entityType: "ORDER",
        entityId: a.orderId,
        entityRef: orderNum,
        summary: `Rider ${riderName} assignment status: ${a.status} on Order #${orderNum}`,
        createdAt: a.cancelledAt || a.offeredAt,
      })
    }
  }

  // 11. Payouts, Ads, Subscriptions & Support Tickets
  const resolvePayoutPartner = (rawSector: string, partnerId: string) => {
    const sectorUpper = (rawSector || "").toUpperCase()
    if (sectorUpper === "RIDER") {
      const info = riderLookup.get(partnerId)
      return {
        actorGroup: ActivityActorGroup.RIDER,
        actorRole: UserRole.RIDER,
        partnerSector: "RIDER",
        actorUserId: info?.userId ?? null,
        actorName: info?.userName ?? null,
        actorEmail: info?.userEmail ?? null,
        actorPhone: info?.userPhone ?? null,
        partnerDisplayName: info?.displayName ?? null,
      }
    }
    if (sectorUpper === "HOTEL" || sectorUpper === "SELLER_HOTEL") {
      const info = hotelLookup.get(partnerId)
      return {
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_HOTEL,
        partnerSector: "HOTEL",
        actorUserId: info?.userId ?? null,
        actorName: info?.userName ?? null,
        actorEmail: info?.userEmail ?? null,
        actorPhone: info?.userPhone ?? null,
        partnerDisplayName: info?.displayName ?? null,
      }
    }
    if (sectorUpper === "RESTAURANT" || sectorUpper === "SELLER_RESTAURANT") {
      const info = restLookup.get(partnerId)
      return {
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_RESTAURANT,
        partnerSector: "RESTAURANT",
        actorUserId: info?.userId ?? null,
        actorName: info?.userName ?? null,
        actorEmail: info?.userEmail ?? null,
        actorPhone: info?.userPhone ?? null,
        partnerDisplayName: info?.displayName ?? null,
      }
    }
    const sellerInfo = sellerLookup.get(partnerId)
    const fallbackSector = sectorUpper === "SERVICE" || sectorUpper === "SELLER_SERVICE" ? "SERVICE" : "PRODUCT"
    const sector = sellerInfo?.sector ?? fallbackSector
    const actorRole =
      sellerInfo?.role ?? (sector === "SERVICE" ? UserRole.SELLER_SERVICE : UserRole.SELLER_PRODUCT)
    return {
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole,
      partnerSector: sector,
      actorUserId: sellerInfo?.userId ?? null,
      actorName: sellerInfo?.userName ?? null,
      actorEmail: sellerInfo?.userEmail ?? null,
      actorPhone: sellerInfo?.userPhone ?? null,
      partnerDisplayName: sellerInfo?.displayName ?? null,
    }
  }

  const payouts = await prisma.sellerPayoutRequest.findMany()
  for (const p of payouts) {
    const resolved = resolvePayoutPartner(p.sellerSector, p.sellerId)
    rows.push({
      backfillKey: `payout:req:${p.id}`,
      isBackfilled: true,
      actorGroup: resolved.actorGroup,
      actorRole: resolved.actorRole,
      actorUserId: resolved.actorUserId,
      actorName: resolved.actorName,
      actorEmail: resolved.actorEmail,
      actorPhone: resolved.actorPhone,
      partnerSector: resolved.partnerSector,
      partnerId: p.sellerId,
      partnerDisplayName: resolved.partnerDisplayName,
      category: ActivityCategory.PAYOUT,
      action: "PAYOUT_REQUESTED",
      status: ActivityStatus.INFO,
      channel: ActivityChannel.WEB,
      entityType: "PAYOUT_REQUEST",
      entityId: p.id,
      entityRef: p.payoutReference || p.id,
      summary: `${resolved.partnerSector} partner${resolved.partnerDisplayName ? ` (${resolved.partnerDisplayName})` : ""} requested payout of SLE ${p.requestedAmount.toFixed(2)}`,
      createdAt: p.requestedAt,
    })
    if (p.status === "DISBURSED" && p.disbursedAt) {
      rows.push({
        backfillKey: `payout:dis:${p.id}`,
        isBackfilled: true,
        actorGroup: ActivityActorGroup.ADMIN,
        actorRole: UserRole.ADMIN,
        actorUserId: p.disbursedByAdminId,
        partnerSector: resolved.partnerSector,
        partnerId: p.sellerId,
        partnerDisplayName: resolved.partnerDisplayName,
        category: ActivityCategory.PAYOUT,
        action: "PAYOUT_DISBURSED",
        status: ActivityStatus.SUCCESS,
        channel: ActivityChannel.ADMIN_PANEL,
        entityType: "PAYOUT_REQUEST",
        entityId: p.id,
        entityRef: p.payoutReference || p.id,
        summary: `Admin disbursed payout of SLE ${p.requestedAmount.toFixed(2)} (${resolved.partnerSector})`,
        createdAt: p.disbursedAt,
      })
    }
  }

  const tickets = await prisma.supportTicket.findMany()
  const ticketUserIds = Array.from(new Set(tickets.map((t) => t.userId).filter((id): id is string => Boolean(id))))
  const ticketUsers = ticketUserIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: ticketUserIds } },
        select: { id: true, role: true },
      })
    : []
  const ticketUserRoleMap = new Map(ticketUsers.map((u) => [u.id, u.role]))

  const resolveTicketActor = (userType: string, userId?: string | null): { actorGroup: ActivityActorGroup; actorRole: UserRole } => {
    const dbRole = userId ? ticketUserRoleMap.get(userId) : undefined
    if (dbRole) {
      if (dbRole === UserRole.CUSTOMER) return { actorGroup: ActivityActorGroup.CUSTOMER, actorRole: UserRole.CUSTOMER }
      if (dbRole === UserRole.RIDER) return { actorGroup: ActivityActorGroup.RIDER, actorRole: UserRole.RIDER }
      if (dbRole === UserRole.ADMIN) return { actorGroup: ActivityActorGroup.ADMIN, actorRole: UserRole.ADMIN }
      return { actorGroup: ActivityActorGroup.PARTNER, actorRole: dbRole }
    }
    const upper = (userType || "").toUpperCase()
    if (upper === "RIDER") return { actorGroup: ActivityActorGroup.RIDER, actorRole: UserRole.RIDER }
    if (upper === "ADMIN" || upper === "SUPER_ADMIN") return { actorGroup: ActivityActorGroup.ADMIN, actorRole: UserRole.ADMIN }
    if (upper === "SELLER_SERVICE" || upper === "SERVICE" || upper === "SERVICE_SELLER") {
      return { actorGroup: ActivityActorGroup.PARTNER, actorRole: UserRole.SELLER_SERVICE }
    }
    if (upper === "SELLER_HOTEL" || upper === "HOTEL" || upper === "HOTEL_SELLER") {
      return { actorGroup: ActivityActorGroup.PARTNER, actorRole: UserRole.SELLER_HOTEL }
    }
    if (upper === "SELLER_RESTAURANT" || upper === "RESTAURANT" || upper === "RESTAURANT_SELLER") {
      return { actorGroup: ActivityActorGroup.PARTNER, actorRole: UserRole.SELLER_RESTAURANT }
    }
    if (upper.includes("SELLER") || upper.includes("PARTNER")) {
      return { actorGroup: ActivityActorGroup.PARTNER, actorRole: UserRole.SELLER_PRODUCT }
    }
    return { actorGroup: ActivityActorGroup.CUSTOMER, actorRole: UserRole.CUSTOMER }
  }

  for (const t of tickets) {
    const resolvedActor = resolveTicketActor(t.userType, t.userId)
    rows.push({
      backfillKey: `ticket:${t.id}`,
      isBackfilled: true,
      actorGroup: resolvedActor.actorGroup,
      actorRole: resolvedActor.actorRole,
      actorUserId: t.userId,
      actorName: t.name,
      actorEmail: t.email,
      actorPhone: t.mobile,
      category: ActivityCategory.SUPPORT,
      action: "SUPPORT_TICKET_CREATED",
      status: ActivityStatus.INFO,
      channel: t.source === "IN_APP" ? ActivityChannel.MOBILE_APP : ActivityChannel.WEB,
      entityType: "SUPPORT_TICKET",
      entityId: t.id,
      entityRef: t.ticketId,
      summary: `${t.name} opened support ticket [${t.ticketId}]: ${t.subject || "General Inquiry"}`,
      createdAt: t.createdAt,
    })
  }

  const inserted = await insertBatches(rows)

  // Idempotently enrich existing backfilled rows that previously lacked actorRole / partnerDisplayName / actorUserId
  const repairCandidates = await prisma.platformActivityLog.findMany({
    where: {
      isBackfilled: true,
      OR: [
        { actorRole: null },
        { partnerDisplayName: null },
        { actorUserId: null },
        { backfillKey: { startsWith: "payout:" } },
        { backfillKey: { startsWith: "ticket:" } },
      ],
    },
    select: {
      id: true,
      backfillKey: true,
      actorGroup: true,
      actorRole: true,
      actorUserId: true,
      actorName: true,
      actorEmail: true,
      actorPhone: true,
      partnerSector: true,
      partnerDisplayName: true,
    },
  })
  const rowByKey = new Map(rows.filter((r) => r.backfillKey).map((r) => [r.backfillKey!, r]))
  let updated = 0
  for (const existing of repairCandidates) {
    if (!existing.backfillKey) continue
    const target = rowByKey.get(existing.backfillKey)
    if (!target) continue
    const patch: Prisma.PlatformActivityLogUncheckedUpdateInput = {}
    if (target.actorGroup && target.actorGroup !== existing.actorGroup) patch.actorGroup = target.actorGroup
    if (target.actorRole && target.actorRole !== existing.actorRole) patch.actorRole = target.actorRole
    if (target.actorUserId && !existing.actorUserId) patch.actorUserId = target.actorUserId
    if (target.actorName && !existing.actorName) patch.actorName = target.actorName
    if (target.actorEmail && !existing.actorEmail) patch.actorEmail = target.actorEmail
    if (target.actorPhone && !existing.actorPhone) patch.actorPhone = target.actorPhone
    if (target.partnerSector && target.partnerSector !== existing.partnerSector) patch.partnerSector = target.partnerSector
    if (target.partnerDisplayName && !existing.partnerDisplayName) patch.partnerDisplayName = target.partnerDisplayName
    if (Object.keys(patch).length > 0) {
      await prisma.platformActivityLog.update({ where: { id: existing.id }, data: patch })
      updated++
    }
  }

  console.log(`✅ Backfill complete! Prepared ${rows.length} historical events, inserted ${inserted} new row(s), updated ${updated} existing row(s).`)
}

main()
  .catch((err) => {
    console.error("❌ Backfill failed:", err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
