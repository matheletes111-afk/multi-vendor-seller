import { checkPhoneOtpLimit } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"
import { isAllowedSmsDestination, isValidE164, normalizePhoneNumber, sendSmsViaTwilio } from "@/lib/twilio-sms"

const OTP_EXPIRY_MS = 10 * 60 * 1000
const COOLDOWN_MS = 60 * 1000

/** POST /api/restaurant-seller/auth/phone-otp/send-otp — Body: { phone } */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const phoneInput = typeof body.phone === "string" ? body.phone : ""
    const countryCodeInput =
      typeof body.phoneCountryCode === "string" && body.phoneCountryCode.trim()
        ? body.phoneCountryCode.trim()
        : "+232"
    const normalizedPhone = normalizePhoneNumber(phoneInput, countryCodeInput)
    // 🛡️ Security Guard: IP rate limit & Turnstile check (defer phone quota until account eligibility is confirmed)
    const sec = await validateRequestSecurity(request, {
      action: "phone_otp",
      isMobile: false,
      phone: normalizedPhone,
      countryCode: countryCodeInput,
      deferPhoneLimit: true,
      turnstileToken: body.turnstileToken || body["cf-turnstile-response"],
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ error: "Too many requests." }, { status: 429 })) as any
    }

    if (!isValidE164(normalizedPhone)) {
      return NextResponse.json(
        { error: "Enter a valid phone number with country code. Example: +919876543210" },
        { status: 400 }
      )
    }
    if (!isAllowedSmsDestination(normalizedPhone)) {
      return NextResponse.json(
        { error: "SMS verification is currently only supported for Sierra Leone (+232) and India (+91) numbers." },
        { status: 400 }
      )
    }

    const user = await prisma.user.findFirst({
      where: {
        role: UserRole.SELLER_RESTAURANT,
        OR: buildPhoneLookupOrFilters(phoneInput, countryCodeInput),
      },
      select: { id: true, name: true, email: true, isEmailVerified: true, emailOtpSentAt: true },
    })

    if (!user) {
      return NextResponse.json(
        { error: "No restaurant seller account found with this phone number." },
        { status: 404 }
      )
    }
    if (!user.isEmailVerified) {
      const errorMsg = user.email
        ? "Please verify your email first before OTP login."
        : "Please verify your account/mobile number first before OTP login."
      return NextResponse.json({ error: errorMsg }, { status: 400 })
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { error: `Please wait ${waitSec} seconds before requesting another OTP.` },
        { status: 429 }
      )
    }

    const phoneLimit = await checkPhoneOtpLimit(normalizedPhone)
    if (!phoneLimit.allowed) {
      return (phoneLimit.response || NextResponse.json({ error: "OTP limit reached for this phone number." }, { status: 429 })) as any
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

    await sendSmsViaTwilio({
      to: normalizedPhone,
      body: `Your restaurant seller login OTP is ${otp}. It expires in 10 minutes.`,
    })

    return NextResponse.json({ message: "OTP sent to your phone." }, { status: 200 })
  } catch (error) {
    console.error("Restaurant seller phone-otp send error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
