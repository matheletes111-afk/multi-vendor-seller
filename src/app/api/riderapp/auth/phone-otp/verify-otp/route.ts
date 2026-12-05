import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { createOtpLoginToken } from "@/lib/web-otp-login"
import { ensureRiderProfile, isRiderSuspended } from "@/lib/rider-auth"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"
import { isValidE164, normalizePhoneNumber } from "@/lib/twilio-sms"
import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"

/** POST /api/riderapp/auth/phone-otp/verify-otp — Body: { phone, phoneCountryCode?, otp } */
export async function POST(request: Request) {
  try {
    const ipCheck = await checkIpRateLimit(request, { action: "phone_otp_verify", maxRequests: 15, windowSeconds: 60 })
    if (!ipCheck.allowed) {
      return (ipCheck.response || NextResponse.json({ error: "Too many attempts. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const phoneInput = typeof body.phone === "string" ? body.phone : ""
    const countryCodeInput =
      typeof body.phoneCountryCode === "string" && body.phoneCountryCode.trim()
        ? body.phoneCountryCode.trim()
        : "+232"
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""
    const normalizedPhone = normalizePhoneNumber(phoneInput, countryCodeInput)

    if (!isValidE164(normalizedPhone) || !otp) {
      return NextResponse.json(
        { error: "Phone number and OTP are required." },
        { status: 400 }
      )
    }

    const rateLimitKey = `${normalizedPhone}:rider-verify-otp`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` },
        { status: 429 }
      )
    }

    const user = await prisma.user.findFirst({
      where: {
        role: UserRole.RIDER,
        OR: buildPhoneLookupOrFilters(phoneInput, countryCodeInput),
      },
      select: {
        id: true,
        email: true,
        phone: true,
        phoneCountryCode: true,
        verifyEmailOtp: true,
        emailVerificationExpires: true,
        isEmailVerified: true,
        rider: {
          select: {
            id: true,
            isSuspended: true,
            status: true,
          },
        },
      },
    })

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid phone number or OTP." }, { status: 400 })
    }

    if (isRiderSuspended(user.rider)) {
      return NextResponse.json(
        { error: "Your rider account has been suspended. Please contact support." },
        { status: 403 }
      )
    }

    if (user.verifyEmailOtp !== otp) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid OTP." }, { status: 400 })
    }

    if (!user.emailVerificationExpires || user.emailVerificationExpires < new Date()) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "OTP has expired. Please request a new one." }, { status: 400 })
    }

    // Auto-verify email/phone on successful OTP verification if needed
    await prisma.user.update({
      where: { id: user.id },
      data: {
        isEmailVerified: true,
        verifyEmailOtp: null,
        emailVerificationExpires: null,
        emailOtpSentAt: null,
      },
    })

    await resetOtpRateLimit(rateLimitKey)

    const riderProfile = await ensureRiderProfile(user.id, user.rider)
    if (!riderProfile) {
      return NextResponse.json(
        { error: "Rider profile not found. Please contact support." },
        { status: 403 }
      )
    }

    const otpLoginToken = createOtpLoginToken(user.email || user.phone, UserRole.RIDER, {
      userId: user.id,
      phone: user.phone,
      email: user.email,
    })
    return NextResponse.json(
      { message: "OTP verified successfully.", otpLoginToken, email: user.email, phone: user.phone, loginUrl: "/riderapp" },
      { status: 200 }
    )
  } catch (error) {
    console.error("Rider phone-otp verify error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
