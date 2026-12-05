import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { checkIpRateLimit } from "@/lib/ip-rate-limit"
import { UserRole } from "@prisma/client"

/** GET /api/verify-email?token=xxx — Verify email from link, then redirect to panel login. */
export async function GET(request: Request) {
  const ipCheck = await checkIpRateLimit(request, {
    action: "verify_email_link",
    maxRequests: 15,
    windowSeconds: 60,
  })
  if (!ipCheck.allowed) {
    return (ipCheck.response || NextResponse.json({ error: "Too many verification attempts. Please wait." }, { status: 429 })) as any
  }

  const { searchParams } = new URL(request.url)
  const token = searchParams.get("token")
  const origin = new URL(request.url).origin

  if (!token) {
    return NextResponse.redirect(origin + "/?error=missing_token")
  }

  const user = await prisma.user.findFirst({
    where: { verifyEmailOtp: token },
  })

  if (!user) {
    return NextResponse.redirect(origin + "/?error=invalid_or_expired_token")
  }

  const now = new Date()
  if (user.emailVerificationExpires && user.emailVerificationExpires < now) {
    await prisma.user.update({
      where: { id: user.id },
      data: { verifyEmailOtp: null, emailVerificationExpires: null },
    })
    return NextResponse.redirect(origin + "/?error=verification_expired")
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      isEmailVerified: true,
      verifyEmailOtp: null,
      emailVerificationExpires: null,
    },
  })

  const loginPaths: Record<string, string> = {
    [UserRole.ADMIN]: "/admin/login",
    [UserRole.CUSTOMER]: "/customer/login",
    [UserRole.SELLER_PRODUCT]: "/product-seller/login",
    [UserRole.SELLER_SERVICE]: "/service-seller/login",
    [UserRole.SELLER_HOTEL]: "/hotel-seller/login",
    [UserRole.SELLER_RESTAURANT]: "/restaurant-seller/login",
    [UserRole.RIDER]: "/riderapp/login",
  }
  const loginPath = loginPaths[user.role] ?? "/customer/login"
  const identifier = user.email || user.phone || ""
  return NextResponse.redirect(origin + loginPath + `?verified=1&identifier=${encodeURIComponent(identifier)}${user.email ? `&email=${encodeURIComponent(user.email)}` : ""}${user.phone ? `&phone=${encodeURIComponent(user.phone)}` : ""}`)
}
