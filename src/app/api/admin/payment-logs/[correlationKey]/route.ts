import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { canAccessModule } from "@/lib/rbac"
import { getPaymentLogsForEntity } from "@/lib/payment-logger"

export const dynamic = "force-dynamic"

export async function GET(
  _request: Request,
  context: { params: Promise<{ correlationKey: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    if (!canAccessModule(session.user, "payment-logs")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    }

    const { correlationKey } = await context.params
    const decodedKey = decodeURIComponent(correlationKey || "").trim()
    if (!decodedKey) {
      return NextResponse.json(
        { success: false, error: "correlationKey is required" },
        { status: 400 }
      )
    }

    const logs = await getPaymentLogsForEntity({ correlationKey: decodedKey })

    return NextResponse.json({
      success: true,
      correlationKey: decodedKey,
      logs,
      totalEvents: logs.length,
    })
  } catch (error) {
    console.error("[Admin Payment Logs Detail GET Error]:", error)
    return NextResponse.json(
      { success: false, error: "Failed to load payment log timeline" },
      { status: 500 }
    )
  }
}
