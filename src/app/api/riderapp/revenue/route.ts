import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  computeAssignmentPackageOrderAmount,
  computeRiderDeliveryStatsFromAssignments,
  parseRiderDateRange,
} from "@/lib/rider-delivery-stats"
import { isPrepaidGatewayMethod } from "@/lib/platform-split-ledger"

export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id || session.user.role !== "RIDER") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const rider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: {
        id: true,
        netBalance: true,
        paymentOption: true,
        preferredPayoutMethod: true,
        bankName: true,
        accountHolderName: true,
        accountNumber: true,
        mobileNumber: true,
        mobileMoneyOption: true,
      },
    })

    if (!rider) {
      return NextResponse.json({ error: "Rider profile not found" }, { status: 404 })
    }

    const { searchParams } = new URL(req.url)
    const statusParam = (searchParams.get("status") || "all").toLowerCase() // all, delivered, inprogress
    const periodParam = (searchParams.get("period") || "all").toLowerCase() // all, today, yesterday, week, this_week, month, last_30_days, custom
    const startDateParam = searchParams.get("startDate")
    const endDateParam = searchParams.get("endDate")
    const searchQuery = (searchParams.get("search") || "").trim().toLowerCase()

    // Build Date Filter based on period or custom range
    const parsedRange = parseRiderDateRange({
      period: periodParam,
      startDate: startDateParam,
      endDate: endDateParam,
    })
    if (!parsedRange.ok) {
      return NextResponse.json({ success: false, error: parsedRange.error }, { status: 400 })
    }
    const dateFilter = parsedRange.prismaFilter

    // Build Status Filter
    let statusFilter: any = undefined
    if (statusParam === "delivered") {
      statusFilter = { in: ["DELIVERED"] }
    } else if (statusParam === "inprogress") {
      statusFilter = { in: ["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"] }
    } else {
      statusFilter = { in: ["DELIVERED", "ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"] }
    }

    const whereClause: any = {
      riderId: rider.id,
      status: statusFilter,
    }

    if (dateFilter) {
      if (statusParam === "delivered") {
        whereClause.OR = [
          { deliveredAt: dateFilter },
          { AND: [{ deliveredAt: null }, { offeredAt: dateFilter }] },
        ]
      } else if (statusParam === "inprogress") {
        whereClause.offeredAt = dateFilter
      } else {
        whereClause.OR = [
          { status: "DELIVERED", deliveredAt: dateFilter },
          { status: "DELIVERED", deliveredAt: null, offeredAt: dateFilter },
          { status: { not: "DELIVERED" }, offeredAt: dateFilter },
        ]
      }
    }

    const assignments = await prisma.riderDeliveryAssignment.findMany({
      where: whereClause,
      include: {
        seller: {
          include: {
            store: true,
            businessInfo: true,
            user: { select: { name: true, phone: true } },
          },
        },
        order: {
          include: {
            seller: {
              include: {
                store: true,
                businessInfo: true,
                user: { select: { name: true, phone: true } },
              },
            },
            customer: {
              select: {
                id: true,
                name: true,
                phone: true,
                phoneCountryCode: true,
                email: true,
                image: true,
              },
            },
            items: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    images: true,
                  },
                },
                productVariant: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { offeredAt: "desc" },
    })

    // Filter by search query if present
    const filteredAssignments = assignments.filter((a) => {
      if (!searchQuery) return true
      const orderNumber = a.order?.orderNumber?.toLowerCase() || ""
      const customerName = (a.order?.shippingFullName || a.order?.customer?.name || "").toLowerCase()
      const storeName = (
        a.seller?.store?.name ||
        a.seller?.businessInfo?.businessName ||
        a.order?.seller?.store?.name ||
        ""
      ).toLowerCase()
      return (
        orderNumber.includes(searchQuery) ||
        customerName.includes(searchQuery) ||
        storeName.includes(searchQuery)
      )
    })

    // Map each delivery with order items, delivery charge, and realized total
    const deliveries = filteredAssignments.map((a) => {
      const assignedSeller = a.seller || a.order?.seller || null
      const assignedItems = (a.order?.items || []).filter(
        (item) => (a.orderItemId ? item.id === a.orderItemId : !a.sellerId || item.sellerId === a.sellerId)
      )

      // Calculate the specific delivery charge for this package
      const itemsShippingSum = assignedItems.reduce(
        (sum, item) => sum + (Number((item as any).shippingAmount) || 0),
        0
      )
      const deliveryCharge = itemsShippingSum > 0 ? itemsShippingSum : Number(a.order?.shipping || 0)

      const isDelivered = a.status === "DELIVERED"
      const statusCategory = isDelivered ? "DELIVERED" : "IN_PROGRESS"

      // Realized Total Amount: Strictly shown and counted ONLY when delivered
      const totalAmount = isDelivered ? deliveryCharge : null

      const itemsList = assignedItems.map((item) => ({
        id: item.id,
        productId: item.productId,
        name: item.productNameSnapshot || item.product?.name || "Product Item",
        variantName: item.productVariant?.name || null,
        quantity: item.quantity,
        price: item.price,
        shippingAmount: Number(item.shippingAmount || 0),
        image: Array.isArray(item.product?.images) ? item.product.images[0] : null,
      }))

      return {
        id: a.id,
        assignmentId: a.id,
        orderId: a.orderId,
        orderNumber: a.order?.orderNumber || a.orderId.slice(-8),
        status: a.status,
        statusCategory, // "DELIVERED" | "IN_PROGRESS"
        isDelivered,
        paymentMethod: a.order?.paymentMethod || "COD",
        settlementStatus: a.settlementStatus || (isDelivered ? (isPrepaidGatewayMethod(a.order?.paymentMethod) ? "YET_TO_PAY" : "COD_COLLECTED_BY_RIDER") : "PENDING"),
        codAmountCollected: a.codAmountCollected || null,
        payoutDisbursedAt: a.payoutDisbursedAt || null,
        payoutReference: a.payoutReference || null,
        payoutMethod: a.payoutMethod || null,
        offeredAt: a.offeredAt,
        acceptedAt: a.acceptedAt,
        pickedUpAt: a.pickedUpAt,
        deliveredAt: a.deliveredAt,
        deliveryOtp: isDelivered ? a.deliveryOtp : null,
        deliveryProofImage: a.deliveryProofImage || null,
        distanceKm: a.distanceKm,
        deliveryCharge,
        totalAmount, // Null if in progress, number if delivered
        orderTotalAmount: computeAssignmentPackageOrderAmount(a, assignedItems),
        store: {
          id: assignedSeller?.id || null,
          name:
            assignedSeller?.store?.name ||
            assignedSeller?.businessInfo?.businessName ||
            "Seller Store",
          phone: assignedSeller?.user?.phone || null,
          address: [
            assignedSeller?.store?.address || assignedSeller?.businessInfo?.street,
            assignedSeller?.store?.city || assignedSeller?.businessInfo?.city,
          ]
            .filter(Boolean)
            .join(", "),
        },
        customer: {
          id: a.order?.customer?.id || null,
          name: a.order?.shippingFullName || a.order?.customer?.name || "Customer",
          phone: a.order?.shippingPhone || a.order?.customer?.phone || null,
          dropAddress: [
            a.order?.shippingAddressLine1,
            a.order?.shippingCity,
          ]
            .filter(Boolean)
            .join(", "),
        },
        items: itemsList,
        totalItemsCount: itemsList.reduce((acc, it) => acc + it.quantity, 0),
      }
    })

    // Compute Overall Rider Lifetime / Current KPI Stats
    const allRiderAssignments = await prisma.riderDeliveryAssignment.findMany({
      where: { riderId: rider.id },
      include: {
        order: {
          select: {
            paymentMethod: true,
            shipping: true,
            items: {
              select: { id: true, sellerId: true, shippingAmount: true, subtotal: true, subtotalInclGst: true },
            },
          },
        },
      },
    })

    let totalDeliveredRevenue = 0
    let deliveredCount = 0
    let pendingInProgressRevenue = 0
    let inProgressCount = 0
    let prepaidDeliveredRevenue = 0
    let codDeliveredRevenue = 0
    let codCashCollectedTotal = 0

    allRiderAssignments.forEach((a) => {
      const assignedItems = (a.order?.items || []).filter(
        (item) => (a.orderItemId ? item.id === a.orderItemId : !a.sellerId || item.sellerId === a.sellerId)
      )
      const itemsShippingSum = assignedItems.reduce(
        (sum, item) => sum + (Number(item.shippingAmount) || 0),
        0
      )
      const fee = itemsShippingSum > 0 ? itemsShippingSum : Number(a.order?.shipping || 0)
      const isPrepaid = isPrepaidGatewayMethod(a.order?.paymentMethod)

      if (a.status === "DELIVERED") {
        totalDeliveredRevenue += fee
        deliveredCount += 1
        if (isPrepaid) {
          prepaidDeliveredRevenue += fee
        } else {
          codDeliveredRevenue += fee
          const itemsSubtotalSum = assignedItems.reduce(
            (s, it) => s + (Number(it.subtotalInclGst || it.subtotal) || 0),
            0
          )
          codCashCollectedTotal += Number(a.codAmountCollected || (itemsSubtotalSum + fee))
        }
      } else if (["ACCEPTED", "AT_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(a.status)) {
        pendingInProgressRevenue += fee
        inProgressCount += 1
      }
    })

    const [pendingPayoutRequest, recentTransactions] = await Promise.all([
      prisma.sellerPayoutRequest.findFirst({
        where: { sellerSector: "RIDER", sellerId: rider.id, status: "PENDING" },
      }),
      prisma.riderBalanceTransaction.findMany({
        where: { riderId: rider.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ])

    const deliveryStats = computeRiderDeliveryStatsFromAssignments(allRiderAssignments, {
      selectedRange: parsedRange,
      includeBreakdown: true,
    })

    return NextResponse.json({
      success: true,
      isSalaryBased: true,
      hidePaymentSection: true,
      hideAmounts: true,
      summary: {
        netBalance: Number(rider.netBalance),
        availablePayoutBalance: Number(rider.netBalance),
        totalDeliveredRevenue,
        prepaidDeliveredRevenue,
        codDeliveredRevenue,
        codCashCollectedTotal,
        pendingInProgressRevenue,
        deliveredCount,
        inProgressCount,
        totalDeliveriesCount: deliveredCount + inProgressCount,
        currency: "NLe",
        hasPendingPayoutRequest: Boolean(pendingPayoutRequest),
        pendingPayoutRequest,
      },
      deliveryStats: {
        daily: deliveryStats.daily,
        weekly: deliveryStats.weekly,
        thisWeek: deliveryStats.thisWeek,
        monthly: deliveryStats.monthly,
        last30Days: deliveryStats.last30Days,
        allTime: deliveryStats.allTime,
        custom: deliveryStats.custom,
        selectedRange: deliveryStats.selectedRange,
      },
      dailyBreakdown: deliveryStats.dailyBreakdown,
      recentTransactions,
      riderBankDetails: {
        paymentOption: rider.paymentOption,
        preferredPayoutMethod: rider.preferredPayoutMethod,
        bankName: rider.bankName,
        accountHolderName: rider.accountHolderName,
        accountNumber: rider.accountNumber,
        mobileNumber: rider.mobileNumber,
        mobileMoneyOption: rider.mobileMoneyOption,
      },
      filters: {
        status: statusParam,
        period: parsedRange.period,
        startDate: parsedRange.startDate ? parsedRange.startDate.toISOString() : null,
        endDate: parsedRange.endDate ? parsedRange.endDate.toISOString() : null,
        isCustom: parsedRange.isCustom,
        search: searchQuery,
      },
      count: deliveries.length,
      deliveries,
    })
  } catch (error: any) {
    console.error("[API] Rider revenue GET error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load revenue details." },
      { status: 500 }
    )
  }
}
