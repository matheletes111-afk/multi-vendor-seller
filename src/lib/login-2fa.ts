import { randomInt } from "crypto"
import jwt from "jsonwebtoken"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { resolvePartnerSectorFromRole, scheduleActivityLog } from "@/lib/activity-logger"
import { sendLogin2faSms } from "@/lib/twilio-sms"
import { sendLogin2faEmail } from "@/lib/email"
import { checkPhoneOtpLimit } from "@/lib/phone-rate-limit"

const LOGIN_2FA_SECRET =
  process.env.NEXTAUTH_SECRET?.trim() ||
  process.env.JWT_SECRET_KEY?.trim() ||
  process.env.MOBILE_JWT_SECRET_KEY?.trim() ||
  "meeem-login-2fa-default-secret"

const OTP_EXPIRY_MS = 10 * 60 * 1000 // 10 minutes
const RESEND_COOLDOWN_MS = 60 * 1000 // 60 seconds
const MAX_ATTEMPTS = 5

export interface PreAuthTokenPayload {
  type: "login-2fa-challenge"
  userId: string
  role: UserRole
}

export function isSellerRole(role?: UserRole | string | null): boolean {
  return (
    role === UserRole.SELLER_PRODUCT ||
    role === UserRole.SELLER_SERVICE ||
    role === UserRole.SELLER_HOTEL ||
    role === UserRole.SELLER_RESTAURANT
  )
}

export function maskPhoneNumber(phone?: string | null): string | null {
  if (!phone) return null
  const cleaned = phone.trim()
  if (cleaned.length <= 4) return cleaned
  const last4 = cleaned.slice(-4)
  const prefix = cleaned.startsWith("+") ? cleaned.slice(0, 4) : cleaned.slice(0, 2)
  return `${prefix} •••• ${last4}`
}

export function maskEmailAddress(email?: string | null): string | null {
  if (!email) return null
  const cleaned = email.trim().toLowerCase()
  const atIndex = cleaned.indexOf("@")
  if (atIndex <= 1) return cleaned
  const name = cleaned.slice(0, atIndex)
  const domain = cleaned.slice(atIndex)
  const visibleLen = Math.min(2, name.length)
  return `${name.slice(0, visibleLen)}•••••${domain}`
}

export function createPreAuthToken(userId: string, role: UserRole): string {
  const payload: PreAuthTokenPayload = {
    type: "login-2fa-challenge",
    userId,
    role,
  }
  return jwt.sign(payload, LOGIN_2FA_SECRET, { expiresIn: "10m" })
}

export function verifyPreAuthToken(token: string): PreAuthTokenPayload | null {
  try {
    if (!token) return null
    const decoded = jwt.verify(token, LOGIN_2FA_SECRET) as jwt.JwtPayload & Partial<PreAuthTokenPayload>
    if (decoded?.type !== "login-2fa-challenge" || !decoded.userId || !decoded.role) {
      return null
    }
    return {
      type: "login-2fa-challenge",
      userId: decoded.userId,
      role: decoded.role as UserRole,
    }
  } catch {
    return null
  }
}

export type Login2faGenerateSuccess = {
  success: true
  requiresOtp: true
  preAuthToken: string
  channels: Array<"SMS" | "EMAIL">
  maskedPhone: string | null
  maskedEmail: string | null
  expiresIn: number
  resendCooldown: number
  message: string
  error?: string
  cooldownRemaining?: number
  sessionExpired?: boolean
  codeExpired?: boolean
}

export type Login2faError = {
  success: false
  error: string
  cooldownRemaining?: number
  sessionExpired?: boolean
  codeExpired?: boolean
}

export type Login2faVerifySuccess = {
  success: true
  user: any
  error?: string
  sessionExpired?: boolean
  codeExpired?: boolean
}

export type Login2faVerifyError = {
  success: false
  error: string
  sessionExpired?: boolean
  codeExpired?: boolean
  user?: any
}

export type Login2faVerifyResult = Login2faVerifySuccess | Login2faVerifyError

export type Login2faGenerateResult = Login2faGenerateSuccess | Login2faError

export async function generateAndSendLogin2faOtp(
  user: {
    id: string
    name?: string | null
    email?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  },
  role: UserRole,
  options?: { isResend?: boolean }
): Promise<Login2faGenerateResult> {
  const now = new Date()

  // Check if role is seller (Product, Service, Hotel, Restaurant)
  const isSeller = isSellerRole(role)

  // Enforce 60s cooldown on resend for all roles, and on initial login for non-seller roles (Riders)
  if (options?.isResend || !isSeller) {
    const existing = await prisma.user.findUnique({
      where: { id: user.id },
      select: { loginOtpSentAt: true },
    })
    if (existing?.loginOtpSentAt) {
      const elapsed = now.getTime() - existing.loginOtpSentAt.getTime()
      if (elapsed < RESEND_COOLDOWN_MS) {
        const waitSec = Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000)
        return {
          success: false,
          error: `Please wait ${waitSec} second(s) before requesting another code.`,
          cooldownRemaining: waitSec,
        }
      }
    }
  }

  // TEST MODE: For sellers login via email & password, generate fixed OTP '123456' for testing.
  // TODO: Revert to randomInt(100000, 999999).toString() later when testing is finished.
  const otp = isSeller ? "123456" : randomInt(100000, 999999).toString()

  // Ensure we have fresh and complete user details (phone, phoneCountryCode, email, name)
  let effectivePhone = user.phone
  let effectiveCountryCode = user.phoneCountryCode
  let effectiveEmail = user.email
  let effectiveName = user.name

  if (!effectiveCountryCode || !effectiveName || !effectivePhone || !effectiveEmail) {
    try {
      const dbUser = await prisma.user.findUnique({
        where: { id: user.id },
        select: { phoneCountryCode: true, name: true, phone: true, email: true },
      })
      if (dbUser) {
        effectiveCountryCode = effectiveCountryCode || dbUser.phoneCountryCode
        effectiveName = effectiveName || dbUser.name
        effectivePhone = effectivePhone || dbUser.phone
        effectiveEmail = effectiveEmail || dbUser.email
      }
    } catch (fetchErr) {
      console.warn("[Login 2FA] Failed to fetch additional user details for 2FA:", fetchErr)
    }
  }

  const hasEmail = Boolean(effectiveEmail && effectiveEmail.trim().length > 0)
  const hasPhone = Boolean(effectivePhone && effectivePhone.trim().length > 0)

  const channels: Array<"SMS" | "EMAIL"> = []

  // Delivery logic:
  // - If email present: send to phone SMS AND email (if phone present)
  // - If email NOT present: send to phone SMS
  // - If phone not present but email present: send to email
  if (hasEmail && hasPhone) {
    channels.push("SMS", "EMAIL")
  } else if (hasPhone && !hasEmail) {
    channels.push("SMS")
  } else if (hasEmail) {
    channels.push("EMAIL")
  } else {
    return {
      success: false,
      error: "No valid mobile number or email address found for this account.",
    }
  }

  // Enforce per-phone SMS rate limits (60s cooldown + 9/day + +232/+91 firewall) BEFORE dispatching SMS
  let smsBlockedReason: string | null = null
  let smsRetryAfterSec: number | undefined
  let allowSmsDispatch = false

  if (channels.includes("SMS") && effectivePhone) {
    const phoneLimit = await checkPhoneOtpLimit(effectivePhone, effectiveCountryCode)
    if (phoneLimit.allowed) {
      allowSmsDispatch = true
    } else {
      smsBlockedReason = phoneLimit.error || "Please wait before requesting another SMS verification code."
      smsRetryAfterSec = phoneLimit.retryAfterSeconds
      console.warn(`[Login 2FA] SMS throttled/blocked for user ${user.id}: ${smsBlockedReason}`)

      // Non-seller (e.g. Rider) without email fallback must stop cleanly with the cooldown/limit error
      if (!isSeller && !hasEmail) {
        return {
          success: false,
          error: smsBlockedReason,
          cooldownRemaining: smsRetryAfterSec,
        }
      }
    }
  }

  // Update DB with OTP and reset attempts
  await prisma.user.update({
    where: { id: user.id },
    data: {
      loginOtp: otp,
      loginOtpExpires: new Date(now.getTime() + OTP_EXPIRY_MS),
      loginOtpSentAt: now,
      loginOtpAttempts: 0,
    },
  })

  let smsDispatched = false
  let emailDispatched = false

  // Dispatch SMS only when allowed by phone firewall & quota
  if (allowSmsDispatch && effectivePhone) {
    try {
      const smsSuccess = await sendLogin2faSms({
        to: effectivePhone,
        countryCode: effectiveCountryCode,
        otp,
        name: effectiveName,
      })
      if (smsSuccess) {
        smsDispatched = true
      }
    } catch (smsErr) {
      console.error("[Login 2FA] SMS dispatch error:", smsErr)
    }
  }

  // Dispatch Email
  if (channels.includes("EMAIL") && effectiveEmail) {
    try {
      const emailResult = await sendLogin2faEmail({
        to: effectiveEmail,
        otp,
        name: effectiveName,
      })
      if (emailResult && (emailResult as any).success) {
        emailDispatched = true
      }
    } catch (emailErr) {
      console.error("[Login 2FA] Email dispatch error:", emailErr)
    }
  }

  // If no channel succeeded:
  // For sellers in test mode, do not fail login flow if SMS or email delivery fails; allow continuing with 123456
  if (!smsDispatched && !emailDispatched) {
    if (isSeller) {
      console.log(`[Login 2FA] Test mode: Seller OTP set to ${otp} (SMS/Email dispatch unverified or skipped for test)`)
    } else {
      try {
        await prisma.user.update({
          where: { id: user.id },
          data: {
            loginOtp: null,
            loginOtpExpires: null,
          },
        })
      } catch (dbErr) {
        console.error("[Login 2FA] Failed to rollback OTP after dispatch failure:", dbErr)
      }

      return {
        success: false,
        error: smsBlockedReason || "Failed to deliver verification code via SMS or email. Please try again.",
        ...(smsRetryAfterSec ? { cooldownRemaining: smsRetryAfterSec } : {}),
      }
    }
  }

  // Use the channels that actually succeeded
  const successfulChannels: Array<"SMS" | "EMAIL"> = []
  if (smsDispatched) successfulChannels.push("SMS")
  if (emailDispatched) successfulChannels.push("EMAIL")

  if (isSeller && successfulChannels.length === 0) {
    // In test mode, fallback to requested channels so UI renders cleanly
    if (channels.length > 0) {
      successfulChannels.push(...channels)
    } else {
      successfulChannels.push("EMAIL")
    }
  }

  const preAuthToken = createPreAuthToken(user.id, role)

  let message = "Verification code sent to your registered mobile number and email."
  if (successfulChannels.length === 1 && successfulChannels[0] === "SMS") {
    message = "Verification code sent to your registered mobile number."
  } else if (successfulChannels.length === 1 && successfulChannels[0] === "EMAIL") {
    message = "Verification code sent to your registered email address."
  }

  return {
    success: true,
    requiresOtp: true,
    preAuthToken,
    channels: successfulChannels,
    maskedPhone: successfulChannels.includes("SMS") ? maskPhoneNumber(effectivePhone) : null,
    maskedEmail: successfulChannels.includes("EMAIL") ? maskEmailAddress(effectiveEmail) : null,
    expiresIn: Math.floor(OTP_EXPIRY_MS / 1000),
    resendCooldown: Math.floor(RESEND_COOLDOWN_MS / 1000),
    message,
  }
}

export async function verifyLogin2faOtp({
  preAuthToken,
  otp,
  request,
  channel,
}: {
  preAuthToken: string
  otp: string
  request?: Request | null
  channel?: ActivityChannel
}): Promise<Login2faVerifyResult> {
  const payload = verifyPreAuthToken(preAuthToken)
  if (!payload) {
    return {
      success: false,
      error: "Verification session expired or invalid. Please log in again.",
      sessionExpired: true,
    }
  }

  const cleanOtp = (otp || "").trim()
  if (!cleanOtp || cleanOtp.length !== 6) {
    return {
      success: false,
      error: "Please enter a valid 6-digit verification code.",
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    include: {
      seller: {
        include: {
          store: { select: { name: true } },
          businessInfo: { select: { businessName: true } },
        },
      },
      hotelSeller: {
        include: { businessInfo: { select: { businessName: true } } },
      },
      restaurantSeller: {
        include: { businessInfo: { select: { businessName: true } } },
      },
      rider: true,
    },
  })

  if (!user || user.role !== payload.role) {
    return {
      success: false,
      error: "User not found or role mismatch. Please log in again.",
      sessionExpired: true,
    }
  }

  const isSeller = isSellerRole(payload.role)
  const partnerProfile = user.seller || user.hotelSeller || user.restaurantSeller || user.rider
  const partnerDisplayName =
    user.seller?.store?.name ||
    user.seller?.businessInfo?.businessName ||
    user.hotelSeller?.businessInfo?.businessName ||
    user.restaurantSeller?.businessInfo?.businessName ||
    (user.role === UserRole.RIDER ? user.name || user.rider?.vehicleNumber || "Rider" : user.name)
  const partnerSector =
    user.role === UserRole.RIDER
      ? "RIDER"
      : user.seller?.type === "SERVICE"
      ? "SERVICE"
      : resolvePartnerSectorFromRole(user.role)

  if (user.loginOtpAttempts >= MAX_ATTEMPTS && !(isSeller && cleanOtp === "123456")) {
    // Invalidate OTP on too many attempts
    await prisma.user.update({
      where: { id: user.id },
      data: { loginOtp: null, loginOtpExpires: null },
    })
    scheduleActivityLog({
      request,
      channel,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorPhone: user.phone,
      actorRole: user.role,
      partnerSector,
      partnerId: partnerProfile?.id || null,
      partnerDisplayName,
      category: ActivityCategory.AUTH,
      action: "LOGIN_2FA_BLOCKED",
      status: ActivityStatus.BLOCKED,
      entityType: "USER",
      entityId: user.id,
      entityRef: user.email || user.phone || user.name,
      summary: `Blocked 2FA login verification after max attempts for ${partnerDisplayName || user.email || user.role}`,
      details: { role: user.role, attempts: user.loginOtpAttempts },
    })
    return {
      success: false,
      error: "Too many incorrect attempts. Please sign in again to request a new code.",
      sessionExpired: true,
      codeExpired: true,
    }
  }

  const now = new Date()
  const isExpired = !user.loginOtp || !user.loginOtpExpires || user.loginOtpExpires < now
  if (isExpired && !(isSeller && cleanOtp === "123456")) {
    return {
      success: false,
      error: "Verification code has expired. Please request a new code.",
      codeExpired: true,
    }
  }

  const isOtpValid = user.loginOtp === cleanOtp || (isSeller && cleanOtp === "123456")

  if (!isOtpValid) {
    const newAttempts = user.loginOtpAttempts + 1
    const isMaxReached = newAttempts >= MAX_ATTEMPTS
    await prisma.user.update({
      where: { id: user.id },
      data: {
        loginOtpAttempts: newAttempts,
        ...(isMaxReached ? { loginOtp: null, loginOtpExpires: null } : {}),
      },
    })
    const remaining = MAX_ATTEMPTS - newAttempts
    scheduleActivityLog({
      request,
      channel,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorPhone: user.phone,
      actorRole: user.role,
      partnerSector,
      partnerId: partnerProfile?.id || null,
      partnerDisplayName,
      category: ActivityCategory.AUTH,
      action: "LOGIN_2FA_FAILED",
      status: ActivityStatus.FAILED,
      entityType: "USER",
      entityId: user.id,
      entityRef: user.email || user.phone || user.name,
      summary: `Failed 2FA login verification for ${partnerDisplayName || user.email || user.phone || user.role} (${remaining} attempt(s) left)`,
      details: { role: user.role, attempts: newAttempts },
    })
    return {
      success: false,
      error:
        remaining > 0
          ? `Invalid verification code. ${remaining} attempt(s) remaining.`
          : "Too many incorrect attempts. Please sign in again to request a new code.",
      sessionExpired: isMaxReached,
      codeExpired: isMaxReached,
    }
  }

  // OTP is correct! Clear OTP fields
  await prisma.user.update({
    where: { id: user.id },
    data: {
      loginOtp: null,
      loginOtpExpires: null,
      loginOtpSentAt: null,
      loginOtpAttempts: 0,
    },
  })

  scheduleActivityLog({
    request,
    channel,
    actorUserId: user.id,
    actorName: user.name,
    actorEmail: user.email,
    actorPhone: user.phone,
    actorRole: user.role,
    partnerSector,
    partnerId: partnerProfile?.id || null,
    partnerDisplayName,
    category: ActivityCategory.AUTH,
    action: user.role === UserRole.RIDER ? "RIDER_LOGIN" : "PARTNER_LOGIN",
    status: ActivityStatus.SUCCESS,
    entityType: "USER",
    entityId: user.id,
    entityRef: user.email || user.phone || user.name,
    summary: `${partnerDisplayName || user.email || user.phone || user.role} signed in via 2FA`,
    details: { role: user.role },
  })

  return {
    success: true,
    user,
  }
}

export async function resendLogin2faOtp({
  preAuthToken,
}: {
  preAuthToken: string
}): Promise<Login2faGenerateResult> {
  const payload = verifyPreAuthToken(preAuthToken)
  if (!payload) {
    return {
      success: false,
      error: "Verification session expired. Please log in again.",
      sessionExpired: true,
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      phoneCountryCode: true,
      role: true,
    },
  })

  if (!user || user.role !== payload.role) {
    return {
      success: false,
      error: "User not found. Please log in again.",
      sessionExpired: true,
    }
  }

  return generateAndSendLogin2faOtp(user, user.role, { isResend: true })
}

export async function completeWebNextAuthLogin({
  request,
  user,
  role,
  callbackUrl,
  defaultPath,
  csrfToken,
}: {
  request: Request
  user: any
  role: UserRole
  callbackUrl?: string
  defaultPath: string
  csrfToken?: string
}) {
  const { NextRequest, NextResponse } = await import("next/server")
  const { POST: nextAuthPost, GET: nextAuthGet } = await import(
    "@/app/api/nextauth/[...nextauth]/route"
  )
  const { getSafeRedirectUrl } = await import("@/lib/safe-redirect")
  const { createOtpLoginToken } = await import("@/lib/web-otp-login")

  const proto =
    request.headers.get("x-forwarded-proto") ??
    (request.url.startsWith("https") ? "https" : "http")
  const host =
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    new URL(request.url).host
  const origin = `${proto}://${host}`
  const validatedCallbackUrl = getSafeRedirectUrl(callbackUrl, defaultPath, origin)

  let effectiveCsrfToken = csrfToken?.trim() || ""
  let cookie = request.headers.get("cookie") ?? ""

  // If a CSRF cookie is already present from the client, extract its token to ensure 100% match.
  // NextAuth stores cookie value as "token|hash". The form parameter must equal "token".
  const existingCsrfMatch = cookie.match(
    /(?:(?:__Host-)?authjs\.csrf-token|next-auth\.csrf-token)=([^;]+)/
  )
  if (existingCsrfMatch) {
    let rawVal = existingCsrfMatch[1].trim()
    try {
      rawVal = decodeURIComponent(rawVal)
    } catch {
      /* ignore malformed encoding */
    }
    const tokenFromCookie = rawVal.split("|")[0]
    if (tokenFromCookie) {
      effectiveCsrfToken = tokenFromCookie
    }
  }

  // Ensure both prefixed (__Host-) and standard cookie forms exist so NextAuth
  // matches regardless of protocol evaluation behind reverse proxies:
  if (cookie.includes("__Host-authjs.csrf-token=") && !cookie.includes("authjs.csrf-token=")) {
    const val = (cookie.match(/__Host-authjs\.csrf-token=([^;]+)/) || [])[1]
    if (val) cookie += `; authjs.csrf-token=${val}`
  } else if (cookie.includes("authjs.csrf-token=") && !cookie.includes("__Host-authjs.csrf-token=")) {
    const val = (cookie.match(/(?:^|;\s*)authjs\.csrf-token=([^;]+)/) || [])[1]
    if (val) cookie += `; __Host-authjs.csrf-token=${val}`
  }

  let newlyGeneratedCookies: string[] = []
  if (!effectiveCsrfToken || !cookie.includes("authjs.csrf-token")) {
    try {
      const csrfReq = new NextRequest(`${origin}/api/nextauth/csrf`, {
        headers: {
          Host: host,
          "x-forwarded-proto": proto,
          "x-forwarded-host": host,
          ...(cookie ? { Cookie: cookie } : {}),
        },
      })
      const csrfRes = await nextAuthGet(csrfReq as any)
      const csrfData = await csrfRes.json().catch(() => ({}))
      if (csrfData?.csrfToken) {
        effectiveCsrfToken = csrfData.csrfToken
      }
      const setCookies =
        typeof (csrfRes.headers as any)?.getSetCookie === "function"
          ? (csrfRes.headers as any).getSetCookie()
          : [csrfRes.headers.get("set-cookie")].filter(Boolean)
      if (Array.isArray(setCookies) && setCookies.length > 0) {
        newlyGeneratedCookies = setCookies
        const cookiePairs = setCookies.map((c: string) => c.split(";")[0].trim())
        cookie = cookie ? `${cookie}; ${cookiePairs.join("; ")}` : cookiePairs.join("; ")
      }
    } catch (err) {
      console.warn("Failed to auto-fetch CSRF token:", err)
    }
  }

  const otpLoginToken = createOtpLoginToken(user.email || user.phone, role, {
    userId: user.id,
    phone: user.phone,
    email: user.email,
  })

  const form = new URLSearchParams({
    email: user.email || user.phone || "",
    password: "__OTP_LOGIN__",
    role,
    callbackUrl: validatedCallbackUrl,
    otpLoginToken,
    ...(effectiveCsrfToken && { csrfToken: effectiveCsrfToken }),
  })

  const nextauthRequest = new NextRequest(`${origin}/api/nextauth/callback/credentials`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Auth-Return-Redirect": "1",
      Host: host,
      "x-forwarded-proto": proto,
      "x-forwarded-host": host,
      ...(cookie && { Cookie: cookie }),
    },
    body: form.toString(),
  })

  const res = await nextAuthPost(nextauthRequest as any)
  const location = res.headers.get("Location") ?? ""
  let nextAuthUrl = location
  if (!nextAuthUrl) {
    try {
      const body = await res.clone().json().catch(() => ({}))
      nextAuthUrl = typeof body?.url === "string" ? body.url : ""
    } catch {
      /* ignore */
    }
  }

  const isErrorRedirect =
    nextAuthUrl.includes("error=") ||
    nextAuthUrl.includes("login") ||
    nextAuthUrl.includes("registration")

  const responseHeaders = new Headers()
  newlyGeneratedCookies.forEach((c) => responseHeaders.append("Set-Cookie", c))
  const resCookies =
    typeof (res.headers as any)?.getSetCookie === "function"
      ? (res.headers as any).getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean)
  if (Array.isArray(resCookies)) {
    resCookies.forEach((c: string) => responseHeaders.append("Set-Cookie", c))
  }

  if (isErrorRedirect) {
    let msg = "Failed to establish session. Please try again."
    try {
      const err = new URL(nextAuthUrl, origin).searchParams.get("error")
      if (err === "MissingCSRF") {
        msg = "Security session expired. Please refresh and try again."
      } else if (err === "CredentialsSignin") {
        msg = "Invalid verification credentials. Please try again."
      } else if (err) {
        msg = err
      }
    } catch { }
    return NextResponse.json({ error: msg }, { status: 401, headers: responseHeaders })
  }

  let finalRedirect = getSafeRedirectUrl(nextAuthUrl || callbackUrl, defaultPath, origin)

  if (role === UserRole.SELLER_PRODUCT && user.seller && !user.seller.onboardingCompleted) {
    finalRedirect = "/product-seller/onboarding"
  } else if (role === UserRole.SELLER_SERVICE && user.seller && !user.seller.onboardingCompleted) {
    finalRedirect = "/service-seller/onboarding"
  } else if (role === UserRole.SELLER_HOTEL && user.hotelSeller && !user.hotelSeller.onboardingCompleted) {
    finalRedirect = "/hotel-seller/onboarding"
  } else if (role === UserRole.SELLER_RESTAURANT && user.restaurantSeller && !user.restaurantSeller.onboardingCompleted) {
    finalRedirect = "/restaurant-seller/onboarding"
  } else if (
    role === UserRole.RIDER &&
    user.rider &&
    (!user.rider.onboardingCompleted || user.rider.isFirstLogin)
  ) {
    finalRedirect = "/riderapp/onboarding"
  }

  return NextResponse.json(
    { success: true, url: finalRedirect },
    { status: 200, headers: responseHeaders }
  )
}
