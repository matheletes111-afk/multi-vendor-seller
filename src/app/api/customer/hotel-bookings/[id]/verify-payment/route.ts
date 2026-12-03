import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { verifyCustomerHotelBookingPayment } from "@/lib/afrimoney-reconcile"

export const dynamic = "force-dynamic"

async function resolveCustomerUserId(request: NextRequest): Promise<string | null> {
  const session = await auth()
  if (session?.user?.id) return session.user.id

  const mobileAuth = await getMobileCustomerAuth(request)
  if (mobileAuth.ok) return mobileAuth.userId

  return null
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const customerId = await resolveCustomerUserId(request)
  if (!customerId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const allowRecheckFailed = new URL(request.url).searchParams.get("recheck") === "true"

  const result = await verifyCustomerHotelBookingPayment(id, customerId, {
    allowRecheckFailed,
    isMobile: false,
  })

  if (!result) {
    return NextResponse.json({ error: "Hotel booking not found" }, { status: 404 })
  }

  return NextResponse.json(result)
}
