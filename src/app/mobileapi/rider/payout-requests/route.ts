import { NextRequest, NextResponse } from "next/server"
import { getMobileRiderAuth } from "../../_helpers/rider-auth"
import { getSellerPayoutStatus, requestSellerPayout } from "@/lib/seller-payout-service"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  const authStatus = await getMobileRiderAuth(request)
  if (!authStatus.ok || !authStatus.userId) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }
  return NextResponse.json({
    success: true,
    data: {
      isSalaryBased: true,
      hidePaymentSection: true,
      availablePayoutBalance: 0,
      requests: [],
      message: "Riders are paid directly by the company via internal cash salary.",
    },
  })
}

export async function POST(request: NextRequest) {
  const authStatus = await getMobileRiderAuth(request)
  if (!authStatus.ok || !authStatus.userId) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
  }
  return NextResponse.json(
    {
      success: false,
      isSalaryBased: true,
      error: "Self-service payout requests are disabled because riders are on company salary.",
    },
    { status: 403 }
  )
}

