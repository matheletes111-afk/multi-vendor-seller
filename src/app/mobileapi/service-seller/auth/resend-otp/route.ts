import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { sendVerificationOtpEmail } from "@/lib/email"
import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

// Constants
const OTP_EXPIRY_MS = 10 * 60 * 1000 // 10 minutes
const RESEND_COOLDOWN_MS = 60 * 1000 // 1 minute cooldown

// Define request body interface
interface ResendOtpRequest {
  email?: string
  phone?: string
  phoneCountryCode?: string
}

// Define user select type
interface UserWithOtpInfo {
  id: string
  email: string | null
  phone: string | null
  phoneCountryCode: string | null
  name: string | null
  isEmailVerified: boolean
  emailOtpSentAt: Date | null
}

// Define success response type
interface SuccessResponse {
  success: true
  message: string
  data: {
    email: string | null
    phone: string | null
    expiresIn: number
    resendCooldown: number
  }
}

// Define error response type
interface ErrorResponse {
  success: false
  error: string
  alreadyVerified?: boolean
  waitTime?: number
}

// Union type for all possible responses
type ApiResponse = SuccessResponse | ErrorResponse

export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    // 🛡️ Security Guard: IP rate limit (3/min)
    const sec = await validateRequestSecurity(request, {
      action: "resend_otp",
      isMobile: true,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ success: false, error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    // Parse request body with error handling
    let body: ResendOtpRequest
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

    // Validation
    if (!email && !phone) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Email or mobile number is required" 
        },
        { status: 400 }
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
          name: true,
          phone: true,
          phoneCountryCode: true,
          isEmailVerified: true,
          emailOtpSentAt: true,
        }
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
          name: true,
          phone: true,
          phoneCountryCode: true,
          isEmailVerified: true,
          emailOtpSentAt: true,
        }
      }) as UserWithOtpInfo | null
    }

    if (!user) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Seller not found with this email or mobile number" 
        },
        { status: 404 }
      )
    }

    // Check if already verified
    if (user.isEmailVerified) {
      return NextResponse.json<ErrorResponse>(
        { 
          success: false,
          error: "Account already verified. Please login.",
          alreadyVerified: true
        },
        { status: 400 }
      )
    }

    // Check cooldown period
    if (user.emailOtpSentAt) {
      const timeSinceLastOtp = Date.now() - user.emailOtpSentAt.getTime()
      if (timeSinceLastOtp < RESEND_COOLDOWN_MS) {
        const waitTime = Math.ceil((RESEND_COOLDOWN_MS - timeSinceLastOtp) / 1000)
        return NextResponse.json<ErrorResponse>(
          { 
            success: false,
            error: `Please wait ${waitTime} seconds before requesting a new OTP`,
            waitTime
          },
          { status: 429 }
        )
      }
    }

    const smsAuth = await authorizeUserSmsDispatch({
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      hasEmailFallback: Boolean(user.email),
      phoneRequestedDirectly: Boolean(phone && !email),
    })
    if (smsAuth.blockingResponse) {
      return smsAuth.blockingResponse as any
    }

    // Generate new OTP
    const newOtp = randomInt(100000, 999999).toString()
    const newExpiry = new Date(Date.now() + OTP_EXPIRY_MS)
    const now = new Date()

    // Update user with new OTP
    await prisma.user.update({
      where: { id: user.id },
      data: {
        verifyEmailOtp: newOtp,
        emailVerificationExpires: newExpiry,
        emailOtpSentAt: now,
      }
    })

    // Send OTP email & SMS
    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/api/verify-email?token=${newOtp}`

    const sendPromises: Promise<any>[] = []
    if (smsAuth.canSendSms && user.phone) {
      sendPromises.push(
        sendEmailVerificationSms({
          to: user.phone,
          countryCode: user.phoneCountryCode,
          verificationLink,
          otp: newOtp,
          name: user.name,
        })
      )
    }
    if (user.email) {
      sendPromises.push(
        sendVerificationOtpEmail({
          to: user.email,
          otp: newOtp,
          name: user.name,
          verificationLink,
        })
      )
    }

    try {
      await Promise.allSettled(sendPromises)
    } catch (sendError) {
      console.error("Failed to send OTP email/SMS:", sendError)
    }

    const sentSms = Boolean(smsAuth.canSendSms && user.phone)
    // Return success response
    return NextResponse.json<SuccessResponse>(
      { 
        success: true,
        message: sentSms && user.email
          ? "New OTP sent to your email and mobile number"
          : sentSms
            ? "New OTP sent to your mobile number via SMS"
            : "New OTP sent to your email address",
        data: {
          email: user.email,
          phone: user.phone,
          expiresIn: OTP_EXPIRY_MS / 1000, // in seconds
          resendCooldown: RESEND_COOLDOWN_MS / 1000 // in seconds
        }
      },
      { status: 200 }
    )

  } catch (error) {
    console.error("Mobile service seller resend-otp error:", error)
    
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