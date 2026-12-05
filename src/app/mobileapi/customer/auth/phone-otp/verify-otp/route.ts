import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { generateMobileTokens } from "@/lib/mobile-jwt"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"
import { isValidE164, normalizePhoneNumber } from "@/lib/twilio-sms"

type ApiResponse =
  | {
      success: true
      message: string
      data: {
        user: {
          id: string
          email: string | null
          name: string | null
          image: string | null
          role: UserRole
          phone: string | null
          phoneCountryCode: string | null
          isEmailVerified: boolean
          createdAt: Date
          updatedAt: Date
        }
        tokens: { accessToken: string; refreshToken: string; expiresIn: number }
        sessionInfo: { expiresIn: number; tokenType: "Bearer" }
      }
    }
  | { success: false; error: string; expired?: boolean }

/** POST /mobileapi/customer/auth/phone-otp/verify-otp — Body: { phone, otp }. Same lookup rules as web /api/customer/auth/phone-otp/verify-otp */
export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    const sec = await validateRequestSecurity(request, {
      action: "phone_otp_verify",
      isMobile: true,
      maxRequests: 15,
      windowSeconds: 60,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ success: false, error: "Too many attempts. Please wait." }, { status: 429 })) as any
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
      return NextResponse.json({ success: false, error: "Phone number and OTP are required." }, { status: 400 })
    }
    if (!/^\d{6}$/.test(otp)) return NextResponse.json({ success: false, error: "OTP must be 6 digits" }, { status: 400 })

    const rateLimitKey = `${normalizedPhone}:verify-otp`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json({ success: false, error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` }, { status: 429 })
    }

    const user = await prisma.user.findFirst({
      where: {
        role: UserRole.CUSTOMER,
        OR: buildPhoneLookupOrFilters(phoneInput, countryCodeInput),
      },
      select: {
        password: true,
        id: true,
        email: true,
        role: true,
        verifyEmailOtp: true,
        emailVerificationExpires: true,
      },
    })

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ success: false, error: "Invalid phone number or OTP." }, { status: 400 })
    }
    if (user.verifyEmailOtp !== otp) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ success: false, error: "Invalid OTP." }, { status: 400 })
    }
    if (!user.emailVerificationExpires || user.emailVerificationExpires < new Date()) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ success: false, error: "OTP has expired. Please request a new one.", expired: true }, { status: 400 })
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, verifyEmailOtp: null, emailVerificationExpires: null, emailOtpSentAt: null },
    })
    await resetOtpRateLimit(rateLimitKey)

    const UserDetails = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        phone: true,
        phoneCountryCode: true,
        role: true,
        isEmailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    })

    const tokens = generateMobileTokens({ userId: user.id, email: user.email, phone: UserDetails.phone, role: user.role, passwordHash: user.password })

    return NextResponse.json({
      success: true,
      message: "OTP login successful",
      data: {
        user: UserDetails,
        tokens,
        sessionInfo: { expiresIn: tokens.expiresIn, tokenType: "Bearer" },
      },
    })
  } catch (error) {
    console.error("Mobile customer phone-otp verify error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
