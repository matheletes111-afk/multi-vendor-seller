import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { validateRequestSecurity } from "@/lib/security-guard"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

// Define request body interface
interface VerifyOtpRequest {
  email?: string
  phone?: string
  phoneCountryCode?: string
  otp: string
}

// Define user select type
interface UserWithOtpInfo {
  id: string
  email: string | null
  phone: string | null
  name: string | null
  verifyEmailOtp: string | null
  emailVerificationExpires: Date | null
  isEmailVerified: boolean
}

// Define base data for verified responses
interface VerifiedResponseData {
  email: string | null
  phone: string | null
  isEmailVerified: true
  approvalStatus: "PENDING"
  loginAvailable: true
  sellerType: string
}

// Define success response for already verified
interface AlreadyVerifiedResponse {
  success: true
  message: string
  data: VerifiedResponseData
}

// Define success response for newly verified
interface NewlyVerifiedResponse {
  success: true
  message: string
  data: VerifiedResponseData & {
    nextSteps: string
  }
}

// Define error response type
interface ErrorResponse {
  success: false
  error: string
  expired?: boolean
}

// Union type for all possible responses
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

    // Parse request body with error handling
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

    // Validation
    if ((!email && !phone) || !otp) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Email or mobile number, and OTP are required" 
        },
        { status: 400 }
      )
    }

    // Validate OTP format (6 digits)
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

    // Find user with SELLER_SERVICE role
    let user: UserWithOtpInfo | null = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { 
          email,
          role: UserRole.SELLER_SERVICE 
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
          role: UserRole.SELLER_SERVICE,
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

    // Check if already verified
    if (user.isEmailVerified) {
      const responseData: VerifiedResponseData = {
        email: user.email,
        phone: user.phone,
        isEmailVerified: true,
        approvalStatus: "PENDING",
        loginAvailable: true,
        sellerType: "service"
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

    // Check if OTP exists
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

    // Verify OTP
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

    // Check OTP expiry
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

    // Update user as verified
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

    // Return success message - NO TOKENS, just verification message
    const responseData: NewlyVerifiedResponse["data"] = {
      email: user.email,
      phone: user.phone,
      isEmailVerified: true,
      approvalStatus: "PENDING",
      loginAvailable: true,
      nextSteps: "Please login to complete your onboarding process.",
      sellerType: "service"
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
    console.error("Mobile service seller verify-otp error:", error)
    
    // Handle specific error types
    if (error instanceof Error) {
      if (error.message.includes("prisma")) {
        return NextResponse.json<ErrorResponse>(
          { 
            success: false,
            error: "Database error occurred" 
          },
          { status: 500 }
        )
      }
    }

    return NextResponse.json<ErrorResponse>(
      { 
        success: false,
        error: "Internal server error" 
      },
      { status: 500 }
    )
  }
}