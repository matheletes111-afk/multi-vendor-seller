import crypto from "crypto"
import { PaymentGateway, Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"

/**
 * Orange Money SL Gateway Helper (WebPay API v1 + Cellcube P2P Webservice v2.0)
 *
 * Mirrors the 4-wallet architecture of AfriMoney (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`)
 * strictly through `.env` resolution so Preprod can share 1 Testbed/Sandbox account while
 * Production switches via `.env` / AWS Amplify variables without any code edits.
 */

export type OrangeMoneyWalletRole = "MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY"

export type OrangeMoneyOutcome = "COMPLETED" | "PENDING" | "FAILED"

export interface OrangeMoneyConfig {
  walletRole: OrangeMoneyWalletRole
  env: "sandbox" | "production"
  webPayBaseUrl: string
  tokenUrl: string
  currency: string
  lang: "en" | "fr"
  reference: string
  clientId: string
  clientSecret: string
  merchantKey: string
  merchantCode: string
  callbackSecret: string
  bridgeUrl: string
  bridgeKey: string
  channelMsisdn: string
  channelPin: string
  p2pTestReceiverMsisdn: string
  p2pTestFlag: "0" | "1"
  b2cEnabled: boolean
}

const DEFAULT_TESTBED_MSISDN = "76830817"
const DEFAULT_SANDBOX_WEBPAY_URL = "https://api.orange.com/orange-money-webpay/dev/v1"
const DEFAULT_TOKEN_URL = "https://api.orange.com/oauth/v3/token"
export const ORANGEMONEY_WEBPAY_TOKEN_TTL_MS = 10 * 60 * 1000
export const ORANGEMONEY_WEBPAY_REUSE_WINDOW_MS = 9 * 60 * 1000
export const ORANGEMONEY_CELLCUBE_COOLDOWN_MS = 65 * 1000

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

function cleanEnvSecret(raw?: string | null): string {
  const trimmed = (raw || "").trim()
  if (!trimmed) return ""
  if (
    (trimmed.startsWith("<") && trimmed.endsWith(">")) ||
    trimmed.startsWith("change_this_to_") ||
    /[^\x20-\x7E]/.test(trimmed)
  ) {
    return ""
  }
  return trimmed
}

function roundMoney2(val: number): number {
  if (!Number.isFinite(val)) return 0
  return Math.round((val + Number.EPSILON) * 100) / 100
}

/**
 * Resolves the configured Orange Money MSISDN for a logical bucket.
 * In Preprod all 4 roles resolve to the shared Testbed MSISDN (76830817).
 */
export function getOrangeMoneyBucketMsisdn(role: OrangeMoneyWalletRole): string {
  const fallback = cleanEnvSecret(process.env.ORANGEMONEY_DEFAULT_MSISDN) || DEFAULT_TESTBED_MSISDN
  const roleEnv =
    role === "MAIN"
      ? process.env.ORANGEMONEY_MAIN_MSISDN
      : role === "PRIVATE"
      ? process.env.ORANGEMONEY_PRIVATE_MSISDN
      : role === "GENERAL"
      ? process.env.ORANGEMONEY_GENERAL_MSISDN
      : process.env.ORANGEMONEY_DELIVERY_MSISDN
  return (cleanEnvSecret(roleEnv) || fallback).trim()
}

export function resolveOrangeMoneyWalletRole(walletOrRole?: string | null): OrangeMoneyWalletRole {
  const clean = (walletOrRole || "").trim().toUpperCase()
  if (clean === "MAIN" || clean === "PRIVATE" || clean === "GENERAL" || clean === "DELIVERY") {
    return clean
  }
  const roles: OrangeMoneyWalletRole[] = ["MAIN", "PRIVATE", "GENERAL", "DELIVERY"]
  for (const role of roles) {
    if (clean && clean === getOrangeMoneyBucketMsisdn(role)) {
      return role
    }
  }
  return "MAIN"
}

export function getOrangeMoneyConfig(
  walletRoleOrMsisdn: OrangeMoneyWalletRole | string = "MAIN"
): OrangeMoneyConfig {
  const rawEnv = (process.env.ORANGEMONEY_ENV || "sandbox").trim().toLowerCase()
  const env: "sandbox" | "production" = rawEnv === "production" || rawEnv === "prod" ? "production" : "sandbox"

  const webPayBaseUrl = (
    cleanEnvSecret(process.env.ORANGEMONEY_WEBPAY_BASE_URL) || DEFAULT_SANDBOX_WEBPAY_URL
  ).replace(/\/+$/, "")

  const tokenUrl = (cleanEnvSecret(process.env.ORANGEMONEY_TOKEN_URL) || DEFAULT_TOKEN_URL).trim()
  const currency = (
    cleanEnvSecret(process.env.ORANGEMONEY_CURRENCY) || (env === "production" ? "SLE" : "OUV")
  )
    .toUpperCase()
    .slice(0, 3)

  const rawLang = (process.env.ORANGEMONEY_LANG || "en").trim().toLowerCase()
  const lang: "en" | "fr" = rawLang === "fr" ? "fr" : "en"

  const rawReference = (process.env.ORANGEMONEY_REFERENCE || "MEEEM SL").trim()
  const reference = rawReference.replace(/[^a-zA-Z0-9\-_. ]/g, "").slice(0, 30) || "MEEEM SL"

  const walletRole = resolveOrangeMoneyWalletRole(walletRoleOrMsisdn)
  const clientId =
    cleanEnvSecret(process.env[`ORANGEMONEY_${walletRole}_CLIENT_ID`]) ||
    cleanEnvSecret(process.env.ORANGEMONEY_CLIENT_ID)
  const clientSecret =
    cleanEnvSecret(process.env[`ORANGEMONEY_${walletRole}_CLIENT_SECRET`]) ||
    cleanEnvSecret(process.env.ORANGEMONEY_CLIENT_SECRET)
  const merchantKey =
    cleanEnvSecret(process.env[`ORANGEMONEY_${walletRole}_MERCHANT_KEY`]) ||
    cleanEnvSecret(process.env.ORANGEMONEY_MERCHANT_KEY)
  const merchantCode =
    cleanEnvSecret(process.env[`ORANGEMONEY_${walletRole}_MERCHANT_CODE`]) ||
    cleanEnvSecret(process.env.ORANGEMONEY_MERCHANT_CODE)

  const callbackSecret = cleanEnvSecret(process.env.ORANGEMONEY_CALLBACK_SECRET)
  const bridgeUrl = (
    cleanEnvSecret(process.env.ORANGEMONEY_BRIDGE_URL) || "https://afrimoney.meeemsl.com/orangemoney"
  ).replace(/\/+$/, "")
  const bridgeKey = cleanEnvSecret(process.env.ORANGEMONEY_BRIDGE_KEY)

  const rawArg = (walletRoleOrMsisdn || "").trim()
  const isCustomDigits = /^\d{6,15}$/.test(rawArg) && rawArg !== getOrangeMoneyBucketMsisdn(walletRole)
  const channelMsisdn = isCustomDigits ? rawArg : getOrangeMoneyBucketMsisdn(walletRole)
  const channelPin =
    cleanEnvSecret(process.env[`ORANGEMONEY_${walletRole}_PIN`]) ||
    cleanEnvSecret(process.env.ORANGEMONEY_DEFAULT_PIN)

  // Gap G6: Only honor P2P test receiver override in sandbox/preprod environments
  const p2pTestReceiverMsisdn =
    env === "sandbox" ? cleanEnvSecret(process.env.ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN) : ""
  const rawTestFlag = (process.env.ORANGEMONEY_P2P_TEST_FLAG || "1").trim()
  const p2pTestFlag: "0" | "1" = rawTestFlag === "0" ? "0" : "1"
  const b2cEnabled = (process.env.ORANGEMONEY_B2C_ENABLED || "false").trim().toLowerCase() === "true"

  return {
    walletRole,
    env,
    webPayBaseUrl,
    tokenUrl,
    currency,
    lang,
    reference,
    clientId,
    clientSecret,
    merchantKey,
    merchantCode,
    callbackSecret,
    bridgeUrl,
    bridgeKey,
    channelMsisdn,
    channelPin,
    p2pTestReceiverMsisdn,
    p2pTestFlag,
    b2cEnabled,
  }
}

export function maskOrangeSecret(val?: string | null): string {
  if (!val || !val.trim()) return "NOT_CONFIGURED"
  const t = val.trim()
  if (t.length <= 6) return "******"
  return `${t.slice(0, 3)}****${t.slice(-3)}`
}

/**
 * Normalizes any Sierra Leone phone input to strict 8-digit Orange SL Cellcube format
 * (e.g. "+232 76 123 456" / "076123456" -> "76123456").
 */
export function formatOrangeMoney8DigitMsisdn(phone?: string | null): string {
  let digits = (phone || "").replace(/[^\d]/g, "")
  if (digits.startsWith("232") && digits.length >= 11) {
    digits = digits.slice(3)
  }
  if (digits.startsWith("0") && digits.length === 9) {
    digits = digits.slice(1)
  }
  return digits
}

/**
 * Gap G14: WebPay `order_id` MUST match `[a-zA-Z0-9\-_. ]+`, 1..30 chars, and be globally unique.
 */
export function buildOrangeMoneyOrderId(prefix: string, entityId: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 4) || "ORD"
  const cleanId = entityId.replace(/[^a-zA-Z0-9]/g, "").slice(-12)
  const ts = Date.now().toString(36).toUpperCase()
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase()
  const built = `OM_${cleanPrefix}_${cleanId}_${ts}${rand}`
  return built.slice(0, 30)
}

/**
 * Cellcube v2.0 `x-ptxn`: 17 chars ("SIM" + 14 unique alphanumeric chars).
 */
export function buildOrangeMoneyPtxn(prefix = "SIM"): string {
  const p = prefix.replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 3).padEnd(3, "X")
  const ts = Date.now().toString(36).toUpperCase().slice(-8)
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 6)
  return `${p}${ts}${rand}`.slice(0, 17)
}

/**
 * Gap G13: Redacts `x-partnerpin` from any Cellcube URL before logging or error reporting.
 */
export function redactCellcubeUrl(url: string): string {
  return url.replace(/(x-partnerpin=)[^&\s]+/gi, "$1****")
}

export function getAppBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_LIVE_SITE_URL?.trim() ||
    process.env.NEXTAUTH_URL?.trim() ||
    process.env.AUTH_URL?.trim() ||
    "https://www.meeemsl.com"
  return raw.replace(/\/+$/, "")
}

/**
 * Builds public, middleware-safe WebPay return/cancel/notif URLs strictly <= 120 chars (G14, G16).
 */
export function buildOrangeMoneyUrls(params: {
  type: "ord" | "food" | "htl" | "ad" | "sub"
  entityId: string
  baseUrl?: string
}): { returnUrl: string; cancelUrl: string; notifUrl: string } {
  const base = (params.baseUrl || getAppBaseUrl()).replace(/\/+$/, "")
  const qs = `t=${encodeURIComponent(params.type)}&id=${encodeURIComponent(params.entityId)}`
  const returnUrl = `${base}/payment/orangemoney/return?${qs}`
  const cancelUrl = `${base}/payment/orangemoney/cancel?${qs}`
  const notifUrl = `${base}/api/webhooks/orangemoney?${qs}`
  return {
    returnUrl: returnUrl.slice(0, 120),
    cancelUrl: cancelUrl.slice(0, 120),
    notifUrl: notifUrl.slice(0, 120),
  }
}

export async function getOrangeMoneyAccessToken(
  config: OrangeMoneyConfig,
  forceRefresh = false
): Promise<{ ok: boolean; accessToken?: string; error?: string; httpStatus?: number; durationMs: number }> {
  const startedAt = Date.now()
  if (!config.clientId || !config.clientSecret) {
    return {
      ok: false,
      error: "ORANGEMONEY_CLIENT_ID / ORANGEMONEY_CLIENT_SECRET are not configured.",
      durationMs: Date.now() - startedAt,
    }
  }

  const cacheKey = `${config.tokenUrl}:${config.clientId}`
  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return {
        ok: true,
        accessToken: cached.token,
        httpStatus: 200,
        durationMs: Date.now() - startedAt,
      }
    }
  }

  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")
  try {
    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
      cache: "no-store",
    })
    const data = await res.json().catch(() => ({}))
    const durationMs = Date.now() - startedAt

    if (!res.ok || !data?.access_token) {
      const msg =
        data?.error_description || data?.message || data?.error || `OAuth failed (${res.status})`
      return { ok: false, error: msg, httpStatus: res.status, durationMs }
    }

    const expiresInSec = Number(data.expires_in) || 3600
    tokenCache.set(cacheKey, {
      token: String(data.access_token),
      expiresAt: Date.now() + expiresInSec * 1000,
    })

    return {
      ok: true,
      accessToken: String(data.access_token),
      httpStatus: res.status,
      durationMs,
    }
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || "Network error contacting Orange OAuth endpoint",
      durationMs: Date.now() - startedAt,
    }
  }
}

export interface CreateWebPaymentInput {
  orderId: string
  amount: number
  returnUrl: string
  cancelUrl: string
  notifUrl: string
  reference?: string
  lang?: "en" | "fr"
}

export interface CreateWebPaymentResult {
  success: boolean
  httpStatus: number
  orderId: string
  amountSent: number
  currency: string
  payToken: string | null
  paymentUrl: string | null
  notifToken: string | null
  errorCode: string | null
  errorMessage: string | null
  durationMs: number
  raw: any
}

export async function createOrangeMoneyWebPayment(
  input: CreateWebPaymentInput,
  config: OrangeMoneyConfig
): Promise<CreateWebPaymentResult> {
  const startedAt = Date.now()
  const amountSent = roundMoney2(input.amount)
  const orderId = input.orderId.replace(/[^a-zA-Z0-9\-_. ]/g, "").slice(0, 30)
  const reference = (input.reference || config.reference).replace(/[^a-zA-Z0-9\-_. ]/g, "").slice(0, 30) || "MEEEM SL"

  if (!config.merchantKey) {
    return {
      success: false,
      httpStatus: 500,
      orderId,
      amountSent,
      currency: config.currency,
      payToken: null,
      paymentUrl: null,
      notifToken: null,
      errorCode: "MISSING_MERCHANT_KEY",
      errorMessage: `Orange Money merchant_key is not configured for ${config.walletRole}`,
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }

  if (amountSent < 0.01) {
    return {
      success: false,
      httpStatus: 400,
      orderId,
      amountSent,
      currency: config.currency,
      payToken: null,
      paymentUrl: null,
      notifToken: null,
      errorCode: "INVALID_AMOUNT",
      errorMessage: "Orange Money payment amount must be at least 0.01",
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }

  if (
    input.returnUrl.length > 120 ||
    input.cancelUrl.length > 120 ||
    input.notifUrl.length > 120
  ) {
    return {
      success: false,
      httpStatus: 400,
      orderId,
      amountSent,
      currency: config.currency,
      payToken: null,
      paymentUrl: null,
      notifToken: null,
      errorCode: "URL_TOO_LONG",
      errorMessage: "WebPay return_url, cancel_url, and notif_url must each be <= 120 characters.",
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }

  const doRequest = async (forceRefreshToken: boolean) => {
    const tokenRes = await getOrangeMoneyAccessToken(config, forceRefreshToken)
    if (!tokenRes.ok || !tokenRes.accessToken) {
      return {
        ok: false,
        status: tokenRes.httpStatus || 401,
        data: { message: tokenRes.error || "Failed to obtain Orange OAuth token" },
      }
    }

    const payload = {
      merchant_key: config.merchantKey,
      currency: config.currency,
      order_id: orderId,
      amount: amountSent,
      return_url: input.returnUrl,
      cancel_url: input.cancelUrl,
      notif_url: input.notifUrl,
      lang: input.lang || config.lang,
      reference,
    }

    // Swagger requires compact JSON without extra newlines
    const res = await fetch(`${config.webPayBaseUrl}/webpayment`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  }

  try {
    let attempt = await doRequest(false)
    if (attempt.status === 401) {
      attempt = await doRequest(true)
    }
    const durationMs = Date.now() - startedAt
    const data = attempt.data || {}

    if (!attempt.ok || !data?.payment_url || !data?.pay_token) {
      const code = data?.code != null ? String(data.code) : String(attempt.status)
      const msg =
        data?.description || data?.message || data?.error || `Orange WebPay error (${attempt.status})`
      return {
        success: false,
        httpStatus: attempt.status,
        orderId,
        amountSent,
        currency: config.currency,
        payToken: null,
        paymentUrl: null,
        notifToken: null,
        errorCode: code,
        errorMessage: msg,
        durationMs,
        raw: data,
      }
    }

    return {
      success: true,
      httpStatus: attempt.status,
      orderId,
      amountSent,
      currency: config.currency,
      payToken: String(data.pay_token),
      paymentUrl: String(data.payment_url),
      notifToken: data.notif_token ? String(data.notif_token) : null,
      errorCode: null,
      errorMessage: null,
      durationMs,
      raw: data,
    }
  } catch (err: any) {
    return {
      success: false,
      httpStatus: 502,
      orderId,
      amountSent,
      currency: config.currency,
      payToken: null,
      paymentUrl: null,
      notifToken: null,
      errorCode: "NETWORK_ERROR",
      errorMessage: err?.message || "Network error calling Orange WebPay",
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }
}

export interface WebPayStatusResult {
  ok: boolean
  httpStatus: number
  rawStatus: string
  outcome: OrangeMoneyOutcome
  isNotFound: boolean
  isExpired: boolean
  orderId: string | null
  txnId: string | null
  errorCode: string | null
  message: string | null
  durationMs: number
  raw: any
}

export function mapOrangeWebPayStatusToOutcome(rawStatus?: string | null): OrangeMoneyOutcome {
  const upper = (rawStatus || "").trim().toUpperCase()
  if (upper === "SUCCESS" || upper === "SUCCESSFUL" || upper === "COMPLETED") {
    return "COMPLETED"
  }
  if (upper === "FAILED" || upper === "EXPIRED" || upper === "CANCELLED") {
    return "FAILED"
  }
  return "PENDING"
}

export async function queryOrangeMoneyTransactionStatus(
  params: { orderId: string; amount: number; payToken: string },
  config: OrangeMoneyConfig
): Promise<WebPayStatusResult> {
  const startedAt = Date.now()
  const amount = roundMoney2(params.amount)
  if (!params.orderId || !params.payToken || amount < 0.01) {
    return {
      ok: false,
      httpStatus: 400,
      rawStatus: "INVALID_INPUT",
      outcome: "PENDING",
      isNotFound: false,
      isExpired: false,
      orderId: params.orderId || null,
      txnId: null,
      errorCode: "INVALID_INPUT",
      message: "order_id, amount, and pay_token are required for Orange status check.",
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }

  const doStatusCall = async (forceRefreshToken: boolean) => {
    const tokenRes = await getOrangeMoneyAccessToken(config, forceRefreshToken)
    if (!tokenRes.ok || !tokenRes.accessToken) {
      return {
        ok: false,
        status: tokenRes.httpStatus || 401,
        data: { message: tokenRes.error || "Failed to get Orange OAuth token" },
      }
    }

    const res = await fetch(`${config.webPayBaseUrl}/transactionstatus`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        order_id: params.orderId,
        amount,
        pay_token: params.payToken,
      }),
      cache: "no-store",
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  }

  try {
    let res = await doStatusCall(false)
    if (res.status === 401) {
      res = await doStatusCall(true)
    }
    const durationMs = Date.now() - startedAt
    const data = res.data || {}

    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        rawStatus: String(data?.status || "ERROR"),
        outcome: "PENDING",
        isNotFound: false,
        isExpired: false,
        orderId: params.orderId,
        txnId: null,
        errorCode: data?.code != null ? String(data.code) : String(res.status),
        message: data?.description || data?.message || `Status API error (${res.status})`,
        durationMs,
        raw: data,
      }
    }

    const rawStatus = String(data?.status || "INITIATED").trim().toUpperCase()
    const isNotFound = rawStatus === "NOT FOUND"
    const isExpired = rawStatus === "EXPIRED"
    return {
      ok: true,
      httpStatus: res.status,
      rawStatus,
      outcome: mapOrangeWebPayStatusToOutcome(rawStatus),
      isNotFound,
      isExpired,
      orderId: data?.order_id ? String(data.order_id) : params.orderId,
      txnId: data?.txnid ? String(data.txnid).trim() : null,
      errorCode: null,
      message: isNotFound ? "Orange reported NOT FOUND (verify order_id, amount, pay_token)" : rawStatus,
      durationMs,
      raw: data,
    }
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: 502,
      rawStatus: "NETWORK_ERROR",
      outcome: "PENDING",
      isNotFound: false,
      isExpired: false,
      orderId: params.orderId,
      txnId: null,
      errorCode: "NETWORK_ERROR",
      message: err?.message || "Network error calling Orange transactionstatus",
      durationMs: Date.now() - startedAt,
      raw: null,
    }
  }
}

export function isOrangeWebPayTokenExpired(createdAt?: Date | string | null): boolean {
  if (!createdAt) return true
  const ms = typeof createdAt === "string" ? new Date(createdAt).getTime() : createdAt.getTime()
  if (!Number.isFinite(ms)) return true
  return Date.now() - ms >= ORANGEMONEY_WEBPAY_REUSE_WINDOW_MS
}

// ==========================================
// CELLCUBE P2P / KYC / STATUS (VPN BRIDGE)
// ==========================================

function parseCellcubeXml(xmlText: string): {
  statusCode: number | null
  transactionId: string | null
  reason: string | null
  fname: string | null
  lname: string | null
  plainMessage: string
} {
  const statusMatch = xmlText.match(/StatusCode\s*(\d{3})/i)
  const txnMatch = xmlText.match(/TransactionID\s+([A-Z0-9._-]+)/i)
  const reasonMatch = xmlText.match(/Message:\s*([^<\r\n]+)/i)
  const fnameMatch = xmlText.match(/<fname>([^<]*)<\/fname>/i)
  const lnameMatch = xmlText.match(/<lname>([^<]*)<\/lname>/i)
  const plain = xmlText
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  return {
    statusCode: statusMatch ? Number(statusMatch[1]) : null,
    transactionId: txnMatch?.[1]?.trim() || null,
    reason: reasonMatch?.[1]?.trim() || null,
    fname: fnameMatch?.[1]?.trim() || null,
    lname: lnameMatch?.[1]?.trim() || null,
    plainMessage: plain,
  }
}

function getBridgeHeaders(config: OrangeMoneyConfig): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/xml, text/xml, text/plain, */*" }
  if (config.bridgeKey) {
    headers["X-Bridge-Key"] = config.bridgeKey
  }
  return headers
}

export async function queryOrangeMoneyKyc(
  msisdn: string,
  config: OrangeMoneyConfig = getOrangeMoneyConfig("MAIN")
): Promise<{
  ok: boolean
  httpStatus: number
  msisdn: string
  fname: string | null
  lname: string | null
  fullName: string | null
  message: string
  durationMs: number
  raw: string
}> {
  const startedAt = Date.now()
  const cleanMsisdn = formatOrangeMoney8DigitMsisdn(msisdn)
  if (!/^\d{8}$/.test(cleanMsisdn)) {
    return {
      ok: false,
      httpStatus: 400,
      msisdn: cleanMsisdn,
      fname: null,
      lname: null,
      fullName: null,
      message: "Orange Money Cellcube requires an 8-digit MSISDN (e.g. 76830817).",
      durationMs: Date.now() - startedAt,
      raw: "",
    }
  }

  const url = `${config.bridgeUrl}/getkyc?x-msisdn=${encodeURIComponent(cleanMsisdn)}`
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: getBridgeHeaders(config),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    })
    const raw = await res.text()
    const parsed = parseCellcubeXml(raw)
    const fullName = [parsed.fname, parsed.lname].filter(Boolean).join(" ").trim() || null
    const ok = res.ok && Boolean(parsed.fname || parsed.lname) && parsed.statusCode !== 500
    return {
      ok,
      httpStatus: res.status,
      msisdn: cleanMsisdn,
      fname: parsed.fname,
      lname: parsed.lname,
      fullName,
      message: ok ? `Verified: ${fullName}` : parsed.reason || parsed.plainMessage || `KYC failed (${res.status})`,
      durationMs: Date.now() - startedAt,
      raw: raw.slice(0, 2000),
    }
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: 502,
      msisdn: cleanMsisdn,
      fname: null,
      lname: null,
      fullName: null,
      message: err?.message || "Orange Money VPN bridge unreachable for KYC",
      durationMs: Date.now() - startedAt,
      raw: "",
    }
  }
}

export async function queryOrangeMoneyCellcubeStatus(
  ptxn: string,
  config: OrangeMoneyConfig = getOrangeMoneyConfig("MAIN")
): Promise<{
  ok: boolean
  httpStatus: number
  outcome: OrangeMoneyOutcome
  transactionId: string | null
  statusCode: number | null
  message: string
  durationMs: number
  raw: string
}> {
  const startedAt = Date.now()
  const cleanPtxn = (ptxn || "").trim()
  if (!cleanPtxn) {
    return {
      ok: false,
      httpStatus: 400,
      outcome: "PENDING",
      transactionId: null,
      statusCode: null,
      message: "x-ptxn is required",
      durationMs: Date.now() - startedAt,
      raw: "",
    }
  }

  const url = `${config.bridgeUrl}/checkTransactionStatus?x-ptxn=${encodeURIComponent(cleanPtxn)}`
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: getBridgeHeaders(config),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    })
    const raw = await res.text()
    const parsed = parseCellcubeXml(raw)
    const isSuccess = parsed.statusCode === 200 || /was successful/i.test(parsed.plainMessage)
    const isFailed = parsed.statusCode === 500 || /NOT successful|failed/i.test(parsed.plainMessage)

    return {
      ok: res.ok && isSuccess,
      httpStatus: res.status,
      outcome: isSuccess ? "COMPLETED" : isFailed ? "FAILED" : "PENDING",
      transactionId: parsed.transactionId,
      statusCode: parsed.statusCode,
      message: parsed.reason || parsed.plainMessage || `HTTP ${res.status}`,
      durationMs: Date.now() - startedAt,
      raw: raw.slice(0, 2000),
    }
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: 502,
      outcome: "PENDING",
      transactionId: null,
      statusCode: null,
      message: err?.message || "Network timeout checking Cellcube status",
      durationMs: Date.now() - startedAt,
      raw: "",
    }
  }
}

/**
 * Gap G7: Fast (<50ms) atomic DB reservation checking the mandatory 60s gap per MSISDN
 * without keeping a transaction lock open across the HTTP VPN call.
 */
async function reserveCellcubeMsisdnWindow(params: {
  senderMsisdn: string
  receiverMsisdn: string
  correlationKey: string
  sweepRef?: string
}): Promise<{ allowed: boolean; waitSeconds: number; reason?: string }> {
  const cutoff = new Date(Date.now() - ORANGEMONEY_CELLCUBE_COOLDOWN_MS)
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('OM_CELLCUBE_P2P_WINDOW'))`

    const recentLog = await tx.paymentLog.findFirst({
      where: {
        gateway: PaymentGateway.ORANGE_MONEY,
        paymentSection: "PAYOUT",
        createdAt: { gte: cutoff },
        OR: [
          { merchantWallet: params.senderMsisdn },
          { merchantWallet: params.receiverMsisdn },
          { payerPhone: params.senderMsisdn },
          { payerPhone: params.receiverMsisdn },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, status: true },
    })

    if (recentLog) {
      const elapsedMs = Date.now() - recentLog.createdAt.getTime()
      const waitSeconds = Math.max(1, Math.ceil((ORANGEMONEY_CELLCUBE_COOLDOWN_MS - elapsedMs) / 1000))
      return {
        allowed: false,
        waitSeconds,
        reason: `Orange Cellcube requires a 1-minute interval per MSISDN. Please wait ${waitSeconds}s before retrying.`,
      }
    }

    const pendingBatch = await tx.platformWalletSweepBatch.findFirst({
      where: {
        gateway: PaymentGateway.ORANGE_MONEY,
        status: "PENDING",
        ...(params.sweepRef ? { sweepRef: { not: params.sweepRef } } : {}),
        createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
        OR: [
          { fromWallet: { in: [params.senderMsisdn, params.receiverMsisdn] } },
          { toWallet: { in: [params.senderMsisdn, params.receiverMsisdn] } },
        ],
      },
      select: { id: true, sweepRef: true },
    })

    if (pendingBatch) {
      return {
        allowed: false,
        waitSeconds: 60,
        reason: `Another Orange Money P2P transfer (${pendingBatch.sweepRef}) is currently in flight for this MSISDN.`,
      }
    }

    // Reserve timestamp immediately inside PaymentLog so concurrent serverless instances observe it
    await tx.paymentLog.create({
      data: {
        paymentSection: "PAYOUT",
        correlationKey: params.correlationKey,
        gateway: PaymentGateway.ORANGE_MONEY,
        subMethod: "CELLCUBE_P2P_LOCK",
        eventType: "GATEWAY_REQUESTED",
        status: "PENDING",
        source: "Orange Cellcube P2P Window",
        channel: "SYSTEM",
        merchantWallet: params.senderMsisdn,
        payerPhone: params.receiverMsisdn,
        message: `Reserved 65s Cellcube window for ${params.senderMsisdn} -> ${params.receiverMsisdn}`,
      },
    })

    return { allowed: true, waitSeconds: 0 }
  })
}

export interface OrangeP2PTransferInput {
  amount: number
  toWalletRole?: OrangeMoneyWalletRole
  toMsisdnOverride?: string | null
  flag?: "0" | "1"
  externalReferenceId?: string
}

export interface OrangeP2PTransferResult {
  success: boolean
  isAmbiguous: boolean
  cooldownBlocked?: boolean
  waitSeconds?: number
  status: number
  ptxn: string
  transactionId: string | null
  senderMsisdn: string
  receiverMsisdn: string
  flag: "0" | "1"
  message: string
  durationMs: number
  sanitizedRequest: Record<string, unknown>
  raw: string
}

export async function initiateOrangeMoneyP2PTransfer(
  input: OrangeP2PTransferInput,
  config: OrangeMoneyConfig = getOrangeMoneyConfig("MAIN")
): Promise<OrangeP2PTransferResult> {
  const startedAt = Date.now()
  const amount = roundMoney2(input.amount)
  const ptxn = (input.externalReferenceId || buildOrangeMoneyPtxn()).slice(0, 17)
  const senderMsisdn = formatOrangeMoney8DigitMsisdn(config.channelMsisdn)

  // Gap G6: Preprod can route receiver to ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN (78606638),
  // while Production strictly uses the target wallet MSISDN with x-flag=0.
  let rawReceiver = input.toMsisdnOverride || ""
  let flag: "0" | "1" = input.flag || "0"
  if (!rawReceiver && input.toWalletRole) {
    rawReceiver = getOrangeMoneyBucketMsisdn(input.toWalletRole)
    if (
      config.env === "sandbox" &&
      config.p2pTestReceiverMsisdn &&
      formatOrangeMoney8DigitMsisdn(rawReceiver) === senderMsisdn
    ) {
      rawReceiver = config.p2pTestReceiverMsisdn
      flag = config.p2pTestFlag
    }
  }
  const receiverMsisdn = formatOrangeMoney8DigitMsisdn(rawReceiver)

  const sanitizedRequest = {
    senderMsisdn,
    receiverMsisdn,
    flag,
    amount,
    ptxn,
    env: config.env,
  }

  if (flag === "1" && !config.b2cEnabled && !(config.env === "sandbox" && receiverMsisdn === config.p2pTestReceiverMsisdn)) {
    return {
      success: false,
      isAmbiguous: false,
      status: 403,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: "Orange Money B2C (x-flag=1) is disabled pending commercial approval (ORANGEMONEY_B2C_ENABLED=false).",
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  if (!config.channelPin) {
    return {
      success: false,
      isAmbiguous: false,
      status: 500,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: `Orange Money Cellcube PIN is not configured for ${config.walletRole} (${senderMsisdn}).`,
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  if (!/^\d{8}$/.test(senderMsisdn) || !/^\d{8}$/.test(receiverMsisdn)) {
    return {
      success: false,
      isAmbiguous: false,
      status: 400,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: "Both sender and receiver MSISDNs must be 8 digits for Orange Cellcube.",
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  if (senderMsisdn === receiverMsisdn) {
    return {
      success: false,
      isAmbiguous: false,
      status: 400,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: `Cannot transfer to the same MSISDN (${senderMsisdn}). In Production, configure separate PRIVATE and DELIVERY MSISDNs.`,
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  if (amount < 0.01) {
    return {
      success: false,
      isAmbiguous: false,
      status: 400,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: "Transfer amount must be >= 0.01",
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  const reservation = await reserveCellcubeMsisdnWindow({
    senderMsisdn,
    receiverMsisdn,
    correlationKey: `OM_P2P:${ptxn}`,
    sweepRef: ptxn,
  })
  if (!reservation.allowed) {
    return {
      success: false,
      isAmbiguous: false,
      cooldownBlocked: true,
      waitSeconds: reservation.waitSeconds,
      status: 429,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: reservation.reason || "Orange Cellcube 60-second cooldown active.",
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }

  const qs = new URLSearchParams({
    "x-pmsisdn": senderMsisdn,
    "x-msisdn": receiverMsisdn,
    "x-flag": flag,
    "x-amount": String(amount),
    "x-ptxn": ptxn,
    "x-partnerpin": config.channelPin,
  })
  const fullUrl = `${config.bridgeUrl}/home?${qs.toString()}`

  try {
    const res = await fetch(fullUrl, {
      method: "POST",
      headers: getBridgeHeaders(config),
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    })
    const raw = await res.text()
    const parsed = parseCellcubeXml(raw)
    const isSuccess =
      res.ok && (parsed.statusCode === 200 || /was successful/i.test(parsed.plainMessage))

    return {
      success: isSuccess,
      isAmbiguous: !isSuccess && res.status >= 500 && parsed.statusCode !== 500,
      status: res.status,
      ptxn,
      transactionId: parsed.transactionId,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: isSuccess
        ? `Transfer completed (${parsed.transactionId || ptxn})`
        : parsed.reason || parsed.plainMessage || `Cellcube rejected (${res.status})`,
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: raw.slice(0, 2000),
    }
  } catch (err: any) {
    // Gap G13: Redact URL in any thrown error message
    const safeErr = redactCellcubeUrl(String(err?.message || "Network timeout calling Cellcube"))
    return {
      success: false,
      isAmbiguous: true,
      status: 504,
      ptxn,
      transactionId: null,
      senderMsisdn,
      receiverMsisdn,
      flag,
      message: safeErr,
      durationMs: Date.now() - startedAt,
      sanitizedRequest,
      raw: "",
    }
  }
}
