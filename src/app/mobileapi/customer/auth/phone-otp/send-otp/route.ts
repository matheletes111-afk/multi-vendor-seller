import { checkPhoneOtpLimit } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"
import { isAllowedSmsDestination, isValidE164, normalizePhoneNumber, sendSmsViaTwilio } from "@/lib/twilio-sms"

const OTP_EXPIRY_MS = 10 * 60 * 1000
const RESEND_COOLDOWN_MS = 60 * 1000

type ApiResponse =
  | { success: true; message: string; data: { phone: string; expiresIn: number; resendCooldown: number } }
  | { success: false; error: string; waitTime?: number }

/** POST /mobileapi/customer/auth/phone-otp/send-otp — Body: { phone } (E.164). Same rules as web /api/customer/auth/phone-otp/send-otp */
export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    const body = await request.json().catch(() => ({}))
    const phoneInput = typeof body.phone === "string" ? body.phone : ""
    const countryCodeInput =
      typeof body.phoneCountryCode === "string" && body.phoneCountryCode.trim()
        ? body.phoneCountryCode.trim()
        : "+232"
    const normalizedPhone = normalizePhoneNumber(phoneInput, countryCodeInput)
    // 🛡️ Security Guard: IP rate limit & Mobile App check (defer phone quota until account eligibility is confirmed)
    const sec = await validateRequestSecurity(request, {
      action: "phone_otp",
      isMobile: true,
      phone: normalizedPhone,
      countryCode: countryCodeInput,
      deferPhoneLimit: true,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ success: false, error: "Too many requests." }, { status: 429 })) as any
    }

    if (!isValidE164(normalizedPhone)) {
      return NextResponse.json(
        { success: false, error: "Enter a valid phone number with country code. Example: +919876543210" },
        { status: 400 }
      )
    }
    if (!isAllowedSmsDestination(normalizedPhone)) {
      return NextResponse.json(
        { success: false, error: "SMS verification is currently only supported for Sierra Leone (+232) and India (+91) numbers." },
        { status: 400 }
      )
    }

    const user = await prisma.user.findFirst({
      where: {
        role: UserRole.CUSTOMER,
        OR: buildPhoneLookupOrFilters(phoneInput, countryCodeInput),
      },
      select: { id: true, emailOtpSentAt: true },
    })

    if (!user) {
      return NextResponse.json(
        { success: false, error: "No customer account found with this phone number." },
        { status: 404 }
      )
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < RESEND_COOLDOWN_MS) {
      const waitTime = Math.ceil((RESEND_COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { success: false, error: `Please wait ${waitTime} seconds before requesting a new OTP`, waitTime },
        { status: 429 }
      )
    }

    const phoneLimit = await checkPhoneOtpLimit(normalizedPhone)
    if (!phoneLimit.allowed) {
      return (phoneLimit.response || NextResponse.json({ success: false, error: "OTP limit reached for this phone number." }, { status: 429 })) as any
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
      body: `Your login OTP is ${otp}. It expires in 10 minutes.`,
    })

    return NextResponse.json({
      success: true,
      message: "Login OTP sent successfully",
      data: {
        phone: normalizedPhone,
        expiresIn: OTP_EXPIRY_MS / 1000,
        resendCooldown: RESEND_COOLDOWN_MS / 1000,
      },
    })
  } catch (error: any) {
    console.error("Mobile customer phone-otp send error:", error)
    return NextResponse.json(
      { success: false, error: error?.message || "Internal server error" },
      { status: 500 }
    )
  }
}
