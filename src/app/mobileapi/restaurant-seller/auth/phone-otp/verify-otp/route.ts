import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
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
          role: UserRole
          sellerType: string
          phone: string | null
          phoneCountryCode: string | null
          isEmailVerified: boolean
          createdAt: Date
          updatedAt: Date
          sellerInfo: { isApproved: boolean; isSuspended: boolean; onboardingCompleted: boolean; onboardingStep: number; mobileStep: number } | null
        }
        tokens: { accessToken: string; refreshToken: string; expiresIn: number }
        sessionInfo: { expiresIn: number; tokenType: "Bearer" }
      }
    }
  | { success: false; error: string; expired?: boolean; needsApproval?: boolean; isSuspended?: boolean; approvalStatus?: string }

/** POST /mobileapi/restaurant-seller/auth/phone-otp/verify-otp — Body: { phone, otp } */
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
        role: UserRole.SELLER_RESTAURANT,
        OR: buildPhoneLookupOrFilters(phoneInput, countryCodeInput),
      },
      select: {
        password: true,
        id: true,
        email: true,
        name: true,
        role: true,
        phone: true,
        phoneCountryCode: true,
        isEmailVerified: true,
        verifyEmailOtp: true,
        emailVerificationExpires: true,
        createdAt: true,
        updatedAt: true,
        restaurantSeller: { select: { isApproved: true, isSuspended: true, onboardingCompleted: true, onboardingStep: true } },
      },
    })

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ success: false, error: "Invalid phone number or OTP." }, { status: 400 })
    }
    if (!user.restaurantSeller) {
      return NextResponse.json({ success: false, error: "Restaurant seller account not properly configured. Please contact support." }, { status: 403 })
    }
    if (!user.restaurantSeller.isApproved && user.restaurantSeller.onboardingCompleted) {
      return NextResponse.json(
        {
          success: false,
          error: "Your account is pending admin approval.",
          needsApproval: true,
          approvalStatus: "PENDING",
        },
        { status: 403 }
      )
    }
    if (user.restaurantSeller.isSuspended) {
      return NextResponse.json({ success: false, error: "Your account has been suspended. Please contact support.", isSuspended: true }, { status: 403 })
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
      data: {
        isEmailVerified: true,
        verifyEmailOtp: null,
        emailVerificationExpires: null,
        emailOtpSentAt: null,
      },
    })
    await resetOtpRateLimit(rateLimitKey)

    const tokens = generateMobileTokens({ userId: user.id, email: user.email, phone: user.phone, role: user.role, passwordHash: user.password })
    return NextResponse.json({
      success: true,
      message: "OTP login successful",
      data: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          sellerType: "restaurant",
          phone: user.phone,
          phoneCountryCode: user.phoneCountryCode,
          isEmailVerified: true,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
          sellerInfo: {
            ...user.restaurantSeller,
            mobileStep: Math.max(1, (user.restaurantSeller?.onboardingStep || 1) - 1)
          },
        },
        tokens,
        sessionInfo: { expiresIn: tokens.expiresIn, tokenType: "Bearer" },
      },
    })
  } catch (error) {
    console.error("Mobile restaurant seller phone-otp verify error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
