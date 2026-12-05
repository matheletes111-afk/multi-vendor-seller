import crypto from "crypto"
import { isIP } from "net"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

// In-memory fallback in case of transient database connection issues
interface MemoryRateLimitRecord {
  timestamps: number[]
}
const memoryFallbackStore = new Map<string, MemoryRateLimitRecord>()

function stripViewerPort(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    return closeIdx !== -1 ? trimmed.slice(1, closeIdx) : trimmed
  }
  if (isIP(trimmed) === 4) {
    return trimmed
  }
  const lastColon = trimmed.lastIndexOf(":")
  if (lastColon !== -1) {
    const candidateIp = trimmed.slice(0, lastColon)
    const maybePort = trimmed.slice(lastColon + 1)
    if (/^\d{1,5}$/.test(maybePort) && isIP(candidateIp) !== 0) {
      return candidateIp
    }
  }
  return trimmed
}

/**
 * Extracts client IP while preventing trivial header spoofing.
 * - Trusts `cf-connecting-ip` / `true-client-ip` ONLY when `cf-ray` confirms Cloudflare edge.
 * - Prefers AWS CloudFront `cloudfront-viewer-address` on AWS Amplify deployments.
 * - Falls back to `x-real-ip` or `x-forwarded-for`.
 */
export function getClientIp(request: Request): string {
  const hasCloudflareEdge = Boolean(request.headers.get("cf-ray")?.trim())
  if (hasCloudflareEdge) {
    const cfIp = request.headers.get("cf-connecting-ip")?.trim()
    if (cfIp && isValidIp(cfIp)) return cfIp

    const trueClientIp = request.headers.get("true-client-ip")?.trim()
    if (trueClientIp && isValidIp(trueClientIp)) return trueClientIp
  }

  const cfViewerAddr = request.headers.get("cloudfront-viewer-address")?.trim()
  if (cfViewerAddr) {
    const viewerIp = stripViewerPort(cfViewerAddr)
    if (isValidIp(viewerIp)) return viewerIp
  }

  const realIp = request.headers.get("x-real-ip")?.trim()
  if (realIp && isValidIp(realIp)) return realIp

  const forwarded = request.headers.get("x-forwarded-for")
  if (forwarded) {
    const ips = forwarded
      .split(",")
      .map((s) => s.trim())
      .filter((s) => isValidIp(s))
    if (ips.length > 0) return ips[0]
  }

  return "127.0.0.1"
}

function isValidIp(ip: string): boolean {
  return isIP(ip.trim()) !== 0
}

export interface RateLimitOptions {
  maxRequests?: number
  windowSeconds?: number
  action?: string
}

export interface RateLimitResult {
  allowed: boolean
  clientIp: string
  remaining: number
  response?: NextResponse
}

/**
 * Atomic PostgreSQL counter on `security_rate_limits` with automatic in-memory fallback.
 * Shared across IP limits, phone cooldowns/daily caps, global burst caps, and name-burst guards.
 */
export async function consumeRateLimitBucket({
  idPrefix,
  key,
  maxRequests,
  windowSeconds,
  errorMessage,
}: {
  idPrefix: string
  key: string
  maxRequests: number
  windowSeconds: number
  errorMessage: (retryAfterSec: number) => string
}): Promise<{ allowed: boolean; points: number; retryAfterSec: number; error?: string; response?: NextResponse }> {
  const now = Date.now()

  try {
    const safeSuffix = key.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 120)
    const id = `${idPrefix}_${safeSuffix}`
    const expireAt = new Date(now + windowSeconds * 1000)

    const rows: Array<{ points: number; expireAt: Date }> = await prisma.$queryRawUnsafe(
      `
      INSERT INTO "security_rate_limits" ("id", "key", "points", "expireAt", "createdAt", "updatedAt")
      VALUES ($1, $2, 1, $3, NOW(), NOW())
      ON CONFLICT ("key") DO UPDATE
      SET
        "points" = CASE
          WHEN "security_rate_limits"."expireAt" < NOW() THEN 1
          ELSE "security_rate_limits"."points" + 1
        END,
        "expireAt" = CASE
          WHEN "security_rate_limits"."expireAt" < NOW() THEN $3
          ELSE "security_rate_limits"."expireAt"
        END,
        "updatedAt" = NOW()
      RETURNING "points", "expireAt";
      `,
      id,
      key,
      expireAt
    )

    if (rows && rows.length > 0) {
      const points = Number(rows[0].points)
      const resetTimeSec = Math.max(1, Math.ceil((new Date(rows[0].expireAt).getTime() - now) / 1000))

      if (points > maxRequests) {
        const msg = errorMessage(resetTimeSec)
        return {
          allowed: false,
          points,
          retryAfterSec: resetTimeSec,
          error: msg,
          response: NextResponse.json(
            {
              success: false,
              error: msg,
              retryAfter: resetTimeSec,
            },
            {
              status: 429,
              headers: { "Retry-After": String(resetTimeSec) },
            }
          ),
        }
      }

      return { allowed: true, points, retryAfterSec: resetTimeSec }
    }
  } catch (dbError) {
    console.warn(`[RateLimit:${idPrefix}] DB check failed, using in-memory fallback:`, dbError)
  }

  // Fallback: In-memory sliding window
  const windowMs = windowSeconds * 1000
  let mem = memoryFallbackStore.get(key)
  if (!mem) {
    mem = { timestamps: [] }
    memoryFallbackStore.set(key, mem)
  }
  const cutoff = now - windowMs
  mem.timestamps = mem.timestamps.filter((t) => t > cutoff)

  if (mem.timestamps.length >= maxRequests) {
    const waitSec = Math.max(1, Math.ceil((mem.timestamps[0] + windowMs - now) / 1000))
    const msg = errorMessage(waitSec)
    return {
      allowed: false,
      points: mem.timestamps.length + 1,
      retryAfterSec: waitSec,
      error: msg,
      response: NextResponse.json(
        {
          success: false,
          error: msg,
          retryAfter: waitSec,
        },
        { status: 429, headers: { "Retry-After": String(waitSec) } }
      ),
    }
  }

  mem.timestamps.push(now)
  return { allowed: true, points: mem.timestamps.length, retryAfterSec: windowSeconds }
}

/** Checks and increments the per-IP rate limit using PostgreSQL `security_rate_limits`. */
export async function checkIpRateLimit(
  request: Request,
  options: RateLimitOptions = {}
): Promise<RateLimitResult> {
  const maxRequests = options.maxRequests ?? 3
  const windowSeconds = options.windowSeconds ?? 60
  const action = options.action ?? "otp"
  const clientIp = getClientIp(request)
  const key = `ip:${action}:${clientIp}`

  const res = await consumeRateLimitBucket({
    idPrefix: "ip",
    key,
    maxRequests,
    windowSeconds,
    errorMessage: (waitSec) =>
      `Too many requests from your IP. Please wait ${waitSec} seconds before trying again.`,
  })

  return {
    allowed: res.allowed,
    clientIp,
    remaining: res.allowed ? Math.max(0, maxRequests - res.points) : 0,
    response: res.response,
  }
}

/**
 * Global distributed-bot circuit breaker across ALL IPs combined.
 * Blocks proxy/botnet floods (e.g. 1,000+ rotating IPs hitting registration at once).
 */
export async function checkGlobalBurstLimit({
  action,
  maxRequests,
  windowSeconds,
}: {
  action: string
  maxRequests: number
  windowSeconds: number
}): Promise<{ allowed: boolean; response?: NextResponse }> {
  const res = await consumeRateLimitBucket({
    idPrefix: "glb",
    key: `global:${action}:${windowSeconds}s`,
    maxRequests,
    windowSeconds,
    errorMessage: (waitSec) =>
      `High registration traffic detected. Please wait ${waitSec} seconds and try again.`,
  })
  return { allowed: res.allowed, response: res.response }
}

/**
 * Blocks repeated automated registrations using the exact same display name (e.g. "Kala SMS", "Larry Bennett")
 * across rotating proxy IPs.
 */
export async function checkRegistrationNameBurst(
  rawName: string | null | undefined,
  maxAttempts: number = 4,
  windowSeconds: number = 900
): Promise<{ allowed: boolean; response?: NextResponse }> {
  if (!rawName || typeof rawName !== "string") return { allowed: true }
  const normalized = rawName.trim().toLowerCase().replace(/\s+/g, " ")
  if (normalized.length < 2) return { allowed: true }

  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 24)
  const res = await consumeRateLimitBucket({
    idPrefix: "rname",
    key: `reg_name:${hash}`,
    maxRequests: maxAttempts,
    windowSeconds,
    errorMessage: () =>
      "Too many registration attempts with this name. Please wait a few minutes before trying again.",
  })
  return { allowed: res.allowed, response: res.response }
}
