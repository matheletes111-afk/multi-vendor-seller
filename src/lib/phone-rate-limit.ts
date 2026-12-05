import { NextResponse } from "next/server"
import { consumeRateLimitBucket } from "./ip-rate-limit"
import { formatFullPhoneNumber, isAllowedSmsDestination, normalizePhoneNumber } from "./twilio-sms"

const COOLDOWN_SECONDS = 60 // 60 seconds between OTP SMS to the same phone
const DAILY_SECONDS = 24 * 60 * 60 // 24 hours
const MAX_DAILY_SMS = 9 // Maximum 9 SMS OTPs per number per day

export interface PhoneLimitResult {
  allowed: boolean
  error?: string
  status?: number
  retryAfterSeconds?: number
  response?: NextResponse
}

/**
 * Checks allowed SMS destination (+232 / +91 only), 60s cooldown, and daily cap (max 9 SMS/day)
 * for a target phone number using PostgreSQL DB.
 */
export async function checkPhoneOtpLimit(
  rawPhone: string,
  countryCode?: string | null
): Promise<PhoneLimitResult> {
  if (!rawPhone) return { allowed: true }

  const fullPhone =
    countryCode && countryCode.trim()
      ? formatFullPhoneNumber(rawPhone, countryCode.trim())
      : normalizePhoneNumber(rawPhone, "+232")
  if (!fullPhone) return { allowed: true }

  // Enforce +232 / +91 SMS firewall BEFORE hitting DB rate-limit buckets or Twilio
  if (!isAllowedSmsDestination(fullPhone)) {
    const error = "SMS verification is currently only supported for Sierra Leone (+232) and India (+91) numbers."
    return {
      allowed: false,
      error,
      status: 400,
      response: NextResponse.json(
        {
          success: false,
          error,
        },
        { status: 400 }
      ),
    }
  }

  const cleanPhone = fullPhone.replace(/\D/g, "")
  if (!cleanPhone) return { allowed: true }

  // 1. Check 60-second cooldown in DB
  const cooldownRes = await consumeRateLimitBucket({
    idPrefix: "pc",
    key: `phone_cooldown:${cleanPhone}`,
    maxRequests: 1,
    windowSeconds: COOLDOWN_SECONDS,
    errorMessage: (waitSec) => `Please wait ${waitSec} seconds before requesting another OTP.`,
  })
  if (!cooldownRes.allowed) {
    return {
      allowed: false,
      error: cooldownRes.error,
      status: 429,
      retryAfterSeconds: cooldownRes.retryAfterSec,
      response: cooldownRes.response,
    }
  }

  // 2. Check 24-hour daily limit in DB (max 9 SMS/day)
  const dailyRes = await consumeRateLimitBucket({
    idPrefix: "pd",
    key: `phone_daily:${cleanPhone}`,
    maxRequests: MAX_DAILY_SMS,
    windowSeconds: DAILY_SECONDS,
    errorMessage: () =>
      `Daily OTP verification limit (${MAX_DAILY_SMS}/day) reached for this phone number. Please try again tomorrow.`,
  })
  if (!dailyRes.allowed) {
    return {
      allowed: false,
      error: dailyRes.error,
      status: 429,
      retryAfterSeconds: dailyRes.retryAfterSec,
      response: dailyRes.response,
    }
  }

  return { allowed: true }
}

/**
 * Checks whether an OTP SMS should be dispatched to a stored user phone number,
 * enforcing the +232/+91 firewall, 60s cooldown, and 9/day limit BEFORE updating OTP/sending SMS.
 * If recovery was requested via phone (or the account has no email fallback), returns a blocking HTTP response on limit/ineligibility.
 * If recovering via email with a legacy non-allowed phone or exhausted SMS quota, suppresses SMS cleanly so email recovery proceeds.
 */
export async function authorizeUserSmsDispatch(options: {
  phone?: string | null
  phoneCountryCode?: string | null
  hasEmailFallback: boolean
  phoneRequestedDirectly?: boolean
}): Promise<{ canSendSms: boolean; blockingResponse?: NextResponse }> {
  const { phone, phoneCountryCode, hasEmailFallback, phoneRequestedDirectly = false } = options
  if (!phone) return { canSendSms: false }

  const fullPhone =
    phoneCountryCode && phoneCountryCode.trim()
      ? formatFullPhoneNumber(phone, phoneCountryCode.trim())
      : normalizePhoneNumber(phone, "+232")

  if (!fullPhone || !isAllowedSmsDestination(fullPhone)) {
    if (!hasEmailFallback || phoneRequestedDirectly) {
      return {
        canSendSms: false,
        blockingResponse: NextResponse.json(
          {
            success: false,
            error: "SMS verification is currently only supported for Sierra Leone (+232) and India (+91) numbers.",
          },
          { status: 400 }
        ),
      }
    }
    return { canSendSms: false }
  }

  const limit = await checkPhoneOtpLimit(fullPhone)
  if (!limit.allowed) {
    if (!hasEmailFallback || phoneRequestedDirectly) {
      return { canSendSms: false, blockingResponse: limit.response }
    }
    return { canSendSms: false }
  }

  return { canSendSms: true }
}

/**
 * Backward compatibility stub — atomic DB check already tracks counts directly on checkPhoneOtpLimit.
 */
export function recordPhoneOtpSent(_rawPhone: string): void {
  // DB record is atomically updated in checkPhoneOtpLimit
}
