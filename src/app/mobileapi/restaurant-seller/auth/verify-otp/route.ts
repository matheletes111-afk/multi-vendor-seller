import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { validateRequestSecurity } from "@/lib/security-guard"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

interface VerifyOtpRequest {
  email?: string
  phone?: string
  phoneCountryCode?: string
  otp: string
}

interface UserWithOtpInfo {
  id: string
  email: string | null
  phone: string | null
  name: string | null
  verifyEmailOtp: string | null
  emailVerificationExpires: Date | null
  isEmailVerified: boolean
}

interface VerifiedResponseData {
  email: string | null
  phone: string | null
  isEmailVerified: true
  approvalStatus: "PENDING"
  loginAvailable: true
  sellerType: string
}

interface AlreadyVerifiedResponse {
  success: true
  message: string
  data: VerifiedResponseData
}

interface NewlyVerifiedResponse {
  success: true
  message: string
  data: VerifiedResponseData & {
    nextSteps: string
  }
}

interface ErrorResponse {
  success: false
  error: string
  expired?: boolean
}

type ApiResponse = AlreadyVerifiedResponse | NewlyVerifiedResponse | ErrorResponse

export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    const sec = await validateRequestSecurity(request, {
      action: "reg_verify_otp",
      isMobile: true,
      maxRequests: 15,
      windowSeconds: 60,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json<ErrorResponse>({ success: false, error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    let body: VerifyOtpRequest
    try {
      body = await request.json()
    } catch {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Invalid JSON payload" 
        },
        { status: 400 }
      )
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""

    if ((!email && !phone) || !otp) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Email or mobile number, and OTP are required" 
        },
        { status: 400 }
      )
    }

    const otpRegex = /^\d{6}$/
    if (!otpRegex.test(otp)) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "OTP must be 6 digits" 
        },
        { status: 400 }
      )
    }

    const rateLimitKey = `${normalizeOtpRateLimitIdentifier({ email, phone, phoneCountryCode })}:reg-verify-otp`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json<ErrorResponse>(
        { success: false, error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` },
        { status: 429 }
      )
    }

    let user: UserWithOtpInfo | null = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { 
          email,
          role: UserRole.SELLER_RESTAURANT 
        },
        select: { 
          id: true, 
          email: true,
          phone: true,
          name: true,
          verifyEmailOtp: true, 
          emailVerificationExpires: true, 
          isEmailVerified: true
        },
      }) as UserWithOtpInfo | null
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { 
          role: UserRole.SELLER_RESTAURANT,
          OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any,
        },
        select: { 
          id: true, 
          email: true,
          phone: true,
          name: true,
          verifyEmailOtp: true, 
          emailVerificationExpires: true, 
          isEmailVerified: true
        },
      }) as UserWithOtpInfo | null
    }

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Invalid email/mobile number or OTP." 
        },
        { status: 400 }
      )
    }

    if (user.isEmailVerified) {
      const responseData: VerifiedResponseData = {
        email: user.email,
        phone: user.phone,
        isEmailVerified: true,
        approvalStatus: "PENDING",
        loginAvailable: true,
        sellerType: "restaurant"
      }

      return NextResponse.json<AlreadyVerifiedResponse>(
        { 
          success: true,
          message: "Your account is verified successfully. You can now login to complete your onboarding profile.",
          data: responseData
        },
        { status: 200 }
      )
    }

    if (!user.verifyEmailOtp) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "No OTP found. Please request a new one.",
          expired: true
        },
        { status: 400 }
      )
    }

    if (user.verifyEmailOtp !== otp) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Invalid OTP." 
        },
        { status: 400 }
      )
    }

    const now = new Date()
    if (!user.emailVerificationExpires || user.emailVerificationExpires < now) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "OTP has expired. Please request a new one.",
          expired: true
        },
        { status: 400 }
      )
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

    const responseData: NewlyVerifiedResponse["data"] = {
      email: user.email,
      phone: user.phone,
      isEmailVerified: true,
      approvalStatus: "PENDING",
      loginAvailable: true,
      nextSteps: "Please login to complete your onboarding process.",
      sellerType: "restaurant"
    }

    return NextResponse.json<NewlyVerifiedResponse>(
      { 
        success: true,
        message: "Your account is verified successfully. You can now login to complete your onboarding profile.",
        data: responseData
      },
      { status: 200 }
    )

  } catch (error) {
    console.error("Mobile restaurant seller verify-otp error:", error)
    return NextResponse.json<ErrorResponse>(
      { 
        success: false,
        error: "Internal server error" 
      },
      { status: 500 }
    )
  }
}
