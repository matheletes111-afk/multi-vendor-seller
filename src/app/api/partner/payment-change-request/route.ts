import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import {
  createPartnerPaymentChangeRequest,
  getPartnerPaymentStatusPayload,
} from "@/lib/payment-request-service"

export const dynamic = "force-dynamic"

export async function GET() {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const result = await getPartnerPaymentStatusPayload(session.user.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  return NextResponse.json(result)
}

export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  const result = await createPartnerPaymentChangeRequest({
    userId: session.user.id,
    reason: body.reason || "",
    requesterEmail: body.requesterEmail ?? session.user.email,
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  return NextResponse.json({
    success: true,
    message: result.message,
    request: result.request,
    paymentLock: result.paymentLock,
  })
}
