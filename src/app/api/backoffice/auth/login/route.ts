import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { NextResponse, NextRequest } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { POST as nextAuthPost } from "@/app/api/nextauth/[...nextauth]/route"
import { getFirstAllowedPath } from "@/lib/permissions"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

/**
 * POST /api/backoffice/auth/login
 * Dedicated authentication endpoint for Backoffice Staff members.
 * Verifies staff status and computes the initial permitted landing route.
 */
export async function POST(request: Request) {
  try {
    // 🛡️ Security: Credential-stuffing & brute-force protection (Max 5 attempts/min per IP)
    const ipLimit = await checkIpRateLimit(request, { action: "login", maxRequests: 5, windowSeconds: 60 })
    if (!ipLimit.allowed) {
      return (ipLimit.response || NextResponse.json({ error: "Too many login attempts. Please wait 1 minute." }, { status: 429 })) as any
    }

    const body = await request.json()
    const { email, password, otpLoginToken, csrfToken } = body

    if (!email || (!password && !otpLoginToken)) {
      return NextResponse.json(
        { error: "Email or phone and password or OTP token are required." },
        { status: 400 }
      )
    }

    const rawIdentifier = String(email).trim()
    const isEmail = rawIdentifier.includes("@")

    // 1. Verify user exists and has backoffice staff privileges
    let user: any = null

    if (isEmail) {
      user = await prisma.user.findFirst({
        where: { email: rawIdentifier.toLowerCase() },
        include: { backofficeRole: true },
      })
    } else {
      const rawCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
      user = await prisma.user.findFirst({
        where: {
          OR: [
            { isBackofficeUser: true },
            { role: UserRole.ADMIN },
          ],
          AND: [
            {
              OR: buildPhoneLookupOrFilters(rawIdentifier, rawCountryCode),
            },
          ],
        },
        include: { backofficeRole: true },
      })
    }

    if (!user) {
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.ADMIN,
        actorRole: UserRole.ADMIN,
        actorEmail: isEmail ? rawIdentifier.toLowerCase() : null,
        actorPhone: isEmail ? null : rawIdentifier,
        channel: ActivityChannel.ADMIN_PANEL,
        category: ActivityCategory.AUTH,
        action: "LOGIN_FAILED",
        status: ActivityStatus.FAILED,
        entityType: "USER",
        entityRef: rawIdentifier,
        summary: `Failed Backoffice login attempt (${rawIdentifier})`,
      })
      return NextResponse.json(
        { error: "Invalid email/phone or password." },
        { status: 401 }
      )
    }

    // Reject non-backoffice roles (customers, sellers, riders)
    const isBackoffice = user.isBackofficeUser === true || user.role === UserRole.ADMIN
    if (!isBackoffice) {
      return NextResponse.json(
        { error: "Access Restricted: This login portal is strictly reserved for authorized Backoffice Staff." },
        { status: 403 }
      )
    }

    // Check if staff role is deactivated
    if (user.isBackofficeUser && user.backofficeRole && !user.backofficeRole.isActive) {
      return NextResponse.json(
        { error: "Account Suspended: Your assigned backoffice role has been deactivated. Please contact your platform administrator." },
        { status: 403 }
      )
    }

    // Compute intelligent landing page based on role permissions
    let permissions: string[] = []
    if (user.backofficeRole?.permissions) {
      try {
        permissions = Array.isArray(user.backofficeRole.permissions)
          ? (user.backofficeRole.permissions as string[])
          : JSON.parse((user.backofficeRole.permissions as string) || "[]")
      } catch {
        permissions = []
      }
    }

    const targetUrl = user.role === UserRole.ADMIN && !user.isBackofficeUser
      ? "/admin"
      : getFirstAllowedPath(permissions)

    // 2. Proxy credentials to NextAuth
    const proto =
      request.headers.get("x-forwarded-proto") ??
      (request.url.startsWith("https") ? "https" : "http")
    const host =
      request.headers.get("x-forwarded-host") ??
      request.headers.get("host") ??
      new URL(request.url).host
    const origin = `${proto}://${host}`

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
      email: user.email || user.phone || rawIdentifier,
      ...(password ? { password } : {}),
      ...(otpLoginToken ? { otpLoginToken } : {}),
      role: UserRole.ADMIN,
      callbackUrl: body.callbackUrl || targetUrl,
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

    const isErrorRedirect =
      res.status === 302 &&
      (location.includes("error=") ||
        location.includes("customer/login") ||
        location.includes("customer/registration"))

    if (isErrorRedirect) {
      let msg = "Invalid email or password."
      try {
        const err = new URL(location, origin).searchParams.get("error")
        if (err === "MissingCSRF") msg = "Session expired. Please refresh and try again."
        else if (err === "CredentialsSignin") msg = "Invalid email or password."
        else if (err) msg = err
      } catch {
        /* use default */
      }
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.ADMIN,
        actorRole: UserRole.ADMIN,
        actorUserId: user.id,
        actorName: user.name,
        actorEmail: user.email,
        actorPhone: user.phone,
        channel: ActivityChannel.ADMIN_PANEL,
        category: ActivityCategory.AUTH,
        action: "LOGIN_FAILED",
        status: ActivityStatus.FAILED,
        entityType: "USER",
        entityId: user.id,
        entityRef: user.email || user.phone || rawIdentifier,
        summary: `Failed Backoffice login for ${user.name || user.email || rawIdentifier}`,
      })
      return NextResponse.json({ error: msg }, { status: 401 })
    }

    const headers = new Headers()
    res.headers.getSetCookie?.().forEach((c) => headers.append("Set-Cookie", c))

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorPhone: user.phone,
      channel: ActivityChannel.ADMIN_PANEL,
      category: ActivityCategory.AUTH,
      action: "BACKOFFICE_LOGIN",
      status: ActivityStatus.SUCCESS,
      entityType: "USER",
      entityId: user.id,
      entityRef: user.email || user.phone || user.name,
      summary: `Backoffice staff ${user.name || user.email} signed in (${user.backofficeRole?.name || "Admin"})`,
      details: { roleName: user.backofficeRole?.name || null },
    })

    return NextResponse.json(
      {
        success: true,
        redirectUrl: body.callbackUrl || targetUrl,
      },
      { status: 200, headers }
    )
  } catch (error: any) {
    console.error("Backoffice login error:", error)
    return NextResponse.json(
      { error: error.message || "Failed to process backoffice authentication." },
      { status: 500 }
    )
  }
}
