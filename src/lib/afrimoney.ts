/**
 * AfriMoney Payment Gateway Helper, Diagnostics & Push USSD Client
 */

export interface AfriMoneyConfig {
  bridgeUrl: string
  bridgeKey: string
  consumerKey?: string
  consumerSecret?: string
  tokenUrl: string
  merchantMsisdn?: string
  apiKey?: string
  merchantPin?: string
  currency?: string
  provider?: string
  payId?: string
}

export function getAfriMoneyConfig(): AfriMoneyConfig {
  const bridgeUrl = (
    process.env.AFRIMONEY_BRIDGE_URL || "https://afrimoney.meeemsl.com/afrimoney"
  ).replace(/\/$/, "")

  const bridgeKey = process.env.AFRIMONEY_BRIDGE_KEY || ""
  // Fallback to Mario's provided UAT credentials if not yet set in environment
  const consumerKey = (
    process.env.AFRIMONEY_CONSUMER_KEY || "1l1WT3ngbDEW810swY5c6iE9WREa"
  ).trim()
  const consumerSecret = (
    process.env.AFRIMONEY_CONSUMER_SECRET || "kp42d7RWWSIvYWzduXpvoHqTKfAa"
  ).trim()
  const tokenUrl = (
    process.env.AFRIMONEY_TOKEN_URL || `${bridgeUrl}/token`
  ).trim()

  const merchantMsisdn = (
    process.env.AFRIMONEY_MERCHANT_MSISDN || "123000306"
  ).trim()
  const apiKey = (
    process.env.AFRIMONEY_API_KEY || "F812UuvHN0SD5kfCu31QGJK326Ynxm_cpIB2r0VnFbY"
  ).trim()
  const merchantPin = (process.env.AFRIMONEY_MERCHANT_PIN || "1234").trim()
  const currency = (process.env.AFRIMONEY_CURRENCY || "101").trim()
  const provider = (process.env.AFRIMONEY_PROVIDER || "101").trim()
  const payId = (process.env.AFRIMONEY_PAYID || "12").trim()

  return {
    bridgeUrl,
    bridgeKey,
    consumerKey,
    consumerSecret,
    tokenUrl,
    merchantMsisdn,
    apiKey,
    merchantPin,
    currency,
    provider,
    payId,
  }
}

/**
 * Masks a sensitive key string for safe diagnostic display
 */
export function maskKey(key: string | undefined | null): string {
  if (!key) return "NOT_CONFIGURED"
  const trimmed = key.trim()
  if (trimmed.length <= 6) return "******"
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-3)}`
}

/**
 * Step 1: Health check on the public bridge endpoint
 */
export async function checkBridgeHealth(bridgeUrl: string): Promise<{
  ok: boolean
  status: number
  body: string
  error?: string
}> {
  try {
    const urlObj = new URL(bridgeUrl)
    const healthUrl = `${urlObj.origin}/health`

    const res = await fetch(healthUrl, {
      method: "GET",
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    })

    const body = await res.text()
    return {
      ok: res.ok,
      status: res.status,
      body: body.trim(),
    }
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      body: "",
      error: err?.message || String(err),
    }
  }
}

/**
 * Step 2: Test Bridge Tunnel to AfriMoney Gateway
 */
export async function testBridgeTunnel(
  bridgeUrl: string,
  bridgeKey: string
): Promise<{
  status: number
  headers: Record<string, string>
  body: string
  verdict:
    | "TUNNEL_CONNECTED_AND_GATEWAY_REACHED"
    | "INVALID_BRIDGE_KEY"
    | "VPN_TUNNEL_DOWN_OR_TIMEOUT"
    | "UNEXPECTED_RESPONSE"
  message: string
}> {
  if (!bridgeKey) {
    return {
      status: 401,
      headers: {},
      body: "AFRIMONEY_BRIDGE_KEY is empty in server environment.",
      verdict: "INVALID_BRIDGE_KEY",
      message: "Please set AFRIMONEY_BRIDGE_KEY in your .env or AWS Amplify Console.",
    }
  }

  const testEndpoint = `${bridgeUrl}/push-ussd/merchant-payment/v1.0`

  try {
    const res = await fetch(testEndpoint, {
      method: "POST",
      headers: {
        "X-Bridge-Key": bridgeKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(30000), // 30s timeout requested by DevOps
      cache: "no-store",
    })

    const body = await res.text()
    const headersObj: Record<string, string> = {}
    res.headers.forEach((val, key) => {
      headersObj[key] = val
    })

    // 504 Gateway Timeout -> VPN Tunnel is down
    if (res.status === 504) {
      return {
        status: 504,
        headers: headersObj,
        body,
        verdict: "VPN_TUNNEL_DOWN_OR_TIMEOUT",
        message:
          "504 Gateway Timeout: The bridge reached Nginx, but Nginx could not connect to 10.28.99.163:8280. Verify strongSwan IPSec tunnel.",
      }
    }

    // 401 from Nginx vs 401 from WSO2
    const isNginxAuthFail =
      res.status === 401 &&
      (body.includes("401 Authorization Required") ||
        headersObj["server"]?.toLowerCase().includes("nginx")) &&
      !body.includes("WSO2") &&
      !body.includes("invalid_credentials") &&
      !body.includes("Unauthenticated")

    if (isNginxAuthFail && !body.includes("fault") && !body.includes("oauth")) {
      return {
        status: 401,
        headers: headersObj,
        body,
        verdict: "INVALID_BRIDGE_KEY",
        message:
          "401 Unauthorized: Nginx rejected the X-Bridge-Key. Check that AFRIMONEY_BRIDGE_KEY matches .bridge-key on the server.",
      }
    }

    // Any response from WSO2 (401 Missing Access Token, 403, 400 Bad Request, or 200 OK)
    // proves the request made it through the VPN tunnel to AfriMoney!
    return {
      status: res.status,
      headers: headersObj,
      body,
      verdict: "TUNNEL_CONNECTED_AND_GATEWAY_REACHED",
      message:
        "Success! The request successfully crossed the IPSec VPN tunnel and reached AfriMoney's WSO2 API Gateway.",
    }
  } catch (err: any) {
    return {
      status: 0,
      headers: {},
      body: err?.message || String(err),
      verdict: "VPN_TUNNEL_DOWN_OR_TIMEOUT",
      message: `Network error reaching bridge: ${err?.message || String(err)}`,
    }
  }
}

/**
 * Step 3: Test OAuth token generation if credentials exist
 */
export async function testOAuthToken(config: AfriMoneyConfig): Promise<{
  attempted: boolean
  success: boolean
  status: number
  body: string
  message: string
}> {
  if (!config.consumerKey || !config.consumerSecret) {
    return {
      attempted: false,
      success: false,
      status: 0,
      body: "",
      message:
        "Pending: Consumer Key & Consumer Secret not yet configured in environment variables.",
    }
  }

  try {
    const credentials = Buffer.from(
      `${config.consumerKey}:${config.consumerSecret}`
    ).toString("base64")

    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "X-Bridge-Key": config.bridgeKey,
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(30000), // 30s timeout recommended by DevOps
      cache: "no-store",
    })

    const body = await res.text()

    if (res.ok) {
      return {
        attempted: true,
        success: true,
        status: res.status,
        body,
        message: "OAuth token successfully retrieved from AfriMoney WSO2!",
      }
    }

    return {
      attempted: true,
      success: false,
      status: res.status,
      body,
      message: `AfriMoney token endpoint returned HTTP ${res.status}: ${body}`,
    }
  } catch (err: any) {
    return {
      attempted: true,
      success: false,
      status: 0,
      body: err?.message || String(err),
      message: `Failed to connect to token endpoint: ${err?.message || String(err)}`,
    }
  }
}

/**
 * Scoped OAuth token cache & in-flight deduplication for AfriMoney WSO2 bearer tokens
 */
interface CachedToken {
  accessToken: string
  expiresAt: number
}

const tokenCacheMap = new Map<string, CachedToken>()
const tokenInFlightMap = new Map<string, Promise<string>>()

function getTokenCacheKey(config: AfriMoneyConfig): string {
  return `${config.tokenUrl}|${config.consumerKey || ""}`
}

/**
 * Clears any cached OAuth token for the given config so the next call fetches a fresh token.
 */
export function invalidateAfriMoneyAccessToken(
  config: AfriMoneyConfig = getAfriMoneyConfig()
): void {
  tokenCacheMap.delete(getTokenCacheKey(config))
}

/**
 * Retrieves a valid OAuth Bearer access token, renewing if expired or when forceRefresh is true.
 */
export async function getAfriMoneyAccessToken(
  config: AfriMoneyConfig = getAfriMoneyConfig(),
  forceRefresh = false
): Promise<string> {
  if (!config.consumerKey || !config.consumerSecret) {
    throw new Error(
      "AfriMoney Consumer Key and Secret are not configured in environment variables."
    )
  }

  const cacheKey = getTokenCacheKey(config)
  const cached = tokenCacheMap.get(cacheKey)

  // Return cached token if still valid (with 60s safety buffer)
  if (!forceRefresh && cached && Date.now() < cached.expiresAt - 60000) {
    return cached.accessToken
  }

  if (forceRefresh) {
    tokenCacheMap.delete(cacheKey)
  }

  const existingInFlight = !forceRefresh ? tokenInFlightMap.get(cacheKey) : undefined
  if (existingInFlight) {
    return existingInFlight
  }

  const fetchPromise = (async () => {
    const credentials = Buffer.from(
      `${config.consumerKey}:${config.consumerSecret}`
    ).toString("base64")

    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "X-Bridge-Key": config.bridgeKey,
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(30000), // 30s timeout as requested by DevOps
      cache: "no-store",
    })

    if (!res.ok) {
      const errorBody = await res.text().catch(() => "")
      throw new Error(
        `Failed to obtain AfriMoney OAuth token (HTTP ${res.status}): ${errorBody}`
      )
    }

    const data = await res.json()
    const accessToken = data?.access_token
    // WSO2 "never expire" sometimes returns huge integers (e.g. 9223372036854775); cap at 1 hour for safety
    const rawExpires = Number(data?.expires_in)
    const expiresInSeconds =
      Number.isFinite(rawExpires) && rawExpires > 0
        ? Math.min(rawExpires, 3600)
        : 3600

    if (!accessToken) {
      throw new Error("No access_token returned by AfriMoney token endpoint.")
    }

    tokenCacheMap.set(cacheKey, {
      accessToken,
      expiresAt: Date.now() + expiresInSeconds * 1000,
    })

    return accessToken
  })()

  tokenInFlightMap.set(cacheKey, fetchPromise)
  try {
    return await fetchPromise
  } finally {
    if (tokenInFlightMap.get(cacheKey) === fetchPromise) {
      tokenInFlightMap.delete(cacheKey)
    }
  }
}

/**
 * Performs an authenticated fetch against the AfriMoney gateway, ensuring a token is
 * fetched/refreshed beforehand and retrying once with a fresh token on HTTP 401.
 */
async function fetchWithAfriMoneyAuth(
  targetUrl: string,
  buildInit: (token: string) => RequestInit,
  config: AfriMoneyConfig
): Promise<Response> {
  const token = await getAfriMoneyAccessToken(config)
  const res = await fetch(targetUrl, buildInit(token))

  if (res.status === 401) {
    // Discard potentially revoked/expired cached token, fetch fresh token, and retry once
    invalidateAfriMoneyAccessToken(config)
    const refreshedToken = await getAfriMoneyAccessToken(config, true)
    return fetch(targetUrl, buildInit(refreshedToken))
  }

  return res
}

/**
 * Generic gateway call sending both X-Bridge-Key and Authorization: Bearer <token>
 * Enforces a strict 30s timeout with clear network failure reporting.
 */
export async function callAfriMoneyGateway<T = any>({
  path,
  method = "POST",
  payload,
  headers = {},
  config = getAfriMoneyConfig(),
}: {
  path: string
  method?: string
  payload?: any
  headers?: Record<string, string>
  config?: AfriMoneyConfig
}): Promise<{ status: number; data: T }> {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`
  const targetUrl = `${config.bridgeUrl}${normalizedPath}`

  try {
    const res = await fetchWithAfriMoneyAuth(
      targetUrl,
      (token) => ({
        method,
        headers: {
          "X-Bridge-Key": config.bridgeKey,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...headers,
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(30000), // 30s timeout as requested by DevOps
        cache: "no-store",
      }),
      config
    )

    const text = await res.text()
    let data: any
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }

    return {
      status: res.status,
      data,
    }
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.message?.includes("timeout")) {
      throw new Error(
        `AfriMoney Gateway request timed out after 30s on ${normalizedPath}. Check network tunnel status.`
      )
    }
    throw new Error(
      `AfriMoney Gateway request failed: ${err?.message || String(err)}`
    )
  }
}

export type AfriMoneyRefPrefix =
  | "ORD"
  | "FOOD"
  | "HTL"
  | "AD"
  | "SUBP"
  | "SUBH"
  | "SUBR"
  | "TST"

/**
 * Generates an AfriMoney / Mobiquity spec-compliant externalReferenceId / FTXNID:
 * strictly alphanumeric (`[A-Za-z0-9]`, no underscores/hyphens) and max 20 characters
 * (per Afrimoney Integration Document v4.0 section 4.3.2: FTXNID = Alphanumeric(20)).
 */
export function buildAfriMoneyExternalRef(
  prefix: AfriMoneyRefPrefix,
  entityId: string,
  isRetry = false
): string {
  const cleanId = (entityId || "").replace(/[^A-Za-z0-9]/g, "")
  if (!isRetry) {
    const maxIdLen = Math.max(1, 20 - prefix.length)
    return `${prefix}${cleanId.slice(-maxIdLen)}`.slice(0, 20)
  }
  const nonce = Date.now().toString(36).toUpperCase().slice(-5).padStart(5, "0")
  const maxIdLen = Math.max(1, 20 - prefix.length - nonce.length)
  return `${prefix}${cleanId.slice(-maxIdLen)}${nonce}`.slice(0, 20)
}

/**
 * Parameters to initiate a Push USSD payment request
 */
export interface PushUssdInitiateParams {
  amount: number
  payerMsisdn: string
  externalReferenceId: string
  remarks?: string
}

export interface PushUssdInitiateResult {
  success: boolean
  status: number
  message: string
  txnId?: string
  data?: any
  raw?: any
}

/**
 * Step 4: Initiate a Merchant Payment via Push USSD
 * Sends:
 * - X-Bridge-Key: <bridge_key>
 * - Authorization: Bearer <oauth_token>
 * - X-API-KEY: Base64(<msisdn>:<key>)
 */
export async function initiateAfriMoneyPushUssd(
  params: PushUssdInitiateParams,
  config: AfriMoneyConfig = getAfriMoneyConfig()
): Promise<PushUssdInitiateResult> {
  if (!config.merchantMsisdn || !config.apiKey) {
    throw new Error(
      "AFRIMONEY_MERCHANT_MSISDN and AFRIMONEY_API_KEY must be configured."
    )
  }

  // Base64(<msisdn>:<key>) as specified in AfriMoney Push USSD API documentation
  const xApiKey = Buffer.from(
    `${config.merchantMsisdn.trim()}:${config.apiKey.trim()}`
  ).toString("base64")

  // Format phone number (e.g. 033600171 or 077928995)
  let cleanMsisdn = params.payerMsisdn.replace(/[^0-9]/g, "")
  if (cleanMsisdn.startsWith("00232")) {
    cleanMsisdn = cleanMsisdn.slice(2)
  }
  if (cleanMsisdn.startsWith("2320")) {
    cleanMsisdn = cleanMsisdn.slice(3)
  } else if (cleanMsisdn.startsWith("232")) {
    cleanMsisdn = "0" + cleanMsisdn.slice(3)
  } else if (!cleanMsisdn.startsWith("0") && cleanMsisdn.length === 8) {
    cleanMsisdn = "0" + cleanMsisdn
  }

  if (!cleanMsisdn || cleanMsisdn.length < 8) {
    return {
      success: false,
      status: 400,
      message: "Please enter a valid AfriMoney mobile number (e.g. 077123456 or +23277123456).",
    }
  }

  const normalizedAmount = Number(Number(params.amount).toFixed(2))
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
    return {
      success: false,
      status: 400,
      message: "Payment amount must be greater than zero.",
    }
  }

  const targetEndpoint = `${config.bridgeUrl}/push-ussd/merchant-payment/v1.0`

  const payload = {
    request_amount: normalizedAmount,
    remarks: (params.remarks || "MEEEM Payment").trim().slice(0, 60),
    external_reference_id: params.externalReferenceId.trim(),
    payer_msisdn: cleanMsisdn,
  }

  try {
    const res = await fetchWithAfriMoneyAuth(
      targetEndpoint,
      (token) => ({
        method: "POST",
        headers: {
          "X-Bridge-Key": config.bridgeKey,
          Authorization: `Bearer ${token}`,
          "X-API-KEY": xApiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000), // 30s timeout recommended by DevOps
        cache: "no-store",
      }),
      config
    )

    const text = await res.text()
    let json: any = null
    try {
      json = JSON.parse(text)
    } catch {}

    const isSuccess =
      res.ok &&
      (json?.status === 200 ||
        json?.status === "200" ||
        json?.message?.toLowerCase().includes("initiated") ||
        Boolean(json?.data?.txnID))

    if (!isSuccess) {
      console.warn(
        `[AfriMoney Push USSD Non-OK] status=${res.status} ref=${payload.external_reference_id} msisdn=${cleanMsisdn} amount=${normalizedAmount} body=${text.slice(0, 400)}`
      )
    }

    return {
      success: isSuccess,
      status: res.status,
      message:
        json?.message ||
        json?.error_description ||
        json?.fault?.message ||
        (res.ok
          ? "Transaction Initiated"
          : `AfriMoney error (HTTP ${res.status}): ${text}`),
      txnId: json?.data?.txnID?.trim(),
      data: json?.data,
      raw: json || text,
    }
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.message?.includes("timeout")) {
      throw new Error(
        "AfriMoney Push USSD request timed out after 30s. Check network tunnel status."
      )
    }
    throw new Error(
      `AfriMoney Push USSD request failed: ${err?.message || String(err)}`
    )
  }
}

/**
 * Step 5A: Query transaction status using external reference ID (FTXNENQ)
 */
export async function queryAfriMoneyTransaction(
  externalReferenceId: string,
  config: AfriMoneyConfig = getAfriMoneyConfig()
): Promise<any> {
  const endpoint = `${config.bridgeUrl}/UserInfoJ/1.0`

  const res = await fetchWithAfriMoneyAuth(
    endpoint,
    (token) => ({
      method: "POST",
      headers: {
        "X-Bridge-Key": config.bridgeKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        COMMAND: {
          TYPE: "FTXNENQ",
          FTXNID: externalReferenceId,
        },
      }),
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
    }),
    config
  )

  return res.json()
}

/**
 * Step 5B: Query transaction status using AfriMoney transaction ID (TRANSREQ)
 * Per Afrimoney Integration Document v4.0 section 4.4.
 */
export async function queryAfriMoneyByReferenceId(
  referenceId: string,
  config: AfriMoneyConfig = getAfriMoneyConfig()
): Promise<any> {
  const endpoint = `${config.bridgeUrl}/UserInfoJ/1.0`

  const res = await fetchWithAfriMoneyAuth(
    endpoint,
    (token) => ({
      method: "POST",
      headers: {
        "X-Bridge-Key": config.bridgeKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        COMMAND: {
          TYPE: "TRANSREQ",
          REFERENCEID: referenceId,
        },
      }),
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
    }),
    config
  )

  return res.json()
}

export const AFRIMONEY_POLLING_CONFIG = {
  timeoutSeconds: 300,
  intervalMs: 3000,
  maxAttempts: 100,
} as const

export type AfriMoneyOutcome = "COMPLETED" | "FAILED" | "PENDING"

export interface AfriMoneyParsedStatus {
  outcome: AfriMoneyOutcome
  rawStatus: string
  txnId: string | null
  ftxnId: string | null
  payerMsisdn: string | null
  amount: number | null
  apiTxnStatus?: string | null
  apiMessage?: string | null
  hasTransactionRecord?: boolean
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const val of values) {
    if (val === null || val === undefined) continue
    const str = String(val).trim()
    if (str) return str
  }
  return null
}

function parseFiniteAmount(...values: unknown[]): number | null {
  for (const val of values) {
    if (val === null || val === undefined || val === "") continue
    const num = Number(val)
    if (Number.isFinite(num)) return num
  }
  return null
}

/**
 * Normalizes an AfriMoney / Mobiquity status string to COMPLETED | FAILED | PENDING.
 * On enquiry (FTXNENQ) responses, `TXNSTATUS: "200"` only means the query API call itself
 * succeeded, so numeric "200" is only treated as COMPLETED when explicitly enabled for callbacks.
 */
export function parseAfriMoneyStatusString(
  rawStatus: string | null | undefined,
  allowNumeric200AsSuccess = false
): AfriMoneyOutcome {
  const normalized = (rawStatus || "").toString().trim().toUpperCase()
  if (!normalized) return "PENDING"

  if (
    normalized === "TS" ||
    normalized === "SUCCESS" ||
    normalized === "SUCCEEDED" ||
    normalized === "COMPLETED" ||
    (allowNumeric200AsSuccess && normalized === "200")
  ) {
    return "COMPLETED"
  }

  if (
    normalized === "TF" ||
    normalized.includes("FAIL") ||
    normalized.includes("CANCEL") ||
    normalized.includes("TIMEOUT") ||
    normalized.includes("REJECT") ||
    normalized.includes("EXPIRED") ||
    normalized.includes("DECLIN")
  ) {
    return "FAILED"
  }

  // TI, TIP, TPI, TA, PAUSED, PENDING, IN PROGRESS, etc. stay pending
  return "PENDING"
}

/**
 * Parses AfriMoney / Mobiquity UserInfoJ FTXNENQ / TRANSREQ responses.
 * Push USSD v1.0 returns `COMMAND.STATUSCODE: "TS" | "TF" | "TI"`, `COMMAND.STATUSVALUE`,
 * `COMMAND.TRANSID` ("MP..."), while `COMMAND.TXNSTATUS: "200"` is only API HTTP status.
 * Mobiquity TRANSRESP returns `COMMAND.REFTXNSTATE` / `COMMAND.REFTXNSTATUS` / `COMMAND.REFERENCEID`.
 */
export function parseAfriMoneyEnquiryResponse(enqRes: any): AfriMoneyParsedStatus {
  const cmd = enqRes?.COMMAND ?? enqRes?.command ?? enqRes?.data ?? enqRes ?? {}

  const specificStatus = firstNonEmptyString(
    cmd?.STATUSCODE,
    cmd?.statusCode,
    cmd?.REFTXNSTATE,
    cmd?.reftxnstate,
    cmd?.STATUSVALUE,
    cmd?.statusValue,
    cmd?.REFTXNSTATUS,
    cmd?.reftxnstatus,
    enqRes?.txn_status,
    cmd?.txn_status,
    cmd?.txnStatus,
    cmd?.transactionStatus,
    cmd?.status
  )

  const refTxnStatus = firstNonEmptyString(cmd?.REFTXNSTATUS, cmd?.reftxnstatus)
  const hasRefTxnState = Boolean(firstNonEmptyString(cmd?.REFTXNSTATE, cmd?.reftxnstate))
  // In TRANSREQ CLTRESP responses (doc section 4.4), REFTXNSTATUS: "200" represents Original transaction success
  const allow200ForSpecific =
    !hasRefTxnState &&
    Boolean(refTxnStatus && specificStatus === refTxnStatus)

  let rawStatus = specificStatus || ""
  let outcome = parseAfriMoneyStatusString(specificStatus, allow200ForSpecific)

  if (!specificStatus && cmd?.TXNSTATUS) {
    const txnStatusFallback = String(cmd.TXNSTATUS).trim()
    const fallbackOutcome = parseAfriMoneyStatusString(txnStatusFallback, false)
    rawStatus = txnStatusFallback
    if (fallbackOutcome !== "PENDING") {
      outcome = fallbackOutcome
    }
  }

  // Prefer TRANSID / REFERENCEID / MMTransactionID over enquiry TXNID ("FE...")
  const cmdTxnId = firstNonEmptyString(cmd?.TXNID, cmd?.txnID, cmd?.txnId)
  const txnId = firstNonEmptyString(
    cmd?.TRANSID,
    cmd?.transId,
    cmd?.REFERENCEID,
    cmd?.referenceId,
    cmd?.transactionReference,
    cmd?.MMTransactionID,
    enqRes?.transaction_id,
    cmd?.transaction_id,
    cmd?.transactionId,
    cmdTxnId && !cmdTxnId.toUpperCase().startsWith("FE") ? cmdTxnId : null
  )

  const ftxnId = firstNonEmptyString(
    cmd?.FTXNID,
    cmd?.ftxn_id,
    cmd?.ftxnId,
    enqRes?.ftxn_id,
    enqRes?.ftxnId,
    cmd?.externalReferenceId,
    cmd?.external_reference_id
  )

  const payerMsisdn = firstNonEmptyString(
    cmd?.FROM,
    cmd?.payer_msisdn,
    cmd?.SenderMSISDN,
    cmd?.senderMSISDN,
    enqRes?.payer_msisdn
  )

  const amount = parseFiniteAmount(cmd?.TXNAMT, cmd?.amount, cmd?.Amount, enqRes?.amount)
  const apiTxnStatus = firstNonEmptyString(cmd?.TXNSTATUS, cmd?.txnStatus)
  const apiMessage = firstNonEmptyString(cmd?.MESSAGE, cmd?.REFMESSAGE, enqRes?.message)
  const hasTransactionRecord = Boolean(
    specificStatus && apiTxnStatus !== "888803"
  )

  return {
    outcome,
    rawStatus,
    txnId,
    ftxnId,
    payerMsisdn,
    amount,
    apiTxnStatus,
    apiMessage,
    hasTransactionRecord,
  }
}

export interface AfriMoneyEnquiryAttempt {
  method: "FTXNENQ" | "TRANSREQ"
  ref: string
  parsed: AfriMoneyParsedStatus
  raw?: any
  error?: string
}

/**
 * Multi-ID / dual-command AfriMoney status enquiry helper:
 * 1. Tries FTXNENQ with stored afriFtxnId.
 * 2. If AfriMoney does not recognize that FTXNID (e.g. 888803 Invalid Ftxn Id or legacy >20-char ref)
 *    and an afriTxnId (such as Push USSD data.txnID UUID or MP... receipt) is present,
 *    falls back to FTXNENQ(afriTxnId) and then TRANSREQ(afriTxnId).
 */
export async function queryAfriMoneyPaymentStatus(
  refs: { afriFtxnId?: string | null; afriTxnId?: string | null },
  config: AfriMoneyConfig = getAfriMoneyConfig()
): Promise<{
  parsed: AfriMoneyParsedStatus
  raw: any
  matchedBy: "FTXNENQ_FTXNID" | "FTXNENQ_TXNID" | "TRANSREQ_TXNID" | "TRANSREQ_FTXNID" | "NONE"
  attempts: AfriMoneyEnquiryAttempt[]
}> {
  const ftxnRef = refs.afriFtxnId?.trim() || null
  const txnRef = refs.afriTxnId?.trim() || null
  const attempts: AfriMoneyEnquiryAttempt[] = []

  const emptyParsed: AfriMoneyParsedStatus = {
    outcome: "PENDING",
    rawStatus: "",
    txnId: null,
    ftxnId: null,
    payerMsisdn: null,
    amount: null,
    apiTxnStatus: null,
    apiMessage: null,
    hasTransactionRecord: false,
  }

  let primaryParsed = emptyParsed
  let primaryRaw: any = null

  // 1. Primary FTXNENQ using external reference ID (FTXNID)
  if (ftxnRef) {
    try {
      const raw = await queryAfriMoneyTransaction(ftxnRef, config)
      const parsed = parseAfriMoneyEnquiryResponse(raw)
      attempts.push({ method: "FTXNENQ", ref: ftxnRef, parsed, raw })
      primaryParsed = parsed
      primaryRaw = raw

      if (parsed.outcome === "COMPLETED" || parsed.outcome === "FAILED") {
        return { parsed, raw, matchedBy: "FTXNENQ_FTXNID", attempts }
      }
      // If AfriMoney explicitly found this record and says it's still in progress (e.g. TI), stop here
      if (parsed.hasTransactionRecord) {
        return { parsed, raw, matchedBy: "FTXNENQ_FTXNID", attempts }
      }
    } catch (err: any) {
      attempts.push({
        method: "FTXNENQ",
        ref: ftxnRef,
        parsed: emptyParsed,
        error: err?.message || String(err),
      })
    }
  }

  // 2. Fallback using stored afriTxnId (e.g. Push USSD data.txnID UUID or MP... receipt)
  if (txnRef && txnRef !== ftxnRef) {
    if (!txnRef.toUpperCase().startsWith("MP")) {
      try {
        const raw = await queryAfriMoneyTransaction(txnRef, config)
        const parsed = parseAfriMoneyEnquiryResponse(raw)
        attempts.push({ method: "FTXNENQ", ref: txnRef, parsed, raw })
        if (parsed.outcome === "COMPLETED" || parsed.outcome === "FAILED" || parsed.hasTransactionRecord) {
          return { parsed, raw, matchedBy: "FTXNENQ_TXNID", attempts }
        }
      } catch (err: any) {
        attempts.push({
          method: "FTXNENQ",
          ref: txnRef,
          parsed: emptyParsed,
          error: err?.message || String(err),
        })
      }
    }

    try {
      const raw = await queryAfriMoneyByReferenceId(txnRef, config)
      const parsed = parseAfriMoneyEnquiryResponse(raw)
      attempts.push({ method: "TRANSREQ", ref: txnRef, parsed, raw })
      if (parsed.outcome === "COMPLETED" || parsed.outcome === "FAILED" || parsed.hasTransactionRecord) {
        return { parsed, raw, matchedBy: "TRANSREQ_TXNID", attempts }
      }
    } catch (err: any) {
      attempts.push({
        method: "TRANSREQ",
        ref: txnRef,
        parsed: emptyParsed,
        error: err?.message || String(err),
      })
    }
  }

  // 3. Fallback TRANSREQ if ftxnRef itself looks like a Mobiquity MP reference
  if (ftxnRef && ftxnRef.toUpperCase().startsWith("MP")) {
    try {
      const raw = await queryAfriMoneyByReferenceId(ftxnRef, config)
      const parsed = parseAfriMoneyEnquiryResponse(raw)
      attempts.push({ method: "TRANSREQ", ref: ftxnRef, parsed, raw })
      if (parsed.outcome === "COMPLETED" || parsed.outcome === "FAILED" || parsed.hasTransactionRecord) {
        return { parsed, raw, matchedBy: "TRANSREQ_FTXNID", attempts }
      }
    } catch (err: any) {
      attempts.push({
        method: "TRANSREQ",
        ref: ftxnRef,
        parsed: emptyParsed,
        error: err?.message || String(err),
      })
    }
  }

  return {
    parsed: primaryParsed,
    raw: primaryRaw,
    matchedBy: "NONE",
    attempts,
  }
}

/**
 * Parses both AfriMoney Push USSD callbacks (`ftxn_id`, `txn_status`, `transaction_id`)
 * and Mobiquity v4.0 callbacks (`MMTransactionID`, `txnStatus`, `Amount`, `SenderMSISDN`).
 */
export function parseAfriMoneyCallbackPayload(body: any): AfriMoneyParsedStatus {
  const cmd = body?.COMMAND ?? body?.command ?? {}
  const data = body?.data ?? {}

  const ftxnId = firstNonEmptyString(
    body?.ftxn_id,
    body?.ftxnId,
    body?.FTXNID,
    body?.external_reference_id,
    body?.externalReferenceId,
    body?.reference_id,
    body?.originalTransactionReference,
    data?.ftxn_id,
    data?.ftxnId,
    data?.external_reference_id,
    cmd?.FTXNID
  )

  const transactionId = firstNonEmptyString(
    body?.transaction_id,
    body?.MMTransactionID,
    body?.TRANSID,
    body?.REFERENCEID,
    body?.transactionReference,
    body?.txnID,
    body?.TXNID,
    body?.transactionId,
    data?.transaction_id,
    data?.txnID,
    cmd?.TRANSID,
    cmd?.REFERENCEID,
    cmd?.TXNID
  )

  const specificStatus = firstNonEmptyString(
    body?.STATUSCODE,
    body?.REFTXNSTATE,
    body?.STATUSVALUE,
    body?.REFTXNSTATUS,
    body?.txn_status,
    body?.txnStatus,
    body?.transactionStatus,
    body?.status,
    data?.STATUSCODE,
    data?.txn_status,
    data?.txnStatus,
    data?.status,
    cmd?.STATUSCODE,
    cmd?.REFTXNSTATE,
    cmd?.STATUSVALUE,
    cmd?.txn_status,
    cmd?.txnStatus
  )

  const rawStatus =
    specificStatus ||
    firstNonEmptyString(body?.TXNSTATUS, cmd?.TXNSTATUS) ||
    ""

  const outcome = parseAfriMoneyStatusString(rawStatus, true)
  const payerMsisdn = firstNonEmptyString(
    body?.payer_msisdn,
    body?.SenderMSISDN,
    body?.senderMSISDN,
    body?.senderMobileNumber,
    body?.msisdn,
    data?.payer_msisdn,
    cmd?.FROM
  )
  const amount = parseFiniteAmount(
    body?.amount,
    body?.Amount,
    body?.TXNAMT,
    data?.amount,
    cmd?.TXNAMT
  )

  return {
    outcome,
    rawStatus,
    txnId: transactionId,
    ftxnId,
    payerMsisdn,
    amount,
  }
}
