import { NextResponse } from "next/server"
import {
  checkGlobalBurstLimit,
  checkIpRateLimit,
  checkRegistrationNameBurst,
} from "./ip-rate-limit"
import { checkPhoneOtpLimit, recordPhoneOtpSent } from "./phone-rate-limit"
import { verifyTurnstileToken } from "./turnstile"
import { verifyMobileAppRequest } from "./mobile-auth"

export interface SecurityGuardOptions {
  action: string // e.g. "register", "phone_otp", "email_otp", "forgot_password", "resend_otp"
  isMobile?: boolean
  phone?: string | null
  countryCode?: string | null
  deferPhoneLimit?: boolean // Skip phone cooldown/quota here so route can verify account eligibility first before sending SMS
  registrationName?: string | null
  turnstileToken?: string | null
  requireTurnstile?: boolean // Explicit override: set to false to skip Turnstile (e.g. resend OTP), or true to enforce
  maxRequests?: number // default 3 per minute
  windowSeconds?: number // default 60
}

export interface SecurityGuardResult {
  allowed: boolean
  clientIp: string
  response?: NextResponse
  recordSuccess: () => void
}

/**
 * Unified multi-layer security guard:
 * 1. IP Sliding Window Rate Limit (max 3 req/min by default, spoof-resistant IP extraction) -> 429
 * 2. Distributed Bot Flood & Same-Name Burst Protection on registrations -> 429
 * 3. Bot Protection (Mobile app signature or Cloudflare Turnstile fail-closed in prod) -> 401/403
 * 4. Country Code Firewall (+232 / +91 only) + Phone Cooldown (60s) & Daily Quota (9 SMS/day) -> 400/429
 */
export async function validateRequestSecurity(
  request: Request,
  options: SecurityGuardOptions
): Promise<SecurityGuardResult> {
  const {
    action,
    isMobile = false,
    phone,
    countryCode,
    registrationName,
    turnstileToken,
    maxRequests = 3,
    windowSeconds = 60,
  } = options

  // 1. IP Rate Limiting (Protects both Web & Mobile)
  const ipCheck = await checkIpRateLimit(request, {
    maxRequests,
    windowSeconds,
    action,
  })

  if (!ipCheck.allowed) {
    return {
      allowed: false,
      clientIp: ipCheck.clientIp,
      response: ipCheck.response,
      recordSuccess: () => {},
    }
  }

  const clientIp = ipCheck.clientIp

  // 2. Bot Protection: Mobile vs Web
  if (isMobile) {
    const mobileCheck = verifyMobileAppRequest(request)
    if (!mobileCheck.allowed) {
      return {
        allowed: false,
        clientIp,
        response: NextResponse.json(
          {
            success: false,
            error: mobileCheck.error || "Unauthorized mobile application request.",
          },
          { status: 401 }
        ),
        recordSuccess: () => {},
      }
    }
  } else {
    // Web: Cloudflare Turnstile Verification
    const isResendAction = action === "resend_otp" || action === "resend-2fa" || action === "resend_2fa"
    const shouldCheckTurnstile =
      options.requireTurnstile !== undefined ? options.requireTurnstile : !isResendAction

    if (shouldCheckTurnstile) {
      const token =
        turnstileToken ||
        request.headers.get("cf-turnstile-response") ||
        request.headers.get("x-turnstile-token")

      const turnstileCheck = await verifyTurnstileToken(token, clientIp)
      if (!turnstileCheck.success) {
        return {
          allowed: false,
          clientIp,
          response: NextResponse.json(
            {
              success: false,
              error: turnstileCheck.error || "Security verification failed.",
            },
            { status: 403 }
          ),
          recordSuccess: () => {},
        }
      }
    }
  }

  // 3. Distributed Bot Flood & Same-Name Burst Protection (for public registration endpoints)
  if (action === "register") {
    const [globalMinCheck, global15mCheck, nameBurstCheck] = await Promise.all([
      checkGlobalBurstLimit({ action: "register", maxRequests: 12, windowSeconds: 60 }),
      checkGlobalBurstLimit({ action: "register", maxRequests: 40, windowSeconds: 900 }),
      checkRegistrationNameBurst(registrationName, 4, 900),
    ])

    for (const check of [globalMinCheck, global15mCheck, nameBurstCheck]) {
      if (!check.allowed) {
        return {
          allowed: false,
          clientIp,
          response: check.response,
          recordSuccess: () => {},
        }
      }
    }
  }

  // 4. Phone Country Code (+232/+91), Cooldown (60s) & Daily SMS Quota (9/day)
  if (phone && !options.deferPhoneLimit) {
    const phoneCheck = await checkPhoneOtpLimit(phone, countryCode)
    if (!phoneCheck.allowed) {
      return {
        allowed: false,
        clientIp,
        response: phoneCheck.response,
        recordSuccess: () => {},
      }
    }
  }

  return {
    allowed: true,
    clientIp,
    recordSuccess: () => {
      if (phone) {
        recordPhoneOtpSent(phone)
      }
    },
  }
}
