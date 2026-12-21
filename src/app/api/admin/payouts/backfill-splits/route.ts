import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canManagePayouts } from "@/lib/rbac"
import { originalOrderItemLineTotalInclGst } from "@/lib/exchange-pricing"
import {
  allocateOrderItemCouponShare,
  recordExchangeTopUpSplitTx,
  recordFoodOrderDeliveredSplitTx,
  recordHotelBookingCancellationSplitReversalTx,
  recordHotelBookingConfirmedSplitTx,
  recordOrderHeaderShippingFallbackTx,
  recordOrderItemDeliveredSplitTx,
  recordReturnOrExchangeSplitAdjustmentTx,
  recordSellerAdSplitTx,
  recordSubscriptionRevenueSplitTx,
  resolvePayoutChannelAndSource,
} from "@/lib/platform-split-ledger"

export const dynamic = "force-dynamic"

/**
 * POST /api/admin/payouts/backfill-splits
 * Idempotently imports historical fulfilled Orders, FoodOrders, HotelBookings,
 * completed SellerAds, paid Subscriptions (incl. legacy/Apple IAP), and Returns/Exchanges
 * into PlatformSplitLedger, preserving PAID_OUT disbursement states.
 */
export async function POST() {
  try {
    const session = await auth()
    if (!session?.user || !canManagePayouts(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    let orderItemsCount = 0
    let foodOrdersCount = 0
    let hotelBookingsCount = 0
    let adsCount = 0
    let subscriptionsCount = 0
    let returnsCount = 0

    // 1. Delivered original OrderItems (skip exchange replacements)
    const deliveredItems = await prisma.orderItem.findMany({
      where: {
        itemStatus: "DELIVERED",
        exchangeSourceOrderItemId: null,
      },
      select: {
        id: true,
        orderId: true,
        sellerId: true,
        productId: true,
        serviceId: true,
        subtotalInclGst: true,
        subtotal: true,
        gstAmount: true,
        shippingAmount: true,
        commissionAmount: true,
        commissionRateSnapshot: true,
        isSelfDelivery: true,
        settlementStatus: true,
        payoutDisbursedAt: true,
        payoutReference: true,
        payoutMethod: true,
        order: {
          select: {
            orderNumber: true,
            paymentMethod: true,
            couponDiscount: true,
            shipping: true,
            items: {
              where: { exchangeSourceOrderItemId: null },
              select: {
                id: true,
                sellerId: true,
                productId: true,
                isSelfDelivery: true,
                subtotalInclGst: true,
                subtotal: true,
                gstAmount: true,
                shippingAmount: true,
              },
            },
          },
        },
      },
    })

    const checkedHeaderShippingOrders = new Set<string>()
    for (const item of deliveredItems) {
      if (!item.sellerId || (!item.productId && !item.serviceId)) continue
      const lineGross = originalOrderItemLineTotalInclGst(item)
      const comm = typeof item.commissionAmount === "number" ? item.commissionAmount : 0
      const shippingFee = item.productId ? item.shippingAmount || 0 : 0

      const deliveredAssignment = !item.isSelfDelivery && item.productId
        ? await prisma.riderDeliveryAssignment
            .findFirst({
              where: {
                orderId: item.orderId,
                sellerId: item.sellerId,
                status: "DELIVERED",
              },
              select: {
                riderId: true,
                settlementStatus: true,
                payoutDisbursedAt: true,
                payoutReference: true,
                payoutMethod: true,
              },
            })
            .catch(() => null)
        : null

      const siblingItems = item.order?.items || []
      const itemCouponDiscount = allocateOrderItemCouponShare({
        orderCouponDiscount: item.order?.couponDiscount ?? 0,
        currentItemId: item.id,
        originalItems: siblingItems.map((s) => ({
          id: s.id,
          lineGross: originalOrderItemLineTotalInclGst(s),
        })),
      })

      const sellerIsPaidOut = item.settlementStatus === "PAID_OUT"
      const sellerChannel = sellerIsPaidOut
        ? resolvePayoutChannelAndSource("PRODUCT", item.payoutMethod).payoutChannel
        : null

      const deliveryIsPaidOut = deliveredAssignment?.settlementStatus === "PAID_OUT"
      const deliveryChannel = deliveryIsPaidOut
        ? resolvePayoutChannelAndSource("RIDER", deliveredAssignment?.payoutMethod).payoutChannel
        : null

      await recordOrderItemDeliveredSplitTx(prisma, {
        orderId: item.orderId,
        orderNumber: item.order?.orderNumber || item.orderId,
        orderItemId: item.id,
        paymentMethod: item.order?.paymentMethod,
        sellerId: item.sellerId,
        riderId: deliveredAssignment?.riderId ?? null,
        lineGrossInclGst: lineGross,
        commissionAmount: comm,
        commissionRateSnapshot: item.commissionRateSnapshot ?? null,
        shippingAmount: shippingFee,
        isSelfDelivery: Boolean(item.isSelfDelivery),
        isProduct: Boolean(item.productId),
        itemCouponDiscount,
        sellerDisbursed: sellerIsPaidOut
          ? {
              isPaidOut: true,
              payoutChannel: sellerChannel,
              transferRef: item.payoutReference ?? null,
              disbursedAt: item.payoutDisbursedAt ?? null,
            }
          : undefined,
        deliveryDisbursed: deliveryIsPaidOut
          ? {
              isPaidOut: true,
              payoutChannel: deliveryChannel,
              transferRef: deliveredAssignment?.payoutReference ?? null,
              disbursedAt: deliveredAssignment?.payoutDisbursedAt ?? null,
            }
          : undefined,
      })

      const headerKey = `${item.orderId}:${item.sellerId}`
      if (!checkedHeaderShippingOrders.has(headerKey) && (item.order?.shipping ?? 0) > 0) {
        checkedHeaderShippingOrders.add(headerKey)
        const allocatedShipping = siblingItems.reduce(
          (sum, s) => sum + (s.productId ? s.shippingAmount || 0 : 0),
          0
        )
        const distinctPlatformSellers = new Set(
          siblingItems
            .filter((s) => s.productId && !s.isSelfDelivery && s.sellerId)
            .map((s) => s.sellerId!)
        )
        await recordOrderHeaderShippingFallbackTx(prisma, {
          orderId: item.orderId,
          orderNumber: item.order?.orderNumber || item.orderId,
          paymentMethod: item.order?.paymentMethod,
          orderShipping: item.order?.shipping ?? 0,
          alreadyAllocatedShipping: allocatedShipping,
          riderId: deliveredAssignment?.riderId ?? null,
          sellerId: item.sellerId,
          sellerCount: Math.max(1, distinctPlatformSellers.size),
        })
      }

      orderItemsCount += 1
    }

    // 2. Delivered FoodOrders
    const deliveredFoods = await prisma.foodOrder.findMany({
      where: { status: "DELIVERED" },
    })
    for (const f of deliveredFoods) {
      const gross = f.subtotal > 0 ? f.subtotal : f.totalAmount
      const rate = f.commissionRate || 10.0
      const comm =
        typeof f.commissionAmount === "number" && f.commissionAmount > 0
          ? f.commissionAmount
          : Math.round(gross * (rate / 100) * 100) / 100
      const net =
        typeof f.sellerNetPayout === "number" && f.sellerNetPayout > 0
          ? f.sellerNetPayout
          : Math.max(0, Math.round((gross - comm) * 100) / 100)

      const isPaidOut = f.settlementStatus === "PAID_OUT"
      const channel = isPaidOut
        ? resolvePayoutChannelAndSource("RESTAURANT", f.payoutMethod).payoutChannel
        : null

      await recordFoodOrderDeliveredSplitTx(prisma, {
        foodOrderId: f.id,
        orderNumber: f.orderNumber,
        paymentMethod: f.paymentMethod,
        restaurantSellerId: f.restaurantSellerId,
        grossSubtotal: gross,
        deliveryFee: f.deliveryFee || 0,
        couponDiscount: f.couponDiscount || 0,
        commissionAmount: comm,
        commissionRate: rate,
        sellerNetAmount: net,
        sellerDisbursed: isPaidOut
          ? {
              isPaidOut: true,
              payoutChannel: channel,
              transferRef: f.payoutReference ?? null,
              disbursedAt: f.payoutDisbursedAt ?? null,
            }
          : undefined,
      })
      foodOrdersCount += 1
    }

    // 3. Confirmed & Post-Credit Cancelled HotelBookings
    const hotelBookings = await prisma.hotelBooking.findMany({
      where: { status: { in: ["CONFIRMED", "CANCELLED"] } },
      include: {
        room: { select: { hotel: { select: { hotelSellerId: true } } } },
        balanceTransactions: { select: { reason: true, kind: true, amount: true } },
      },
    })
    for (const b of hotelBookings) {
      const hotelSellerId = b.room?.hotel?.hotelSellerId
      if (!hotelSellerId) continue
      const hasCredit = b.balanceTransactions.some(
        (t) => t.kind === "CREDIT" && t.reason === "BOOKING_CONFIRMED"
      )
      if (b.status !== "CONFIRMED" && !hasCredit) continue

      const gross = b.subtotal > 0 ? b.subtotal : b.totalPrice
      const rate = b.commissionRate || 10.0
      const comm =
        typeof b.commissionAmount === "number" && b.commissionAmount > 0
          ? b.commissionAmount
          : Math.round(gross * (rate / 100) * 100) / 100
      const net =
        typeof b.sellerNetPayout === "number" && b.sellerNetPayout > 0
          ? b.sellerNetPayout
          : Math.max(0, Math.round((gross - comm) * 100) / 100)

      const isPaidOut = b.settlementStatus === "PAID_OUT"
      const channel = isPaidOut
        ? resolvePayoutChannelAndSource("HOTEL", b.payoutMethod).payoutChannel
        : null

      await recordHotelBookingConfirmedSplitTx(prisma, {
        bookingId: b.id,
        paymentMethod: b.paymentMethod,
        hotelSellerId,
        grossSubtotal: gross,
        couponDiscount: b.couponDiscount || 0,
        commissionAmount: comm,
        commissionRate: rate,
        sellerNetAmount: net,
        checkInDate: b.checkIn,
        sellerDisbursed: isPaidOut
          ? {
              isPaidOut: true,
              payoutChannel: channel,
              transferRef: b.payoutReference ?? null,
              disbursedAt: b.payoutDisbursedAt ?? null,
            }
          : undefined,
      })

      if (b.status === "CANCELLED" && hasCredit) {
        const debitTx = b.balanceTransactions.find(
          (t) => t.kind === "DEBIT" && t.reason === "BOOKING_CANCELLED"
        )
        if (debitTx) {
          await recordHotelBookingCancellationSplitReversalTx(prisma, {
            bookingId: b.id,
            paymentMethod: b.paymentMethod,
            hotelSellerId,
            sellerNetAmount: Number(debitTx.amount),
            commissionAmount: comm,
            couponDiscount: b.couponDiscount || 0,
          })
        }
      }

      hotelBookingsCount += 1
    }

    // 4. Completed SellerAds
    const completedAds = await prisma.sellerAd.findMany({
      where: { paymentStatus: "COMPLETED" },
    })
    for (const ad of completedAds) {
      const paid =
        ad.payableAmount != null ? Number(ad.payableAmount) : Number(ad.totalBudget)
      if (paid <= 0) continue
      await recordSellerAdSplitTx(prisma, {
        sellerAdId: ad.id,
        title: ad.title,
        paymentMethod: ad.paymentMethod,
        payableAmount: paid,
        sellerId: ad.sellerId,
        hotelSellerId: ad.hotelSellerId,
        restaurantSellerId: ad.restaurantSellerId,
      })
      adsCount += 1
    }

    // 5. Paid SubscriptionPurchases
    const paidSubs = await prisma.subscriptionPurchase.findMany({
      where: {
        status: { in: ["ACTIVE", "QUEUED", "EXPIRED"] },
        paidPrice: { gt: 0 },
      },
      include: { plan: { select: { name: true, displayName: true } } },
    })
    const coveredSubRefs = new Set<string>()
    for (const sub of paidSubs) {
      if (sub.afriTxnId) coveredSubRefs.add(sub.afriTxnId)
      if (sub.afriFtxnId) coveredSubRefs.add(sub.afriFtxnId)
      if (sub.flotOrderId) coveredSubRefs.add(sub.flotOrderId)
      if (sub.omOrderId) coveredSubRefs.add(sub.omOrderId)
      if (sub.omTxnId) coveredSubRefs.add(sub.omTxnId)

      if (
        sub.paymentMethod === "FREE_TRIAL" ||
        sub.paymentMethod === "COUPON" ||
        sub.paymentMethod === "ADMIN_GRANT"
      ) {
        continue
      }
      await recordSubscriptionRevenueSplitTx(prisma, {
        purchaseId: sub.id,
        planName: sub.plan?.displayName || sub.plan?.name || sub.id,
        paymentMethod: sub.paymentMethod,
        paidAmount: sub.paidPrice,
        sellerId: sub.sellerId,
        hotelSellerId: sub.hotelSellerId,
        restaurantSellerId: sub.restaurantSellerId,
      })
      subscriptionsCount += 1
    }

    // 6. Historical Returns, Exchange Refunds & Exchange Top-Ups
    const walletReturnTxns = await prisma.walletTransaction.findMany({
      where: {
        reason: { in: ["RETURN_REFUND", "EXCHANGE_PRICE_DIFFERENCE"] },
        returnRequestId: { not: null },
      },
      include: {
        returnRequest: {
          include: {
            orderItem: { select: { commissionAmount: true } },
          },
        },
      },
    })
    for (const wt of walletReturnTxns) {
      const rr = wt.returnRequest
      if (!rr) continue
      const parentOrder = await prisma.order
        .findUnique({ where: { id: rr.orderId }, select: { paymentMethod: true } })
        .catch(() => null)
      const amount = Number(wt.amount)
      const reason =
        wt.reason === "EXCHANGE_PRICE_DIFFERENCE"
          ? "EXCHANGE_PRICE_DIFFERENCE"
          : "RETURN_REFUND"
      const commRev =
        reason === "RETURN_REFUND" ? rr.orderItem?.commissionAmount ?? 0 : 0
      const sellerDebit = Math.max(0, amount - commRev)

      await recordReturnOrExchangeSplitAdjustmentTx(prisma, {
        returnRequestId: rr.id,
        orderId: rr.orderId,
        orderItemId: rr.orderItemId,
        sellerId: rr.sellerId,
        paymentMethod: parentOrder?.paymentMethod,
        sellerDebitAmount: sellerDebit,
        commissionReversalAmount: commRev,
        reason,
      })
      returnsCount += 1
    }

    const completedTopUps = await prisma.returnRequest.findMany({
      where: {
        resolutionType: "EXCHANGE",
        exchangeTopUpStatus: "COMPLETED",
        exchangeTopUpAmount: { gt: 0 },
      },
    })
    for (const rr of completedTopUps) {
      await recordExchangeTopUpSplitTx(prisma, {
        returnRequestId: rr.id,
        orderId: rr.orderId,
        orderItemId: rr.orderItemId,
        sellerId: rr.sellerId,
        amount: rr.exchangeTopUpAmount,
      })
      returnsCount += 1
    }

    // 7. Legacy / Apple IAP Active Paid Subscriptions not backed by SubscriptionPurchase
    const [legacyProdSubs, legacyHotelSubs, legacyRestSubs] = await Promise.all([
      prisma.subscription.findMany({
        where: {
          status: "ACTIVE",
          paymentMethod: { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY", "APPLE_IAP"] },
          paidPrice: { gt: 0 },
        },
        include: { plan: { select: { name: true, displayName: true } } },
      }),
      prisma.hotelSubscription.findMany({
        where: {
          status: "ACTIVE",
          paymentMethod: { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY", "APPLE_IAP"] },
          paidPrice: { gt: 0 },
        },
        include: { plan: { select: { name: true, displayName: true } } },
      }),
      prisma.restaurantSubscription.findMany({
        where: {
          status: "ACTIVE",
          paymentMethod: { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY", "APPLE_IAP"] },
          paidPrice: { gt: 0 },
        },
        include: { plan: { select: { name: true, displayName: true } } },
      }),
    ])

    const isUncoveredLegacy = (row: {
      afriTxnId: string | null
      afriFtxnId: string | null
      flotOrderId: string | null
      omOrderId?: string | null
      omTxnId?: string | null
    }) =>
      !(
        (row.afriTxnId && coveredSubRefs.has(row.afriTxnId)) ||
        (row.afriFtxnId && coveredSubRefs.has(row.afriFtxnId)) ||
        (row.flotOrderId && coveredSubRefs.has(row.flotOrderId)) ||
        (row.omOrderId && coveredSubRefs.has(row.omOrderId)) ||
        (row.omTxnId && coveredSubRefs.has(row.omTxnId))
      )

    for (const row of legacyProdSubs) {
      if (!isUncoveredLegacy(row) || !row.paidPrice) continue
      await recordSubscriptionRevenueSplitTx(prisma, {
        purchaseId: `LEGACY_SUB_PRODUCT_${row.id}`,
        subscriptionPurchaseId: null,
        planName: row.plan?.displayName || row.plan?.name || row.id,
        paymentMethod: row.paymentMethod,
        paidAmount: row.paidPrice,
        sellerId: row.sellerId,
      })
      subscriptionsCount += 1
    }

    for (const row of legacyHotelSubs) {
      if (!isUncoveredLegacy(row) || !row.paidPrice) continue
      await recordSubscriptionRevenueSplitTx(prisma, {
        purchaseId: `LEGACY_SUB_HOTEL_${row.id}`,
        subscriptionPurchaseId: null,
        planName: row.plan?.displayName || row.plan?.name || row.id,
        paymentMethod: row.paymentMethod,
        paidAmount: row.paidPrice,
        hotelSellerId: row.hotelSellerId,
      })
      subscriptionsCount += 1
    }

    for (const row of legacyRestSubs) {
      if (!isUncoveredLegacy(row) || !row.paidPrice) continue
      await recordSubscriptionRevenueSplitTx(prisma, {
        purchaseId: `LEGACY_SUB_RESTAURANT_${row.id}`,
        subscriptionPurchaseId: null,
        planName: row.plan?.displayName || row.plan?.name || row.id,
        paymentMethod: row.paymentMethod,
        paidAmount: row.paidPrice,
        restaurantSellerId: row.restaurantSellerId,
      })
      subscriptionsCount += 1
    }

    return NextResponse.json({
      success: true,
      data: {
        orderItems: orderItemsCount,
        foodOrders: foodOrdersCount,
        hotelBookings: hotelBookingsCount,
        ads: adsCount,
        subscriptions: subscriptionsCount,
        returns: returnsCount,
      },
    })
  } catch (error: any) {
    console.error("[Admin Backfill Splits] Error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Failed to backfill split ledger" },
      { status: 500 }
    )
  }
}
