import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import { requireAdminCustomerAccess } from "@/lib/admin-customer-helpers"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse

    const { searchParams } = new URL(request.url)
    const customerId = (searchParams.get("customerId") || "").trim()
    const search = (searchParams.get("search") || "").trim()
    const statusFilter = (searchParams.get("status") || "ALL").toUpperCase()
    const resolutionFilter = (searchParams.get("resolutionType") || "ALL").toUpperCase()
    const { skip, take, page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? "15",
    })

    const baseWhere: any = {}
    if (customerId) {
      baseWhere.customerId = customerId
    }
    if (resolutionFilter === "REFUND" || resolutionFilter === "EXCHANGE") {
      baseWhere.resolutionType = resolutionFilter
    }
    if (search) {
      baseWhere.OR = [
        { reason: { contains: search, mode: "insensitive" } },
        {
          orderItem: {
            productNameSnapshot: { contains: search, mode: "insensitive" },
          },
        },
        {
          orderItem: {
            order: {
              OR: [
                { orderNumber: { contains: search, mode: "insensitive" } },
                { customer: { name: { contains: search, mode: "insensitive" } } },
                { customer: { email: { contains: search, mode: "insensitive" } } },
              ],
            },
          },
        },
      ]
    }

    const where: any = { ...baseWhere }
    if (statusFilter === "REQUESTED" || statusFilter === "ACCEPTED" || statusFilter === "REJECTED") {
      where.status = statusFilter
    }

    const [totalCount, requestedCount, completedCount, exchangeCount, rows] = await Promise.all([
      prisma.returnRequest.count({ where }),
      prisma.returnRequest.count({ where: { ...where, status: "REQUESTED" } }),
      prisma.returnRequest.count({ where: { ...where, refundStatus: "COMPLETED" } }),
      prisma.returnRequest.count({ where: { ...where, resolutionType: "EXCHANGE" } }),
      prisma.returnRequest.findMany({
        where,
        skip,
        take,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: {
          orderItem: {
            select: {
              productNameSnapshot: true,
              quantity: true,
              subtotalInclGst: true,
              order: {
                select: {
                  id: true,
                  orderNumber: true,
                  customer: {
                    select: { id: true, name: true, email: true, phone: true },
                  },
                },
              },
              seller: {
                select: {
                  store: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
    ])

    return NextResponse.json({
      success: true,
      summary: {
        total: totalCount,
        pendingReview: requestedCount,
        refundsCompleted: completedCount,
        exchanges: exchangeCount,
      },
      pagination: {
        page,
        perPage,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / perPage)),
      },
      returns: rows.map((r) => ({
        id: r.id,
        orderId: r.orderId,
        orderNumber: r.orderItem?.order?.orderNumber || r.orderId,
        customerId: r.customerId,
        customerName: r.orderItem?.order?.customer?.name || "Customer",
        customerEmail: r.orderItem?.order?.customer?.email || null,
        productName: r.orderItem?.productNameSnapshot || "Product",
        quantity: r.orderItem?.quantity || 1,
        amount: r.orderItem?.subtotalInclGst || 0,
        sellerName: r.orderItem?.seller?.store?.name || "Seller",
        resolutionType: r.resolutionType,
        status: r.status,
        pickupStatus: r.pickupStatus,
        refundStatus: r.refundStatus,
        reason: r.reason || "No reason written",
        returnImages: Array.isArray(r.returnImages) ? r.returnImages : [],
        exchangeTopUpAmount: r.exchangeTopUpAmount,
        exchangeRefundDifferenceAmount: r.exchangeRefundDifferenceAmount,
        createdAt: r.createdAt.toISOString(),
      })),
    })
  } catch (error: any) {
    console.error("[Admin Customer Returns GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load customer returns" },
      { status: 500 }
    )
  }
}
