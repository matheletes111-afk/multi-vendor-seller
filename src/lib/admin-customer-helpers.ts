import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { canAccessModule, isAdmin } from "@/lib/rbac"

/**
 * Verifies Admin login + "customers" module permission, returning 401 when unauthenticated
 * and 403 when authenticated without permission.
 */
export async function requireAdminCustomerAccess() {
  const session = await auth()
  if (!session?.user) {
    return {
      session: null,
      errorResponse: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    }
  }
  if (!isAdmin(session.user) || !canAccessModule(session.user, "customers")) {
    return {
      session: null,
      errorResponse: NextResponse.json(
        { error: "Forbidden: Customers module permission required." },
        { status: 403 }
      ),
    }
  }
  return { session, errorResponse: null }
}

/**
 * Matches confirmed/active product, service, and food orders while excluding cancelled,
 * refunded, failed, and abandoned online payment checkouts.
 */
export const VALID_CUSTOMER_ORDER_WHERE = {
  status: { notIn: ["CANCELLED" as const, "REFUNDED" as const] },
  paymentStatus: { notIn: ["FAILED" as const, "REFUNDED" as const] },
  NOT: {
    AND: [
      { paymentMethod: { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY"] } },
      { paymentStatus: "PENDING" as const },
    ],
  },
}

/**
 * Matches valid hotel bookings while excluding cancelled, refunded, failed,
 * and abandoned online payment checkouts.
 */
export const VALID_CUSTOMER_HOTEL_WHERE = {
  status: { notIn: ["CANCELLED", "REFUNDED"] },
  paymentStatus: { notIn: ["FAILED" as const, "REFUNDED" as const] },
  NOT: {
    AND: [
      { paymentMethod: { in: ["AFRIMONEY", "FLOAT", "ORANGE_MONEY"] } },
      { paymentStatus: "PENDING" as const },
    ],
  },
}
