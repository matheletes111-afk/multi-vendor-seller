import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { sendPasswordResetOtpEmail } from "@/lib/email"
import { getAppBaseUrl, sendPasswordResetSms, normalizePhoneNumber } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

const OTP_EXPIRY_MS = 10 * 60 * 1000
const COOLDOWN_MS = 60 * 1000

/** POST /api/riderapp/auth/forgot-password/send-otp — Body: { email } or { phone } */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const rawCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    // 🛡️ Security Guard: IP rate limit & Turnstile check (defer phone quota until account eligibility is confirmed)
    const sec = await validateRequestSecurity(request, {
      action: "forgot_password",
      isMobile: false,
      phone: body.phone,
      countryCode: rawCountryCode || undefined,
      deferPhoneLimit: true,
      turnstileToken: body.turnstileToken || body["cf-turnstile-response"],
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ error: "Too many requests." }, { status: 429 })) as any
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phoneInput = typeof body.phone === "string" ? body.phone.trim() : ""
    const normalizedPhone = phoneInput ? normalizePhoneNumber(phoneInput, rawCountryCode || "+232") : ""

    if (!email && !normalizedPhone) {
      return NextResponse.json({ error: "Email or phone number is required." }, { status: 400 })
    }

    const whereOr: any[] = []
    if (email) {
      whereOr.push({ email })
    }
    if (phoneInput) {
      whereOr.push(...buildPhoneLookupOrFilters(phoneInput, rawCountryCode))
    }

    const user = await prisma.user.findFirst({
      where: {
        role: UserRole.RIDER,
        OR: whereOr,
      },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        phoneCountryCode: true,
        isEmailVerified: true,
        emailOtpSentAt: true,
        rider: {
          select: {
            isSuspended: true,
            status: true,
          },
        },
      },
    })

    // Keep response generic to prevent account enumeration if not found
    if (!user || user.rider?.isSuspended || user.rider?.status === "SUSPENDED") {
      return NextResponse.json(
        { message: "If an active rider account exists, a reset OTP has been sent." },
        { status: 200 }
      )
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { error: `Please wait ${waitSec} seconds before requesting another OTP.` },
        { status: 429 }
      )
    }

    const smsAuth = await authorizeUserSmsDispatch({
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      hasEmailFallback: Boolean(user.email),
      phoneRequestedDirectly: Boolean(phoneInput && !email),
    })
    if (smsAuth.blockingResponse) {
      return smsAuth.blockingResponse as any
    }

    const otp = randomInt(100000, 999999).toString()
    await prisma.user.update({
      where: { id: user.id },
      data: {
        verifyEmailOtp: otp,
        emailVerificationExpires: new Date(Date.now() + OTP_EXPIRY_MS),
        emailOtpSentAt: now,
      },
    })

    const baseUrl = getAppBaseUrl(request)
    const identifierParam = user.email ? `email=${encodeURIComponent(user.email)}` : `phone=${encodeURIComponent(user.phone || "")}`
    const resetLink = `${baseUrl}/riderapp/reset-password?${identifierParam}`

    const sendPromises: Promise<any>[] = []
    if (smsAuth.canSendSms && user.phone) {
      sendPromises.push(
        sendPasswordResetSms({
          to: user.phone,
          countryCode: user.phoneCountryCode,
          otp,
          name: user.name,
          resetLink,
        })
      )
    }
    if (user.email) {
      sendPromises.push(
        sendPasswordResetOtpEmail({ to: user.email, otp, name: user.name, resetLink })
      )
    }

    await Promise.allSettled(sendPromises)

    return NextResponse.json(
      { message: "If an active rider account exists, a reset OTP has been sent." },
      { status: 200 }
    )
  } catch (error) {
    console.error("Rider forgot-password send-otp error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
