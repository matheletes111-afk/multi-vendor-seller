import { NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

/** POST /api/customer/auth/forgot-password/reset — Body: { email, phone, phoneCountryCode, otp, newPassword } */
export async function POST(request: Request) {
  try {
    const ipCheck = await checkIpRateLimit(request, { action: "forgot_password_reset", maxRequests: 15, windowSeconds: 60 })
    if (!ipCheck.allowed) {
      return (ipCheck.response || NextResponse.json({ error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : ""

    if ((!email && !phone) || !otp || !newPassword) {
      return NextResponse.json({ error: "Email or mobile number, OTP and new password are required." }, { status: 400 })
    }
    if (newPassword.length < 6) {
      return NextResponse.json({ error: "Password must be at least 6 characters." }, { status: 400 })
    }

    const identifier = normalizeOtpRateLimitIdentifier({ email, phone, phoneCountryCode })
    const rateLimitKey = `${identifier}:forgot-password-reset`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json({ error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` }, { status: 429 })
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.CUSTOMER },
        select: {
          id: true,
          isEmailVerified: true,
          verifyEmailOtp: true,
          emailVerificationExpires: true,
        },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.CUSTOMER, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: {
          id: true,
          isEmailVerified: true,
          verifyEmailOtp: true,
          emailVerificationExpires: true,
        },
      })
    }

    if (!user || !user.isEmailVerified) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid credentials or OTP." }, { status: 400 })
    }
    const now = new Date()
    if (
      user.verifyEmailOtp !== otp ||
      !user.emailVerificationExpires ||
      user.emailVerificationExpires < now
    ) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid credentials or OTP." }, { status: 400 })
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10)
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        verifyEmailOtp: null,
        emailVerificationExpires: null,
        emailOtpSentAt: null,
      },
    })

    await resetOtpRateLimit(rateLimitKey)

    return NextResponse.json(
      { message: "Password reset successful.", loginUrl: "/customer/login?reset=1" },
      { status: 200 }
    )
  } catch (error) {
    console.error("Customer forgot-password reset error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
