import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { validateRequestSecurity } from "@/lib/security-guard"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

/**
 * POST /mobileapi/rider/auth/verify-otp
 * Body: { email, phone, phoneCountryCode, otp }
 */
export async function POST(request: Request) {
  try {
    const sec = await validateRequestSecurity(request, {
      action: "reg_verify_otp",
      isMobile: true,
      maxRequests: 15,
      windowSeconds: 60,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ success: false, error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""

    if (!otp || (!email && !phone)) {
      return NextResponse.json(
        { success: false, error: "Mobile number or email and OTP code are required" },
        { status: 400 }
      )
    }
    if (!/^\d{6}$/.test(otp)) {
      return NextResponse.json(
        { success: false, error: "OTP must be 6 digits" },
        { status: 400 }
      )
    }

    const rateLimitKey = `${normalizeOtpRateLimitIdentifier({ email, phone, phoneCountryCode })}:mobile-rider-reg-verify-otp`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json(
        { success: false, error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` },
        { status: 429 }
      )
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.RIDER },
        select: {
          id: true,
          email: true,
          phone: true,
          isEmailVerified: true,
          verifyEmailOtp: true,
          emailVerificationExpires: true,
          rider: true,
        },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.RIDER, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: {
          id: true,
          email: true,
          phone: true,
          isEmailVerified: true,
          verifyEmailOtp: true,
          emailVerificationExpires: true,
          rider: true,
        },
      })
    }

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json(
        { success: false, error: "Rider account not found." },
        { status: 404 }
      )
    }

    if (user.isEmailVerified) {
      return NextResponse.json({
        success: true,
        message: "Account is already verified. You can now log in to the Rider app.",
        data: {
          email: user.email,
          phone: user.phone,
          isEmailVerified: true,
          loginAvailable: true,
        },
      })
    }

    const now = new Date()
    if (
      user.verifyEmailOtp !== otp ||
      !user.emailVerificationExpires ||
      user.emailVerificationExpires < now
    ) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json(
        { success: false, error: "Invalid or expired OTP code." },
        { status: 400 }
      )
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        isEmailVerified: true,
        emailVerified: new Date(),
        verifyEmailOtp: null,
        emailVerificationExpires: null,
      },
    })

    await resetOtpRateLimit(rateLimitKey)

    return NextResponse.json({
      success: true,
      message: "Account verified successfully! You can now log in to complete your rider onboarding.",
      data: {
        email: user.email,
        phone: user.phone,
        isEmailVerified: true,
        loginAvailable: true,
        onboardingCompleted: user.rider?.onboardingCompleted ?? false,
      },
    })
  } catch (error) {
    console.error("Mobile rider verify-otp error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error during verification." },
      { status: 500 }
    )
  }
}
