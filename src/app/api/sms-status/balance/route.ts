import { NextResponse } from "next/server"
import {
  fetchTwilioBalance,
  fetchTwilioUsageRecords,
  requireAdminApiSession,
} from "@/lib/twilio-diagnostics"

/**
 * GET /api/sms-status/balance
 * Admin-only endpoint returning current Twilio account balance and today/this-month SMS spend.
 */
export async function GET() {
  try {
    const unauthorized = await requireAdminApiSession()
    if (unauthorized) return unauthorized

    const now = new Date()
    const todayStr = now.toISOString().slice(0, 10)
    const monthStartStr = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
      .toISOString()
      .slice(0, 10)

    const [balance, usageToday, usageThisMonth] = await Promise.all([
      fetchTwilioBalance(),
      fetchTwilioUsageRecords(todayStr, todayStr),
      fetchTwilioUsageRecords(monthStartStr, todayStr),
    ])

    return NextResponse.json({
      success: true,
      timestamp: now.toISOString(),
      accountBalance: balance,
      usage: {
        today: usageToday,
        thisMonth: usageThisMonth,
      },
    })
  } catch (error: unknown) {
    console.error("[SMS Balance Route Error]:", error)
    const msg = error instanceof Error ? error.message : "Failed to fetch Twilio balance."
    return NextResponse.json({ success: false, error: msg }, { status: 500 })
  }
}
