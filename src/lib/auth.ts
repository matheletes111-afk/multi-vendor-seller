import NextAuth from "next-auth"
import { PrismaAdapter } from "@auth/prisma-adapter"
import Credentials from "next-auth/providers/credentials"
import Google from "next-auth/providers/google"
import Facebook from "next-auth/providers/facebook"
import { prisma } from "@/lib/prisma"
import bcrypt from "bcryptjs"
import { UserRole } from "@prisma/client"
import { verifyOtpLoginToken } from "@/lib/web-otp-login"
import { isSafeRedirectUrl } from "./safe-redirect"
import { getEquivalentPhoneVariants } from "@/lib/phone-validation"


// eslint-disable-next-line @typescript-eslint/no-explicit-any
const providers: any[] = [
  Credentials({
    credentials: {
      email: { label: "Email or Phone", type: "text" },
      password: { label: "Password", type: "password" },
      role: { label: "Role", type: "text" },
      otpLoginToken: { label: "OTP Login Token", type: "text" },
    },
    async authorize(credentials) {
      if (!credentials?.email) {
        return null
      }

      const identifier = (credentials.email as string).trim()
      const requestedRole = credentials.role as string | undefined
      const roleFilter =
        requestedRole && Object.values(UserRole).includes(requestedRole as UserRole)
          ? { role: requestedRole as UserRole }
          : {}

      const otpLoginToken =
        typeof credentials.otpLoginToken === "string" ? credentials.otpLoginToken.trim() : ""
      const isOtpLogin = otpLoginToken.length > 0
      const otpPayload = isOtpLogin ? verifyOtpLoginToken(otpLoginToken) : null

      let user: any = null

      if (isOtpLogin) {
        if (!otpPayload) return null
        if (otpPayload.userId) {
          user = await prisma.user.findFirst({
            where: { id: otpPayload.userId, ...roleFilter },
          })
        }
      }

      if (!user) {
        if (identifier.includes("@")) {
          user = await prisma.user.findFirst({
            where: { email: identifier.toLowerCase(), ...roleFilter },
          })
        } else {
          const variants = getEquivalentPhoneVariants(identifier)
          user = await prisma.user.findFirst({
            where: {
              ...roleFilter,
              OR: [
                { phone: { in: variants } },
                { phone: identifier },
              ],
            },
          })
        }
      }

      if (!user) {
        return null
      }

      if (isOtpLogin) {
        const payload = otpPayload
        if (!payload) return null
        if (payload.userId) {
          if (payload.userId !== user.id) return null
        } else if (payload.email) {
          if (!user.email || payload.email !== user.email.toLowerCase().trim()) return null
        } else if (payload.phone) {
          const variants = getEquivalentPhoneVariants(payload.phone)
          if (!user.phone || (!variants.includes(user.phone) && user.phone !== payload.phone)) return null
        } else {
          return null
        }
        if (payload.role !== user.role) return null
      } else {
        if (!credentials?.password || !user.password) return null
        const isPasswordValid = await bcrypt.compare(
          credentials.password as string,
          user.password
        )

        if (!isPasswordValid) {
          return null
        }
      }

      if (requestedRole && user.role !== requestedRole) {
        return null
      }

      // Sellers: allow login even if pending admin approval, but block suspended.
      // We also surface isApproved / isSuspended on the session so middleware can restrict access.
      if (
        user.role === UserRole.SELLER_PRODUCT ||
        user.role === UserRole.SELLER_SERVICE ||
        user.role === UserRole.SELLER_HOTEL ||
        user.role === UserRole.SELLER_RESTAURANT
      ) {
        let seller: any = null
        if (user.role === UserRole.SELLER_HOTEL) {
          seller = await prisma.hotelSeller.findUnique({
            where: { userId: user.id },
            select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
          })
        } else if (user.role === UserRole.SELLER_RESTAURANT) {
          seller = await prisma.restaurantSeller.findUnique({
            where: { userId: user.id },
            select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
          })
        } else {
          seller = await prisma.seller.findUnique({
            where: { userId: user.id },
            select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
          })
        }

        if (!seller || (seller.isSuspended ?? false)) {
          return null
        }
        return {
          id: user.id,
          email: user.email,
          phone: user.phone,
          name: user.name,
          role: user.role,
          image: user.image,
          passwordHash: user.password,
          isApproved: seller.isApproved,
          isSuspended: seller.isSuspended ?? false,
          status: seller.status || (seller.isApproved ? "APPROVED" : "PENDING"),
          onboardingCompleted: seller.onboardingCompleted,
          onboardingStep: seller.onboardingStep,
        }
      }

      if (user.role === UserRole.RIDER) {
        const rider = await prisma.rider.findUnique({
          where: { userId: user.id },
          select: {
            isApproved: true,
            isSuspended: true,
            onboardingCompleted: true,
            isFirstLogin: true,
            status: true,
          },
        })

        // Require valid rider record and block suspended riders
        if (!rider || rider.isSuspended || rider.status === "SUSPENDED") {
          return null
        }

        return {
          id: user.id,
          email: user.email,
          phone: user.phone,
          name: user.name,
          role: user.role,
          image: user.image,
          passwordHash: user.password,
          isApproved: rider.isApproved,
          isSuspended: rider.isSuspended,
          onboardingCompleted: rider.onboardingCompleted,
          isFirstLogin: rider.isFirstLogin,
          status: rider.status || "PENDING",
        }
      }

      if (user.isBackofficeUser) {
        let permissions: string[] = []
        let roleName: string | null = null
        if (user.backofficeRoleId) {
          const role = await prisma.backofficeRole.findUnique({
            where: { id: user.backofficeRoleId },
            select: { name: true, permissions: true, isActive: true },
          })
          if (!role || !role.isActive) {
            return null
          }
          roleName = role.name
          try {
            permissions = Array.isArray(role.permissions)
              ? (role.permissions as string[])
              : JSON.parse((role.permissions as string) || "[]")
          } catch {
            permissions = []
          }
        }
        return {
          id: user.id,
          email: user.email,
          phone: user.phone,
          name: user.name,
          role: user.role,
          image: user.image,
          passwordHash: user.password,
          isBackofficeUser: true,
          backofficeRoleId: user.backofficeRoleId,
          permissions,
          roleName,
        }
      }

      return {
        id: user.id,
        email: user.email,
        phone: user.phone,
        name: user.name,
        role: user.role,
        image: user.image,
        passwordHash: user.password,
      }
    },
  }),
]

if (process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) {
  providers.push(
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
      // Always show the Google account chooser so the user can pick a different Gmail.
      // Without this, Google often auto-reuses the last authenticated account.
      authorization: {
        params: {
          // Force both account selection and a re-check/consent, which tends to make Google show the chooser reliably.
          prompt: "select_account consent",
          access_type: "offline",
          response_type: "code",
        },
      },
      // Important: don't link OAuth accounts to existing users just by email.
      // Email-based account linking can cause multiple external accounts to attach to the
      // same `users` row, which then makes role changes appear to affect the wrong user.
    })
  )
}
if (process.env.AUTH_FACEBOOK_ID && process.env.AUTH_FACEBOOK_SECRET) {
  providers.push(
    Facebook({
      clientId: process.env.AUTH_FACEBOOK_ID,
      clientSecret: process.env.AUTH_FACEBOOK_SECRET,
      // See Google provider comment above.
    })
  )
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  trustHost: true,
  basePath: "/api/nextauth",
  adapter: PrismaAdapter(prisma) as any,
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/customer/login",
    signOut: "/",
    error: "/customer/login",
  },
  providers,
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      // Handle session updates from the client side (e.g. update({ onboardingCompleted: true }))
      if (trigger === "update" && session) {
        if (session.name !== undefined) token.name = session.name
        if (session.email !== undefined) token.email = session.email
        if (session.phone !== undefined) token.phone = session.phone
        if (session.image !== undefined) {
          token.image = session.image
          token.picture = session.image
        }
        if (session.onboardingCompleted !== undefined) token.onboardingCompleted = session.onboardingCompleted
        if (session.isApproved !== undefined) token.isApproved = session.isApproved
        if (session.isSuspended !== undefined) token.isSuspended = session.isSuspended
        if (session.onboardingStep !== undefined) token.onboardingStep = session.onboardingStep
        if (session.isFirstLogin !== undefined) token.isFirstLogin = session.isFirstLogin
        if (session.status !== undefined) token.status = session.status
        if (session.passwordHash !== undefined) token.passwordHash = session.passwordHash
      }

      if (user) {
        token.id = user.id
        token.email = user.email
        token.phone = (user as any).phone
        token.role = (user as any).role
        token.passwordHash = (user as any).passwordHash

        if ((user as any).isBackofficeUser !== undefined) {
          token.isBackofficeUser = (user as any).isBackofficeUser
          token.backofficeRoleId = (user as any).backofficeRoleId
          token.permissions = (user as any).permissions
          token.roleName = (user as any).roleName
        }

        let sellerInfo = user as any

        // For Social logins (PrismaAdapter), the 'user' object from the adapter 
        // doesn't include Seller-specific fields like onboardingCompleted.
        // We fetch them here if they are missing but the role is a SELLER.
        if (
          (token.role === UserRole.SELLER_PRODUCT ||
            token.role === UserRole.SELLER_SERVICE ||
            token.role === UserRole.SELLER_HOTEL ||
            token.role === UserRole.SELLER_RESTAURANT) &&
          sellerInfo.onboardingCompleted === undefined
        ) {
          let seller: any = null
          if (token.role === UserRole.SELLER_HOTEL) {
            seller = await prisma.hotelSeller.findUnique({
              where: { userId: user.id },
              select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
            })
          } else if (token.role === UserRole.SELLER_RESTAURANT) {
            seller = await prisma.restaurantSeller.findUnique({
              where: { userId: user.id },
              select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
            })
          } else {
            seller = await prisma.seller.findUnique({
              where: { userId: user.id },
              select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
            })
          }
          if (seller) {
            sellerInfo = { ...sellerInfo, ...seller }
          }
        }

        if (sellerInfo.isApproved !== undefined) token.isApproved = sellerInfo.isApproved
        if (sellerInfo.isSuspended !== undefined) token.isSuspended = sellerInfo.isSuspended
        if (sellerInfo.onboardingCompleted !== undefined)
          token.onboardingCompleted = sellerInfo.onboardingCompleted
        if (sellerInfo.onboardingStep !== undefined)
          token.onboardingStep = sellerInfo.onboardingStep
        if (sellerInfo.isFirstLogin !== undefined)
          token.isFirstLogin = sellerInfo.isFirstLogin
        if (sellerInfo.status !== undefined)
          token.status = sellerInfo.status
      } else if (token?.id) {
        // If not Edge runtime, verify password hash and sync seller status against database
        if (process.env.NEXT_RUNTIME !== "edge") {
          try {
            const dbUser = await prisma.user.findUnique({
              where: { id: token.id as string },
              select: { password: true, name: true, email: true, phone: true, image: true }
            })
            // Only check password hash for credential-based logins (not OAuth).
            // OAuth users have no password (null in DB), so token.passwordHash is also undefined.
            // We skip the check when neither the token nor the DB has a password hash.
            const tokenHasPassword = token.passwordHash != null
            const dbHasPassword = dbUser?.password != null
            if (
              !dbUser ||
              (tokenHasPassword && dbUser.password !== token.passwordHash) ||
              (dbHasPassword && dbUser.password !== token.passwordHash)
            ) {
              // If rider is completing first-time onboarding password setup, sync the new hash instead of invalidating
              if (token.role === UserRole.RIDER && (token.isFirstLogin || !token.onboardingCompleted) && dbUser?.password) {
                token.passwordHash = dbUser.password
              } else {
                token.id = ""
                token.error = "SessionInvalidated"
                return token
              }
            }

            // Keep core profile identity fields synced with DB (e.g. email/phone/name changes in Settings)
            token.name = dbUser.name
            token.email = dbUser.email
            token.phone = dbUser.phone
            token.image = dbUser.image
            token.picture = dbUser.image

            // Real-time backoffice staff permissions synchronization:
            if (token.isBackofficeUser && token.backofficeRoleId) {
              const role = await prisma.backofficeRole.findUnique({
                where: { id: token.backofficeRoleId as string },
                select: { name: true, permissions: true, isActive: true },
              })
              if (!role || !role.isActive) {
                token.id = ""
                token.error = "SessionInvalidated"
                return token
              }
              token.roleName = role.name
              try {
                token.permissions = Array.isArray(role.permissions)
                  ? (role.permissions as string[])
                  : JSON.parse((role.permissions as string) || "[]")
              } catch {
                token.permissions = []
              }
            }

            // Real-time seller status synchronization:
            // Whenever an admin approves, rejects, or suspends a seller in the database,
            // refreshing the page or navigating automatically synchronizes the JWT token and session.
            if (
              token.role === UserRole.SELLER_PRODUCT ||
              token.role === UserRole.SELLER_SERVICE ||
              token.role === UserRole.SELLER_HOTEL ||
              token.role === UserRole.SELLER_RESTAURANT
            ) {
              let seller: any = null
              if (token.role === UserRole.SELLER_HOTEL) {
                seller = await prisma.hotelSeller.findUnique({
                  where: { userId: token.id as string },
                  select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
                })
              } else if (token.role === UserRole.SELLER_RESTAURANT) {
                seller = await prisma.restaurantSeller.findUnique({
                  where: { userId: token.id as string },
                  select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
                })
              } else {
                seller = await prisma.seller.findUnique({
                  where: { userId: token.id as string },
                  select: { isApproved: true, isSuspended: true, status: true, onboardingCompleted: true, onboardingStep: true } as any
                })
              }

              if (seller) {
                if (seller.isApproved !== undefined) token.isApproved = seller.isApproved
                if (seller.isSuspended !== undefined) token.isSuspended = seller.isSuspended
                if (seller.status !== undefined) token.status = seller.status
                if (seller.onboardingCompleted !== undefined)
                  token.onboardingCompleted = seller.onboardingCompleted
                if (seller.onboardingStep !== undefined)
                  token.onboardingStep = seller.onboardingStep
              }
            }

            if (token.role === UserRole.RIDER) {
              const rider = await prisma.rider.findUnique({
                where: { userId: token.id as string },
                select: { isApproved: true, isSuspended: true, onboardingCompleted: true, isFirstLogin: true, status: true },
              })
              if (rider) {
                token.isApproved = rider.isApproved
                token.isSuspended = rider.isSuspended || rider.status === "SUSPENDED"
                token.onboardingCompleted = rider.onboardingCompleted
                token.isFirstLogin = rider.isFirstLogin
                token.status = rider.status
              }
            }
          } catch (error) {
            console.error("Error verifying user / seller / rider status in jwt callback:", error)
          }
        }

        if (
          token.role === UserRole.SELLER_PRODUCT ||
          token.role === UserRole.SELLER_SERVICE ||
          token.role === UserRole.SELLER_HOTEL ||
          token.role === UserRole.SELLER_RESTAURANT ||
          token.role === UserRole.RIDER
        ) {
          if (token.onboardingCompleted === undefined) {
            token.onboardingCompleted = false
          }
        }
      }

      return token
    },
    async session({ session, token }) {
      if (token && (token.error === "SessionInvalidated" || !token.id)) {
        return null as any
      }
      if (session.user && token) {
        session.user.id = token.id as string
        if (token.name !== undefined) session.user.name = (token.name ?? null) as any
        session.user.email = (token.email ?? null) as any
        session.user.phone = (token.phone ?? null) as any
        if (token.image !== undefined || token.picture !== undefined) {
          session.user.image = ((token.image ?? token.picture) ?? null) as any
        }
        session.user.role = token.role as UserRole
        if (token.isApproved !== undefined)
          session.user.isApproved = token.isApproved as boolean
        if (token.isSuspended !== undefined)
          session.user.isSuspended = token.isSuspended as boolean
        if (token.onboardingCompleted !== undefined)
          session.user.onboardingCompleted = token.onboardingCompleted as boolean
        if (token.onboardingStep !== undefined)
          session.user.onboardingStep = token.onboardingStep as number
        if (token.isFirstLogin !== undefined)
          session.user.isFirstLogin = token.isFirstLogin as boolean
        if (token.status !== undefined)
          session.user.status = token.status as string
        if (token.isBackofficeUser !== undefined)
          session.user.isBackofficeUser = token.isBackofficeUser as boolean
        if (token.backofficeRoleId !== undefined)
          session.user.backofficeRoleId = token.backofficeRoleId as string
        if (token.permissions !== undefined)
          session.user.permissions = token.permissions as string[]
        if (token.roleName !== undefined)
          session.user.roleName = token.roleName as string
      }
      return session
    },
    redirect({ url, baseUrl }) {
      // Use callbackUrl from signIn so panels get the right redirect
      try {
        if (typeof url === "string" && url.startsWith("/api/auth/oauth-postprocess")) {
          return `${baseUrl.replace(/\/$/, "")}${url}`
        }

        const parsed = url.startsWith("/") ? new URL(url, baseUrl) : new URL(url)
        const callbackUrl = parsed.searchParams.get("callbackUrl") ?? parsed.searchParams.get("redirect")
        if (callbackUrl && typeof callbackUrl === "string" && isSafeRedirectUrl(callbackUrl, baseUrl)) {
          const allowed = ["/customer", "/product-seller", "/service-seller", "/hotel-seller", "/restaurant-seller", "/riderapp", "/admin", "/dashboard"]
          if (allowed.some((p) => callbackUrl === p || callbackUrl.startsWith(p + "/"))) {
            return `${baseUrl.replace(/\/$/, "")}${callbackUrl}`
          }
        }
      } catch {
        /* ignore */
      }
      if (typeof url === "string" && isSafeRedirectUrl(url, baseUrl)) {
        if (url.startsWith("/")) return `${baseUrl.replace(/\/$/, "")}${url}`
        return url
      }
      return baseUrl
    },
  },
})

