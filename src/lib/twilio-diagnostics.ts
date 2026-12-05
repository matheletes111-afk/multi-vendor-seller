import { auth } from "@/lib/auth"
import { NextResponse } from "next/server"

export const TWILIO_ERROR_DESCRIPTIONS: Record<string, string> = {
  "21408": "Geo Permissions Disabled: Twilio blocked SMS because the destination country/region is disabled in Messaging Geo Permissions.",
  "30001": "Queue overflow: Twilio queue limit exceeded.",
  "30002": "Account suspended: Twilio account suspended.",
  "30003": "Handset unreachable: Mobile device is powered off, out of coverage, or unable to receive SMS.",
  "30004": "Blocked by recipient: Number is blocked on recipient device or blacklist.",
  "30005": "Unknown destination handset: Destination number is inactive, invalid, or disconnected.",
  "30006": "Landline or unreachable carrier: Number is landline or mobile carrier does not accept SMS.",
  "30007": "Carrier Violation: Carrier spam filter blocked the message (often due to raw URLs, marketing words, or unverified sender ID).",
  "30008": "Unknown carrier failure: Upstream telecom partner reported delivery failure.",
  "30009": "Missing segment: Concatenated multi-part SMS failed to reassemble.",
  "30010": "Price exceeds max price: Twilio blocked due to route pricing.",
  "30023": "Daily cap reached: Twilio daily messaging limit exceeded.",
  "30034": "US A2P 10DLC Unregistered Number: Message blocked because the US sender is not registered for A2P 10DLC.",
  "30453": "Twilio SMS Pumping Protection: Flagged by Twilio fraud/anti-pumping detection due to repeated requests.",
}

export interface TwilioRawMessage {
  sid: string
  to: string | null
  from: string | null
  status: string
  direction?: string
  date_created?: string | null
  date_sent?: string | null
  body?: string | null
  num_segments?: string | null
  error_code?: number | string | null
  error_message?: string | null
  price?: string | null
  price_unit?: string | null
}

export interface TwilioBalanceResult {
  available: boolean
  balance?: string
  currency?: string
  accountSid?: string
  error?: string
}

export interface TwilioUsageItem {
  category: string
  description: string
  count: string | null
  countUnits: string
  usage: string
  usageUnit: string
  price: string
  priceUnit: string
  startDate: string
  endDate: string
}

export interface TwilioUsageResult {
  available: boolean
  startDate: string
  endDate: string
  records: TwilioUsageItem[]
  error?: string
}

export function getTwilioCredentials(): { accountSid: string; authToken: string; basicAuth: string } {
  const accountSid =
    process.env.ACC_SID_TWILIO?.trim() ||
    process.env.TWILIO_ACCOUNT_SID?.trim() ||
    ""
  const authToken =
    process.env.AUTH_TOKEN_TWILIO?.trim() ||
    process.env.TWILIO_AUTH_TOKEN?.trim() ||
    ""
  const basicAuth =
    accountSid && authToken ? Buffer.from(`${accountSid}:${authToken}`).toString("base64") : ""

  return { accountSid, authToken, basicAuth }
}

export async function requireAdminApiSession(): Promise<NextResponse | null> {
  const session = await auth()
  const role = (session?.user as { role?: string } | undefined)?.role
  if (!session || (role !== "ADMIN" && role !== "SUPER_ADMIN")) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access: Administrator session required." },
      { status: 401 }
    )
  }
  return null
}

export function getTwilioErrorExplanation(
  status: string | null | undefined,
  errorCode: string | number | null | undefined
): string {
  const errCodeStr = errorCode !== undefined && errorCode !== null ? String(errorCode) : null
  if (errCodeStr) {
    return TWILIO_ERROR_DESCRIPTIONS[errCodeStr] || `Twilio carrier error ${errCodeStr}`
  }
  if (status === "delivered") return "Delivered successfully to handset."
  if (status === "sent") return "Dispatched by Twilio and acknowledged by mobile carrier."
  if (status === "queued" || status === "sending" || status === "accepted") return "In transit or queued for dispatch."
  return `Status: ${status || "unknown"}`
}

/** Fetches the current Twilio account monetary balance via /Balance.json. */
export async function fetchTwilioBalance(): Promise<TwilioBalanceResult> {
  const { accountSid, authToken, basicAuth } = getTwilioCredentials()
  if (!accountSid || !authToken) {
    return { available: false, error: "Twilio credentials are not configured on server." }
  }

  try {
    const res: Response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Balance.json`,
      { headers: { Authorization: `Basic ${basicAuth}` }, cache: "no-store" }
    )
    const data: { balance?: string; currency?: string; account_sid?: string; message?: string } | null =
      await res.json().catch(() => null)

    if (!res.ok || data?.balance === undefined) {
      return {
        available: false,
        error: data?.message || `Twilio Balance API returned HTTP ${res.status}`,
      }
    }

    return {
      available: true,
      balance: data.balance,
      currency: data.currency || "USD",
      accountSid: data.account_sid || accountSid,
    }
  } catch (err: unknown) {
    return {
      available: false,
      error: err instanceof Error ? err.message : "Failed to fetch Twilio balance.",
    }
  }
}

/** Fetches Twilio usage records (SMS counts & spend) for a YYYY-MM-DD UTC range. */
export async function fetchTwilioUsageRecords(
  startDate: string,
  endDate: string
): Promise<TwilioUsageResult> {
  const { accountSid, authToken, basicAuth } = getTwilioCredentials()
  if (!accountSid || !authToken) {
    return { available: false, startDate, endDate, records: [], error: "Twilio credentials are not configured." }
  }

  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Usage/Records.json?StartDate=${encodeURIComponent(
      startDate
    )}&EndDate=${encodeURIComponent(endDate)}&PageSize=100`
    const res: Response = await fetch(url, {
      headers: { Authorization: `Basic ${basicAuth}` },
      cache: "no-store",
    })
    const data: { usage_records?: Array<Record<string, unknown>>; message?: string } | null =
      await res.json().catch(() => null)

    if (!res.ok || !Array.isArray(data?.usage_records)) {
      return {
        available: false,
        startDate,
        endDate,
        records: [],
        error: data?.message || `Twilio Usage API returned HTTP ${res.status}`,
      }
    }

    const relevant = data.usage_records
      .filter((r) => {
        const cat = String(r.category || "")
        const price = Number.parseFloat(String(r.price || "0"))
        const usage = Number.parseFloat(String(r.usage || "0"))
        return (
          cat === "totalprice" ||
          cat.startsWith("sms") ||
          cat.startsWith("verify") ||
          cat.includes("pumping") ||
          (Number.isFinite(price) && price !== 0) ||
          (Number.isFinite(usage) && usage !== 0)
        )
      })
      .map((r) => ({
        category: String(r.category || ""),
        description: String(r.description || ""),
        count: r.count !== undefined && r.count !== null ? String(r.count) : null,
        countUnits: String(r.count_units || ""),
        usage: String(r.usage || "0"),
        usageUnit: String(r.usage_unit || ""),
        price: String(r.price || "0"),
        priceUnit: String(r.price_unit || "USD"),
        startDate: String(r.start_date || startDate),
        endDate: String(r.end_date || endDate),
      }))

    return { available: true, startDate, endDate, records: relevant }
  } catch (err: unknown) {
    return {
      available: false,
      startDate,
      endDate,
      records: [],
      error: err instanceof Error ? err.message : "Failed to fetch Twilio usage records.",
    }
  }
}

/** Fetches paginated Twilio messages within [fromDate, toDate], keeping optional recipient/direction filter. */
export async function fetchTwilioMessagesWindow({
  fromDate,
  toDate,
  maxPages = 15,
  pageSize = 1000,
  toFilter,
  outboundOnly = true,
  maxMessages,
}: {
  fromDate: Date
  toDate: Date
  maxPages?: number
  pageSize?: number
  toFilter?: string
  outboundOnly?: boolean
  maxMessages?: number
}): Promise<{
  configured: boolean
  messages: TwilioRawMessage[]
  pagesFetched: number
  truncated: boolean
  error: string | null
}> {
  const { accountSid, authToken, basicAuth } = getTwilioCredentials()
  if (!accountSid || !authToken) {
    return {
      configured: false,
      messages: [],
      pagesFetched: 0,
      truncated: false,
      error: "Twilio credentials (ACC_SID_TWILIO / AUTH_TOKEN_TWILIO) are not configured on server.",
    }
  }

  const messages: TwilioRawMessage[] = []
  let pagesFetched = 0
  let truncated = false
  let error: string | null = null

  const windowMinMs = fromDate.getTime() - 60 * 1000
  const windowMaxMs = toDate.getTime() + 60 * 1000
  const query = new URLSearchParams({ PageSize: String(pageSize) })
  if (toFilter) {
    query.set("To", toFilter)
  }

  let nextUrl: string | null = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json?${query.toString()}`

  while (nextUrl && pagesFetched < maxPages) {
    const res: Response = await fetch(nextUrl, {
      headers: { Authorization: `Basic ${basicAuth}` },
      cache: "no-store",
    })
    const data: {
      messages?: TwilioRawMessage[]
      next_page_uri?: string | null
      message?: string
    } | null = await res.json().catch(() => null)

    if (!res.ok || !Array.isArray(data?.messages)) {
      error = data?.message || `Twilio API returned HTTP ${res.status}`
      break
    }

    pagesFetched += 1
    let reachedOlderThanWindow = false

    for (const msg of data.messages) {
      const tsStr = msg.date_created || msg.date_sent
      const tsMs = tsStr ? Date.parse(tsStr) : Number.NaN

      if (Number.isFinite(tsMs) && tsMs < windowMinMs) {
        reachedOlderThanWindow = true
        continue
      }
      if (Number.isFinite(tsMs) && tsMs > windowMaxMs) {
        continue
      }
      if (outboundOnly && msg.direction && !msg.direction.startsWith("outbound")) {
        continue
      }
      messages.push(msg)
      if (maxMessages && messages.length >= maxMessages) {
        truncated = true
        nextUrl = null
        break
      }
    }

    if (maxMessages && messages.length >= maxMessages) {
      break
    }

    if (reachedOlderThanWindow || !data.next_page_uri) {
      nextUrl = null
    } else {
      nextUrl = data.next_page_uri.startsWith("http")
        ? data.next_page_uri
        : `https://api.twilio.com${data.next_page_uri}`
    }
  }

  if (nextUrl) {
    truncated = true
  }

  return { configured: true, messages, pagesFetched, truncated, error }
}
