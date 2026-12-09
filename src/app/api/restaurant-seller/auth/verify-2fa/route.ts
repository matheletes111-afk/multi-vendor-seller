import { NextResponse } from "next/server"
import { UserRole } from "@prisma/client"
import { verifyLogin2faOtp, completeWebNextAuthLogin } from "@/lib/login-2fa"

/** POST /api/restaurant-seller/auth/verify-2fa — Verify 2FA OTP for Restaurant Seller web login */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const { preAuthToken, otp, callbackUrl, csrfToken } = body as {
      preAuthToken?: string
      otp?: string
      callbackUrl?: string
      csrfToken?: string
    }

    if (!preAuthToken || !otp) {
      return NextResponse.json(
        { error: "Verification session token and 6-digit code are required." },
        { status: 400 }
      )
    }

    const verification = await verifyLogin2faOtp({ preAuthToken, otp, request })
    if (!verification.success || !verification.user) {
      return NextResponse.json(
        {
          error: verification.error || "Invalid verification code.",
          sessionExpired: verification.sessionExpired,
          codeExpired: verification.codeExpired,
        },
        { status: 400 }
      )
    }

    return completeWebNextAuthLogin({
      request,
      user: verification.user,
      role: UserRole.SELLER_RESTAURANT,
      callbackUrl,
      defaultPath: "/restaurant-seller",
      csrfToken,
    })
  } catch (error) {
    console.error("Restaurant seller 2FA verification error:", error)
    return NextResponse.json(
      { error: "Internal server error during verification." },
      { status: 500 }
    )
  }
}
