import { NextRequest, NextResponse } from "next/server"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { verifyCustomerHotelBookingPayment } from "@/lib/afrimoney-reconcile"

export const dynamic = "force-dynamic"

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authStatus = await getMobileCustomerAuth(request)
  if (!authStatus.ok || !authStatus.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const allowRecheckFailed = new URL(request.url).searchParams.get("recheck") === "true"

  const result = await verifyCustomerHotelBookingPayment(id, authStatus.userId, {
    allowRecheckFailed,
    isMobile: true,
  })

  if (!result) {
    return NextResponse.json({ error: "Booking not found" }, { status: 404 })
  }

  return NextResponse.json(result)
}
