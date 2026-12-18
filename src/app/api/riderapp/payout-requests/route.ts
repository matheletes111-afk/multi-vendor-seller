import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { getMobileRiderAuth } from "@/app/mobileapi/_helpers/rider-auth"
import { getSellerPayoutStatus, requestSellerPayout } from "@/lib/seller-payout-service"

async function resolveRiderUserId(request: NextRequest): Promise<string | null> {
  const session = await auth()
  if (session?.user?.id && session.user.role === "RIDER") {
    return session.user.id
  }
  const mobileAuth = await getMobileRiderAuth(request)
  if (mobileAuth.ok && mobileAuth.userId) {
    return mobileAuth.userId
  }
  return null
}

export async function GET(request: NextRequest) {
  const userId = await resolveRiderUserId(request)
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  return NextResponse.json({
    success: true,
    isSalaryBased: true,
    hidePaymentSection: true,
    availablePayoutBalance: 0,
    requests: [],
    message: "Riders are paid directly by the company via internal cash salary.",
  })
}

export async function POST(request: NextRequest) {
  const userId = await resolveRiderUserId(request)
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  return NextResponse.json(
    {
      success: false,
      isSalaryBased: true,
      error: "Self-service payout requests are disabled because riders are on company salary.",
    },
    { status: 403 }
  )
}

