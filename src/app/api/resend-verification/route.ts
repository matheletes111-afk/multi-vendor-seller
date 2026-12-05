import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomBytes } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { sendVerificationEmail } from "@/lib/email"
import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"
import { isDisposableEmail } from "@/lib/phone-validation"

const COOLDOWN_MS = 60 * 1000

/** POST /api/resend-verification — Resend verification email/SMS. Body: { email, phone, phoneCountryCode } */
export async function POST(request: Request) {
  try {
    // 🛡️ Security Guard: IP rate limit (3/min)
    const sec = await validateRequestSecurity(request, {
      action: "resend_otp",
      isMobile: false,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""

    if (!email && !phone) {
      return NextResponse.json({ error: "Mobile number or email is required" }, { status: 400 })
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email },
        select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, isEmailVerified: true, emailOtpSentAt: true },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, isEmailVerified: true, emailOtpSentAt: true },
      })
    }

    if (!user) {
      return NextResponse.json({ error: "No account found with this credential." }, { status: 404 })
    }

    if (user.isEmailVerified) {
      return NextResponse.json({ message: "Account is already verified. You can sign in." }, { status: 200 })
    }

    if (user.email && isDisposableEmail(user.email)) {
      return NextResponse.json({ error: "Disposable email addresses are not permitted." }, { status: 400 })
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { error: `Please wait ${waitSec} seconds before requesting another verification link.` },
        { status: 429 }
      )
    }

    const smsAuth = await authorizeUserSmsDispatch({
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      hasEmailFallback: Boolean(user.email),
      phoneRequestedDirectly: Boolean(phone && !email),
    })
    if (smsAuth.blockingResponse) {
      return smsAuth.blockingResponse
    }

    const verifyEmailOtp = randomBytes(32).toString("hex")
    const emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/api/verify-email?token=${verifyEmailOtp}`

    await prisma.user.update({
      where: { id: user.id },
      data: { verifyEmailOtp, emailVerificationExpires, emailOtpSentAt: now },
    })

    const sendPromises: Promise<any>[] = []
    if (smsAuth.canSendSms && user.phone) {
      sendPromises.push(
        sendEmailVerificationSms({
          to: user.phone,
          countryCode: user.phoneCountryCode,
          verificationLink,
          name: user.name,
        })
      )
    }
    if (user.email) {
      sendPromises.push(
        sendVerificationEmail({
          to: user.email,
          verificationLink,
          name: user.name,
        })
      )
    }

    await Promise.allSettled(sendPromises)

    const sentSms = Boolean(smsAuth.canSendSms && user.phone)
    return NextResponse.json({
      message: sentSms && user.email
        ? "Verification email and SMS sent. Please check your inbox or phone."
        : sentSms
          ? "Verification SMS sent. Please check your mobile phone."
          : "Verification email sent. Please check your inbox.",
    }, { status: 200 })
  } catch (error) {
    console.error("Resend verification error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
