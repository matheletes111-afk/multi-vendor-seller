import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { allocateNextOrderNumberTx } from "@/lib/order-number"
import { UserRole, PlanType } from "@prisma/client"
import { isSellerSubscriptionActive } from "@/lib/subscriptions"
import type { PlaceOrderResponse } from "../types"
import { notifyProductServiceOrderConfirmed } from "@/lib/notifications"
import { validateCoupon } from "@/lib/coupons"
import { calculateShippingBreakup, getRegionDeliveryChargeDetails } from "@/lib/shipping-calculator"
import { resolveCheckoutRegionForAddress } from "@/lib/ai-region-matcher"
import { AFRIMONEY_POLLING_CONFIG, buildAfriMoneyExternalRef, getAfriMoneyConfig, initiateAfriMoneyPushUssd } from "@/lib/afrimoney"
import { reconcileOrderPayment } from "@/lib/afrimoney-reconcile"
import { createFlotPaymentLink, normalizeFlotPaymentType } from "@/lib/flot"
import { buildOrangeMoneyOrderId, buildOrangeMoneyUrls, createOrangeMoneyWebPayment, getOrangeMoneyConfig } from "@/lib/orangemoney"
import { resolveCheckoutOrderCoords } from "@/lib/order-location"
import { logPaymentEvent } from "@/lib/payment-logger"




const CHECKOUT_CART_INCLUDE = {
  product: { select: { sellerId: true, name: true, isActive: true, isDeleted: true } },
  productVariant: { select: { name: true, weight: true, height: true, width: true, depth: true } },
  service: { select: { sellerId: true, name: true, isActive: true, isDeleted: true } },
  servicePackage: { select: { name: true } },
} as const

type CartItemForCheckout = Awaited<
  ReturnType<
    typeof prisma.cartItem.findMany<{ include: typeof CHECKOUT_CART_INCLUDE }>
  >
>[number] & {
  unitPrice: number
  totalPrice: number
  hasGst: boolean
  totalGst: number
  totalPriceInclGst: number | null
}

function getSellerId(item: CartItemForCheckout): string | null {
  return item.product?.sellerId ?? item.service?.sellerId ?? null
}

function getItemName(item: CartItemForCheckout): { productName: string | null; serviceName: string | null } {
  if (item.product && item.productVariant) {
    return { productName: `${item.product.name} (${item.productVariant.name})`, serviceName: null }
  }
  if (item.product) {
    return { productName: item.product.name, serviceName: null }
  }
  if (item.service && item.servicePackage) {
    return { productName: null, serviceName: `${item.service.name} - ${item.servicePackage.name}` }
  }
  if (item.service) {
    return { productName: null, serviceName: item.service.name }
  }
  return { productName: null, serviceName: null }
}

/** Resolve the effective commission rate for a seller.
 *  Priority: seller-specific override > global base rate > hard-coded fallback (10%) */
async function resolveCommissionRates(
  sellerIds: string[]
): Promise<{ baseRate: number; sellerMap: Map<string, number> }> {
  const DEFAULT_RATE = 10

  // Use raw query to avoid TS complaining about newly-added fields that may not
  // yet be reflected in the generated Prisma client types.
  const [globalRows, sellerRows] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (prisma as any).globalSetting.findFirst() as Promise<{ baseCommission?: number; productBaseCommission?: number } | null>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (prisma as any).seller.findMany({
      where: { id: { in: sellerIds } },
      select: { id: true, commissionRate: true },
    }) as Promise<{ id: string; commissionRate: number | null }[]>,
  ])

  const baseRate: number = globalRows?.productBaseCommission ?? globalRows?.baseCommission ?? DEFAULT_RATE
  const sellerMap = new Map<string, number>()
  for (const s of sellerRows) {
    sellerMap.set(s.id, s.commissionRate ?? baseRate)
  }
  return { baseRate, sellerMap }
}

/** POST /api/customer/checkout/place-order — create one order with item-level seller ownership. CUSTOMER only. */
export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (session.user.role !== UserRole.CUSTOMER) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const payload = body as {
    addressId?: string
    couponCode?: string
    paymentMethod?: string
    payerMsisdn?: string
    flotPaymentType?: string
    paymentType?: string
  }
  const addressId = typeof payload.addressId === "string" ? payload.addressId.trim() : null
  const couponCode = typeof payload.couponCode === "string" ? payload.couponCode.trim().toUpperCase() : null
  const requestedPaymentMethod =
    payload.paymentMethod === "AFRIMONEY"
      ? "AFRIMONEY"
      : payload.paymentMethod === "ORANGE_MONEY"
        ? "ORANGE_MONEY"
        : payload.paymentMethod === "FLOAT"
          ? "FLOAT"
          : "COD"
  const flotPaymentType = normalizeFlotPaymentType(payload.flotPaymentType ?? payload.paymentType, "card")
  const payerMsisdn = typeof payload.payerMsisdn === "string" ? payload.payerMsisdn.trim() : ""

  if (requestedPaymentMethod === "AFRIMONEY" && !payerMsisdn && !couponCode) {
    return NextResponse.json({ error: "AfriMoney phone number (payerMsisdn) is required for AfriMoney payment" }, { status: 400 })
  }
  if (!addressId) {
    return NextResponse.json({ error: "addressId required" }, { status: 400 })
  }

  const address = await prisma.userAddress.findFirst({
    where: { id: addressId, userId: session.user.id },
  })
  if (!address) {
    return NextResponse.json({ error: "Address not found" }, { status: 404 })
  }

  // ── Cart ────────────────────────────────────────────────────────────────────
  const cartItems = await prisma.cartItem.findMany({
    where: { userId: session.user.id },
    include: CHECKOUT_CART_INCLUDE,
    orderBy: { createdAt: "asc" },
  })
  const items = (cartItems as CartItemForCheckout[]).filter(
    (i) => i.productId != null || i.serviceId != null
  )

  if (items.length === 0) {
    return NextResponse.json({ error: "Cart is empty" }, { status: 400 })
  }

  // Double check that no products/services in cart were recently deleted or made inactive
  for (const item of items) {
    if (item.productId && (!item.product || item.product.isDeleted || !item.product.isActive)) {
      return NextResponse.json(
        { error: `Product "${item.product?.name || "Unknown"}" is no longer available.` },
        { status: 400 }
      )
    }
    if (item.serviceId && (!item.service || item.service.isDeleted || !item.service.isActive)) {
      return NextResponse.json(
        { error: `Service "${item.service?.name || "Unknown"}" is no longer available.` },
        { status: 400 }
      )
    }
  }

  // ── Seller Subscription Validation ──────────────────────────────────────────
  const checkoutSellerIds = [...new Set(items.map((i) => getSellerId(i)).filter(Boolean) as string[])]
  for (const sId of checkoutSellerIds) {
    const isSubActive = await isSellerSubscriptionActive(PlanType.PRODUCT_SERVICE, sId)
    if (!isSubActive) {
      const badItem = items.find((i) => getSellerId(i) === sId)
      const name = badItem ? (badItem.product?.name || badItem.service?.name || "Item") : "An item"
      return NextResponse.json(
        { error: `The store selling "${name}" is currently unavailable or their subscription has expired. Please remove this item to proceed.` },
        { status: 400 }
      )
    }
  }

  // ── Stock Validation ────────────────────────────────────────────────────────
  const variantIds = [
    ...new Set(items.map((i) => i.productVariantId).filter(Boolean)),
  ] as string[]

  if (variantIds.length > 0) {
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: { id: true, stock: true, name: true },
    })
    const variantById = new Map(variants.map((v) => [v.id, v]))
    for (const item of items) {
      if (item.productVariantId) {
        const v = variantById.get(item.productVariantId)
        if (!v) {
          return NextResponse.json(
            { error: "A product variant in your cart is no longer available." },
            { status: 400 }
          )
        }
        if (v.stock < item.quantity) {
          return NextResponse.json(
            { error: `Insufficient stock for "${v.name}". Available: ${v.stock}, requested: ${item.quantity}.` },
            { status: 400 }
          )
        }
      }
    }
  }

  // ── Normalise items (attach sellerId) ───────────────────────────────────────
  const normalizedItems = items
    .map((item) => ({ item, sellerId: getSellerId(item) }))
    .filter((row): row is { item: CartItemForCheckout; sellerId: string } => !!row.sellerId)

  if (normalizedItems.length === 0) {
    return NextResponse.json({ error: "No seller-mapped items found in cart" }, { status: 400 })
  }

  // ── Totals ──────────────────────────────────────────────────────────────────
  const subtotal = normalizedItems.reduce((sum, row) => sum + row.item.totalPrice, 0)
  const tax = normalizedItems.reduce((sum, row) => sum + row.item.totalGst, 0)

  // Fetch delivery settings
  const globalSetting = await prisma.globalSetting.findFirst()
  const weightRanges = (globalSetting?.deliveryChargeRanges as any[]) || []
  const dimensionRanges = (globalSetting?.dimensionDeliveryChargeRanges as any[]) || []
  const regionCharges = (globalSetting?.regionDeliveryCharges as any[]) || []

  let shipping = 0
  let totalWeightFee = 0
  let totalDimFee = 0
  let totalRegionFee = 0
  const itemsBySeller = new Map<string, CartItemForCheckout[]>()
  for (const row of normalizedItems) {
    const list = itemsBySeller.get(row.sellerId) || []
    list.push(row.item)
    itemsBySeller.set(row.sellerId, list)
  }

  const resolvedGeo = await resolveCheckoutRegionForAddress(address)

  const sellerShippingMap = new Map<string, number>()
  for (const [sellerId, sellerItems] of itemsBySeller.entries()) {
    const shippingItems = sellerItems.map((item) => {
      const variant = (item as any).productVariant
      return {
        weight: variant?.weight ?? 0,
        height: variant?.height ?? 0,
        width: variant?.width ?? 0,
        depth: variant?.depth ?? 0,
        quantity: item.quantity,
        isPhysical: item.productId != null,
      }
    })

    const breakup = calculateShippingBreakup({
      items: shippingItems,
      destinationState: address.state,
      resolvedRegionName: resolvedGeo.regionName,
      resolvedZoneName: resolvedGeo.zoneName,
      weightRanges,
      dimensionRanges,
      regionCharges,
    })

    totalWeightFee += breakup.weightShippingFee
    totalDimFee += breakup.dimensionShippingFee
    totalRegionFee += breakup.regionShippingFee

    const sellerShipping = breakup.totalShippingFee
    sellerShippingMap.set(sellerId, sellerShipping)
    shipping += sellerShipping
  }

  const regionBreakupDetails = getRegionDeliveryChargeDetails(address.state, regionCharges, {
    regionName: resolvedGeo.regionName,
    zoneName: resolvedGeo.zoneName,
  })
  const shippingBreakup = {
    weightShippingFee: totalWeightFee,
    dimensionShippingFee: totalDimFee,
    regionShippingFee: totalRegionFee,
    totalShippingFee: shipping,
    matchedRegionName: regionBreakupDetails.matchedRegionName,
    matchedZoneName: regionBreakupDetails.matchedZoneName,
  }

  const orderPhysicalItems = normalizedItems.filter((row) => row.item.productId != null)
  const orderPhysicalSubtotal = orderPhysicalItems.reduce((sum, row) => sum + row.item.totalPrice, 0)

  const lineShippingFees = normalizedItems.map((row) => {
    if (row.item.serviceId) return 0
    const sellerShipping = sellerShippingMap.get(row.sellerId) || 0
    const sellerItems = itemsBySeller.get(row.sellerId) || []
    const physicalItems = sellerItems.filter((i) => i.productId)
    if (physicalItems.length === 0) return 0
    const sellerSubtotal = physicalItems.reduce((s, i) => s + i.totalPrice, 0)
    const linePhysical = sellerSubtotal > 0
      ? (row.item.totalPrice / sellerSubtotal) * sellerShipping
      : sellerShipping / physicalItems.length
    return Math.round(linePhysical * 100) / 100
  })

  // Absorb rounding cents onto the last physical item so sum(lineShippingFees) === shipping
  const sumLineShipping = lineShippingFees.reduce((a, b) => a + b, 0)
  const remainder = Math.round((shipping - sumLineShipping) * 100) / 100
  if (remainder !== 0 && orderPhysicalItems.length > 0) {
    const lastPhysicalIdx = normalizedItems.findLastIndex((row) => row.item.productId != null)
    if (lastPhysicalIdx !== -1) {
      lineShippingFees[lastPhysicalIdx] = Math.round((lineShippingFees[lastPhysicalIdx] + remainder) * 100) / 100
    }
  }

  const hasService = normalizedItems.some(row => row.item.serviceId != null)
  const orderType = hasService ? "SERVICE" : "PRODUCT"

  let coupon = null
  let couponDiscount = 0
  if (couponCode) {
    const validationResult = await validateCoupon({
      code: couponCode,
      type: orderType,
      subtotal,
      items: normalizedItems.map(row => ({
        productId: row.item.productId ?? undefined,
        serviceId: row.item.serviceId ?? undefined,
        price: row.item.unitPrice,
        quantity: row.item.quantity
      })),
      userId: session.user.id
    })

    if (!validationResult.valid) {
      return NextResponse.json({ error: validationResult.error }, { status: 400 })
    }
    coupon = validationResult.coupon
    couponDiscount = validationResult.discountAmount || 0
  }

  const totalAmount = Math.max(0, subtotal + tax + shipping - couponDiscount)

  if (requestedPaymentMethod === "AFRIMONEY" && totalAmount > 0 && !payerMsisdn) {
    return NextResponse.json(
      { error: "AfriMoney phone number (payerMsisdn) is required for AfriMoney payment" },
      { status: 400 }
    )
  }

  // ── Commission Calculation (server-side only, hidden from customer) ──────────
  const uniqueSellerIds = [...new Set(normalizedItems.map((n) => n.sellerId))]
  const { baseRate, sellerMap } = await resolveCommissionRates(uniqueSellerIds)

  let totalOrderCommission = 0
  const itemCommissionData = normalizedItems.map((row, idx) => {
    const rate = sellerMap.get(row.sellerId) ?? baseRate
    const lineTotalInclGst =
      row.item.totalPriceInclGst ?? row.item.totalPrice + row.item.totalGst
    const itemShippingAmount = lineShippingFees[idx]
    const commAmt = lineTotalInclGst * (rate / 100)
    totalOrderCommission += commAmt
    return { rate, commAmt, lineTotalInclGst, itemShippingAmount }
  })

  // ── Resolve dropoff coordinates & Create Order + Items Atomically ───────────
  const dropoffCoords = await resolveCheckoutOrderCoords(address)
  let order: Awaited<ReturnType<typeof prisma.order.create>>
  try {
    order = await prisma.$transaction(async (tx) => {
      const orderNumber = await allocateNextOrderNumberTx(tx)
      const newOrder = await tx.order.create({
        data: {
          orderNumber,
          customerId: session.user.id,
          sellerId: null,
          status: "PENDING",
          totalAmount,
          subtotal,
          tax,
          shipping,
          weightShippingFee: shippingBreakup.weightShippingFee,
          dimensionShippingFee: shippingBreakup.dimensionShippingFee,
          regionShippingFee: shippingBreakup.regionShippingFee,
          commission: totalOrderCommission,
          commissionRate: baseRate,
          paymentStatus: "PENDING",
          paymentMethod: requestedPaymentMethod,
          shippingFullName: address.fullName,
          shippingPhone: address.phone,
          shippingAddressLine1: address.addressLine1,
          shippingAddressLine2: address.addressLine2,
          shippingCity: address.city,
          shippingState: address.state,
          shippingPostalCode: address.postalCode,
          shippingCountry: address.country,
          shippingLatitude: dropoffCoords?.latitude ?? null,
          shippingLongitude: dropoffCoords?.longitude ?? null,
          couponId: coupon ? (coupon as any).id : null,
          couponCode: coupon ? (coupon as any).code : null,
          couponDiscount,
        },
      })

      if (coupon) {
        await tx.couponUsage.create({
          data: {
            couponId: (coupon as any).id,
            userId: session.user.id,
            orderId: newOrder.id,
          },
        })
      }

      for (let idx = 0; idx < normalizedItems.length; idx++) {
        const row = normalizedItems[idx]
        const { productName, serviceName } = getItemName(row.item)
        const itemData = itemCommissionData[idx]

        const createdItem = await tx.orderItem.create({
          data: {
            orderId: newOrder.id,
            sellerId: row.sellerId,
            productId: row.item.productId,
            productVariantId: row.item.productVariantId,
            serviceId: row.item.serviceId,
            servicePackageId: row.item.servicePackageId,
            serviceSlotId: row.item.serviceSlotId,
            productNameSnapshot: productName,
            serviceNameSnapshot: serviceName,
            quantity: row.item.quantity,
            price: row.item.unitPrice,
            subtotal: row.item.totalPrice,
            hasGst: row.item.hasGst,
            gstAmount: row.item.totalGst,
            subtotalInclGst: itemData.lineTotalInclGst,
            itemStatus: "PENDING",
            settlementStatus:
              requestedPaymentMethod === "AFRIMONEY" ||
              requestedPaymentMethod === "FLOAT" ||
              requestedPaymentMethod === "ORANGE_MONEY"
                ? "ESCROW_HELD"
                : "PENDING",
            shippingAmount: itemData.itemShippingAmount,
            commissionAmount: itemData.commAmt,
            commissionRateSnapshot: itemData.rate,
          },
        })

        await tx.orderItemStatusHistory.create({
          data: {
            orderItemId: createdItem.id,
            status: "PENDING",
            note: "Order placed",
          },
        })

        if (row.item.productVariantId) {
          const updatedVariant = await tx.productVariant.updateMany({
            where: {
              id: row.item.productVariantId,
              stock: { gte: row.item.quantity },
            },
            data: { stock: { decrement: row.item.quantity } },
          })
          if (updatedVariant.count === 0) {
            throw new Error(`INSUFFICIENT_STOCK:${productName || "Item"}`)
          }
        }
      }

      return newOrder
    })
  } catch (txErr: any) {
    if (String(txErr?.message || "").startsWith("INSUFFICIENT_STOCK:")) {
      const itemName = String(txErr.message).slice("INSUFFICIENT_STOCK:".length)
      return NextResponse.json(
        { error: `Insufficient stock for "${itemName}". Please update your cart and try again.` },
        { status: 409 }
      )
    }
    throw txErr
  }

  let afriTxnId: string | undefined = undefined
  let ussdPromptSent = false
  let pushMessage = ""
  let flotPaymentLink: string | null = null
  let flotCode: string | null = null
  let flotOrderId: string | null = null
  let omPaymentUrl: string | null = null
  let omOrderId: string | null = null
  let omPayToken: string | null = null
  let omCurrency: string | undefined = undefined

  await logPaymentEvent({
    paymentSection: "ORDER",
    entityId: order.id,
    entityRef: order.orderNumber,
    orderId: order.id,
    userId: session.user.id,
    gateway: requestedPaymentMethod,
    subMethod: requestedPaymentMethod === "FLOAT" ? flotPaymentType : null,
    eventType: "INITIATED",
    status: "INITIATED",
    source: "Web Checkout",
    channel: "WEB",
    amount: totalAmount,
    payerPhone: payerMsisdn || null,
    payerEmail: session.user.email || null,
    message: `Checkout initiated for order ${order.orderNumber} via ${requestedPaymentMethod}`,
    requestPayload: {
      paymentMethod: requestedPaymentMethod,
      flotPaymentType: requestedPaymentMethod === "FLOAT" ? flotPaymentType : undefined,
      itemCount: normalizedItems.length,
      couponCode: order.couponCode || undefined,
    },
    request,
  })

  if (
    (requestedPaymentMethod === "AFRIMONEY" ||
      requestedPaymentMethod === "FLOAT" ||
      requestedPaymentMethod === "ORANGE_MONEY") &&
    totalAmount <= 0
  ) {
    await reconcileOrderPayment(order.id, {
      outcome: "COMPLETED",
      method: requestedPaymentMethod,
      sourceLabel: "100% Coupon Checkout",
      channel: "WEB",
    })
  } else if (requestedPaymentMethod === "AFRIMONEY") {
    const mainConfig = getAfriMoneyConfig("MAIN")
    const externalRef = buildAfriMoneyExternalRef("ORD", order.id)
    const startedAt = Date.now()
    try {
      const pushResult = await initiateAfriMoneyPushUssd(
        {
          amount: totalAmount,
          payerMsisdn,
          externalReferenceId: externalRef,
          remarks: `Order ${order.orderNumber}`,
        },
        mainConfig
      )
      const durationMs = Date.now() - startedAt

      if (pushResult.success) {
        ussdPromptSent = true
        afriTxnId = pushResult.txnId
        pushMessage = pushResult.message || "USSD push prompt sent to your phone. Please enter your AfriMoney PIN."
        await prisma.order.update({
          where: { id: order.id },
          data: {
            afriFtxnId: externalRef,
            afriTxnId: pushResult.txnId || null,
            afriMsisdn: payerMsisdn,
            afriMerchantWallet: mainConfig.merchantMsisdn || null,
            accountBucket: "MAIN",
          },
        })
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          eventType: "HOLD_PENDING",
          status: "PENDING",
          previousStatus: "INITIATED",
          source: "Web Checkout",
          channel: "WEB",
          amount: totalAmount,
          payerPhone: payerMsisdn,
          gatewayTxnId: pushResult.txnId || null,
          gatewayFtxnId: externalRef,
          merchantWallet: mainConfig.merchantMsisdn || null,
          accountBucket: "MAIN",
          gatewayStatusCode: pushResult.status || null,
          durationMs,
          message: pushMessage,
          requestPayload: { amount: totalAmount, payerMsisdn, externalReferenceId: externalRef },
          responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
          request,
        })
      } else {
        await logPaymentEvent({
          paymentSection: "ORDER",
          entityId: order.id,
          entityRef: order.orderNumber,
          orderId: order.id,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Checkout",
          channel: "WEB",
          amount: totalAmount,
          payerPhone: payerMsisdn,
          gatewayTxnId: pushResult.txnId || null,
          gatewayFtxnId: externalRef,
          gatewayStatusCode: pushResult.status || null,
          durationMs,
          errorReason: pushResult.message || "Failed to initiate AfriMoney USSD payment",
          requestPayload: { amount: totalAmount, payerMsisdn, externalReferenceId: externalRef },
          responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
          request,
        })
        // Immediate push failure - rollback order, variant stocks, service slots & coupon
        for (const row of normalizedItems) {
          if (row.item.productVariantId) {
            await prisma.productVariant.update({
              where: { id: row.item.productVariantId },
              data: { stock: { increment: row.item.quantity } },
            }).catch(() => null)
          }
          if (row.item.serviceSlotId) {
            await prisma.serviceSlot.update({
              where: { id: row.item.serviceSlotId },
              data: { isBooked: false },
            }).catch(() => null)
          }
        }
        await prisma.couponUsage.deleteMany({
          where: { orderId: order.id },
        }).catch(() => null)
        await prisma.order.delete({ where: { id: order.id } }).catch(() => null)
        return NextResponse.json(
          { error: pushResult.message || "Failed to initiate AfriMoney USSD payment. Please check your phone number and try again." },
          { status: 400 }
        )
      }
    } catch (pushErr: any) {
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: session.user.id,
        gateway: "AFRIMONEY",
        eventType: "GATEWAY_REJECTED",
        status: "FAILED",
        previousStatus: "INITIATED",
        source: "Web Checkout",
        channel: "WEB",
        amount: totalAmount,
        payerPhone: payerMsisdn,
        gatewayFtxnId: externalRef,
        durationMs: Date.now() - startedAt,
        errorReason: pushErr?.message || "AfriMoney connection error",
        requestPayload: { amount: totalAmount, payerMsisdn, externalReferenceId: externalRef },
        request,
      })
      for (const row of normalizedItems) {
        if (row.item.productVariantId) {
          await prisma.productVariant.update({
            where: { id: row.item.productVariantId },
            data: { stock: { increment: row.item.quantity } },
          }).catch(() => null)
        }
        if (row.item.serviceSlotId) {
          await prisma.serviceSlot.update({
            where: { id: row.item.serviceSlotId },
            data: { isBooked: false },
          }).catch(() => null)
        }
      }
      await prisma.couponUsage.deleteMany({
        where: { orderId: order.id },
      }).catch(() => null)
      await prisma.order.delete({ where: { id: order.id } }).catch(() => null)
      return NextResponse.json(
        { error: `AfriMoney connection error: ${pushErr?.message || "Payment service unavailable"}` },
        { status: 502 }
      )
    }
  } else if (requestedPaymentMethod === "FLOAT") {
    const externalRef = `ORD_${order.id}`
    const startedAt = Date.now()
    try {
      const flotRes = await createFlotPaymentLink({
        orderId: externalRef,
        amount: totalAmount,
        currency: "SLE",
        type: flotPaymentType,
      })
      const durationMs = Date.now() - startedAt

      flotPaymentLink = flotRes.link
      flotCode = flotRes.code || null
      flotOrderId = externalRef

      await prisma.order.update({
        where: { id: order.id },
        data: {
          flotOrderId: externalRef,
          flotInternalOrderId: flotRes.id,
          flotPaymentLink: flotRes.link || flotRes.code || null,
          paymentMethod: "FLOAT",
          accountBucket: "MAIN",
        },
      })
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: session.user.id,
        gateway: "FLOAT",
        subMethod: flotPaymentType,
        accountBucket: "MAIN",
        eventType: "HOLD_PENDING",
        status: "PENDING",
        previousStatus: "INITIATED",
        source: "Web Checkout",
        channel: "WEB",
        amount: totalAmount,
        flotOrderId: externalRef,
        flotInternalOrderId: flotRes.id,
        durationMs,
        message: "Float payment link created and awaiting customer authorization",
        requestPayload: { orderId: externalRef, amount: totalAmount, currency: "SLE", type: flotPaymentType },
        responsePayload: flotRes,
        request,
      })
    } catch (flotErr: any) {
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: session.user.id,
        gateway: "FLOAT",
        subMethod: flotPaymentType,
        eventType: "GATEWAY_REJECTED",
        status: "FAILED",
        previousStatus: "INITIATED",
        source: "Web Checkout",
        channel: "WEB",
        amount: totalAmount,
        flotOrderId: externalRef,
        durationMs: Date.now() - startedAt,
        errorReason: flotErr?.message || "Float payment initiation failed",
        requestPayload: { orderId: externalRef, amount: totalAmount, currency: "SLE", type: flotPaymentType },
        request,
      })
      for (const row of normalizedItems) {
        if (row.item.productVariantId) {
          await prisma.productVariant.update({
            where: { id: row.item.productVariantId },
            data: { stock: { increment: row.item.quantity } },
          }).catch(() => null)
        }
        if (row.item.serviceSlotId) {
          await prisma.serviceSlot.update({
            where: { id: row.item.serviceSlotId },
            data: { isBooked: false },
          }).catch(() => null)
        }
      }
      await prisma.couponUsage.deleteMany({
        where: { orderId: order.id },
      }).catch(() => null)
      await prisma.order.delete({ where: { id: order.id } }).catch(() => null)
      return NextResponse.json(
        { error: `Float payment initiation failed: ${flotErr?.message || "Payment service unavailable"}` },
        { status: 502 }
      )
    }
  } else if (requestedPaymentMethod === "ORANGE_MONEY") {
    const mainConfig = getOrangeMoneyConfig("MAIN")
    const externalOrderId = buildOrangeMoneyOrderId("ORD", order.id)
    const urls = buildOrangeMoneyUrls({ type: "ord", entityId: order.id })
    const webPayRes = await createOrangeMoneyWebPayment(
      {
        orderId: externalOrderId,
        amount: totalAmount,
        returnUrl: urls.returnUrl,
        cancelUrl: urls.cancelUrl,
        notifUrl: urls.notifUrl,
        reference: `MEEEM ${order.orderNumber}`,
        lang: "en",
      },
      mainConfig
    )

    if (!webPayRes.success || !webPayRes.payToken || !webPayRes.paymentUrl) {
      await logPaymentEvent({
        paymentSection: "ORDER",
        entityId: order.id,
        entityRef: order.orderNumber,
        orderId: order.id,
        userId: session.user.id,
        gateway: "ORANGE_MONEY",
        accountBucket: "MAIN",
        eventType: "GATEWAY_REJECTED",
        status: "FAILED",
        previousStatus: "INITIATED",
        source: "Web Checkout",
        channel: "WEB",
        amount: totalAmount,
        currency: mainConfig.currency,
        omOrderId: externalOrderId,
        httpStatus: webPayRes.httpStatus,
        gatewayStatusCode: webPayRes.errorCode || String(webPayRes.httpStatus),
        durationMs: webPayRes.durationMs,
        errorReason: webPayRes.errorMessage || "Orange Money WebPay initiation failed",
        responsePayload: webPayRes.raw,
        request,
      })
      for (const row of normalizedItems) {
        if (row.item.productVariantId) {
          await prisma.productVariant
            .update({
              where: { id: row.item.productVariantId },
              data: { stock: { increment: row.item.quantity } },
            })
            .catch(() => null)
        }
        if (row.item.serviceSlotId) {
          await prisma.serviceSlot
            .update({
              where: { id: row.item.serviceSlotId },
              data: { isBooked: false },
            })
            .catch(() => null)
        }
      }
      await prisma.couponUsage.deleteMany({ where: { orderId: order.id } }).catch(() => null)
      await prisma.order.delete({ where: { id: order.id } }).catch(() => null)
      return NextResponse.json(
        { error: webPayRes.errorMessage || "Orange Money payment initiation failed. Please try again." },
        { status: 502 }
      )
    }

    omPaymentUrl = webPayRes.paymentUrl
    omOrderId = webPayRes.orderId
    omPayToken = webPayRes.payToken
    omCurrency = webPayRes.currency
    pushMessage = "Orange Money WebPay checkout link created. Please complete payment to confirm your order."

    await prisma.order.update({
      where: { id: order.id },
      data: {
        paymentMethod: "ORANGE_MONEY",
        omOrderId: webPayRes.orderId,
        omPayToken: webPayRes.payToken,
        omNotifToken: webPayRes.notifToken,
        omPaymentUrl: webPayRes.paymentUrl,
        omMerchantWallet: mainConfig.channelMsisdn || null,
        omAmountSent: webPayRes.amountSent,
        accountBucket: "MAIN",
      },
    })

    await logPaymentEvent({
      paymentSection: "ORDER",
      entityId: order.id,
      entityRef: order.orderNumber,
      orderId: order.id,
      userId: session.user.id,
      gateway: "ORANGE_MONEY",
      accountBucket: "MAIN",
      merchantWallet: mainConfig.channelMsisdn || null,
      eventType: "HOLD_PENDING",
      status: "PENDING",
      previousStatus: "INITIATED",
      source: "Web Checkout",
      channel: "WEB",
      amount: totalAmount,
      currency: webPayRes.currency,
      omOrderId: webPayRes.orderId,
      omPayToken: webPayRes.payToken,
      httpStatus: webPayRes.httpStatus,
      gatewayStatusCode: String(webPayRes.httpStatus),
      durationMs: webPayRes.durationMs,
      message: "Orange Money WebPay link created and awaiting customer payment",
      responsePayload: { ...webPayRes.raw, notif_token: undefined },
      request,
    })
  }

  // ── Payment & Cleanup ───────────────────────────────────────────────────────
  await prisma.payment.create({
    data: {
      orderId: order.id,
      amount: totalAmount,
      status: "PENDING",
      method: requestedPaymentMethod,
      gatewayReferenceId: flotOrderId || afriTxnId || omOrderId || null,
    },
  })

  // For COD, order is immediately confirmed so we clear the cart items.
  // For AFRIMONEY and FLOAT, we keep cart items until payment verification succeeds
  // so that if the user cancels or payment fails, their cart is preserved.
  if (requestedPaymentMethod === "COD") {
    await prisma.cartItem.deleteMany({
      where: { userId: session.user.id },
    })
  }

  // ── Send Email, SMS & Mobile FCM Push Notifications (Only for COD here; prepaid sent on payment confirmation)
  if (requestedPaymentMethod === "COD") {
    await logPaymentEvent({
      paymentSection: "ORDER",
      entityId: order.id,
      entityRef: order.orderNumber,
      orderId: order.id,
      userId: session.user.id,
      gateway: "COD",
      eventType: "HOLD_PENDING",
      status: "PENDING",
      previousStatus: "INITIATED",
      source: "Web Checkout",
      channel: "WEB",
      amount: totalAmount,
      payerPhone: payerMsisdn || null,
      message: `Cash on Delivery order ${order.orderNumber} confirmed and awaiting cash collection`,
      request,
    })
    await notifyProductServiceOrderConfirmed(order.id)
  }

  // ── Response (customer-facing — NO commission data exposed) ─────────────────
  const response: PlaceOrderResponse = {
    success: true,
    orderIds: [order.id],
    orders: [
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        sellerId: "MULTI",
        totalAmount,
        itemCount: normalizedItems.length,
        couponCode: order.couponCode ?? undefined,
        couponDiscount: order.couponDiscount,
      },
    ],
  }
  return NextResponse.json({
    ...response,
    paymentMethod: requestedPaymentMethod,
    ussdPromptSent,
    requiresPaymentVerification: ussdPromptSent || Boolean(omPaymentUrl),
    ...(ussdPromptSent
      ? {
          pollingTimeoutSeconds: AFRIMONEY_POLLING_CONFIG.timeoutSeconds,
          pollingIntervalMs: AFRIMONEY_POLLING_CONFIG.intervalMs,
        }
      : {}),
    afriTxnId,
    flotPaymentLink,
    flotCode,
    ussdCode: flotCode,
    flotPaymentType,
    flotOrderId,
    omPaymentUrl,
    omOrderId,
    omPayToken,
    omCurrency,
    message: pushMessage,
    shippingBreakup,
  })
}
