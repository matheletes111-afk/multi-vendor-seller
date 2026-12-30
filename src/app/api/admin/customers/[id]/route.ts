import { NextRequest, NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { deriveOrderStatus } from "@/lib/order-status"
import { requireAdminCustomerAccess } from "@/lib/admin-customer-helpers"

export const dynamic = "force-dynamic"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse

    const { id } = await params
    const customer = await prisma.user.findFirst({
      where: { id, role: UserRole.CUSTOMER },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        phoneCountryCode: true,
        image: true,
        isEmailVerified: true,
        emailVerified: true,
        walletBalance: true,
        createdAt: true,
        updatedAt: true,
        addresses: {
          orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
        },
        orders: {
          orderBy: { createdAt: "desc" },
          take: 25,
          select: {
            id: true,
            orderNumber: true,
            totalAmount: true,
            status: true,
            paymentMethod: true,
            paymentStatus: true,
            createdAt: true,
            items: {
              select: { itemStatus: true },
            },
          },
        },
        foodOrders: {
          orderBy: { createdAt: "desc" },
          take: 25,
          select: {
            id: true,
            orderNumber: true,
            totalAmount: true,
            status: true,
            paymentMethod: true,
            paymentStatus: true,
            createdAt: true,
            restaurantSeller: {
              select: { businessInfo: { select: { businessName: true } } },
            },
          },
        },
        hotelBookings: {
          orderBy: { createdAt: "desc" },
          take: 25,
          select: {
            id: true,
            totalPrice: true,
            status: true,
            paymentMethod: true,
            paymentStatus: true,
            checkIn: true,
            checkOut: true,
            createdAt: true,
            hotel: { select: { name: true } },
            room: { select: { name: true } },
          },
        },
        walletTransactions: {
          orderBy: { createdAt: "desc" },
          take: 25,
        },
      },
    })

    if (!customer) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 })
    }

    const returns = await prisma.returnRequest.findMany({
      where: { customerId: id },
      orderBy: { createdAt: "desc" },
      take: 25,
      include: {
        orderItem: {
          select: {
            productNameSnapshot: true,
            subtotalInclGst: true,
            order: { select: { orderNumber: true } },
          },
        },
      },
    })

    return NextResponse.json({
      success: true,
      customer: {
        ...customer,
        email: customer.email?.trim() || null,
        walletBalance: Number(customer.walletBalance || 0),
        orders: customer.orders.map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          totalAmount: o.totalAmount,
          status: o.items.length > 0 ? deriveOrderStatus(o.items.map((i) => i.itemStatus)) : o.status,
          paymentMethod: o.paymentMethod,
          paymentStatus: o.paymentStatus,
          createdAt: o.createdAt,
          _count: { items: o.items.length },
        })),
        walletTransactions: customer.walletTransactions.map((t) => ({
          ...t,
          amount: Number(t.amount),
        })),
        returns,
      },
    })
  } catch (error: any) {
    console.error("[Admin Customer Detail GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to load customer details" },
      { status: 500 }
    )
  }
}
