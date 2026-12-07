import crypto from "crypto"
import { after } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getClientIp } from "@/lib/ip-rate-limit"

export type RegistrationChannel =
  | "WEB"
  | "MOBILE_APP"
  | "API_SCRIPT"
  | "WEB_OAUTH"
  | "MOBILE_SOCIAL"

export type RegistrationOutcomeStatus = "SUCCESS" | "BLOCKED" | "FAILED"

export interface RegistrationLogMeta {
  endpoint: string
  panelRole?: UserRole | null
  channelHint?: "WEB" | "MOBILE"
  explicitChannel?: RegistrationChannel
  provider?: string | null
}

export interface DirectRegistrationLogInput {
  request: Request
  endpoint: string
  panelRole?: UserRole | null
  explicitChannel?: RegistrationChannel
  channelHint?: "WEB" | "MOBILE"
  status: RegistrationOutcomeStatus
  statusCode: number
  blockReason?: string | null
  errorMessage?: string | null
  userId?: string | null
  attemptedName?: string | null
  attemptedEmail?: string | null
  attemptedPhone?: string | null
  phoneCountryCode?: string | null
  provider?: string | null
  deviceId?: string | null
  platform?: string | null
  appVersion?: string | null
  turnstilePresent?: boolean
  metadata?: Record<string, any> | null
}

interface ParsedGeo {
  countryCode: string | null
  countryName: string | null
  region: string | null
  city: string | null
  timezone: string | null
  latitude: number | null
  longitude: number | null
  isp: string | null
  isProxyOrHosting: boolean | null
  geoSource: string
}

interface CachedGeoEntry {
  expiresAt: number
  geo: ParsedGeo
}

const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours
const GEO_CACHE_MAX_SIZE = 2000
const geoMemoryCache = new Map<string, CachedGeoEntry>()

const SCRIPT_UA_REGEX =
  /postmanruntime|curl\/|python-requests|python-urllib|pyhttp|aiohttp|httpx|httpclient|go-http-client|insomnia|httpie|axios\/|node-fetch|undici|wget\/|scrapy|libwww-perl|java\/|okhttp\/test|k6\//i

const MOBILE_APP_UA_REGEX =
  /dart\/|flutter|okhttp|cfnetwork|dalvik|reactnative|expo\/|meeem/i

const HOSTING_ISP_KEYWORDS =
  /amazon|aws|google\s*cloud|microsoft\s*azure|digitalocean|linode|akamai|vultr|ovh|hetzner|contabo|oracle\s*cloud|choopa|scaleway|upcloud|m247|datacamp|tzulo|cogent|leaseweb|hostinger|ionos|cloudflare|fastly|colo|server|vps|proxy|vpn/i

function decodeHeaderValue(val: string | null): string | null {
  if (!val) return null
  const trimmed = val.trim()
  if (!trimmed) return null
  try {
    return decodeURIComponent(trimmed)
  } catch {
    return trimmed
  }
}

function parseFloatOrNull(val: string | null): number | null {
  if (!val) return null
  const n = Number.parseFloat(val.trim())
  return Number.isFinite(n) ? n : null
}

export function isPrivateOrLocalIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase()
  if (!clean) return true
  if (clean === "127.0.0.1" || clean === "::1" || clean === "localhost" || clean.startsWith("::ffff:127.")) {
    return true
  }
  if (clean.startsWith("10.") || clean.startsWith("192.168.") || clean.startsWith("169.254.") || clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("fe80")) {
    return true
  }
  const match172 = clean.match(/^172\.(\d+)\./)
  if (match172) {
    const second = Number.parseInt(match172[1], 10)
    if (second >= 16 && second <= 31) return true
  }
  return false
}

function getCachedGeo(ip: string): ParsedGeo | null {
  const entry = geoMemoryCache.get(ip)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    geoMemoryCache.delete(ip)
    return null
  }
  return entry.geo
}

function setCachedGeo(ip: string, geo: ParsedGeo): void {
  if (geoMemoryCache.size >= GEO_CACHE_MAX_SIZE) {
    const oldestKey = geoMemoryCache.keys().next().value
    if (oldestKey) geoMemoryCache.delete(oldestKey)
  }
  geoMemoryCache.set(ip, { expiresAt: Date.now() + GEO_CACHE_TTL_MS, geo })
}

function extractHeaderGeo(request: Request, ipAddress: string): ParsedGeo | null {
  const h = request.headers
  const cfViewerCountry = decodeHeaderValue(h.get("cloudfront-viewer-country"))
  if (cfViewerCountry) {
    return {
      countryCode: cfViewerCountry.toUpperCase().slice(0, 8),
      countryName: decodeHeaderValue(h.get("cloudfront-viewer-country-name")),
      region: decodeHeaderValue(h.get("cloudfront-viewer-country-region-name")) || decodeHeaderValue(h.get("cloudfront-viewer-country-region")),
      city: decodeHeaderValue(h.get("cloudfront-viewer-city")),
      timezone: decodeHeaderValue(h.get("cloudfront-viewer-time-zone")),
      latitude: parseFloatOrNull(h.get("cloudfront-viewer-latitude")),
      longitude: parseFloatOrNull(h.get("cloudfront-viewer-longitude")),
      isp: null,
      isProxyOrHosting: null,
      geoSource: "cloudfront",
    }
  }

  const cfCountry = decodeHeaderValue(h.get("cf-ipcountry"))
  if (cfCountry && cfCountry.toUpperCase() !== "XX" && cfCountry.toUpperCase() !== "T1") {
    return {
      countryCode: cfCountry.toUpperCase().slice(0, 8),
      countryName: null,
      region: decodeHeaderValue(h.get("cf-region")),
      city: decodeHeaderValue(h.get("cf-ipcity")),
      timezone: decodeHeaderValue(h.get("cf-timezone")),
      latitude: parseFloatOrNull(h.get("cf-iplatitude")),
      longitude: parseFloatOrNull(h.get("cf-iplongitude")),
      isp: null,
      isProxyOrHosting: null,
      geoSource: "cloudflare",
    }
  }

  if (isPrivateOrLocalIp(ipAddress)) {
    return {
      countryCode: "LOCAL",
      countryName: "Localhost / Private Network",
      region: null,
      city: "Localhost",
      timezone: null,
      latitude: null,
      longitude: null,
      isp: "Local Network",
      isProxyOrHosting: false,
      geoSource: "private-ip",
    }
  }

  return null
}

async function lookupGeoByIp(ipAddress: string): Promise<ParsedGeo | null> {
  if (!ipAddress || isPrivateOrLocalIp(ipAddress)) return null

  const cached = getCachedGeo(ipAddress)
  if (cached) return cached

  // Primary: ipwho.is (HTTPS, free, includes connection/ISP)
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ipAddress)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    })
    if (res.ok) {
      const data = await res.json().catch(() => null)
      if (data && data.success !== false && data.country_code) {
        const ispName: string | null = data.connection?.isp || data.connection?.org || null
        const hostingGuess =
          typeof data.security?.hosting === "boolean" || typeof data.security?.vpn === "boolean" || typeof data.security?.proxy === "boolean"
            ? Boolean(data.security?.hosting || data.security?.vpn || data.security?.proxy)
            : ispName
              ? HOSTING_ISP_KEYWORDS.test(ispName)
              : null

        const parsed: ParsedGeo = {
          countryCode: String(data.country_code).toUpperCase().slice(0, 8),
          countryName: data.country || null,
          region: data.region || null,
          city: data.city || null,
          timezone: data.timezone?.id || null,
          latitude: typeof data.latitude === "number" ? data.latitude : null,
          longitude: typeof data.longitude === "number" ? data.longitude : null,
          isp: ispName,
          isProxyOrHosting: hostingGuess,
          geoSource: "ipwho.is",
        }
        setCachedGeo(ipAddress, parsed)
        return parsed
      }
    }
  } catch {
    // Fallback below
  }

  // Fallback: get.geojs.io (HTTPS, free)
  try {
    const res = await fetch(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ipAddress)}.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    })
    if (res.ok) {
      const data = await res.json().catch(() => null)
      if (data && (data.country_code || data.country)) {
        const ispName: string | null = data.organization_name || data.organization || null
        const parsed: ParsedGeo = {
          countryCode: data.country_code ? String(data.country_code).toUpperCase().slice(0, 8) : null,
          countryName: data.country || null,
          region: data.region || null,
          city: data.city || null,
          timezone: data.timezone || null,
          latitude: parseFloatOrNull(data.latitude ? String(data.latitude) : null),
          longitude: parseFloatOrNull(data.longitude ? String(data.longitude) : null),
          isp: ispName,
          isProxyOrHosting: ispName ? HOSTING_ISP_KEYWORDS.test(ispName) : null,
          geoSource: "geojs",
        }
        setCachedGeo(ipAddress, parsed)
        return parsed
      }
    }
  } catch {
    // Ignore geo lookup failure cleanly
  }

  return null
}

function checkHasValidMobileToken(request: Request): boolean {
  const expected = process.env.MOBILE_APP_SECRET?.trim()
  if (!expected) return false
  const provided =
    request.headers.get("x-meeem-app-token")?.trim() ||
    request.headers.get("x-app-key")?.trim() ||
    request.headers.get("x-api-key")?.trim() ||
    ""
  if (!provided || provided.length !== expected.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
  } catch {
    return false
  }
}

function parseUserAgentDetails(ua: string | null, platformHint?: string | null): {
  browserOrClient: string
  osName: string
  deviceType: string
  isScriptUa: boolean
  isMobileAppUa: boolean
} {
  const raw = (ua || "").trim()
  const lower = raw.toLowerCase()
  const isScriptUa = !raw || SCRIPT_UA_REGEX.test(lower)
  const isMobileAppUa = !isScriptUa && MOBILE_APP_UA_REGEX.test(lower)

  // Client / Browser detection
  let browserOrClient = "Unknown"
  if (!raw) browserOrClient = "Empty User-Agent"
  else if (lower.includes("postmanruntime")) browserOrClient = "Postman"
  else if (lower.includes("insomnia")) browserOrClient = "Insomnia"
  else if (lower.includes("curl/")) browserOrClient = "curl"
  else if (lower.includes("python-requests") || lower.includes("python-urllib") || lower.includes("httpx") || lower.includes("aiohttp")) browserOrClient = "Python Script"
  else if (lower.includes("go-http-client")) browserOrClient = "Go HTTP Client"
  else if (lower.includes("axios") || lower.includes("node-fetch") || lower.includes("undici")) browserOrClient = "Node.js Script"
  else if (lower.includes("wget/")) browserOrClient = "wget"
  else if (lower.includes("dart/") || lower.includes("flutter")) browserOrClient = "Flutter / Dart"
  else if (lower.includes("okhttp") || lower.includes("dalvik")) browserOrClient = "Android Native (OkHttp)"
  else if (lower.includes("cfnetwork") || lower.includes("darwin")) browserOrClient = "iOS Native (CFNetwork)"
  else if (lower.includes("edg/") || lower.includes("edga/") || lower.includes("edgios/")) browserOrClient = "Edge"
  else if (lower.includes("opr/") || lower.includes("opera")) browserOrClient = "Opera"
  else if (lower.includes("samsungbrowser")) browserOrClient = "Samsung Internet"
  else if (lower.includes("firefox") || lower.includes("fxios")) browserOrClient = "Firefox"
  else if (lower.includes("chrome") || lower.includes("crios")) browserOrClient = "Chrome"
  else if (lower.includes("safari")) browserOrClient = "Safari"
  else browserOrClient = raw.slice(0, 48)

  // OS detection
  let osName = "Unknown"
  const platLower = (platformHint || "").toLowerCase()
  if (lower.includes("android") || lower.includes("dalvik") || lower.includes("okhttp") || platLower === "android") {
    osName = "Android"
  } else if (lower.includes("iphone") || lower.includes("ipad") || lower.includes("ios") || lower.includes("cfnetwork") || lower.includes("darwin") || platLower === "ios") {
    osName = "iOS"
  } else if (lower.includes("windows")) {
    osName = "Windows"
  } else if (lower.includes("mac os") || lower.includes("macintosh")) {
    osName = "macOS"
  } else if (lower.includes("linux") || lower.includes("x11")) {
    osName = "Linux"
  } else if (isScriptUa) {
    osName = "CLI / Script"
  }

  // Device Type
  let deviceType = "Unknown"
  if (isScriptUa) {
    deviceType = "API / Bot"
  } else if (isMobileAppUa || platLower === "android" || platLower === "ios") {
    deviceType = osName === "iOS" ? "iOS App" : osName === "Android" ? "Android App" : "Mobile App"
  } else if (lower.includes("ipad") || lower.includes("tablet")) {
    deviceType = "Tablet"
  } else if (lower.includes("mobile") || lower.includes("iphone") || lower.includes("android")) {
    deviceType = "Mobile Browser"
  } else if (lower.includes("mozilla/5.0")) {
    deviceType = "Desktop Browser"
  }

  return { browserOrClient, osName, deviceType, isScriptUa, isMobileAppUa }
}

function classifySourceChannel(opts: {
  explicitChannel?: RegistrationChannel
  channelHint?: "WEB" | "MOBILE"
  hasMobileToken: boolean
  turnstilePresent: boolean
  origin: string | null
  referer: string | null
  platformHint?: string | null
  deviceId?: string | null
  uaInfo: ReturnType<typeof parseUserAgentDetails>
}): { sourceChannel: RegistrationChannel; clientHint: string } {
  const { explicitChannel, channelHint, hasMobileToken, turnstilePresent, origin, referer, platformHint, deviceId, uaInfo } = opts

  if (explicitChannel === "WEB_OAUTH") {
    return { sourceChannel: "WEB_OAUTH", clientHint: `Web OAuth (${uaInfo.browserOrClient})` }
  }
  if (explicitChannel === "MOBILE_SOCIAL") {
    return { sourceChannel: "MOBILE_SOCIAL", clientHint: hasMobileToken ? "Mobile Social (Verified Token)" : "Mobile Social" }
  }

  if (channelHint === "MOBILE") {
    if (uaInfo.isScriptUa) {
      return { sourceChannel: "API_SCRIPT", clientHint: `${uaInfo.browserOrClient} -> Mobile API` }
    }
    if (hasMobileToken) {
      return { sourceChannel: "MOBILE_APP", clientHint: "Mobile App (Verified Token)" }
    }
    if (uaInfo.isMobileAppUa || platformHint || deviceId) {
      return { sourceChannel: "MOBILE_APP", clientHint: "Mobile App (Legacy / No Token)" }
    }
    return { sourceChannel: "API_SCRIPT", clientHint: `${uaInfo.browserOrClient} -> Direct Mobile API` }
  }

  // WEB channel (/api/*)
  if (uaInfo.isScriptUa || uaInfo.deviceType === "API / Bot") {
    return { sourceChannel: "API_SCRIPT", clientHint: `${uaInfo.browserOrClient} -> Web API` }
  }

  return { sourceChannel: "WEB", clientHint: `Web Browser (${uaInfo.browserOrClient})` }
}

export function classifyRegistrationOutcome(
  statusCode: number,
  resBody: Record<string, any> | null
): { status: RegistrationOutcomeStatus; blockReason: string | null; errorMessage: string | null } {
  const errMsg =
    typeof resBody?.error === "string"
      ? resBody.error
      : typeof resBody?.message === "string" && statusCode >= 400
        ? resBody.message
        : null

  if (statusCode >= 200 && statusCode < 300) {
    return { status: "SUCCESS", blockReason: null, errorMessage: null }
  }

  const lower = (errMsg || "").toLowerCase()

  if (statusCode === 401) {
    return {
      status: "BLOCKED",
      blockReason: lower.includes("token") || lower.includes("mobile client") ? "INVALID_MOBILE_TOKEN" : "UNAUTHORIZED",
      errorMessage: errMsg,
    }
  }

  if (statusCode === 403) {
    if (lower.includes("admin registration is disabled")) {
      return { status: "BLOCKED", blockReason: "ADMIN_DISABLED", errorMessage: errMsg }
    }
    return { status: "BLOCKED", blockReason: "TURNSTILE_FAILED", errorMessage: errMsg }
  }

  if (statusCode === 429) {
    if (lower.includes("from your ip")) {
      return { status: "BLOCKED", blockReason: "RATE_LIMIT_IP", errorMessage: errMsg }
    }
    if (lower.includes("high registration traffic")) {
      return { status: "BLOCKED", blockReason: "RATE_LIMIT_GLOBAL", errorMessage: errMsg }
    }
    if (lower.includes("with this name")) {
      return { status: "BLOCKED", blockReason: "RATE_LIMIT_NAME", errorMessage: errMsg }
    }
    return { status: "BLOCKED", blockReason: "RATE_LIMIT_PHONE", errorMessage: errMsg }
  }

  if (statusCode >= 400 && statusCode < 500) {
    if (lower.includes("only supported for sierra leone") || lower.includes("country code") || lower.includes("country prefix")) {
      return { status: "BLOCKED", blockReason: "COUNTRY_NOT_ALLOWED", errorMessage: errMsg }
    }
    if (lower.includes("disposable") || lower.includes("temporary email")) {
      return { status: "BLOCKED", blockReason: "DISPOSABLE_EMAIL", errorMessage: errMsg }
    }
    if (lower.includes("restricted term") || lower.includes("disallowed")) {
      return { status: "BLOCKED", blockReason: "DISALLOWED_NAME", errorMessage: errMsg }
    }
    if (lower.includes("already registered") || lower.includes("already exists")) {
      if (lower.includes("email") && !lower.includes("mobile") && !lower.includes("phone")) {
        return { status: "FAILED", blockReason: "DUPLICATE_EMAIL", errorMessage: errMsg }
      }
      if (lower.includes("mobile") || lower.includes("phone")) {
        return { status: "FAILED", blockReason: "DUPLICATE_PHONE", errorMessage: errMsg }
      }
      return { status: "FAILED", blockReason: "DUPLICATE_ACCOUNT", errorMessage: errMsg }
    }
    return { status: "FAILED", blockReason: "VALIDATION_ERROR", errorMessage: errMsg }
  }

  return {
    status: "FAILED",
    blockReason: "SERVER_ERROR",
    errorMessage: errMsg || "Internal server error",
  }
}

function scheduleBackgroundGeoEnrichment(logId: string, ipAddress: string, needsGeo: boolean): void {
  if (!needsGeo || isPrivateOrLocalIp(ipAddress)) return

  const task = async () => {
    try {
      const geo = await lookupGeoByIp(ipAddress)
      if (!geo) return
      await prisma.registrationLog.update({
        where: { id: logId },
        data: {
          countryCode: geo.countryCode,
          countryName: geo.countryName,
          region: geo.region,
          city: geo.city,
          timezone: geo.timezone,
          latitude: geo.latitude,
          longitude: geo.longitude,
          isp: geo.isp,
          isProxyOrHosting: geo.isProxyOrHosting,
          geoSource: geo.geoSource,
        },
      })
    } catch {
      // Non-critical background enrichment
    }
  }

  try {
    after(task)
  } catch {
    void task()
  }
}

/**
 * Persists a single registration attempt log (success, blocked bot, or validation failure)
 * without ever throwing or blocking registration responses.
 */
export async function recordRegistrationLog(input: DirectRegistrationLogInput): Promise<void> {
  try {
    const { request } = input
    const ipAddress = getClientIp(request)
    const rawUserAgent = request.headers.get("user-agent")?.trim() || null
    const origin = request.headers.get("origin")?.trim() || null
    const referer = request.headers.get("referer")?.trim() || null
    const acceptLanguage = request.headers.get("accept-language")?.trim()?.slice(0, 120) || null

    const h = request.headers
    const forwardedParts = [
      h.get("cf-connecting-ip"),
      h.get("cloudfront-viewer-address"),
      h.get("x-real-ip"),
      h.get("x-forwarded-for"),
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim())
    const forwardedFor = forwardedParts.length > 0 ? forwardedParts.join(" | ").slice(0, 500) : null

    const hasMobileToken = checkHasValidMobileToken(request)
    const turnstilePresent = Boolean(
      input.turnstilePresent ||
        h.get("cf-turnstile-response")?.trim() ||
        h.get("x-turnstile-token")?.trim()
    )

    const uaInfo = parseUserAgentDetails(rawUserAgent, input.platform)
    const { sourceChannel, clientHint } = classifySourceChannel({
      explicitChannel: input.explicitChannel,
      channelHint: input.channelHint,
      hasMobileToken,
      turnstilePresent,
      origin,
      referer,
      platformHint: input.platform,
      deviceId: input.deviceId,
      uaInfo,
    })

    const headerGeo = extractHeaderGeo(request, ipAddress)
    const cachedGeo = !headerGeo ? getCachedGeo(ipAddress) : null
    const initialGeo = headerGeo || cachedGeo

    const row = await prisma.registrationLog.create({
      data: {
        userId: input.userId || null,
        panelRole: input.panelRole ?? null,
        endpoint: input.endpoint,
        httpMethod: request.method || "POST",
        sourceChannel,
        clientHint,
        status: input.status,
        statusCode: input.statusCode,
        blockReason: input.blockReason || null,
        errorMessage: input.errorMessage ? input.errorMessage.slice(0, 500) : null,
        attemptedName: input.attemptedName ? input.attemptedName.trim().slice(0, 120) : null,
        attemptedEmail: input.attemptedEmail ? input.attemptedEmail.trim().toLowerCase().slice(0, 160) : null,
        attemptedPhone: input.attemptedPhone ? input.attemptedPhone.trim().slice(0, 40) : null,
        phoneCountryCode: input.phoneCountryCode ? input.phoneCountryCode.trim().slice(0, 16) : null,
        provider: input.provider || null,
        ipAddress,
        forwardedFor,
        userAgent: rawUserAgent ? rawUserAgent.slice(0, 600) : null,
        deviceType: uaInfo.deviceType,
        osName: uaInfo.osName,
        browserOrClient: uaInfo.browserOrClient,
        origin: origin ? origin.slice(0, 200) : null,
        referer: referer ? referer.slice(0, 400) : null,
        acceptLanguage,
        deviceId: input.deviceId ? input.deviceId.trim().slice(0, 120) : null,
        platform: input.platform ? input.platform.trim().slice(0, 40) : null,
        appVersion: input.appVersion ? input.appVersion.trim().slice(0, 40) : null,
        hasMobileToken,
        turnstilePresent,
        countryCode: initialGeo?.countryCode ?? null,
        countryName: initialGeo?.countryName ?? null,
        region: initialGeo?.region ?? null,
        city: initialGeo?.city ?? null,
        timezone: initialGeo?.timezone ?? null,
        latitude: initialGeo?.latitude ?? null,
        longitude: initialGeo?.longitude ?? null,
        isp: initialGeo?.isp ?? null,
        isProxyOrHosting: initialGeo?.isProxyOrHosting ?? null,
        geoSource: initialGeo?.geoSource ?? (isPrivateOrLocalIp(ipAddress) ? "private-ip" : "pending"),
        metadata: input.metadata ?? undefined,
      },
      select: { id: true },
    })

    // Enrich ISP + missing city/country asynchronously via Next.js after()
    const needsGeo =
      !initialGeo ||
      (!initialGeo.city && !isPrivateOrLocalIp(ipAddress)) ||
      (!initialGeo.isp && !isPrivateOrLocalIp(ipAddress))
    scheduleBackgroundGeoEnrichment(row.id, ipAddress, needsGeo)
  } catch (err) {
    console.warn("[RegistrationLog] Non-fatal error while recording log:", err)
  }
}

/**
 * Wraps any registration route handler (`POST`) transparently:
 * preserves request/response 100% identically while capturing all outcomes
 * (SUCCESS, BLOCKED, FAILED) into `registration_logs`.
 */
export async function withRegistrationLogging<T extends Response>(
  request: Request,
  meta: RegistrationLogMeta,
  handler: (req: Request) => Promise<T>
): Promise<T> {
  let reqBody: Record<string, any> | null = null
  try {
    reqBody = await request.clone().json().catch(() => null)
  } catch {
    reqBody = null
  }

  let response: T
  try {
    response = await handler(request)
  } catch (err: any) {
    await recordRegistrationLog({
      request,
      endpoint: meta.endpoint,
      panelRole: meta.panelRole ?? null,
      channelHint: meta.channelHint,
      explicitChannel: meta.explicitChannel,
      status: "FAILED",
      statusCode: 500,
      blockReason: "SERVER_ERROR",
      errorMessage: err?.message || "Unhandled exception in registration handler",
      attemptedName: typeof reqBody?.name === "string" ? reqBody.name : null,
      attemptedEmail: typeof reqBody?.email === "string" ? reqBody.email : null,
      attemptedPhone: typeof reqBody?.phone === "string" ? reqBody.phone : null,
      phoneCountryCode: typeof reqBody?.phoneCountryCode === "string" ? reqBody.phoneCountryCode : null,
      deviceId: typeof reqBody?.deviceId === "string" ? reqBody.deviceId : request.headers.get("x-device-id"),
      platform: typeof reqBody?.platform === "string" ? reqBody.platform : request.headers.get("x-platform"),
      appVersion: typeof reqBody?.appVersion === "string" ? reqBody.appVersion : request.headers.get("x-app-version"),
      turnstilePresent: Boolean(reqBody?.turnstileToken || reqBody?.["cf-turnstile-response"]),
    })
    throw err
  }

  try {
    const resBody = await response.clone().json().catch(() => null)
    const statusCode = response.status || 200
    const outcome = classifyRegistrationOutcome(statusCode, resBody)

    let resolvedUserId: string | null =
      (typeof resBody?.userId === "string" && resBody.userId) ||
      (typeof resBody?.data?.userId === "string" && resBody.data.userId) ||
      null

    const resPhone =
      (typeof resBody?.phone === "string" && resBody.phone) ||
      (typeof resBody?.data?.phone === "string" && resBody.data.phone) ||
      (typeof reqBody?.phone === "string" ? reqBody.phone : null)

    const resEmail =
      (typeof resBody?.email === "string" && resBody.email) ||
      (typeof resBody?.data?.email === "string" && resBody.data.email) ||
      (typeof reqBody?.email === "string" ? reqBody.email : null)

    // Fallback lookup for routes (e.g. web rider registration) that succeed without echoing userId in JSON
    if (outcome.status === "SUCCESS" && !resolvedUserId && (resEmail || resPhone)) {
      try {
        const matched = await prisma.user.findFirst({
          where: {
            ...(meta.panelRole ? { role: meta.panelRole } : {}),
            ...(resEmail ? { email: resEmail.trim().toLowerCase() } : resPhone ? { phone: resPhone.trim() } : {}),
          },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
        resolvedUserId = matched?.id ?? null
      } catch {
        // Ignore non-critical lookup error
      }
    }

    await recordRegistrationLog({
      request,
      endpoint: meta.endpoint,
      panelRole: meta.panelRole ?? null,
      channelHint: meta.channelHint,
      explicitChannel: meta.explicitChannel,
      status: outcome.status,
      statusCode,
      blockReason: outcome.blockReason,
      errorMessage: outcome.errorMessage,
      userId: resolvedUserId,
      attemptedName: typeof reqBody?.name === "string" ? reqBody.name : null,
      attemptedEmail: resEmail,
      attemptedPhone: resPhone,
      phoneCountryCode: typeof reqBody?.phoneCountryCode === "string" ? reqBody.phoneCountryCode : null,
      provider: meta.provider || null,
      deviceId: typeof reqBody?.deviceId === "string" ? reqBody.deviceId : request.headers.get("x-device-id"),
      platform: typeof reqBody?.platform === "string" ? reqBody.platform : request.headers.get("x-platform"),
      appVersion: typeof reqBody?.appVersion === "string" ? reqBody.appVersion : request.headers.get("x-app-version"),
      turnstilePresent: Boolean(reqBody?.turnstileToken || reqBody?.["cf-turnstile-response"]),
    })
  } catch (logErr) {
    console.warn("[withRegistrationLogging] Non-fatal post-response logging error:", logErr)
  }

  return response
}
