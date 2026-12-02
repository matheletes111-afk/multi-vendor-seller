import { NextRequest, NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { verifyMobileAccessToken } from "@/lib/mobile-jwt"
import {
  createPartnerPaymentChangeRequest,
  getPartnerPaymentStatusPayload,
} from "@/lib/payment-request-service"

export const dynamic = "force-dynamic"

const PARTNER_ROLES = new Set<string>([
  UserRole.SELLER_PRODUCT,
  UserRole.SELLER_SERVICE,
  UserRole.SELLER_HOTEL,
  UserRole.SELLER_RESTAURANT,
  UserRole.RIDER,
])

function authenticateMobilePartner(request: NextRequest) {
  const authHeader = request.headers.get("Authorization") || request.headers.get("authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    return { ok: false as const, status: 401, error: "Unauthorized" }
  }
  const token = authHeader.slice(7).trim()
  const payload = verifyMobileAccessToken(token)
  if (!payload?.userId) {
    return { ok: false as const, status: 401, error: "Unauthorized" }
  }
  if (!PARTNER_ROLES.has(payload.role)) {
    return { ok: false as const, status: 403, error: "Forbidden" }
  }
  return { ok: true as const, userId: payload.userId }
}

export async function GET(request: NextRequest) {
  const authRes = authenticateMobilePartner(request)
  if (!authRes.ok) {
    return NextResponse.json({ success: false, error: authRes.error }, { status: authRes.status })
  }

  const result = await getPartnerPaymentStatusPayload(authRes.userId)
  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: result.status })
  }

  const { ok: _ok, ...payload } = result
  return NextResponse.json({ success: true, data: payload })
}

export async function POST(request: NextRequest) {
  const authRes = authenticateMobilePartner(request)
  if (!authRes.ok) {
    return NextResponse.json({ success: false, error: authRes.error }, { status: authRes.status })
  }

  const body = await request.json().catch(() => ({}))
  const result = await createPartnerPaymentChangeRequest({
    userId: authRes.userId,
    reason: body.reason || "",
    requesterEmail: body.requesterEmail,
  })

  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: result.status })
  }

  return NextResponse.json({
    success: true,
    message: result.message,
    data: {
      request: result.request,
      paymentLock: result.paymentLock,
    },
  })
}
