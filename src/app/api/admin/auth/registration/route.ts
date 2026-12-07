import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import bcrypt from "bcryptjs"
import { UserRole } from "@prisma/client"
import { sendVerificationOtpEmail } from "@/lib/email"

import { getAppBaseUrl, sendEmailVerificationSms } from "@/lib/twilio-sms"
import { withRegistrationLogging } from "@/lib/registration-log"

const OTP_EXPIRY_MS = 10 * 60 * 1000 // 10 min

/** POST /api/admin/auth/registration — Admin panel registration. */
async function handlePost(request: Request) {
  return NextResponse.json({ error: "Admin registration is disabled" }, { status: 403 })
  try {
    const body = await request.json()
    const { name, email, password, phone, phoneCountryCode } = body
    const normalizedPhone = typeof phone === "string" ? phone.trim() : ""
    const normalizedPhoneCountryCode = typeof phoneCountryCode === "string" ? phoneCountryCode.trim() : ""
    if (!email || !password || !normalizedPhone || !normalizedPhoneCountryCode) {
      return NextResponse.json({ error: "Email, password, phone, and country code are required" }, { status: 400 })
    }
    const existingUser = await prisma.user.findUnique({ where: { email } })
    if (existingUser) {
      return NextResponse.json({ error: "User with this email already exists" }, { status: 400 })
    }
    const hashedPassword = await bcrypt.hash(password, 10)
    const verifyEmailOtp = randomInt(100000, 999999).toString()
    const emailVerificationExpires = new Date(Date.now() + OTP_EXPIRY_MS)
    const now = new Date()

    const user = await prisma.user.create({
      data: {
        email,
        name: name ?? null,
        password: hashedPassword,
        role: UserRole.ADMIN,
        phone: normalizedPhone,
        phoneCountryCode: normalizedPhoneCountryCode,
        isEmailVerified: false,
        verifyEmailOtp,
        emailVerificationExpires,
        emailOtpSentAt: now,
      },
    })

    const baseUrl = getAppBaseUrl(request)
    const verificationLink = `${baseUrl}/api/verify-email?token=${verifyEmailOtp}`

    await Promise.allSettled([
      sendVerificationOtpEmail({
        to: email,
        otp: verifyEmailOtp,
        name: name ?? null,
        verificationLink,
      }),
      sendEmailVerificationSms({
        to: normalizedPhone,
        countryCode: normalizedPhoneCountryCode,
        verificationLink,
        otp: verifyEmailOtp,
        name: name ?? null,
      }),
    ])

    return NextResponse.json({ message: "Please verify your email with the OTP sent.", userId: user.id, verifyUrl: "/admin/verify-otp" }, { status: 201 })
  } catch (error) {
    console.error("Admin registration error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: Request) {
  return withRegistrationLogging(
    request,
    { endpoint: "/api/admin/auth/registration", panelRole: UserRole.ADMIN, channelHint: "WEB" },
    handlePost
  )
}
