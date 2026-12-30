import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isProductSeller } from "@/lib/rbac"
import { notifyOrderItemStatusUpdated } from "@/lib/notifications"

import type {
  PatchOrderStatusPayload,
  SellerOrderDetailApi,
  SellerOrderDetailItemApi,
} from "../types"
import { SELLER_ORDER_STATUSES } from "../types"
import { deriveOrderStatus } from "@/lib/order-status"
import { completeExchangeOnReplacementDelivered } from "@/lib/exchange-completion"
import {
  assertExchangeReplacementCanAdvance,
  ExchangeTopUpRequiredError,
} from "@/lib/exchange-guards"
import { parseReturnImagesJson } from "@/lib/return-request-validation"
import {
  getOrderHasDeliveredLine,
  ORDER_CANCEL_BLOCKED_DELIVERED,
  ORDER_ITEM_LOCKED_AFTER_DELIVERED,
  SELLER_SELF_DELIVERY_REQUIRED_FOR_FINAL_STATUS,
  sellerRequiresSelfDeliveryForStatus,
} from "@/lib/order-cancel-guard"
import { applySellerCreditForOrderLineDelivered } from "@/lib/seller-order-line-settlement"
import { sendDeliveryOtp } from "@/lib/delivery-otp"
import { calculateShippingBreakup } from "@/lib/shipping-calculator"
import { triggerOrderAutoDispatch, cancelAcceptedRiderAssignment } from "@/lib/delivery-dispatch"
import {
  buildEnrichedAssignmentPayload,
  resolveAssignmentLocations,
  resolveOrderDropoffPoint,
  sanitizeAssignmentRiderTelemetry,
} from "@/lib/order-location"

function isValidSellerStatus(s: string): s is PatchOrderStatusPayload["status"] {
  return SELLER_ORDER_STATUSES.includes(s as PatchOrderStatusPayload["status"])
}

/** GET /api/product-seller/orders/[id] — get one order for current product seller. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  })
  if (!seller) return NextResponse.json({ error: "Seller not found" }, { status: 404 })

  const { id: orderId } = await params

  // Auto-expire stale OFFERED assignments and trigger auto-cascade to next rider
  const staleOffers = await prisma.riderDeliveryAssignment.findMany({
    where: {
      orderId,
      status: "OFFERED",
      expiresAt: { lt: new Date() },
    },
  })
  if (staleOffers.length > 0) {
    // Fetch the order status once to guard against re-cascading on terminal orders
    const orderForCascade = await prisma.order.findUnique({
      where: { id: orderId },
      select: { status: true },
    })
    const isTerminalOrder =
      !orderForCascade || ["DELIVERED", "CANCELLED", "REFUNDED"].includes(orderForCascade.status)

    const hasAcceptedRider = await prisma.riderDeliveryAssignment.findFirst({
      where: {
        orderId,
        status: { in: ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"] },
      },
    })

    for (const offer of staleOffers) {
      await prisma.riderDeliveryAssignment.update({
        where: { id: offer.id },
        data: { status: "TIMED_OUT" },
      })
      // Only cascade to next rider if the order is still active and no rider has accepted
      if (!isTerminalOrder && !hasAcceptedRider) {
        await triggerOrderAutoDispatch(offer.orderId, offer.sellerId || undefined).catch(() => null)
      } else {
        console.log(
          `[GET] Stale offer ${offer.id} expired for order ${orderId} (Terminal: ${isTerminalOrder}, Accepted: ${!!hasAcceptedRider}). No re-cascade.`
        )
      }
    }
  }

  const [order, globalSetting] = await Promise.all([
    prisma.order.findFirst({
      where: { id: orderId, items: { some: { sellerId: seller.id, productId: { not: null } } } },
      include: {
        customer: true,
        deliveryAssignments: {
          where: { sellerId: seller.id },
          include: {
            seller: {
              include: {
                store: {
                  select: {
                    name: true,
                    address: true,
                    city: true,
                    state: true,
                    zipCode: true,
                    country: true,
                    lat: true,
                    lng: true,
                  },
                },
                businessInfo: {
                  select: {
                    businessName: true,
                    street: true,
                    city: true,
                    district: true,
                    postalCode: true,
                    latitude: true,
                    longitude: true,
                  },
                },
              },
            },
            rider: {
              include: {
                user: {
                  select: {
                    name: true,
                    email: true,
                    phone: true,
                    phoneCountryCode: true,
                    image: true,
                  },
                },
              },
            },
          },
          orderBy: { attemptNumber: "desc" },
        },
        items: {
          where: { sellerId: seller.id, productId: { not: null } },
          include: {
            product: { select: { images: true } },
            productVariant: { select: { images: true, returnType: true, replacementAllowed: true, weight: true, height: true, width: true, depth: true } },
            service: { select: { images: true } },
            returnRequest: {
              select: {
                status: true,
                reason: true,
                returnImages: true,
                pickupStatus: true,
                refundStatus: true,
                resolutionType: true,
                replacementVariantId: true,
                replacementOrderItemId: true,
                exchangeTopUpAmount: true,
                exchangeTopUpStatus: true,
                exchangeRefundDifferenceAmount: true,
                exchangeRefundDifferenceStatus: true,
              },
            },
            statusHistory: {
              select: {
                status: true,
                location: true,
                note: true,
                createdAt: true,
              },
              orderBy: { createdAt: "asc" },
            },
          },
        },
      },
    }),
    prisma.globalSetting.findFirst({
      select: { deliveryChargeRanges: true, dimensionDeliveryChargeRanges: true, regionDeliveryCharges: true },
    }).catch(() => null),
  ])
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 })

  function firstImageUrl(images: unknown): string | null {
    if (Array.isArray(images) && images.length > 0 && typeof images[0] === "string") return images[0]
    if (typeof images === "string") return images
    try {
      const parsed = typeof images === "string" ? JSON.parse(images) : images
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "string") return parsed[0]
    } catch {
      /* ignore */
    }
    return null
  }

  const items: SellerOrderDetailItemApi[] = order.items.map((row) => {
    const productImages = (row.product as { images?: unknown } | null)?.images
    const variantImages = (row.productVariant as { images?: unknown } | null)?.images
    const serviceImages = (row.service as { images?: unknown } | null)?.images
    const imageUrl =
      firstImageUrl(variantImages) ?? firstImageUrl(productImages) ?? firstImageUrl(serviceImages) ?? null
    const returnAvailable = row.productVariant?.returnType === "RETURNABLE"
    const replacementAllowed = row.productVariant?.replacementAllowed === true
    const itemGross = Number((row.subtotalInclGst ?? row.subtotal + row.gstAmount).toFixed(2))
    const isSelf = Boolean((row as any).isSelfDelivery)
    const shippingFee = Number((row.shippingAmount || 0).toFixed(2))
    const commAmt = Number((row.commissionAmount || 0).toFixed(2))
    const itemTotalWithShipping = Number((itemGross + shippingFee).toFixed(2))
    const itemSellerNet = isSelf
      ? Number(Math.max(0, itemGross + shippingFee - commAmt).toFixed(2))
      : Number(Math.max(0, itemGross - commAmt).toFixed(2))

    return {
      id: row.id,
      itemStatus: row.itemStatus,
      productNameSnapshot: row.productNameSnapshot,
      serviceNameSnapshot: row.serviceNameSnapshot,
      quantity: row.quantity,
      price: row.price,
      subtotal: row.subtotal,
      hasGst: row.hasGst,
      gstAmount: row.gstAmount,
      subtotalInclGst: row.subtotalInclGst,
      imageUrl,
      shippingAmount: row.shippingAmount,
      returnAvailable,
      replacementAllowed,
      returnResolutionType: row.returnRequest?.resolutionType ?? null,
      replacementOrderItemId: row.returnRequest?.replacementOrderItemId ?? null,
      returnReason: row.returnRequest?.reason ?? null,
      returnImages: parseReturnImagesJson(row.returnRequest?.returnImages),
      exchangeSourceOrderItemId: row.exchangeSourceOrderItemId ?? null,
      exchangeTopUpAmount: row.returnRequest?.exchangeTopUpAmount ?? 0,
      exchangeTopUpStatus: row.returnRequest?.exchangeTopUpStatus ?? null,
      exchangeRefundDifferenceAmount: row.returnRequest?.exchangeRefundDifferenceAmount ?? 0,
      exchangeRefundDifferenceStatus: row.returnRequest?.exchangeRefundDifferenceStatus ?? null,
      returnRequestStatus: row.returnRequest?.status ?? null,
      pickupStatus: row.returnRequest?.pickupStatus ?? (returnAvailable ? "NOT_REQUESTED" : null),
      refundStatus: row.returnRequest?.refundStatus ?? (returnAvailable ? "NOT_REQUESTED" : null),
      deliveryProofImage: row.deliveryProofImage ?? null,
      pickupProofPhotos: Array.isArray((row as any).pickupProofPhotos)
        ? ((row as any).pickupProofPhotos as string[])
        : typeof (row as any).pickupProofPhotos === "string"
        ? (() => {
            try {
              const parsed = JSON.parse((row as any).pickupProofPhotos)
              return Array.isArray(parsed) ? parsed : []
            } catch {
              return []
            }
          })()
        : [],
      deliveredAt: (row as any).deliveredAt ? (row as any).deliveredAt.toISOString() : null,
      deliveryOtp: row.itemStatus === "DELIVERED" ? ((row as any).deliveryOtp ?? null) : null,
      deliveryOtpExpires: row.itemStatus === "DELIVERED" && (row as any).deliveryOtpExpires ? (row as any).deliveryOtpExpires.toISOString() : null,
      isSelfDelivery: isSelf,
      commissionAmount: row.commissionAmount ?? 0,
      commissionRateSnapshot: row.commissionRateSnapshot ?? 0,
      itemGross,
      itemTotalWithShipping,
      sellerNet: itemSellerNet,
      netRevenue: itemSellerNet,
      netPayout: itemSellerNet,
      deliveryFeeDeducted: 0,
      deliveryFeeEarned: isSelf ? shippingFee : 0,
      settlementStatus: row.settlementStatus || "PENDING",
      payoutReference: row.payoutReference ?? null,
      payoutMethod: row.payoutMethod ?? null,
      payoutAccountSnapshot: row.payoutAccountSnapshot ?? null,
      payoutNote: row.payoutNote ?? null,
      payoutRequestedAt: row.payoutRequestedAt?.toISOString() ?? null,
      payoutDisbursedAt: row.payoutDisbursedAt?.toISOString() ?? null,
      statusHistory: row.statusHistory.map((h) => ({
        status: h.status,
        location: h.location ?? null,
        note: h.note ?? null,
        createdAt: h.createdAt.toISOString(),
      })),
    }
  })

  const orderHasDeliveredLine = await getOrderHasDeliveredLine(prisma, order.id)

  const sellerSubtotal = order.items.reduce((sum, item) => sum + item.subtotal, 0)
  let sellerCouponDiscount = 0
  if (order.couponDiscount && order.subtotal > 0) {
    sellerCouponDiscount = Number(((order.couponDiscount * sellerSubtotal) / order.subtotal).toFixed(2))
  }

  const weightRanges = (globalSetting?.deliveryChargeRanges as any[]) || []
  const dimensionRanges = (globalSetting?.dimensionDeliveryChargeRanges as any[]) || []
  const regionCharges = (globalSetting?.regionDeliveryCharges as any[]) || []

  const sellerShippingItems = order.items.map((item) => ({
    weight: item.productVariant?.weight ?? 0,
    height: item.productVariant?.height ?? 0,
    width: item.productVariant?.width ?? 0,
    depth: item.productVariant?.depth ?? 0,
    quantity: item.quantity,
    isPhysical: item.productId != null,
  }))

  const sellerShippingBreakup = calculateShippingBreakup({
    items: sellerShippingItems,
    destinationState: order.shippingState,
    weightRanges,
    dimensionRanges,
    regionCharges,
  })

  const activeOrderItems = order.items.filter(
    (i) => !["DELIVERED", "CANCELLED", "REFUNDED", "EXCHANGED"].includes(i.itemStatus)
  )
  const isPackageSelfDelivery =
    order.items.length > 0 &&
    (activeOrderItems.length > 0 ? activeOrderItems : order.items).every((i) =>
      Boolean((i as any).isSelfDelivery)
    )
  const sellerShippingTotal = order.items.reduce((sum, item) => sum + item.shippingAmount, 0)
  const sellerCommissionTotal = order.items.reduce((sum, item) => sum + item.commissionAmount, 0)
  const sellerGrossTotal = order.items.reduce(
    (sum, item) => sum + (item.subtotalInclGst ?? item.subtotal + item.gstAmount),
    0
  )

  // When self-delivery is enabled, customer-paid delivery fee is earned by seller.
  // For platform delivery, delivery fee is paid by customer to the platform for the rider (not deducted from seller product revenue).
  const deliveryBoyCharges = order.items
    .filter((i) => !Boolean((i as any).isSelfDelivery))
    .reduce((sum, item) => sum + item.shippingAmount, 0)
  const sellerNetPayout = Number(
    Math.max(
      0,
      order.items.reduce((sum, item) => {
        const gross = item.subtotalInclGst ?? item.subtotal + item.gstAmount
        const ship = Boolean((item as any).isSelfDelivery) ? item.shippingAmount : 0
        return sum + (gross + ship - item.commissionAmount)
      }, 0)
    ).toFixed(2)
  )


  const assignments = (order.deliveryAssignments || []).filter(
    (a: any) => a.sellerId === seller.id || (!a.sellerId && (!order.sellerId || order.sellerId === seller.id))
  )
  const dropoffPoint = await resolveOrderDropoffPoint(order)
  const orderWithResolvedDropoff = {
    ...order,
    shippingLatitude: dropoffPoint.latitude,
    shippingLongitude: dropoffPoint.longitude,
  }
  const resolvedAssignmentLocations = await Promise.all(
    assignments.map((a) =>
      resolveAssignmentLocations(
        { ...a, order: orderWithResolvedDropoff },
        { geocodeIfMissing: true, persistBackfill: true }
      )
    )
  )

  const activeIdx = assignments.findIndex((a: any) =>
    ["OFFERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"].includes(a.status)
  )
  const activeAssignment = activeIdx >= 0 ? assignments[activeIdx] : undefined
  const activeResolved = activeIdx >= 0 ? resolvedAssignmentLocations[activeIdx] : null

  let activeDeliveryTracking: any = null
  if (activeAssignment) {
    const r = activeAssignment.rider
    const rUser = r?.user
    const isAssignmentDelivered =
      activeAssignment.status === "DELIVERED" ||
      order.status === "DELIVERED" ||
      (Array.isArray(order.items) && order.items.length > 0 && order.items.every((i: any) => i.itemStatus === "DELIVERED"))

    const isLiveTrackingActive =
      !isAssignmentDelivered &&
      ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(activeAssignment.status)

    activeDeliveryTracking = {
      assignmentId: activeAssignment.id,
      status: activeAssignment.status,
      dispatchMode: activeAssignment.dispatchMode,
      distanceKm: activeAssignment.distanceKm,
      attemptNumber: activeAssignment.attemptNumber,
      adminNotes: activeAssignment.adminNotes || null,
      offeredAt: activeAssignment.offeredAt ? activeAssignment.offeredAt.toISOString() : null,
      expiresAt: activeAssignment.expiresAt ? activeAssignment.expiresAt.toISOString() : null,
      deliveredAt: activeAssignment.deliveredAt ? activeAssignment.deliveredAt.toISOString() : null,
      isDelivered: isAssignmentDelivered,
      isLiveTrackingActive,
      deliveryStatus: isAssignmentDelivered ? "DELIVERED" : isLiveTrackingActive ? "IN_TRANSIT" : activeAssignment.status,
      secondsRemaining:
        activeAssignment.status === "OFFERED" && activeAssignment.expiresAt
          ? Math.max(0, Math.floor((activeAssignment.expiresAt.getTime() - Date.now()) / 1000))
          : null,
      deliveryOtp: activeAssignment.status === "DELIVERED" ? activeAssignment.deliveryOtp : null,
      deliveryProofImage: activeAssignment.deliveryProofImage,
      rider: {
        id: r?.id,
        name: rUser?.name || "Delivery Rider",
        phone: rUser?.phone || null,
        image: rUser?.image || r?.profileImage || null,
        vehicleNumber: r?.vehicleNumber || null,
        vehicleTypes: r?.vehicleTypes || [],
        isOnline: Boolean(
          r?.isOnline &&
          r?.lastLocationUpdate &&
          (Date.now() - new Date(r.lastLocationUpdate).getTime()) < 10 * 60 * 1000
        ),
      },
      currentLocation: isAssignmentDelivered
        ? {
            latitude: dropoffPoint.latitude,
            longitude: dropoffPoint.longitude,
            heading: 0,
            speed: 0,
            lastLocationUpdate: activeAssignment.deliveredAt ? activeAssignment.deliveredAt.toISOString() : null,
          }
        : {
            latitude: r?.currentLatitude || activeAssignment.riderLatitudeAtOffer || null,
            longitude: r?.currentLongitude || activeAssignment.riderLongitudeAtOffer || null,
            heading: r?.heading || 0,
            speed: r?.speed || 0,
            lastLocationUpdate: r?.lastLocationUpdate ? r.lastLocationUpdate.toISOString() : null,
          },
      pickupLocation: activeResolved?.pickupLocation ?? {
        latitude: activeAssignment.sellerLatitude || null,
        longitude: activeAssignment.sellerLongitude || null,
      },
      destinationLocation: {
        fullName: order.shippingFullName,
        phone: order.shippingPhone,
        addressLine1: order.shippingAddressLine1,
        addressLine2: order.shippingAddressLine2,
        city: order.shippingCity,
        state: order.shippingState,
        postalCode: order.shippingPostalCode,
        country: order.shippingCountry,
        address: dropoffPoint.address,
        latitude: dropoffPoint.latitude,
        longitude: dropoffPoint.longitude,
      },
      socketRoom: isAssignmentDelivered ? null : `order:${order.id}`,
    }
  }

  const body: SellerOrderDetailApi = {
    id: order.id,
    orderNumber: order.orderNumber,
    orderHasDeliveredLine,
    status: deriveOrderStatus(order.items.map((item) => item.itemStatus)),
    totalAmount: Math.max(0, order.items.reduce((sum, item) => sum + (item.subtotalInclGst ?? item.subtotal + item.gstAmount) + item.shippingAmount, 0) - sellerCouponDiscount),
    itemGross: sellerGrossTotal,
    itemTotalWithShipping: Math.max(0, sellerGrossTotal + sellerShippingTotal),
    subtotal: sellerSubtotal,
    tax: order.items.reduce((sum, item) => sum + item.gstAmount, 0),
    shipping: sellerShippingTotal,
    deliveryBoyCharges,
    deliveryFeeDeducted: 0,
    deliveryFeeEarned: isPackageSelfDelivery ? sellerShippingTotal : 0,
    isSelfDelivery: isPackageSelfDelivery,
    sellerNet: sellerNetPayout,
    netRevenue: sellerNetPayout,
    netEarnings: sellerNetPayout,
    weightShippingFee: sellerShippingBreakup.weightShippingFee,
    dimensionShippingFee: sellerShippingBreakup.dimensionShippingFee,
    regionShippingFee: sellerShippingBreakup.regionShippingFee,
    shippingBreakup: {
      weightShippingFee: sellerShippingBreakup.weightShippingFee,
      dimensionShippingFee: sellerShippingBreakup.dimensionShippingFee,
      regionShippingFee: sellerShippingBreakup.regionShippingFee,
      totalShippingFee: sellerShippingTotal,
    },
    commission: sellerCommissionTotal,
    commissionRate: order.commissionRate,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    afriTxnId: order.afriTxnId,
    afriFtxnId: order.afriFtxnId,
    flotOrderId: order.flotOrderId,
    omOrderId: order.omOrderId ?? null,
    omTxnId: order.omTxnId ?? null,
    flotPaymentLink: order.flotPaymentLink ?? null,
    paidAt: order.paidAt?.toISOString() ?? null,
    shippingFullName: order.shippingFullName,
    shippingPhone: order.shippingPhone,
    shippingAddressLine1: order.shippingAddressLine1,
    shippingAddressLine2: order.shippingAddressLine2,
    shippingCity: order.shippingCity,
    shippingState: order.shippingState,
    shippingPostalCode: order.shippingPostalCode,
    shippingCountry: order.shippingCountry,
    shippingLatitude: dropoffPoint.latitude,
    shippingLongitude: dropoffPoint.longitude,
    dropoffLocation: dropoffPoint,
    createdAt: order.createdAt.toISOString(),
    customerName: order.customer?.name ?? null,
    customerEmail: order.customer?.email ?? null,
    customerPhone: order.customer?.phone ?? null,
    customerPhoneCountryCode: order.customer?.phoneCountryCode ?? null,
    items,
    couponCode: order.couponCode,
    couponDiscount: sellerCouponDiscount,
    deliveryAssignments: assignments.map((a, idx) => {
      const isAssignmentDelivered =
        a.status === "DELIVERED" ||
        order.status === "DELIVERED" ||
        orderHasDeliveredLine
      return {
        ...buildEnrichedAssignmentPayload(a, resolvedAssignmentLocations[idx]),
        isDelivered: isAssignmentDelivered,
        deliveryOtp: a.status === "DELIVERED" ? a.deliveryOtp : null,
        rider: sanitizeAssignmentRiderTelemetry(a.rider, isAssignmentDelivered),
      }
    }),
    activeDeliveryTracking,
    activeAssignment: activeDeliveryTracking,
  }
  return NextResponse.json(body)
}

/** PATCH /api/product-seller/orders/[id] — update order status. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  })
  if (!seller) return NextResponse.json({ error: "Seller not found" }, { status: 404 })

  const { id: orderId } = await params
  const order = await prisma.order.findFirst({
    where: { id: orderId, items: { some: { sellerId: seller.id, productId: { not: null } } } },
  })
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const payload = body as PatchOrderStatusPayload & {
    deliveryProofImage?: string
    location?: string
    note?: string
  }
  const status = typeof payload.status === "string" ? payload.status.trim().toUpperCase() : null
  const deliveryProofImage =
    typeof payload.deliveryProofImage === "string" ? payload.deliveryProofImage.trim() : ""
  const location = typeof payload.location === "string" ? payload.location.trim() : ""
  const note = typeof payload.note === "string" ? payload.note.trim() : ""
  const itemId = typeof (body as { itemId?: string }).itemId === "string" ? (body as { itemId?: string }).itemId : null
  const itemIds = Array.isArray((body as { itemIds?: string[] }).itemIds)
    ? (body as { itemIds?: string[] }).itemIds!.filter((v): v is string => typeof v === "string")
    : []
  const otpInput = typeof payload.otp === "string" ? payload.otp.trim() : ""
  if (!status || !isValidSellerStatus(status)) {
    return NextResponse.json(
      { error: "Invalid status. Use one of: " + SELLER_ORDER_STATUSES.join(", ") },
      { status: 400 }
    )
  }
  const targetItemIds = [...new Set([...(itemId ? [itemId] : []), ...itemIds])]
  if (targetItemIds.length === 0) {
    return NextResponse.json({ error: "itemId or itemIds is required for item-level status update" }, { status: 400 })
  }

  const ownItems = (await prisma.orderItem.findMany({
    where: { orderId, id: { in: targetItemIds }, sellerId: seller.id, productId: { not: null } },
    select: { id: true, itemStatus: true, deliveryOtp: true, deliveryOtpExpires: true, isSelfDelivery: true } as any,
  })) as any[]
  if (ownItems.length !== targetItemIds.length) {
    return NextResponse.json({ error: "One or more items are not found for this seller" }, { status: 404 })
  }
  if (ownItems.some((row) => row.itemStatus === "CANCELLED" || row.itemStatus === "REFUNDED" || row.itemStatus === "EXCHANGED")) {
    return NextResponse.json({ error: "Cannot change cancelled, refunded, or exchanged item status" }, { status: 400 })
  }
  if (ownItems.some((row) => row.itemStatus === "DELIVERED")) {
    return NextResponse.json({ error: ORDER_ITEM_LOCKED_AFTER_DELIVERED }, { status: 400 })
  }
  if (status === "CANCELLED" && (await getOrderHasDeliveredLine(prisma, orderId))) {
    return NextResponse.json({ error: ORDER_CANCEL_BLOCKED_DELIVERED }, { status: 400 })
  }
  if (status === "CANCELLED" && ownItems.some((row) => row.itemStatus !== "PENDING")) {
    return NextResponse.json({ error: "Can only cancel items that are PENDING" }, { status: 400 })
  }
  if (ownItems.some((row) => sellerRequiresSelfDeliveryForStatus(status, Boolean(row.isSelfDelivery)))) {
    return NextResponse.json(
      { error: SELLER_SELF_DELIVERY_REQUIRED_FOR_FINAL_STATUS },
      { status: 400 }
    )
  }
  if (status === "DELIVERED" && !deliveryProofImage) {
    return NextResponse.json({ error: "Delivery proof image is required when marking delivered" }, { status: 400 })
  }

  // Prev status check: Do not allow moving to a status that is "before" the current status in priority
  const STATUS_PRIORITY: Record<string, number> = {
    PENDING: 10,
    CONFIRMED: 20,
    PROCESSING: 30,
    SHIPPED: 40,
    OUT_FOR_DELIVERY: 45,
    DELIVERED: 50,
    CANCELLED: 60,
  }
  for (const item of ownItems) {
    const currentPriority = STATUS_PRIORITY[item.itemStatus] ?? 0
    const targetPriority = STATUS_PRIORITY[status] ?? 0
    if (status !== "CANCELLED" && targetPriority <= currentPriority) {
      return NextResponse.json(
        { error: `Cannot move item from ${item.itemStatus} back to ${status}`, itemId: item.id },
        { status: 400 }
      )
    }
  }

  // Guard: If a platform rider is actively in transit (PICKED_UP or OUT_FOR_DELIVERY),
  // prevent the seller from marking the item DELIVERED or CANCELLED directly.
  if (status === "DELIVERED" || status === "CANCELLED") {
    const activeTransitRider = await prisma.riderDeliveryAssignment.findFirst({
      where: {
        orderId,
        sellerId: seller.id,
        status: { in: ["PICKED_UP", "OUT_FOR_DELIVERY"] },
      },
    })
    if (activeTransitRider) {
      return NextResponse.json(
        {
          error:
            status === "DELIVERED"
              ? `A delivery rider is currently in transit with this package (${activeTransitRider.status}). Delivery must be confirmed by the rider upon handover with the customer OTP.`
              : `Cannot cancel package: A delivery rider is already in transit with this package (${activeTransitRider.status}). Please contact the rider or support.`,
        },
        { status: 400 }
      )
    }
  }

  // OTP Verification for moving to DELIVERED (must have passed through OUT_FOR_DELIVERY)
  if (status === "DELIVERED") {
    for (const item of (ownItems as any[])) {
      if (item.itemStatus !== "OUT_FOR_DELIVERY") {
        return NextResponse.json(
          {
            error: "Items must be marked OUT_FOR_DELIVERY first so the customer receives their delivery OTP before marking DELIVERED.",
            itemId: item.id,
          },
          { status: 400 }
        )
      }
      if (!otpInput) {
        return NextResponse.json({ error: "OTP is required for delivery", itemId: item.id }, { status: 400 })
      }
      if (item.deliveryOtp !== otpInput) {
        return NextResponse.json({ error: "Invalid delivery OTP", itemId: item.id }, { status: 400 })
      }
      if (item.deliveryOtpExpires && new Date() > item.deliveryOtpExpires) {
        return NextResponse.json({ error: "Delivery OTP has expired", itemId: item.id }, { status: 400 })
      }
    }
  }

  // Handle OUT_FOR_DELIVERY: Generate and Send OTP
  let otpData: { otp: string; expiry: Date } | null = null
  if (status === "OUT_FOR_DELIVERY") {
    const [fullOrder, sellerStore] = await Promise.all([
      prisma.order.findUnique({
        where: { id: orderId },
        include: { customer: { select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true } } },
      }),
      prisma.store.findUnique({
        where: { sellerId: seller.id },
        select: { name: true },
      }),
    ])
    if (!fullOrder || !fullOrder.customer) {
      return NextResponse.json({ error: "Customer details not found for OTP" }, { status: 404 })
    }

    const combinedPhone =
      fullOrder.customer.phoneCountryCode && fullOrder.customer.phone
        ? `+${fullOrder.customer.phoneCountryCode.replace(/\D/g, "")}${fullOrder.customer.phone.replace(/\D/g, "")}`
        : fullOrder.customer.phone

    otpData = await sendDeliveryOtp({
      toEmail: fullOrder.customer.email,
      toPhone: combinedPhone,
      phoneCountryCode: fullOrder.customer.phoneCountryCode,
      userId: fullOrder.customer.id,
      orderId: fullOrder.id,
      orderNumber: fullOrder.orderNumber,
      customerName: fullOrder.customer.name,
      sellerStoreName: sellerStore?.name || "Seller Store",
    })
  }

  try {
    // Commit shipment updates first; run exchange completion in a second transaction.
    // A single long interactive transaction can trigger P2028 ("Transaction not found") on some setups.
    await prisma.$transaction(async (tx) => {
      for (const id of targetItemIds) {
        await assertExchangeReplacementCanAdvance(tx, id, status as any)
      }
      await tx.orderItem.updateMany({
        where: { id: { in: targetItemIds }, orderId, sellerId: seller.id, productId: { not: null } },
        data:
          status === "DELIVERED"
            ? ({ itemStatus: status as any, deliveredAt: new Date(), deliveryProofImage } as any)
            : status === "OUT_FOR_DELIVERY" && otpData
              ? ({ itemStatus: status as any, deliveryOtp: otpData.otp, deliveryOtpExpires: otpData.expiry } as any)
              : ({ itemStatus: status as any } as any),
      })
      await tx.orderItemStatusHistory.createMany({
        data: targetItemIds.map((id) => ({
          orderItemId: id,
          status: status as any,
          location: location || null,
          note: note || null,
        })),
      })
      if (status === "DELIVERED") {
        for (const id of targetItemIds) {
          await applySellerCreditForOrderLineDelivered(tx, id)
        }

        // Revoke any pending/uncollected rider assignments since seller fulfilled directly in-house
        await tx.riderDeliveryAssignment.updateMany({
          where: {
            orderId,
            sellerId: seller.id,
            status: { in: ["OFFERED", "ACCEPTED", "AT_PICKUP"] },
          },
          data: {
            status: "CANCELLED_BY_RIDER",
            cancellationReason: "Fulfilled directly by seller in-house (Self-Delivery)",
            cancelledAt: new Date(),
            adminNotes: "Fulfilled directly via Seller Panel",
          },
        })

        // Check if all items across all sellers in the order are delivered
        const allItems = await tx.orderItem.findMany({
          where: { orderId },
          select: { itemStatus: true },
        })
        const allDelivered = allItems.every((i) =>
          ["DELIVERED", "CANCELLED", "REFUNDED"].includes(i.itemStatus)
        )
        if (allDelivered) {
          await tx.order.update({
            where: { id: orderId },
            data: { status: "DELIVERED", paymentStatus: "COMPLETED" },
          })
        }
      }

      if (status === "PROCESSING" || status === "SHIPPED") {
        const allItems = await tx.orderItem.findMany({
          where: { orderId },
          select: { itemStatus: true },
        })
        const allShippedOrBeyond = allItems.every((i) =>
          ["SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED", "REFUNDED"].includes(i.itemStatus)
        )
        const anyProcessing = allItems.some((i) =>
          ["PROCESSING", "READY_FOR_PICKUP", "SHIPPED", "OUT_FOR_DELIVERY"].includes(i.itemStatus)
        )
        await tx.order.update({
          where: { id: orderId },
          data: {
            status: allShippedOrBeyond
              ? "SHIPPED"
              : anyProcessing
                ? "PROCESSING"
                : undefined,
          },
        })
      }

      if (status === "CANCELLED") {
        // Cancel any pending rider offers or accepted assignments for this seller package
        await tx.riderDeliveryAssignment.updateMany({
          where: {
            orderId,
            sellerId: seller.id,
            status: { in: ["OFFERED", "ACCEPTED", "AT_PICKUP"] },
          },
          data: {
            status: "REASSIGNED_BY_ADMIN",
            cancellationReason: "Order cancelled by seller",
            cancelledAt: new Date(),
            adminNotes: "Revoked assignment: Order cancelled by seller",
          },
        })
      }
    })

    if (status === "DELIVERED") {
      await prisma.$transaction(async (tx) => {
        for (const itemId of targetItemIds) {
          await completeExchangeOnReplacementDelivered(tx, itemId)
        }
      })
    }
  } catch (e) {
    if (e instanceof ExchangeTopUpRequiredError) {
      return NextResponse.json({ error: e.message }, { status: 400 })
    }
    const message = e instanceof Error ? e.message : "Failed to update order item status"
    console.error("PATCH product-seller order item status:", e)
    return NextResponse.json({ error: message }, { status: 500 })
  }

  // ── Send Email, SMS & Mobile FCM Push Notifications ────────────────────────
  if (!(status === "OUT_FOR_DELIVERY" && otpData)) {
    try {
      const fullOrder = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          customer: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } },
          items: { where: { id: { in: targetItemIds } } },
        },
      })
      if (fullOrder && fullOrder.customer) {
        await notifyOrderItemStatusUpdated({
          orderId: fullOrder.id,
          orderNumber: fullOrder.orderNumber,
          customer: fullOrder.customer,
          items: fullOrder.items,
          status,
        })
      }
    } catch (emailErr) {
      console.error("Failed to send status update notification:", emailErr)
    }
  }

  // If order was cancelled, notify any assigned riders via push & email
  if (status === "CANCELLED") {
    cancelAcceptedRiderAssignment(orderId, seller.id, "SELLER", "Order cancelled by seller").catch(() => null)
  }

  // Auto-dispatch delivery rider ONLY when seller marks package as SHIPPED (skip if self-delivery)
  const isSelfDeliveryOrder = ownItems.some((i) => i.isSelfDelivery)
  if (!isSelfDeliveryOrder && status === "SHIPPED") {
    triggerOrderAutoDispatch(orderId, seller.id, {
      forceRedispatch: false,
      allowReofferRejected: true,
    }).catch((err) =>
      console.error("[AutoDispatch] Trigger failed:", err?.message || err)
    )
  }

  return NextResponse.json({ success: true, status, updatedItemIds: targetItemIds })
}
