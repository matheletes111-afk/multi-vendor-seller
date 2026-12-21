import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import type { OrderDetailApi, OrderDetailItemApi } from "../types"
import { getSellerSubscription, canReceiveReviews } from "@/lib/subscriptions"
import { deriveOrderStatus, summarizeSellerItemStatuses } from "@/lib/order-status"
import { parseReturnImagesJson } from "@/lib/return-request-validation"
import { calculateShippingBreakup } from "@/lib/shipping-calculator"
import { resolveOrderDeliveryRegionMeta } from "@/lib/ai-region-matcher"
import { createInvoiceQrToken, resolveAppBaseUrl } from "@/lib/invoice-qr"
import {
  getRequestPublicOrigin,
  toFirstPublicMediaUrl,
  toPublicMediaUrl,
  toPublicMediaUrlList,
} from "@/lib/media-url"
import {
  buildCustomerDeliveryTracking,
  buildEnrichedAssignmentPayload,
  resolveAssignmentLocations,
  resolveOrderDropoffPoint,
  sanitizeAssignmentRiderTelemetry,
} from "@/lib/order-location"

function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const clean = phone.trim()
  if (clean.length <= 4) return clean
  return clean.slice(0, 3) + "***" + clean.slice(-3)
}

/** GET /api/customer/orders/[id] — get one order for current customer. CUSTOMER only (Web & Mobile). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let customerId: string | null = null
  const session = await auth()
  if (session?.user?.id && session.user.role === UserRole.CUSTOMER) {
    customerId = session.user.id
  } else {
    const mobileAuth = await getMobileCustomerAuth(request)
    if (mobileAuth.ok) {
      customerId = mobileAuth.userId
    }
  }

  if (!customerId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id: orderId } = await params

  const [order, globalSetting] = await Promise.all([
    prisma.order.findFirst({
      where: { id: orderId, customerId },
      include: {
        seller: { include: { store: true } },
        deliveryAssignments: {
          include: {
            seller: {
              include: {
                store: true,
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
          include: {
            seller: { include: { store: { select: { name: true } } } },
            product: { select: { images: true } },
            productVariant: {
              select: { images: true, returnType: true, returnDays: true, replacementAllowed: true, weight: true, height: true, width: true, depth: true },
            },
            service: { select: { images: true } },
            serviceSlot: { select: { startTime: true, endTime: true } },
            returnRequest: {
              select: {
                status: true,
                reason: true,
                returnImages: true,
                pickupStatus: true,
                refundStatus: true,
                resolutionType: true,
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
            review: {
              select: {
                id: true,
                rating: true,
                comment: true,
                images: true,
                isVerified: true,
              },
            },
          },
        },
      },
    }),
    prisma.globalSetting.findFirst({
      select: { deliveryChargeRanges: true, dimensionDeliveryChargeRanges: true, regionDeliveryCharges: true },
    }).catch(() => null),
  ])

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 })
  }

  const origin = getRequestPublicOrigin(request)

  const sellerIds = [...new Set(order.items.map((item) => item.sellerId).filter((v): v is string => !!v))]
  const sellerReviewEnabled = new Map<string, boolean>()
  await Promise.all(
    sellerIds.map(async (sellerId) => {
      const subscription = await getSellerSubscription(sellerId)
      sellerReviewEnabled.set(sellerId, canReceiveReviews(sellerId, subscription))
    })
  )

  const items: OrderDetailItemApi[] = order.items.map((row) => {
    const productImages = (row.product as { images?: unknown } | null)?.images
    const variantImages = (row.productVariant as { images?: unknown } | null)?.images
    const serviceImages = (row.service as { images?: unknown } | null)?.images
    const imageUrl =
      toFirstPublicMediaUrl(variantImages, origin) ??
      toFirstPublicMediaUrl(productImages, origin) ??
      toFirstPublicMediaUrl(serviceImages, origin) ??
      null
    const slot = row.serviceSlot as { startTime?: Date; endTime?: Date } | null
    const variantReturnType = row.productVariant?.returnType ?? null
    const variantReturnDays = row.productVariant?.returnDays ?? null
    const returnAvailable = !!row.productId && variantReturnType === "RETURNABLE"
    const replacementAllowed =
      !!row.productId && row.productVariant?.replacementAllowed === true && returnAvailable
    const request = row.returnRequest
    return {
      id: row.id,
      sellerId: row.sellerId,
      sellerStoreName: row.seller?.store?.name ?? null,
      itemStatus: row.itemStatus,
      productId: row.productId,
      serviceId: row.serviceId,
      productNameSnapshot: row.productNameSnapshot,
      serviceNameSnapshot: row.serviceNameSnapshot,
      quantity: row.quantity,
      price: row.price,
      subtotal: row.subtotal,
      hasGst: row.hasGst,
      gstAmount: row.gstAmount,
      subtotalInclGst: row.subtotalInclGst,
      imageUrl,
      serviceSlotStartTime: slot?.startTime ? slot.startTime.toISOString() : null,
      serviceSlotEndTime: slot?.endTime ? slot.endTime.toISOString() : null,
      review: row.review
        ? {
            id: row.review.id,
            rating: row.review.rating,
            comment: row.review.comment,
            images: toPublicMediaUrlList(row.review.images, origin),
            isVerified: row.review.isVerified,
          }
        : null,
      canReview:
        row.itemStatus === "DELIVERED" &&
        (!!row.sellerId && sellerReviewEnabled.get(row.sellerId) === true) &&
        !row.review &&
        !!(row.productId || row.serviceId),
      shippingAmount: row.shippingAmount,
      returnAvailable,
      replacementAllowed,
      returnPolicyType: variantReturnType,
      returnPolicyDays: variantReturnDays,
      returnResolutionType: returnAvailable ? request?.resolutionType ?? null : null,
      replacementOrderItemId: returnAvailable ? request?.replacementOrderItemId ?? null : null,
      exchangeSourceOrderItemId: row.exchangeSourceOrderItemId ?? null,
      exchangeTopUpAmount: returnAvailable ? request?.exchangeTopUpAmount ?? 0 : 0,
      exchangeTopUpStatus: returnAvailable ? request?.exchangeTopUpStatus ?? null : null,
      exchangeRefundDifferenceAmount: returnAvailable ? request?.exchangeRefundDifferenceAmount ?? 0 : 0,
      exchangeRefundDifferenceStatus: returnAvailable ? request?.exchangeRefundDifferenceStatus ?? null : null,
      returnReason: returnAvailable ? request?.reason ?? null : null,
      returnImages: returnAvailable
        ? parseReturnImagesJson(request?.returnImages).map((u) => toPublicMediaUrl(u, origin) || u)
        : [],
      returnRequestStatus: returnAvailable ? request?.status ?? null : null,
      pickupStatus: returnAvailable ? request?.pickupStatus ?? "NOT_REQUESTED" : null,
      refundStatus: returnAvailable ? request?.refundStatus ?? "NOT_REQUESTED" : null,
      deliveryProofImage: toPublicMediaUrl(row.deliveryProofImage ?? null, origin),
      deliveryOtp: (row as any).deliveryOtp ?? null,
      deliveryOtpExpires: (row as any).deliveryOtpExpires ? (row as any).deliveryOtpExpires.toISOString() : null,
      isSelfDelivery: Boolean((row as any).isSelfDelivery),
      statusHistory: row.statusHistory.map((h) => ({
        status: h.status,
        location: h.location ?? null,
        note: h.note ?? null,
        createdAt: h.createdAt.toISOString(),
      })),
    }
  })

  const sellerGroupMap = new Map<
    string,
    {
      sellerId: string | null
      sellerStoreName: string | null
      subtotal: number
      tax: number
      shipping: number
      total: number
      statuses: import("@prisma/client").OrderStatus[]
      itemCount: number
    }
  >()

  for (const item of order.items) {
    const key = item.sellerId ?? "unknown"
    const current = sellerGroupMap.get(key) ?? {
      sellerId: item.sellerId ?? null,
      sellerStoreName: item.seller?.store?.name ?? null,
      subtotal: 0,
      tax: 0,
      shipping: 0,
      total: 0,
      statuses: [],
      itemCount: 0,
    }
    current.subtotal += item.subtotal
    current.tax += item.gstAmount
    current.shipping += item.shippingAmount
    current.total += (item.subtotalInclGst ?? item.subtotal + item.gstAmount) + item.shippingAmount
    current.statuses.push(item.itemStatus)
    current.itemCount += 1
    sellerGroupMap.set(key, current)
  }

  const weightRanges = (globalSetting?.deliveryChargeRanges as any[]) || []
  const dimensionRanges = (globalSetting?.dimensionDeliveryChargeRanges as any[]) || []
  const regionCharges = (globalSetting?.regionDeliveryCharges as any[]) || []

  const dropoffPoint = await resolveOrderDropoffPoint(order)
  const orderWithResolvedDropoff = {
    ...order,
    shippingLatitude: dropoffPoint.latitude,
    shippingLongitude: dropoffPoint.longitude,
  }
  const resolvedAssignmentPairs = await Promise.all(
    (order.deliveryAssignments || []).map((a) =>
      resolveAssignmentLocations(
        { ...a, order: orderWithResolvedDropoff },
        { geocodeIfMissing: true, persistBackfill: true }
      )
    )
  )
  const resolvedByAssignmentId = new Map(
    (order.deliveryAssignments || []).map((a, idx) => [a.id, resolvedAssignmentPairs[idx]])
  )

  const sellerGroups = [...sellerGroupMap.values()].map((group) => {
    const statusSummary = summarizeSellerItemStatuses(group.statuses)
    const sellerItems = order.items.filter((i) => (i.sellerId ?? "unknown") === (group.sellerId ?? "unknown"))
    const shippingItems = sellerItems.map((item) => ({
      weight: item.productVariant?.weight ?? 0,
      height: item.productVariant?.height ?? 0,
      width: item.productVariant?.width ?? 0,
      depth: item.productVariant?.depth ?? 0,
      quantity: item.quantity,
      isPhysical: item.productId != null,
    }))
    const breakup = calculateShippingBreakup({
      items: shippingItems,
      destinationState: order.shippingState,
      weightRanges,
      dimensionRanges,
      regionCharges,
    })

    const groupAssignment = (order.deliveryAssignments || []).find(
      (a: any) =>
        ["OFFERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"].includes(a.status) &&
        (a.sellerId === group.sellerId || (!a.sellerId && (order.deliveryAssignments || []).length === 1))
    )

    const activeDeliveryTracking = buildCustomerDeliveryTracking({
      assignment: groupAssignment,
      order,
      dropoffPoint,
      resolvedLoc: groupAssignment ? resolvedByAssignmentId.get(groupAssignment.id) : undefined,
      fallbackStoreName: group.sellerStoreName,
    })

    return {
      sellerId: group.sellerId,
      sellerStoreName: group.sellerStoreName,
      summary: {
        subtotal: group.subtotal,
        tax: group.tax,
        shipping: group.shipping,
        total: group.total,
      },
      shippingBreakup: breakup,
      itemStatuses: statusSummary.counts,
      derivedStatus: statusSummary.derivedStatus,
      itemCount: group.itemCount,
      isSelfDelivery: sellerItems.some((i) => Boolean((i as any).isSelfDelivery)),
      activeDeliveryTracking,
    }
  })

  const ACTIVE_STATUSES = ["OFFERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"]
  const activeAssignments = (order.deliveryAssignments || []).filter((a: any) =>
    ACTIVE_STATUSES.includes(a.status)
  )
  const activeDeliveryTrackings = sellerGroups
    .map((g) => g.activeDeliveryTracking)
    .filter(Boolean)

  const statusPriority: Record<string, number> = {
    OUT_FOR_DELIVERY: 10,
    PICKED_UP: 9,
    AT_PICKUP: 8,
    ACCEPTED: 7,
    OFFERED: 6,
    DELIVERED: 1,
  }
  activeDeliveryTrackings.sort((a: any, b: any) => (statusPriority[b.status] || 0) - (statusPriority[a.status] || 0))
  const activeDeliveryTracking = activeDeliveryTrackings[0] || null

  const regionMeta = resolveOrderDeliveryRegionMeta({
    addressLine1: order.shippingAddressLine1,
    addressLine2: order.shippingAddressLine2,
    city: order.shippingCity,
    state: order.shippingState,
    postalCode: order.shippingPostalCode,
  })
  const qrToken = createInvoiceQrToken({
    orderId: order.id,
    orderNumber: order.orderNumber,
    sellerId: null,
  })
  const qrVerifyUrl = `${resolveAppBaseUrl(origin)}/invoice/verify?t=${encodeURIComponent(qrToken)}`

  const body: OrderDetailApi = {
    id: order.id,
    orderNumber: order.orderNumber,
    status: deriveOrderStatus(order.items.map((item) => item.itemStatus)),
    totalAmount: order.totalAmount,
    subtotal: order.subtotal,
    tax: order.tax,
    shipping: order.shipping,
    weightShippingFee: (order as any).weightShippingFee ?? 0,
    dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
    regionShippingFee: (order as any).regionShippingFee ?? 0,
    shippingBreakup: {
      weightShippingFee: (order as any).weightShippingFee ?? 0,
      dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
      regionShippingFee: (order as any).regionShippingFee ?? 0,
      totalShippingFee: order.shipping,
    },
    deliveryRegion: regionMeta.deliveryRegion,
    deliveryZone: regionMeta.deliveryZone,
    deliveryZoneLabel: regionMeta.deliveryZoneLabel,
    invoiceUrl: `/api/orders/${order.id}/invoice`,
    invoicePdfUrl: `/api/orders/${order.id}/invoice/pdf`,
    qrVerifyUrl,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    afriTxnId: order.afriTxnId,
    afriFtxnId: order.afriFtxnId,
    flotOrderId: order.flotOrderId,
    omOrderId: order.omOrderId ?? null,
    omTxnId: order.omTxnId ?? null,
    omPaymentUrl: order.omPaymentUrl ?? null,
    flotPaymentLink: order.flotPaymentLink ?? null,
    afriMsisdn: maskPhone(order.afriMsisdn),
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
    sellerStoreName: order.seller?.store?.name ?? null,
    sellerGroups,
    items,
    couponCode: order.couponCode,
    couponDiscount: order.couponDiscount,
    deliveryAssignments: (order.deliveryAssignments || []).map((a: any) => {
      const resolved = resolvedByAssignmentId.get(a.id)
      const enriched = resolved ? buildEnrichedAssignmentPayload(a, resolved) : a
      const isAssignmentDelivered =
        a.status === "DELIVERED" ||
        order.status === "DELIVERED" ||
        (Array.isArray(order.items) && order.items.length > 0 && order.items.every((i: any) => i.itemStatus === "DELIVERED"))
      const hideCustomerRiderGps =
        isAssignmentDelivered || !["PICKED_UP", "OUT_FOR_DELIVERY"].includes(a.status)
      return {
        ...enriched,
        isDelivered: isAssignmentDelivered,
        deliveryOtp: a.status === "DELIVERED" ? a.deliveryOtp : null,
        rider: sanitizeAssignmentRiderTelemetry(a.rider, hideCustomerRiderGps),
      }
    }),
    activeDeliveryTracking,
    activeDeliveryTrackings,
  }

  return NextResponse.json(body)
}
