import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { NextResponse, NextRequest } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { mergeGuestCartForUser } from "@/app/api/customer/cart/merge-logic"
import type { GuestCartItemForMerge } from "@/app/api/customer/cart/types"
import { POST as nextAuthPost } from "@/app/api/nextauth/[...nextauth]/route"
import { getSafeRedirectUrl } from "@/lib/safe-redirect"


/** POST /api/customer/auth/login — Customer panel login. Proxies to NextAuth with role CUSTOMER. */
export async function POST(request: Request) {
  try {
    // 🛡️ Security: Credential-stuffing & brute-force protection (Max 5 attempts/min per IP)
    const ipLimit = await checkIpRateLimit(request, { action: "login", maxRequests: 5, windowSeconds: 60 })
    if (!ipLimit.allowed) {
      return (ipLimit.response || NextResponse.json({ error: "Too many login attempts. Please wait 1 minute." }, { status: 429 })) as any
    }

    const body = await request.json()
    const { email, password, otpLoginToken, callbackUrl, csrfToken, guestCart } = body as {
      email?: string
      password?: string
      otpLoginToken?: string
      callbackUrl?: string
      csrfToken?: string
      guestCart?: unknown
    }
    const proto =
      request.headers.get("x-forwarded-proto") ??
      (request.url.startsWith("https") ? "https" : "http")
    const host =
      request.headers.get("x-forwarded-host") ??
      request.headers.get("host") ??
      new URL(request.url).host
    const origin = `${proto}://${host}`
    const rawCallbackUrl = typeof callbackUrl === "string" ? callbackUrl : "/"
    const validatedCallbackUrl = getSafeRedirectUrl(rawCallbackUrl, "/", origin)
    const normalizedCallbackUrl = validatedCallbackUrl === "/customer" ? "/" : validatedCallbackUrl

    const rawIdentifier = (email || (body as any).phone || (body as any).identifier || "").trim()
    const rawCountryCode = ((body as any).phoneCountryCode || "").trim()
    const hasOtpLoginToken = typeof otpLoginToken === "string" && otpLoginToken.trim().length > 0
    if (!rawIdentifier || (!password && !hasOtpLoginToken)) {
      return NextResponse.json(
        { error: "Email or mobile number and password or OTP login token are required" },
        { status: 400 }
      )
    }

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
      role: UserRole.CUSTOMER,
      callbackUrl: normalizedCallbackUrl,
      ...(hasOtpLoginToken ? { otpLoginToken: otpLoginToken!.trim() } : {}),
      ...(effectiveCsrfToken && { csrfToken: effectiveCsrfToken }),
    })
    const nextauthRequest = new NextRequest(`${origin}/api/nextauth/callback/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Auth-Return-Redirect": "1",
        "Host": host,
        "x-forwarded-proto": proto,
        "x-forwarded-host": host,
        ...(cookie && { Cookie: cookie }),
      },
      body: form.toString(),
    })
    const res = await nextAuthPost(nextauthRequest as any)
    const location = res.headers.get("Location") ?? ""
    const isErrorRedirect = res.status === 302 && location.includes("error=")
    if (isErrorRedirect) {
      let msg = "Invalid email, mobile number or password."
      try {
        const err = new URL(location, origin).searchParams.get("error")
        if (err === "MissingCSRF") msg = "Session expired. Please refresh and try again."
        else if (err === "CredentialsSignin") msg = "Invalid email, mobile number or password."
        else if (err) msg = err
      } catch {
        /* use default msg */
      }
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.CUSTOMER,
        actorRole: UserRole.CUSTOMER,
        actorEmail: rawIdentifier.includes("@") ? rawIdentifier.toLowerCase() : null,
        actorPhone: rawIdentifier.includes("@") ? null : rawIdentifier,
        channel: ActivityChannel.WEB,
        category: ActivityCategory.AUTH,
        action: "LOGIN_FAILED",
        status: ActivityStatus.FAILED,
        entityType: "USER",
        entityRef: rawIdentifier,
        summary: `Failed web customer login attempt (${rawIdentifier})`,
      })
      return NextResponse.json({ error: msg }, { status: 401 })
    }

    let user: any = null
    if (rawIdentifier.includes("@")) {
      user = await prisma.user.findFirst({
        where: { email: rawIdentifier.toLowerCase(), role: UserRole.CUSTOMER },
        select: { id: true, email: true, phone: true, isEmailVerified: true },
      })
    } else {
      const { getEquivalentPhoneVariants } = await import("@/lib/phone-validation")
      const phoneVariants = getEquivalentPhoneVariants(rawIdentifier, rawCountryCode)
      user = await prisma.user.findFirst({
        where: { phone: { in: phoneVariants }, role: UserRole.CUSTOMER },
        select: { id: true, email: true, phone: true, isEmailVerified: true },
      })
    }

    if (user && user.isEmailVerified === false) {
      const verifyParam = user.email ? `email=${encodeURIComponent(user.email)}` : `phone=${encodeURIComponent(user.phone || "")}`
      const verifyUrl = `/customer/verify-otp?${verifyParam}`
      return NextResponse.json(
        { error: "Please verify your account first.", needsVerification: true, verifyUrl },
        { status: 403 }
      )
    }
    // On login success: merge guest cart into DB (customer only), then return
    if (user?.id && Array.isArray(guestCart) && guestCart.length > 0) {
      const items = guestCart.filter(
        (x: unknown): x is GuestCartItemForMerge =>
          x != null &&
          typeof x === "object" &&
          typeof (x as GuestCartItemForMerge).quantity === "number" &&
          (typeof (x as GuestCartItemForMerge).productId === "string" ||
            typeof (x as GuestCartItemForMerge).serviceId === "string")
      ) as GuestCartItemForMerge[]
      if (items.length > 0) await mergeGuestCartForUser(user.id, items)
    }
    if (res.status === 302) {
      if (user?.id) {
        scheduleActivityLog({
          request,
          actorGroup: ActivityActorGroup.CUSTOMER,
          actorRole: UserRole.CUSTOMER,
          actorUserId: user.id,
          actorEmail: user.email,
          actorPhone: user.phone,
          channel: ActivityChannel.WEB,
          category: ActivityCategory.AUTH,
          action: "USER_LOGIN",
          status: ActivityStatus.SUCCESS,
          entityType: "USER",
          entityId: user.id,
          entityRef: user.email || user.phone,
          summary: `Customer signed in via Web (${user.email || user.phone})`,
        })
      }
      const headers = new Headers()
      const safeLocation = location ? getSafeRedirectUrl(location, "/", origin) : "/"
      const normalizedLocation = safeLocation !== "/customer" ? safeLocation : normalizedCallbackUrl
      headers.set("Location", normalizedLocation)
      res.headers.getSetCookie?.().forEach((c) => headers.append("Set-Cookie", c))
      return new NextResponse(null, { status: 302, headers })
    }
    const text = await res.text()
    let data: { url?: string } = {}
    try {
      data = JSON.parse(text)
    } catch {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 })
    }
    if (data?.url && data.url.includes("error=")) {
      let msg = "Invalid email or password."
      try {
        const u = new URL(data.url, origin)
        const err = u.searchParams.get("error")
        if (err === "MissingCSRF") msg = "Session expired. Please refresh and try again."
        else if (err === "CredentialsSignin") msg = "Invalid email or password."
        else if (err) msg = err
      } catch {
        /* use default msg */
      }
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.CUSTOMER,
        actorRole: UserRole.CUSTOMER,
        actorUserId: user?.id || null,
        actorEmail: user?.email || (rawIdentifier.includes("@") ? rawIdentifier.toLowerCase() : null),
        actorPhone: user?.phone || (rawIdentifier.includes("@") ? null : rawIdentifier),
        channel: ActivityChannel.WEB,
        category: ActivityCategory.AUTH,
        action: "LOGIN_FAILED",
        status: ActivityStatus.FAILED,
        entityType: "USER",
        entityId: user?.id || null,
        entityRef: rawIdentifier,
        summary: `Failed web customer login attempt (${rawIdentifier})`,
      })
      return NextResponse.json({ error: msg }, { status: 401 })
    }
    const url = normalizedCallbackUrl
    const headers = new Headers()
    res.headers.getSetCookie?.().forEach((c) => headers.append("Set-Cookie", c))
    if (user?.id) {
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.CUSTOMER,
        actorRole: UserRole.CUSTOMER,
        actorUserId: user.id,
        actorEmail: user.email,
        actorPhone: user.phone,
        channel: ActivityChannel.WEB,
        category: ActivityCategory.AUTH,
        action: "USER_LOGIN",
        status: ActivityStatus.SUCCESS,
        entityType: "USER",
        entityId: user.id,
        entityRef: user.email || user.phone,
        summary: `Customer signed in via Web (${user.email || user.phone})`,
      })
    }
    return NextResponse.json({ ...data, url }, { status: res.status, headers })
  } catch (error) {
    console.error("Customer login error:", error)
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    )
  }
}
