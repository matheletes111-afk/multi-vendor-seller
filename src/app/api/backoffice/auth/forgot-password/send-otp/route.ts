import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { sendPasswordResetOtpEmail } from "@/lib/email"
import { getAppBaseUrl, sendPasswordResetSms } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

const OTP_EXPIRY_MS = 15 * 60 * 1000
const COOLDOWN_MS = 60 * 1000

/** POST /api/backoffice/auth/forgot-password/send-otp — Body: { identifier } */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const rawIdentifier = (typeof body.identifier === "string" ? body.identifier : typeof body.email === "string" ? body.email : "").trim()
    const rawCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const rawGuardPhone = typeof body.phone === "string" && body.phone.trim()
      ? body.phone.trim()
      : (rawIdentifier && !rawIdentifier.includes("@") ? rawIdentifier : "")
    // 🛡️ Security Guard: IP rate limit & Turnstile check (defer phone quota until account eligibility is confirmed)
    const sec = await validateRequestSecurity(request, {
      action: "forgot_password",
      isMobile: false,
      phone: rawGuardPhone,
      countryCode: rawCountryCode || undefined,
      deferPhoneLimit: true,
      turnstileToken: body.turnstileToken || body["cf-turnstile-response"],
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ error: "Too many requests." }, { status: 429 })) as any
    }

    if (!rawIdentifier) {
      return NextResponse.json({ error: "Email address or phone number is required." }, { status: 400 })
    }

    const isEmail = rawIdentifier.includes("@")
    let user: any = null

    if (isEmail) {
      user = await prisma.user.findFirst({
        where: {
          email: rawIdentifier.toLowerCase(),
          OR: [
            { isBackofficeUser: true },
            { role: UserRole.ADMIN },
          ],
        },
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          phoneCountryCode: true,
          emailOtpSentAt: true,
        },
      })
    } else {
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
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          phoneCountryCode: true,
          emailOtpSentAt: true,
        },
      })
    }

    if (!user) {
      // Don't leak whether account exists or not
      return NextResponse.json(
        { message: "If an account exists, a password reset code has been sent." },
        { status: 200 }
      )
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { error: `Please wait ${waitSec} seconds before requesting another code.` },
        { status: 429 }
      )
    }

    const smsAuth = await authorizeUserSmsDispatch({
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      hasEmailFallback: Boolean(user.email),
      phoneRequestedDirectly: !isEmail,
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
    const resetLink = `${baseUrl}/backoffice/reset-password?identifier=${encodeURIComponent(user.email || user.phone || rawIdentifier)}`

    // Dispatch via Email and/or SMS in parallel
    const promises: Promise<any>[] = []
    if (user.email) {
      promises.push(
        sendPasswordResetOtpEmail({
          to: user.email,
          otp,
          name: user.name,
          resetLink,
        })
      )
    }
    if (smsAuth.canSendSms && user.phone) {
      promises.push(
        sendPasswordResetSms({
          to: user.phone,
          countryCode: user.phoneCountryCode || "+232",
          otp,
          name: user.name,
          resetLink,
        })
      )
    }

    await Promise.allSettled(promises)

    return NextResponse.json({
      message: "If an account exists, a password reset code has been sent.",
      identifier: user.email || user.phone,
    }, { status: 200 })
  } catch (error: any) {
    console.error("Backoffice forgot-password send-otp error:", error)
    return NextResponse.json(
      { error: error.message || "Failed to dispatch password reset code." },
      { status: 500 }
    )
  }
}
