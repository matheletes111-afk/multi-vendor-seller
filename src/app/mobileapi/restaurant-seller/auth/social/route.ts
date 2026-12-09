import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { generateMobileTokens } from "@/lib/mobile-jwt"
import { verifySocialToken } from "@/lib/social-auth"
import { activateRestaurantFreePlan } from "@/lib/subscriptions"
import { recordRegistrationLog } from "@/lib/registration-log"

interface SocialLoginRequest {
  provider: "google" | "facebook" | "apple"
  idToken?: string
  accessToken?: string
  name?: string
  email?: string
}

interface RestaurantSellerInfo {
  isApproved: boolean
  isSuspended: boolean
  onboardingCompleted: boolean
  onboardingStep: number
  mobileStep: number
}

interface SuccessResponse {
  success: true
  message: string
  data: {
    user: {
      id: string
      email: string | null
      name: string | null
      role: UserRole
      sellerType: string
      phone: string | null
      phoneCountryCode: string | null
      isEmailVerified: boolean
      createdAt: Date
      updatedAt: Date
      sellerInfo: RestaurantSellerInfo | null
    }
    tokens: { accessToken: string; refreshToken: string; expiresIn: number }
    sessionInfo: { expiresIn: number; tokenType: "Bearer" }
  }
}

interface ErrorResponse {
  success: false
  error: string
  needsApproval?: boolean
  isSuspended?: boolean
  approvalStatus?: string
}

type ApiResponse = SuccessResponse | ErrorResponse

export async function POST(request: Request): Promise<NextResponse<ApiResponse>> {
  try {
    let body: SocialLoginRequest
    try {
      body = await request.json()
    } catch {
      return NextResponse.json<ErrorResponse>(
        { success: false, error: "Invalid JSON payload" },
        { status: 400 }
      )
    }

    const { idToken, accessToken, name: bodyName, email: bodyEmail } = body
    let rawProvider = (body.provider as string | undefined)?.toLowerCase()?.trim()
    if (rawProvider === "apple.com") rawProvider = "apple"
    if (rawProvider === "google.com") rawProvider = "google"
    if (rawProvider === "facebook.com") rawProvider = "facebook"

    if (!rawProvider || (rawProvider !== "google" && rawProvider !== "facebook" && rawProvider !== "apple")) {
      return NextResponse.json<ErrorResponse>(
        { success: false, error: "provider must be 'google', 'facebook', or 'apple'" },
        { status: 400 }
      )
    }

    const provider = rawProvider as "google" | "facebook" | "apple"

    const profile = await verifySocialToken(provider, idToken, accessToken)
    if (!profile) {
      return NextResponse.json<ErrorResponse>(
        { success: false, error: "Invalid or expired token" },
        { status: 401 }
      )
    }

    const existingAccount = await prisma.account.findFirst({
      where: {
        provider,
        providerAccountId: profile.providerAccountId,
      },
      include: {
        user: {
          select: {
        password: true,
            id: true,
            email: true,
            name: true,
            role: true,
            phone: true,
            phoneCountryCode: true,
            isEmailVerified: true,
            createdAt: true,
            updatedAt: true,
            restaurantSeller: { select: { id: true, isApproved: true, isSuspended: true, onboardingCompleted: true, onboardingStep: true } },
          },
        },
      },
    })

    if (existingAccount) {
      const u = existingAccount.user
      if (u.role !== UserRole.SELLER_RESTAURANT) {
        return NextResponse.json<ErrorResponse>(
          { success: false, error: "This account is not a restaurant seller account" },
          { status: 403 }
        )
      }
      if (!u.restaurantSeller) {
        return NextResponse.json<ErrorResponse>(
          { success: false, error: "Restaurant seller account not properly configured. Please contact support." },
          { status: 403 }
        )
      }
      if (!u.restaurantSeller.isApproved) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: "Your account is pending admin approval. You cannot log in until approved.",
            needsApproval: true,
            approvalStatus: "PENDING",
          },
          { status: 403 }
        )
      }
      if (u.restaurantSeller.isSuspended) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: "Your account has been suspended. Please contact support.",
            isSuspended: true,
          },
          { status: 403 }
        )
      }
      const tokens = generateMobileTokens({
        userId: u.id,
        email: u.email,
        phone: u.phone,
        role: u.role,
        passwordHash: u.password,
      })
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_RESTAURANT,
        actorUserId: u.id,
        actorName: u.name,
        actorEmail: u.email,
        actorPhone: u.phone,
        partnerSector: "RESTAURANT",
        partnerId: u.restaurantSeller.id,
        channel: ActivityChannel.MOBILE_APP,
        category: ActivityCategory.AUTH,
        action: "PARTNER_SOCIAL_LOGIN",
        status: ActivityStatus.SUCCESS,
        entityType: "USER",
        entityId: u.id,
        entityRef: u.email || u.phone || u.id,
        summary: `Restaurant Seller ${u.name || u.email || u.id} signed in via Mobile Social (${provider})`,
        details: { provider },
      })
      return NextResponse.json<SuccessResponse>(
        {
          success: true,
          message: "Login successful",
          data: {
            user: {
              id: u.id,
              email: u.email,
              name: u.name,
              role: u.role,
              sellerType: "restaurant",
              phone: u.phone,
              phoneCountryCode: u.phoneCountryCode,
              isEmailVerified: u.isEmailVerified ?? false,
              createdAt: u.createdAt,
              updatedAt: u.updatedAt,
              sellerInfo: {
                ...u.restaurantSeller,
                mobileStep: Math.max(1, (u.restaurantSeller?.onboardingStep || 1) - 1)
              },
            },
            tokens,
            sessionInfo: { expiresIn: tokens.expiresIn, tokenType: "Bearer" },
          },
        },
        { status: 200 }
      )
    }

    const email = (profile.email || bodyEmail)?.toLowerCase().trim()
    const userName = profile.name || bodyName || null

    if (!email) {
      return NextResponse.json<ErrorResponse>(
        { success: false, error: "Email not provided by provider" },
        { status: 401 }
      )
    }

    const existingUser = await prisma.user.findUnique({
      where: { email },
      include: { restaurantSeller: true },
    })
    if (existingUser) {
      if (existingUser.role !== UserRole.SELLER_RESTAURANT) {
        return NextResponse.json<ErrorResponse>(
          { success: false, error: "This email is registered as a different account type" },
          { status: 403 }
        )
      }
      await prisma.account.create({
        data: {
          userId: existingUser.id,
          type: "oauth",
          provider,
          providerAccountId: profile.providerAccountId,
          access_token: accessToken ?? null,
        },
      })
      const restaurantSeller = existingUser.restaurantSeller
      if (!restaurantSeller) {
        return NextResponse.json<ErrorResponse>(
          { success: false, error: "Restaurant seller account not properly configured. Please contact support." },
          { status: 403 }
        )
      }
      if (!restaurantSeller.isApproved) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: "Your account is pending admin approval. You cannot log in until approved.",
            needsApproval: true,
            approvalStatus: "PENDING",
          },
          { status: 403 }
        )
      }
      if (restaurantSeller.isSuspended) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: "Your account has been suspended. Please contact support.",
            isSuspended: true,
          },
          { status: 403 }
        )
      }
      const tokens = generateMobileTokens({
        userId: existingUser.id,
        email: existingUser.email,
        phone: existingUser.phone,
        role: existingUser.role,
        passwordHash: existingUser.password,
      })
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_RESTAURANT,
        actorUserId: existingUser.id,
        actorName: existingUser.name,
        actorEmail: existingUser.email,
        actorPhone: existingUser.phone,
        partnerSector: "RESTAURANT",
        partnerId: restaurantSeller.id,
        channel: ActivityChannel.MOBILE_APP,
        category: ActivityCategory.AUTH,
        action: "PARTNER_SOCIAL_LOGIN",
        status: ActivityStatus.SUCCESS,
        entityType: "USER",
        entityId: existingUser.id,
        entityRef: existingUser.email || existingUser.phone || existingUser.id,
        summary: `Restaurant Seller ${existingUser.name || existingUser.email || existingUser.id} signed in via Mobile Social (${provider})`,
        details: { provider },
      })
      return NextResponse.json<SuccessResponse>(
        {
          success: true,
          message: "Login successful",
          data: {
            user: {
              id: existingUser.id,
              email: existingUser.email,
              name: existingUser.name,
              role: existingUser.role,
              sellerType: "restaurant",
              phone: existingUser.phone,
              phoneCountryCode: existingUser.phoneCountryCode,
              isEmailVerified: existingUser.isEmailVerified ?? false,
              createdAt: existingUser.createdAt,
              updatedAt: existingUser.updatedAt,
              sellerInfo: {
                ...restaurantSeller,
                mobileStep: Math.max(1, (restaurantSeller?.onboardingStep || 1) - 1)
              },
            },
            tokens,
            sessionInfo: { expiresIn: tokens.expiresIn, tokenType: "Bearer" },
          },
        },
        { status: 200 }
      )
    }

    const newUser = await prisma.user.create({
      data: {
        email,
        name: userName,
        image: profile.image,
        password: null,
        role: UserRole.SELLER_RESTAURANT,
        isEmailVerified: true,
      },
      select: {
        password: true,
        id: true,
        email: true,
        name: true,
        role: true,
        phone: true,
        phoneCountryCode: true,
        isEmailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    const newSeller = await prisma.restaurantSeller.create({
      data: { userId: newUser.id },
      select: {
        id: true, isApproved: true, isSuspended: true, onboardingCompleted: true, onboardingStep: true },
    })
    await activateRestaurantFreePlan(newSeller.id)
    await prisma.account.create({
      data: {
        userId: newUser.id,
        type: "oauth",
        provider,
        providerAccountId: profile.providerAccountId,
        access_token: accessToken ?? null,
      },
    })
    await recordRegistrationLog({
      request,
      endpoint: "/mobileapi/restaurant-seller/auth/social",
      panelRole: UserRole.SELLER_RESTAURANT,
      explicitChannel: "MOBILE_SOCIAL",
      status: "SUCCESS",
      statusCode: 201,
      userId: newUser.id,
      attemptedName: newUser.name,
      attemptedEmail: newUser.email,
      provider,
    })

    return NextResponse.json<ErrorResponse>(
      {
        success: false,
        error: "Your account is pending admin approval. You cannot log in until approved.",
        needsApproval: true,
        approvalStatus: "PENDING",
      },
      { status: 403 }
    )
  } catch (error) {
    console.error("Mobile restaurant seller social login error:", error)
    return NextResponse.json<ErrorResponse>(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
