import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { sendVerificationOtpEmail } from "@/lib/email"

import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"

const OTP_EXPIRY_MS = 10 * 60 * 1000
const COOLDOWN_MS = 60 * 1000 // 1 min

/** POST /api/admin/auth/send-otp — Send 6-digit OTP to email. Body: { email } */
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
    const email = typeof body.email === "string" ? body.email.trim() : ""
    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }
    const user = await prisma.user.findFirst({
      where: { email, role: UserRole.ADMIN },
      select: { id: true, name: true, phone: true, phoneCountryCode: true, isEmailVerified: true, emailOtpSentAt: true },
    })
    if (!user) {
      return NextResponse.json({ error: "No admin account found with this email." }, { status: 404 })
    }
    if (user.isEmailVerified) {
      return NextResponse.json({ message: "Email is already verified.", loginUrl: "/admin/login" }, { status: 200 })
    }
    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json(
        { error: `Please wait ${waitSec} seconds before requesting another OTP.` },
        { status: 429 }
      )
    }
    const smsAuth = await authorizeUserSmsDispatch({
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      hasEmailFallback: true,
      phoneRequestedDirectly: false,
    })
    if (smsAuth.blockingResponse) {
      return smsAuth.blockingResponse as any
    }
    const otp = randomInt(100000, 999999).toString()
    const emailVerificationExpires = new Date(Date.now() + OTP_EXPIRY_MS)
    await prisma.user.update({
      where: { id: user.id },
      data: { verifyEmailOtp: otp, emailVerificationExpires, emailOtpSentAt: now },
    })

    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/api/verify-email?token=${otp}`

    const sendPromises: Promise<any>[] = [
      sendVerificationOtpEmail({ to: email, otp, name: user.name, verificationLink }),
    ]
    if (smsAuth.canSendSms && user.phone) {
      sendPromises.push(
        sendEmailVerificationSms({
          to: user.phone,
          countryCode: user.phoneCountryCode,
          verificationLink,
          otp,
          name: user.name,
        })
      )
    }
    await Promise.allSettled(sendPromises)

    const sentSms = Boolean(smsAuth.canSendSms && user.phone)
    return NextResponse.json({
      message: sentSms ? "OTP sent to your email and mobile number." : "OTP sent to your email address.",
    }, { status: 200 })
  } catch (error) {
    console.error("Admin send-otp error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
