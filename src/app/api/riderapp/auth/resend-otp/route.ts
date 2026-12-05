import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { sendRiderVerificationEmail } from "@/lib/email"
import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

const OTP_EXPIRY_MS = 24 * 60 * 60 * 1000 // 24 hours
const COOLDOWN_MS = 60 * 1000 // 60 seconds

export async function POST(request: Request) {
  try {
    // 🛡️ Security Guard: IP rate limit (3/min)
    const sec = await validateRequestSecurity(request, {
      action: "resend_otp",
      isMobile: false,
    })
    if (!sec.allowed) {
      return (sec.response || NextResponse.json({ error: "Too many requests. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""

    if (!email && !phone) {
      return NextResponse.json(
        { success: false, error: "Mobile number or email is required." },
        { status: 400 }
      )
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.RIDER },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          phoneCountryCode: true,
          isEmailVerified: true,
          emailOtpSentAt: true,
        },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.RIDER, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          phoneCountryCode: true,
          isEmailVerified: true,
          emailOtpSentAt: true,
        },
      })
    }

    if (!user) {
      return NextResponse.json(
        { success: false, error: "Rider account not found." },
        { status: 404 }
      )
    }

    if (user.isEmailVerified) {
      return NextResponse.json({
        success: true,
        message: "Your account is already verified. You can sign in now.",
        isEmailVerified: true,
      })
    }

    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { success: false, error: `Please wait ${waitSec} seconds before requesting another code.` },
        { status: 429 }
      )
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

    const verifyEmailOtp = randomInt(100000, 999999).toString()
    const emailVerificationExpires = new Date(Date.now() + OTP_EXPIRY_MS)

    await prisma.user.update({
      where: { id: user.id },
      data: {
        verifyEmailOtp,
        emailVerificationExpires,
        emailOtpSentAt: now,
      },
    })

    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/riderapp/verify-email?token=${verifyEmailOtp}&phone=${encodeURIComponent(user.phone || "")}`

    try {
      const sendPromises: Promise<any>[] = []
      if (smsAuth.canSendSms && user.phone) {
        sendPromises.push(
          sendEmailVerificationSms({
            to: user.phone,
            countryCode: user.phoneCountryCode,
            verificationLink,
            otp: verifyEmailOtp,
            name: user.name,
          })
        )
      }
      if (user.email) {
        sendPromises.push(
          sendRiderVerificationEmail({
            to: user.email,
            name: user.name || "Delivery Rider",
            verificationLink,
            otp: verifyEmailOtp,
          })
        )
      }

      await Promise.allSettled(sendPromises)
    } catch (sendError) {
      console.error("Failed to resend rider verification email/sms:", sendError)
    }

    const sentSms = Boolean(smsAuth.canSendSms && user.phone)
    return NextResponse.json({
      success: true,
      message: sentSms && user.email
        ? "A new 6-digit verification code has been sent to your mobile number and email."
        : sentSms
          ? "A new 6-digit verification code has been sent to your mobile number via SMS."
          : "A new 6-digit verification code has been sent to your email address.",
      email: user.email,
      phone: user.phone,
      resendCooldown: 60,
    })
  } catch (error) {
    console.error("Rider resend-otp error:", error)
    return NextResponse.json(
      { success: false, error: "Failed to resend verification code. Please try again." },
      { status: 500 }
    )
  }
}
