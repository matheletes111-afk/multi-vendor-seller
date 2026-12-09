import { after } from "next/server"
import {
  ActivityActorGroup,
  ActivityCategory,
  ActivityChannel,
  ActivityStatus,
  Prisma,
  UserRole,
} from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getClientIp } from "@/lib/ip-rate-limit"

const SENSITIVE_KEY_PATTERN =
  /pin|password|secret|apikey|api_key|authorization|privatekey|private_key|token|otp|cvv|cvc|cardnumber|card_number|jws/i

const MAX_JSON_DEPTH = 5
const MAX_STRING_LENGTH = 2000

const MOBILE_APP_UA_REGEX = /dart\/|flutter|okhttp|cfnetwork|dalvik|reactnative|expo\/|meeem/i
const SCRIPT_UA_REGEX =
  /postmanruntime|curl\/|python-requests|python-urllib|aiohttp|httpx|go-http-client|insomnia|httpie|axios\/|node-fetch|undici|wget\//i

export function sanitizeActivityDetails(
  value: unknown,
  depth = 0
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (value === undefined) return undefined
  if (value === null) return Prisma.JsonNull
  if (depth >= MAX_JSON_DEPTH) return "[TRUNCATED_DEPTH]"

  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`
      : value
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return Number.isFinite(value) || typeof value === "boolean" ? value : String(value)
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => {
      const sanitized = sanitizeActivityDetails(item, depth + 1)
      return sanitized === undefined ? null : sanitized
    }) as Prisma.InputJsonValue
  }
  if (typeof value === "object") {
    const out: Record<string, Prisma.InputJsonValue | null> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "***REDACTED***"
        continue
      }
      const sanitized = sanitizeActivityDetails(val, depth + 1)
      if (sanitized !== undefined) {
        out[key] = sanitized === Prisma.JsonNull ? null : (sanitized as Prisma.InputJsonValue)
      }
    }
    return out as Prisma.InputJsonValue
  }
  return String(value)
}

export function resolveActorGroupFromRole(role?: UserRole | string | null): ActivityActorGroup {
  switch (role) {
    case UserRole.CUSTOMER:
      return ActivityActorGroup.CUSTOMER
    case UserRole.SELLER_PRODUCT:
    case UserRole.SELLER_SERVICE:
    case UserRole.SELLER_HOTEL:
    case UserRole.SELLER_RESTAURANT:
      return ActivityActorGroup.PARTNER
    case UserRole.RIDER:
      return ActivityActorGroup.RIDER
    case UserRole.ADMIN:
      return ActivityActorGroup.ADMIN
    default:
      return ActivityActorGroup.SYSTEM
  }
}

export function resolvePartnerSectorFromRole(role?: UserRole | string | null): string | null {
  switch (role) {
    case UserRole.SELLER_PRODUCT:
      return "PRODUCT"
    case UserRole.SELLER_SERVICE:
      return "SERVICE"
    case UserRole.SELLER_HOTEL:
      return "HOTEL"
    case UserRole.SELLER_RESTAURANT:
      return "RESTAURANT"
    case UserRole.RIDER:
      return "RIDER"
    default:
      return null
  }
}

function parseUaSummary(ua: string | null): {
  browserOrClient: string
  osName: string
  deviceType: string
  isMobileUa: boolean
} {
  const raw = (ua || "").trim()
  const lower = raw.toLowerCase()
  const isScript = !raw || SCRIPT_UA_REGEX.test(lower)
  const isMobileUa = !isScript && MOBILE_APP_UA_REGEX.test(lower)

  let browserOrClient = "Unknown"
  if (!raw) browserOrClient = "Server / Unknown"
  else if (lower.includes("dart/") || lower.includes("flutter")) browserOrClient = "Flutter / Dart"
  else if (lower.includes("okhttp") || lower.includes("dalvik")) browserOrClient = "Android App"
  else if (lower.includes("cfnetwork") || lower.includes("darwin")) browserOrClient = "iOS App"
  else if (lower.includes("edg/")) browserOrClient = "Edge"
  else if (lower.includes("firefox")) browserOrClient = "Firefox"
  else if (lower.includes("chrome") || lower.includes("crios")) browserOrClient = "Chrome"
  else if (lower.includes("safari")) browserOrClient = "Safari"
  else if (isScript) browserOrClient = raw.slice(0, 32)
  else browserOrClient = raw.slice(0, 48)

  let osName = "Unknown"
  if (lower.includes("android") || lower.includes("okhttp") || lower.includes("dalvik")) osName = "Android"
  else if (lower.includes("iphone") || lower.includes("ipad") || lower.includes("ios") || lower.includes("cfnetwork") || lower.includes("darwin")) osName = "iOS"
  else if (lower.includes("windows")) osName = "Windows"
  else if (lower.includes("mac os") || lower.includes("macintosh")) osName = "macOS"
  else if (lower.includes("linux") || lower.includes("x11")) osName = "Linux"

  let deviceType = "Unknown"
  if (isScript) deviceType = "API Client"
  else if (isMobileUa) deviceType = osName === "iOS" ? "iOS App" : osName === "Android" ? "Android App" : "Mobile App"
  else if (lower.includes("ipad") || lower.includes("tablet")) deviceType = "Tablet"
  else if (lower.includes("mobile") || lower.includes("iphone") || lower.includes("android")) deviceType = "Mobile Browser"
  else if (lower.includes("mozilla/5.0")) deviceType = "Desktop Browser"

  return { browserOrClient, osName, deviceType, isMobileUa }
}

export function extractActivityRequestMeta(
  request?: Request | null,
  explicitChannel?: ActivityChannel
): {
  channel: ActivityChannel
  sourceEndpoint: string | null
  ipAddress: string | null
  userAgent: string | null
  deviceType: string | null
  osName: string | null
  browserOrClient: string | null
} {
  if (!request) {
    return {
      channel: explicitChannel ?? ActivityChannel.SYSTEM,
      sourceEndpoint: null,
      ipAddress: null,
      userAgent: null,
      deviceType: null,
      osName: null,
      browserOrClient: null,
    }
  }

  let pathname: string | null = null
  try {
    pathname = new URL(request.url).pathname
  } catch {
    pathname = null
  }

  const userAgent = request.headers.get("user-agent")?.trim().slice(0, 500) || null
  const uaInfo = parseUaSummary(userAgent)
  const ipAddress = getClientIp(request)

  let channel = explicitChannel
  if (!channel) {
    if (pathname?.startsWith("/mobileapi/")) {
      channel = ActivityChannel.MOBILE_APP
    } else if (pathname?.startsWith("/api/admin/") || pathname?.startsWith("/api/backoffice/")) {
      channel = ActivityChannel.ADMIN_PANEL
    } else if (
      uaInfo.isMobileUa ||
      Boolean(request.headers.get("x-meeem-app-token")) ||
      request.headers.get("authorization")?.startsWith("Bearer ")
    ) {
      channel = ActivityChannel.MOBILE_APP
    } else {
      channel = ActivityChannel.WEB
    }
  }

  return {
    channel,
    sourceEndpoint: pathname ? pathname.slice(0, 180) : null,
    ipAddress,
    userAgent,
    deviceType: uaInfo.deviceType,
    osName: uaInfo.osName,
    browserOrClient: uaInfo.browserOrClient,
  }
}

export interface LogActivityEventInput {
  request?: Request | null
  actorGroup?: ActivityActorGroup
  actorRole?: UserRole | null
  actorUserId?: string | null
  actorName?: string | null
  actorEmail?: string | null
  actorPhone?: string | null

  partnerSector?: string | null
  partnerId?: string | null
  partnerDisplayName?: string | null

  category: ActivityCategory
  action: string
  status?: ActivityStatus
  channel?: ActivityChannel
  sourceEndpoint?: string | null

  entityType?: string | null
  entityId?: string | null
  entityRef?: string | null

  summary: string
  rating?: number | null
  details?: unknown
  createdAt?: Date
}

async function resolveActorSnapshotIfMissing(input: LogActivityEventInput): Promise<{
  actorName: string | null
  actorEmail: string | null
  actorPhone: string | null
  actorRole: UserRole | null
}> {
  if (!input.actorUserId || (input.actorName && (input.actorEmail || input.actorPhone) && input.actorRole)) {
    return {
      actorName: input.actorName ?? null,
      actorEmail: input.actorEmail ?? null,
      actorPhone: input.actorPhone ?? null,
      actorRole: input.actorRole ?? null,
    }
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: input.actorUserId },
      select: { name: true, email: true, phone: true, role: true },
    })
    return {
      actorName: input.actorName ?? user?.name ?? null,
      actorEmail: input.actorEmail ?? user?.email ?? null,
      actorPhone: input.actorPhone ?? user?.phone ?? null,
      actorRole: input.actorRole ?? user?.role ?? null,
    }
  } catch {
    return {
      actorName: input.actorName ?? null,
      actorEmail: input.actorEmail ?? null,
      actorPhone: input.actorPhone ?? null,
      actorRole: input.actorRole ?? null,
    }
  }
}

async function persistActivityEvent(input: LogActivityEventInput): Promise<void> {
  try {
    const meta = extractActivityRequestMeta(input.request, input.channel)
    const snapshot = await resolveActorSnapshotIfMissing(input)
    const actorRole = snapshot.actorRole
    const actorGroup =
      input.actorGroup ??
      (actorRole ? resolveActorGroupFromRole(actorRole) : ActivityActorGroup.SYSTEM)
    const partnerSector =
      input.partnerSector ?? resolvePartnerSectorFromRole(actorRole)

    const sanitizedDetails =
      input.details !== undefined ? sanitizeActivityDetails(input.details) : undefined

    await prisma.platformActivityLog.create({
      data: {
        actorGroup,
        actorRole,
        actorUserId: input.actorUserId ?? null,
        actorName: snapshot.actorName ? snapshot.actorName.slice(0, 140) : null,
        actorEmail: snapshot.actorEmail ? snapshot.actorEmail.slice(0, 160) : null,
        actorPhone: snapshot.actorPhone ? snapshot.actorPhone.slice(0, 40) : null,
        partnerSector,
        partnerId: input.partnerId ?? null,
        partnerDisplayName: input.partnerDisplayName
          ? input.partnerDisplayName.slice(0, 160)
          : null,
        category: input.category,
        action: input.action.trim().toUpperCase().slice(0, 80),
        status: input.status ?? ActivityStatus.SUCCESS,
        channel: meta.channel,
        sourceEndpoint: input.sourceEndpoint ?? meta.sourceEndpoint,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        entityRef: input.entityRef ? input.entityRef.slice(0, 160) : null,
        summary: input.summary.slice(0, 1000),
        rating:
          typeof input.rating === "number" && Number.isFinite(input.rating)
            ? Math.round(input.rating)
            : null,
        details:
          sanitizedDetails === Prisma.JsonNull ? Prisma.JsonNull : sanitizedDetails,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        deviceType: meta.deviceType,
        osName: meta.osName,
        browserOrClient: meta.browserOrClient,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      },
    })
  } catch (err) {
    console.warn("[ActivityLogger] Non-fatal error while recording activity:", err)
  }
}

/**
 * Awaited fail-safe activity log write. Never throws.
 */
export async function logActivityEvent(input: LogActivityEventInput): Promise<void> {
  await persistActivityEvent(input)
}

/**
 * Schedules activity log persistence via Next.js `after()` when inside an active
 * request context, falling back safely to fire-and-forget in background/CLI contexts.
 */
export function scheduleActivityLog(input: LogActivityEventInput): void {
  try {
    after(async () => {
      await persistActivityEvent(input)
    })
  } catch {
    void persistActivityEvent(input)
  }
}
