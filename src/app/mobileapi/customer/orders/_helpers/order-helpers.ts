import { prisma } from "@/lib/prisma"
import type { OrderDetailApi } from "@/app/api/customer/orders/types"
import { deriveOrderStatus, summarizeSellerItemStatuses } from "@/lib/order-status"
import { parseReturnImagesJson } from "@/lib/return-request-validation"
import { getSellerSubscription, canReceiveReviews } from "@/lib/subscriptions"
import { parseStoredFlotLink } from "@/lib/flot"
import { resolveOrderDeliveryRegionMeta } from "@/lib/ai-region-matcher"
import { createInvoiceQrToken, resolveAppBaseUrl } from "@/lib/invoice-qr"
import { toFirstPublicMediaUrl, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import {
  buildCustomerDeliveryTracking,
  buildEnrichedAssignmentPayload,
  resolveAssignmentLocations,
  resolveOrderDropoffPoint,
  sanitizeAssignmentRiderTelemetry,
} from "@/lib/order-location"

export type CustomerOrderKind = "product" | "service"

function customerOrderKindFilter(kind: CustomerOrderKind) {
  return kind === "product" ? { productId: { not: null } } : { serviceId: { not: null } }
}

function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const clean = phone.trim()
  if (clean.length <= 4) return clean
  return clean.slice(0, 3) + "***" + clean.slice(-3)
}

export async function listCustomerOrders({
  userId,
  kind,
  page,
  pageSize,
  origin,
}: {
  userId: string
  kind: CustomerOrderKind
  page?: number
  pageSize?: number
  origin?: string | null
}): Promise<{ orders: OrderDetailApi[]; total: number; page: number; pageSize: number }> {
  const effectiveOrigin = resolveAppBaseUrl(origin)
  const safePage =
    typeof page === "number" && Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
  const safePageSize =
    typeof pageSize === "number" && Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : 10

  const where = {
    customerId: userId,
    items: {
      some: customerOrderKindFilter(kind),
    },
  }

  const total = await prisma.order.count({ where })
  const orders = await prisma.order.findMany({
    where,
    include: {
      seller: { include: { store: true } },
      items: {
        include: {
          seller: { include: { store: { select: { name: true } } } },
          product: { select: { images: true } },
          productVariant: {
            select: { images: true, returnType: true, returnDays: true, replacementAllowed: true },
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
              createdAt: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    skip: (safePage - 1) * safePageSize,
    take: safePageSize,
  })

  const mappedOrders: OrderDetailApi[] = orders.map((order) => {
    const items = order.items.map((row) => {
      const productImages = (row.product as { images?: unknown } | null)?.images
      const variantImages = (row.productVariant as { images?: unknown } | null)?.images
      const serviceImages = (row.service as { images?: unknown } | null)?.images
      const imageUrl =
        toFirstPublicMediaUrl(variantImages, effectiveOrigin) ??
        toFirstPublicMediaUrl(productImages, effectiveOrigin) ??
        toFirstPublicMediaUrl(serviceImages, effectiveOrigin) ??
        null

      const slot = row.serviceSlot as { startTime?: Date; endTime?: Date } | null
      const variantReturnType = row.productVariant?.returnType ?? null
      const variantReturnDays = row.productVariant?.returnDays ?? null
      const returnAvailable = !!row.productId && variantReturnType === "RETURNABLE"
      const replacementAllowed =
        !!row.productId && row.productVariant?.replacementAllowed === true && returnAvailable
      const request = row.returnRequest

      const reviewData = row.review
        ? {
            id: row.review.id,
            rating: row.review.rating,
            comment: row.review.comment,
            images: toPublicMediaUrlList(row.review.images, effectiveOrigin),
            isVerified: row.review.isVerified,
            createdAt: (row.review as any).createdAt ? (row.review as any).createdAt.toISOString() : undefined,
          }
        : null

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
        review: reviewData,
        canReview: row.itemStatus === "DELIVERED" && !row.review && !!(row.productId || row.serviceId),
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
          ? parseReturnImagesJson(request?.returnImages).map((u) => toPublicMediaUrl(u, effectiveOrigin) || u)
          : [],
        returnRequestStatus: returnAvailable ? request?.status ?? null : null,
        pickupStatus: returnAvailable ? request?.pickupStatus ?? "NOT_REQUESTED" : null,
        refundStatus: returnAvailable ? request?.refundStatus ?? "NOT_REQUESTED" : null,
        deliveryProofImage: toPublicMediaUrl(row.deliveryProofImage ?? null, effectiveOrigin),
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
        commission: number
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
        commission: 0,
        total: 0,
        statuses: [],
        itemCount: 0,
      }
      current.subtotal += item.subtotal
      current.tax += item.gstAmount
      current.shipping += item.shippingAmount
      current.commission += item.commissionAmount
      current.total += (item.subtotalInclGst ?? item.subtotal + item.gstAmount) + item.shippingAmount
      current.statuses.push(item.itemStatus)
      current.itemCount += 1
      sellerGroupMap.set(key, current)
    }
    const sellerGroups = [...sellerGroupMap.values()].map((group) => {
      const statusSummary = summarizeSellerItemStatuses(group.statuses)
      return {
        sellerId: group.sellerId,
        sellerStoreName: group.sellerStoreName,
        summary: {
          subtotal: group.subtotal,
          tax: group.tax,
          shipping: group.shipping,
          total: group.total,
        },
        itemStatuses: statusSummary.counts,
        derivedStatus: statusSummary.derivedStatus,
        itemCount: group.itemCount,
      }
    })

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
    const qrVerifyUrl = `${effectiveOrigin}/invoice/verify?t=${encodeURIComponent(qrToken)}`

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: deriveOrderStatus(order.items.map((item) => item.itemStatus)),
      totalAmount: order.totalAmount,
      subtotal: order.subtotal,
      tax: order.tax,
      shipping: order.shipping,
      deliveryRegion: regionMeta.deliveryRegion,
      deliveryZone: regionMeta.deliveryZone,
      deliveryZoneLabel: regionMeta.deliveryZoneLabel,
      invoiceUrl: `/mobileapi/customer/orders/${order.id}/invoice`,
      invoicePdfUrl: `/mobileapi/customer/orders/${order.id}/invoice/pdf`,
      qrVerifyUrl,
      weightShippingFee: (order as any).weightShippingFee ?? 0,
      dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
      regionShippingFee: (order as any).regionShippingFee ?? 0,
      shippingBreakup: {
        weightShippingFee: (order as any).weightShippingFee ?? 0,
        dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
        regionShippingFee: (order as any).regionShippingFee ?? 0,
        totalShippingFee: order.shipping,
      },
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      afriTxnId: order.afriTxnId ?? null,
      afriFtxnId: order.afriFtxnId ?? null,
      afriMsisdn: maskPhone(order.afriMsisdn),
      flotOrderId: (order as any).flotOrderId ?? null,
      omOrderId: (order as any).omOrderId ?? null,
      omTxnId: (order as any).omTxnId ?? null,
      omPaymentUrl: (order as any).omPaymentUrl ?? null,
      ...parseStoredFlotLink((order as any).flotPaymentLink),
      paidAt: order.paidAt ? order.paidAt.toISOString() : null,
      shippingFullName: order.shippingFullName,
      shippingPhone: order.shippingPhone,
      shippingAddressLine1: order.shippingAddressLine1,
      shippingAddressLine2: order.shippingAddressLine2,
      shippingCity: order.shippingCity,
      shippingState: order.shippingState,
      shippingPostalCode: order.shippingPostalCode,
      shippingCountry: order.shippingCountry,
      shippingLatitude: (order as any).shippingLatitude ?? (order.shippingAddress as any)?.latitude ?? null,
      shippingLongitude: (order as any).shippingLongitude ?? (order.shippingAddress as any)?.longitude ?? null,
      createdAt: order.createdAt.toISOString(),
      sellerStoreName: order.seller?.store?.name ?? null,
      sellerGroups,
      items,
      couponCode: order.couponCode,
      couponDiscount: order.couponDiscount,
    }
  })

  return { orders: mappedOrders, total, page: safePage, pageSize: safePageSize }
}

export async function getCustomerOrderDetail({
  userId,
  orderId,
  kind,
  origin,
}: {
  userId: string
  orderId: string
  kind?: CustomerOrderKind
  origin?: string | null
}): Promise<OrderDetailApi | null> {
  const effectiveOrigin = resolveAppBaseUrl(origin)
  const where: any = {
    id: orderId,
    customerId: userId,
  }
  if (kind) {
    where.items = { some: customerOrderKindFilter(kind) }
  }

  const order = await prisma.order.findFirst({
    where,
    include: {
      seller: { include: { store: true } },
      deliveryAssignments: {
        include: {
          seller: {
            include: {
              store: true,
              businessInfo: true,
              user: { select: { name: true, phone: true } },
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
            select: { images: true, returnType: true, returnDays: true, replacementAllowed: true },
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
              createdAt: true,
            },
          },
        },
      },
    },
  })

  if (!order) return null

  const sellerIds = [...new Set(order.items.map((item) => item.sellerId).filter((v): v is string => !!v))]
  const sellerReviewEnabled = new Map<string, boolean>()
  await Promise.all(
    sellerIds.map(async (sellerId) => {
      const subscription = await getSellerSubscription(sellerId)
      sellerReviewEnabled.set(sellerId, canReceiveReviews(sellerId, subscription))
    })
  )

  const items = order.items.map((row) => {
    const productImages = (row.product as { images?: unknown } | null)?.images
    const variantImages = (row.productVariant as { images?: unknown } | null)?.images
    const serviceImages = (row.service as { images?: unknown } | null)?.images
    const imageUrl =
      toFirstPublicMediaUrl(variantImages, effectiveOrigin) ??
      toFirstPublicMediaUrl(productImages, effectiveOrigin) ??
      toFirstPublicMediaUrl(serviceImages, effectiveOrigin) ??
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
            images: toPublicMediaUrlList(row.review.images, effectiveOrigin),
            isVerified: row.review.isVerified,
            createdAt: (row.review as any).createdAt ? (row.review as any).createdAt.toISOString() : undefined,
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
        ? parseReturnImagesJson(request?.returnImages).map((u) => toPublicMediaUrl(u, effectiveOrigin) || u)
        : [],
      returnRequestStatus: returnAvailable ? request?.status ?? null : null,
      pickupStatus: returnAvailable ? request?.pickupStatus ?? "NOT_REQUESTED" : null,
      refundStatus: returnAvailable ? request?.refundStatus ?? "NOT_REQUESTED" : null,
      deliveryProofImage: toPublicMediaUrl(row.deliveryProofImage ?? null, effectiveOrigin),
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
      commission: number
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
      commission: 0,
      total: 0,
      statuses: [],
      itemCount: 0,
    }
    current.subtotal += item.subtotal
    current.tax += item.gstAmount
    current.shipping += item.shippingAmount
    current.commission += item.commissionAmount
    current.total += (item.subtotalInclGst ?? item.subtotal + item.gstAmount) + item.shippingAmount
    current.statuses.push(item.itemStatus)
    current.itemCount += 1
    sellerGroupMap.set(key, current)
  }
  const assignments = (order as any).deliveryAssignments || []
  const dropoffPoint = await resolveOrderDropoffPoint(order)
  const orderWithResolvedDropoff = {
    ...order,
    shippingLatitude: dropoffPoint.latitude,
    shippingLongitude: dropoffPoint.longitude,
  }
  const resolvedAssignmentPairs = await Promise.all(
    assignments.map((a: any) =>
      resolveAssignmentLocations(
        { ...a, order: orderWithResolvedDropoff },
        { geocodeIfMissing: true, persistBackfill: true }
      )
    )
  )
  const resolvedByAssignmentId = new Map<string, { pickupLocation: any; dropoffLocation: any }>(
    assignments.map((a: any, idx: number) => [a.id, resolvedAssignmentPairs[idx]])
  )

  function mapAssignmentToTracking(assignment: any) {
    if (!assignment) return null
    const resolvedLoc = resolvedByAssignmentId.get(assignment.id)
    const fallbackStoreName =
      order?.items?.find((i) => i.sellerId === assignment.sellerId)?.seller?.store?.name ?? null
    return buildCustomerDeliveryTracking({
      assignment,
      order,
      dropoffPoint,
      resolvedLoc,
      fallbackStoreName,
    })
  }

  const ACTIVE_STATUSES = ["OFFERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"]

  const sellerGroups = [...sellerGroupMap.values()].map((group) => {
    const statusSummary = summarizeSellerItemStatuses(group.statuses)
    // Find active assignment for this specific seller package
    const groupAssignment = assignments.find(
      (a: any) =>
        ACTIVE_STATUSES.includes(a.status) &&
        (a.sellerId === group.sellerId || (!a.sellerId && assignments.length === 1))
    )
    const activeDeliveryTracking = mapAssignmentToTracking(groupAssignment)

    return {
      sellerId: group.sellerId,
      sellerStoreName: group.sellerStoreName,
      summary: {
        subtotal: group.subtotal,
        tax: group.tax,
        shipping: group.shipping,
        total: group.total,
      },
      itemStatuses: statusSummary.counts,
      derivedStatus: statusSummary.derivedStatus,
      itemCount: group.itemCount,
      isSelfDelivery: order.items.filter((i) => (i.sellerId ?? "unknown") === (group.sellerId ?? "unknown")).some((i) => Boolean((i as any).isSelfDelivery)),
      activeDeliveryTracking,
    }
  })

  // Collect all active tracking objects across all assigned sellers
  const activeAssignments = assignments.filter((a: any) => ACTIVE_STATUSES.includes(a.status))
  const activeDeliveryTrackings = activeAssignments.map((a: any) => mapAssignmentToTracking(a)).filter(Boolean)
  // Prioritize OUT_FOR_DELIVERY > PICKED_UP > AT_PICKUP > ACCEPTED > OFFERED > DELIVERED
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
  const qrVerifyUrl = `${effectiveOrigin}/invoice/verify?t=${encodeURIComponent(qrToken)}`

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: deriveOrderStatus(order.items.map((item) => item.itemStatus)),
    totalAmount: order.totalAmount,
    subtotal: order.subtotal,
    tax: order.tax,
    shipping: order.shipping,
    deliveryRegion: regionMeta.deliveryRegion,
    deliveryZone: regionMeta.deliveryZone,
    deliveryZoneLabel: regionMeta.deliveryZoneLabel,
    invoiceUrl: `/mobileapi/customer/orders/${order.id}/invoice`,
    invoicePdfUrl: `/mobileapi/customer/orders/${order.id}/invoice/pdf`,
    qrVerifyUrl,
    weightShippingFee: (order as any).weightShippingFee ?? 0,
    dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
    regionShippingFee: (order as any).regionShippingFee ?? 0,
    shippingBreakup: {
      weightShippingFee: (order as any).weightShippingFee ?? 0,
      dimensionShippingFee: (order as any).dimensionShippingFee ?? 0,
      regionShippingFee: (order as any).regionShippingFee ?? 0,
      totalShippingFee: order.shipping,
    },
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    afriTxnId: order.afriTxnId ?? null,
    afriFtxnId: order.afriFtxnId ?? null,
    afriMsisdn: maskPhone(order.afriMsisdn),
    flotOrderId: (order as any).flotOrderId ?? null,
    omOrderId: (order as any).omOrderId ?? null,
    omTxnId: (order as any).omTxnId ?? null,
    omPaymentUrl: (order as any).omPaymentUrl ?? null,
    ...parseStoredFlotLink((order as any).flotPaymentLink),
    paidAt: order.paidAt ? order.paidAt.toISOString() : null,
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
    deliveryAssignments: (assignments || []).map((a: any) => {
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
}

