import { authorizeUserSmsDispatch } from "@/lib/phone-rate-limit"
import { validateRequestSecurity } from "@/lib/security-guard"
import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { sendVerificationOtpEmail } from "@/lib/email"
import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"
import { buildPhoneLookupOrFilters } from "@/lib/phone-otp-lookup"

const OTP_EXPIRY_MS = 10 * 60 * 1000
const COOLDOWN_MS = 60 * 1000

/** POST /api/product-seller/auth/send-otp — Body: { email, phone, phoneCountryCode } */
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
      return NextResponse.json({ error: "Email or mobile number is required" }, { status: 400 })
    }

    let user = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.SELLER_PRODUCT },
        select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true, isEmailVerified: true, emailOtpSentAt: true },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.SELLER_PRODUCT, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true, isEmailVerified: true, emailOtpSentAt: true },
      })
    }

    if (!user) return NextResponse.json({ error: "No account found with this email or mobile number." }, { status: 404 })
    if (user.isEmailVerified) return NextResponse.json({ message: "Account is already verified.", loginUrl: "/product-seller/login" }, { status: 200 })
    const now = new Date()
    if (user.emailOtpSentAt && now.getTime() - user.emailOtpSentAt.getTime() < COOLDOWN_MS) {
      const waitSec = Math.ceil((COOLDOWN_MS - (now.getTime() - user.emailOtpSentAt.getTime())) / 1000)
      return NextResponse.json({ error: `Please wait ${waitSec} seconds before requesting another OTP.` }, { status: 429 })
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
    const otp = randomInt(100000, 999999).toString()
    await prisma.user.update({
      where: { id: user.id },
      data: { verifyEmailOtp: otp, emailVerificationExpires: new Date(Date.now() + OTP_EXPIRY_MS), emailOtpSentAt: now },
    })

    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/api/verify-email?token=${otp}`

    const notificationPromises: Promise<any>[] = []
    if (smsAuth.canSendSms && user.phone) {
      notificationPromises.push(
        sendEmailVerificationSms({
          to: user.phone,
          countryCode: user.phoneCountryCode,
          verificationLink,
          otp,
          name: user.name,
        })
      )
    }
    if (user.email) {
      notificationPromises.push(
        sendVerificationOtpEmail({ to: user.email, otp, name: user.name, verificationLink })
      )
    }

    await Promise.allSettled(notificationPromises)

    const sentSms = Boolean(smsAuth.canSendSms && user.phone)
    const message = sentSms && user.email
      ? "OTP sent to your email and mobile number."
      : sentSms
        ? "OTP sent to your mobile number via SMS."
        : "OTP sent to your email address."

    return NextResponse.json({ message }, { status: 200 })
  } catch (error) {
    console.error("Product seller send-otp error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
