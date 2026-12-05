import { NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { validateRequestSecurity } from "@/lib/security-guard"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

interface ResetRequest {
  email?: string
  phone?: string
  phoneCountryCode?: string
  otp: string
  newPassword: string
}

type ApiResponse =
  | { success: true; message: string; data: { loginUrl: string } }
  | { success: false; error: string; expired?: boolean }

/** POST /mobileapi/service-seller/auth/forgot-password/reset */
export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    const sec = await validateRequestSecurity(request, {
      action: "forgot_password_reset",
      isMobile: true,
      maxRequests: 15,
      windowSeconds: 60,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ success: false, error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    const body = (await request.json().catch(() => ({}))) as Partial<ResetRequest> & { identifier?: string }
    const rawIdentifier = typeof body.identifier === "string" ? body.identifier.trim() : ""
    let email = typeof body.email === "string" ? body.email.toLowerCase().trim() : ""
    let phone = typeof body.phone === "string" ? body.phone.trim() : ""
    if (!email && !phone && rawIdentifier) {
      if (rawIdentifier.includes("@")) {
        email = rawIdentifier.toLowerCase()
      } else {
        phone = rawIdentifier
      }
    }
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : ""

    if ((!email && !phone) || !otp || !newPassword) {
      return NextResponse.json({ success: false, error: "Email or mobile number, OTP and new password are required" }, { status: 400 })
    }
    if (!/^\d{6}$/.test(otp)) {
      return NextResponse.json({ success: false, error: "OTP must be 6 digits" }, { status: 400 })
    }
    if (newPassword.length < 6) {
      return NextResponse.json({ success: false, error: "Password must be at least 6 characters long" }, { status: 400 })
    }

    const identifier = normalizeOtpRateLimitIdentifier({ email, phone, phoneCountryCode })
    const rateLimitKey = `${identifier}:forgot-password-reset`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json({ success: false, error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` }, { status: 429 })
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.SELLER_SERVICE },
        select: { id: true, isEmailVerified: true, verifyEmailOtp: true, emailVerificationExpires: true },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.SELLER_SERVICE, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: { id: true, isEmailVerified: true, verifyEmailOtp: true, emailVerificationExpires: true },
      })
    }

    if (
      !user ||
      user.verifyEmailOtp !== otp ||
      !user.emailVerificationExpires ||
      user.emailVerificationExpires < new Date()
    ) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ success: false, error: "Invalid credentials or OTP" }, { status: 400 })
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10)
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        isEmailVerified: true,
        verifyEmailOtp: null,
        emailVerificationExpires: null,
        emailOtpSentAt: null,
      },
    })

    await resetOtpRateLimit(rateLimitKey)

    return NextResponse.json(
      { success: true, message: "Password reset successful.", data: { loginUrl: "/service-seller/login?reset=1" } },
      { status: 200 }
    )
  } catch (error) {
    console.error("Mobile service-seller forgot-password reset error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
