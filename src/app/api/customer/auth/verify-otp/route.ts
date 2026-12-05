import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@prisma/client"
import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { checkOtpRateLimit, recordOtpFailure, resetOtpRateLimit } from "@/lib/rate-limit"
import { buildPhoneLookupOrFilters, normalizeOtpRateLimitIdentifier } from "@/lib/phone-otp-lookup"

/** POST /api/customer/auth/verify-otp — Body: { email, phone, phoneCountryCode, otp } */
export async function POST(request: Request) {
  try {
    const ipCheck = await checkIpRateLimit(request, { action: "reg_verify_otp", maxRequests: 15, windowSeconds: 60 })
    if (!ipCheck.allowed) {
      return (ipCheck.response || NextResponse.json({ error: "Too many attempts. Please wait." }, { status: 429 })) as any
    }

    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    const phoneCountryCode = typeof body.phoneCountryCode === "string" ? body.phoneCountryCode.trim() : ""
    const otp = typeof body.otp === "string" ? body.otp.trim() : ""

    if ((!email && !phone) || !otp) {
      return NextResponse.json({ error: "Mobile number or email and OTP are required" }, { status: 400 })
    }

    const identifier = normalizeOtpRateLimitIdentifier({ email, phone, phoneCountryCode })
    const rateLimitKey = `${identifier}:reg-verify-otp`
    const rateCheck = await checkOtpRateLimit(rateLimitKey)
    if (!rateCheck.allowed) {
      const minutesLeft = Math.ceil(rateCheck.blockTimeLeftMs / 60000)
      return NextResponse.json({ error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).` }, { status: 429 })
    }

    let user: any = null
    if (email) {
      user = await prisma.user.findFirst({
        where: { email, role: UserRole.CUSTOMER },
        select: { id: true, email: true, phone: true, verifyEmailOtp: true, emailVerificationExpires: true, isEmailVerified: true },
      })
    } else if (phone) {
      user = await prisma.user.findFirst({
        where: { role: UserRole.CUSTOMER, OR: buildPhoneLookupOrFilters(phone, phoneCountryCode) as any },
        select: { id: true, email: true, phone: true, verifyEmailOtp: true, emailVerificationExpires: true, isEmailVerified: true },
      })
    }

    if (!user) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid credentials or OTP." }, { status: 400 })
    }

    if (user.isEmailVerified) {
      return NextResponse.json({ message: "Already verified.", loginUrl: "/customer/login" }, { status: 200 })
    }

    if (user.verifyEmailOtp !== otp) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "Invalid OTP." }, { status: 400 })
    }

    const now = new Date()
    if (!user.emailVerificationExpires || user.emailVerificationExpires < now) {
      await recordOtpFailure(rateLimitKey)
      return NextResponse.json({ error: "OTP has expired. Please request a new one." }, { status: 400 })
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, verifyEmailOtp: null, emailVerificationExpires: null, emailOtpSentAt: null },
    })

    await resetOtpRateLimit(rateLimitKey)

    return NextResponse.json({ message: "Account verified.", loginUrl: "/customer/login?verified=1" }, { status: 200 })
  } catch (error) {
    console.error("Customer verify-otp error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
