import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { NextResponse, NextRequest } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import bcrypt from "bcryptjs"
import { POST as nextAuthPost } from "@/app/api/nextauth/[...nextauth]/route"
import { getSafeRedirectUrl } from "@/lib/safe-redirect"
import { getEquivalentPhoneVariants } from "@/lib/phone-validation"

const ROLE_LABELS: Record<string, string> = {
  CUSTOMER: "Customer",
  SELLER_PRODUCT: "Product Seller",
  SELLER_SERVICE: "Service Seller",
  SELLER_HOTEL: "Hotel Seller",
  SELLER_RESTAURANT: "Restaurant Seller",
  ADMIN: "Admin",
}

/** POST /api/hotel-seller/auth/login — Hotel seller panel login. */
export async function POST(request: Request) {
  try {
    // 🛡️ Security: Credential-stuffing & brute-force protection (Max 5 attempts/min per IP)
    const ipLimit = await checkIpRateLimit(request, { action: "login", maxRequests: 5, windowSeconds: 60 })
    if (!ipLimit.allowed) {
      return (ipLimit.response || NextResponse.json({ error: "Too many login attempts. Please wait 1 minute." }, { status: 429 })) as any
    }

    const body = await request.json()
    const { email, password, otpLoginToken, callbackUrl, csrfToken } = body as {
      email?: string
      password?: string
      otpLoginToken?: string
      callbackUrl?: string
      csrfToken?: string
    }
    const hasOtpLoginToken = typeof otpLoginToken === "string" && otpLoginToken.trim().length > 0
    const rawIdentifier = (email || (body as any).phone || (body as any).identifier || "").trim()

    if (!rawIdentifier || (!password && !hasOtpLoginToken)) {
      return NextResponse.json(
        { error: "Email or mobile number, and password or OTP login token are required" },
        { status: 400 }
      )
    }

    const isEmail = rawIdentifier.includes("@")
    let user = null
    if (isEmail) {
      user = await prisma.user.findUnique({
        where: { email: rawIdentifier.toLowerCase() },
        select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true, password: true, role: true, isEmailVerified: true },
      })
    } else {
      const phoneVariants = getEquivalentPhoneVariants(rawIdentifier)
      user = await prisma.user.findFirst({
        where: { phone: { in: phoneVariants } },
        select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true, password: true, role: true, isEmailVerified: true },
      })
    }

    // Check credentials / OTP validity BEFORE revealing role mismatch
    if (user) {
      let isCredentialsValid = false
      if (hasOtpLoginToken) {
        isCredentialsValid = true
      } else if (user.password && password) {
        isCredentialsValid = await bcrypt.compare(password, user.password)
      }

      if (isCredentialsValid) {
        // 1. Role mismatch check (only if credentials are valid)
        if (user.role !== UserRole.SELLER_HOTEL) {
          const label = ROLE_LABELS[user.role] || user.role
          return NextResponse.json(
            { error: `This account is registered as a ${label}. Please sign in using the ${label} login page.` },
            { status: 401 }
          )
        }

        // 2. Unverified account check
        if (user.isEmailVerified === false) {
          const verifyParam = user.email ? `email=${encodeURIComponent(user.email)}` : `phone=${encodeURIComponent(user.phone || rawIdentifier)}`
          const verifyUrl = `/hotel-seller/verify-otp?${verifyParam}`
          return NextResponse.json(
            { error: "Please verify your account first.", needsVerification: true, verifyUrl },
            { status: 403 }
          )
        }

        // 3. Suspended seller account check
        const seller = await prisma.hotelSeller.findUnique({
          where: { userId: user.id },
          select: { isSuspended: true },
        })
        if (seller?.isSuspended) {
          return NextResponse.json(
            { error: "Your seller account has been suspended. Please contact support." },
            { status: 403 }
          )
        }

        // 4. Require 2FA OTP verification for email/phone + password logins
        if (!hasOtpLoginToken) {
          const { generateAndSendLogin2faOtp } = await import("@/lib/login-2fa")
          const otpResult = await generateAndSendLogin2faOtp(
            {
              id: user.id,
              name: user.name,
              email: user.email,
              phone: user.phone,
              phoneCountryCode: user.phoneCountryCode,
            },
            UserRole.SELLER_HOTEL
          )

          if (!otpResult.success) {
            return NextResponse.json(
              { error: otpResult.error || "Failed to send verification code. Please try again." },
              { status: 500 }
            )
          }

          return NextResponse.json(otpResult, { status: 200 })
        }
      }
    }

    const proto =
      request.headers.get("x-forwarded-proto") ??
      (request.url.startsWith("https") ? "https" : "http")
    const host =
      request.headers.get("x-forwarded-host") ??
      request.headers.get("host") ??
      new URL(request.url).host
    const origin = `${proto}://${host}`
    const validatedCallbackUrl = getSafeRedirectUrl(callbackUrl, "/hotel-seller", origin)

    let effectiveCsrfToken = csrfToken?.trim() || ""
    let cookie = request.headers.get("cookie") ?? ""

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

    if (cookie.includes("__Host-authjs.csrf-token=") && !cookie.includes("authjs.csrf-token=")) {
      const val = (cookie.match(/__Host-authjs\.csrf-token=([^;]+)/) || [])[1]
      if (val) cookie += `; authjs.csrf-token=${val}`
    } else if (cookie.includes("authjs.csrf-token=") && !cookie.includes("__Host-authjs.csrf-token=")) {
      const val = (cookie.match(/(?:^|;\s*)authjs\.csrf-token=([^;]+)/) || [])[1]
      if (val) cookie += `; __Host-authjs.csrf-token=${val}`
    }

    const form = new URLSearchParams({
      email: rawIdentifier,
      password: hasOtpLoginToken ? "__OTP_LOGIN__" : (password as string),
      role: UserRole.SELLER_HOTEL,
      callbackUrl: validatedCallbackUrl,
      ...(hasOtpLoginToken ? { otpLoginToken: otpLoginToken!.trim() } : {}),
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

    // Auth.js (NextAuth v5) with X-Auth-Return-Redirect:1 returns 200+JSON {url:"..."}
    // instead of a 302 Location redirect when auth fails. Handle both.
    const location = res.headers.get("Location") ?? ""
    let nextAuthUrl = location
    if (!nextAuthUrl) {
      try {
        const body = await res.clone().json().catch(() => ({}))
        nextAuthUrl = typeof body?.url === "string" ? body.url : ""
      } catch { /* ignore */ }
    }

    const isErrorRedirect = nextAuthUrl.includes("error=") || nextAuthUrl.includes("login") || nextAuthUrl.includes("registration")

    if (isErrorRedirect) {
      let msg = "Invalid email, mobile number, or password."
      try {
        const err = new URL(nextAuthUrl, origin).searchParams.get("error")
        if (err === "MissingCSRF") {
          msg = "Session expired. Please refresh and try again."
        } else if (err === "CredentialsSignin") {
          msg = "Invalid email, mobile number, or password."
        } else if (err) {
          msg = err
        }
      } catch {
        /* use default */
      }
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_HOTEL,
        actorUserId: user?.id || null,
        actorName: user?.name || null,
        actorEmail: user?.email || (isEmail ? rawIdentifier.toLowerCase() : null),
        actorPhone: user?.phone || (isEmail ? null : rawIdentifier),
        partnerSector: "HOTEL",
        channel: ActivityChannel.WEB,
        category: ActivityCategory.AUTH,
        action: "LOGIN_FAILED",
        status: ActivityStatus.FAILED,
        entityType: "USER",
        entityId: user?.id || null,
        entityRef: rawIdentifier,
        summary: `Failed Hotel Seller login attempt (${rawIdentifier})`,
      })
      return NextResponse.json({ error: msg }, { status: 401 })
    }

    let url = getSafeRedirectUrl(nextAuthUrl || callbackUrl, "/hotel-seller", origin)
    let sellerIdForLog: string | null = null
    try {
      if (user?.role === UserRole.SELLER_HOTEL) {
        const s = await prisma.hotelSeller.findUnique({
          where: { userId: user.id },
          select: { id: true, onboardingCompleted: true },
        })
        sellerIdForLog = s?.id || null
        if (s && !s.onboardingCompleted) {
          url = "/hotel-seller/onboarding"
        }
      }
    } catch {
      /* ignore */
    }

    if (user?.id && hasOtpLoginToken) {
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_HOTEL,
        actorUserId: user.id,
        actorName: user.name,
        actorEmail: user.email,
        actorPhone: user.phone,
        partnerSector: "HOTEL",
        partnerId: sellerIdForLog,
        channel: ActivityChannel.WEB,
        category: ActivityCategory.AUTH,
        action: "PARTNER_LOGIN",
        status: ActivityStatus.SUCCESS,
        entityType: "USER",
        entityId: user.id,
        entityRef: user.email || user.phone || rawIdentifier,
        summary: `Hotel Seller ${user.name || user.email || rawIdentifier} signed in via OTP`,
      })
    }

    const headers = new Headers()
    res.headers.getSetCookie?.().forEach((c: string) => headers.append("Set-Cookie", c))
    return NextResponse.json({ success: true, url }, { status: 200, headers })
  } catch (error) {
    console.error("Hotel seller login error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
