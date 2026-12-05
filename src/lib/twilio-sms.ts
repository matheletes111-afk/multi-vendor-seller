type SendSmsInput = {
  to: string
  body: string
}

/** Twilio Account SID */
const TWILIO_ACCOUNT_SID = process.env.ACC_SID_TWILIO?.trim() ?? ""
const TWILIO_AUTH_TOKEN = process.env.AUTH_TOKEN_TWILIO?.trim() ?? ""
/** Optional: legacy SMS from a single Twilio number */
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER?.trim() ?? ""
/**
 * Twilio Messaging Service SID (MG…). When set, SMS is sent via the Messaging Service
 * (no TWILIO_PHONE_NUMBER / From required). Matches Twilio SDK: messagingServiceSid.
 */
const TWILIO_MESSAGING_SERVICE_SID = process.env.MSG_SERVICESID?.trim() ?? ""

function getMinNationalDigitsForCode(ccDigits: string): number {
  if (ccDigits === "91" || ccDigits === "1") return 10
  if (ccDigits === "232") return 7
  return 8
}

export function normalizePhoneNumber(input: string, defaultCountryCode: string = "+232"): string {
  const trimmed = input.trim()
  if (!trimmed) return ""
  const clean = trimmed.replace(/[\s\-().,/_]/g, "")
  const hasPlus = clean.startsWith("+")
  const digits = clean.replace(/\D/g, "")
  if (!digits) return ""

  const defaultCc = defaultCountryCode.replace(/\D/g, "") || "232"

  // Common countries where callers mistakenly write +<CC>0... (trunk zero)
  const trunkZeroCodes = ["232", "91", "44", "234", "233", "254"]
  if (defaultCc && !trunkZeroCodes.includes(defaultCc)) {
    trunkZeroCodes.unshift(defaultCc)
  }

  // Helper to strip trunk zero for known country codes
  function stripTrunkZero(cc: string, nationalDigits: string): string {
    if (trunkZeroCodes.includes(cc) && nationalDigits.startsWith("0")) {
      return `+${cc}${nationalDigits.replace(/^0+/, "")}`
    }
    return `+${cc}${nationalDigits}`
  }

  // 1. If entered with '+' (e.g. +919064898395, +9109163123456, +23288994462, +232088994462)
  if (hasPlus) {
    for (const cc of trunkZeroCodes) {
      if (digits.startsWith(cc)) {
        const afterCc = digits.slice(cc.length).replace(/^0+/, "")
        if (afterCc.length >= getMinNationalDigitsForCode(cc)) {
          return `+${cc}${afterCc}`
        }
      }
    }
    return `+${digits}`
  }

  // 2. If entered as a local number with leading zero (e.g. 088994462 / 076886661 in SL or 08420863609 in India)
  if (digits.startsWith("0")) {
    const withoutZero = digits.replace(/^0+/, "")
    if (withoutZero.startsWith("232")) {
      const slRest = withoutZero.slice(3).replace(/^0+/, "")
      if (slRest.length >= 7 && slRest.length <= 9) {
        return `+232${slRest}`
      }
    }
    if (withoutZero.startsWith("91")) {
      const inRest = withoutZero.slice(2).replace(/^0+/, "")
      if (inRest.length === 10) {
        return `+91${inRest}`
      }
    }
    if (withoutZero.length === 10 && (defaultCc === "91" || /^[6-9]\d{9}$/.test(withoutZero))) {
      return `+91${withoutZero}`
    }
    return `+${defaultCc}${withoutZero}`
  }

  // 3. If entered with country code but no + (e.g. 232088994462, 23288994462, 919064898395, 14085551234)
  // Avoid stripping leading digits of a local 10-digit Indian number like 9163123456.
  const commonCodes = ["232", "91", "1", "44", "233", "234", "254", "256", "250", defaultCc]
  commonCodes.sort((a, b) => b.length - a.length)

  for (const cc of commonCodes) {
    if (digits.startsWith(cc)) {
      const afterCc = digits.slice(cc.length).replace(/^0+/, "")
      if (afterCc.length >= getMinNationalDigitsForCode(cc)) {
        return stripTrunkZero(cc, digits.slice(cc.length))
      }
    }
  }

  // 4. Standalone 10-digit Indian mobile number without +91 prefix (e.g. 8420863609, 9163123456)
  if (digits.length === 10 && (defaultCc === "91" || /^[6-9]\d{9}$/.test(digits))) {
    return `+91${digits}`
  }

  // 5. Local 7-9 digit number without leading zero (e.g. 88994462 in SL)
  if (digits.length <= 9) {
    return `+${defaultCc}${digits}`
  }

  return `+${digits}`
}

export const ALLOWED_SMS_COUNTRY_CODES = ["+232", "+91"] as const

export function isValidE164(phone: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(phone)
}

/**
 * Hard SMS country-code firewall:
 * Only permits Sierra Leone (+232, 7-9 national digits) and India (+91, 10 national digits).
 */
export function isAllowedSmsDestination(e164Phone: string): boolean {
  if (!isValidE164(e164Phone)) return false
  if (e164Phone.startsWith("+232")) {
    return /^\+232\d{7,9}$/.test(e164Phone)
  }
  if (e164Phone.startsWith("+91")) {
    return /^\+91\d{10}$/.test(e164Phone)
  }
  return false
}

export async function sendSmsViaTwilio({ to, body }: SendSmsInput): Promise<void> {
  if (!isAllowedSmsDestination(to)) {
    console.warn(`[SMS Blocked] Destination "${to}" is not an allowed +232 or +91 number.`)
    throw new Error("SMS delivery is restricted to Sierra Leone (+232) and India (+91) phone numbers only.")
  }
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) {
    throw new Error("Twilio ACC_SID_TWILIO and AUTH_TOKEN_TWILIO are required.")
  }
  if (!TWILIO_MESSAGING_SERVICE_SID && !TWILIO_PHONE_NUMBER) {
    throw new Error(
      "Set MSG_SERVICESID (Messaging Service SID, MG…) or TWILIO_PHONE_NUMBER (legacy From number)."
    )
  }

  const params = new URLSearchParams({ To: to, Body: body })
  params.set("RiskCheck", "enable")
  if (TWILIO_MESSAGING_SERVICE_SID) {
    params.set("MessagingServiceSid", TWILIO_MESSAGING_SERVICE_SID)
  } else {
    params.set("From", TWILIO_PHONE_NUMBER)
  }

  const auth = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64")
  const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  })

  if (!res.ok) {
    const data = await res.text().catch(() => "")
    throw new Error(`Twilio SMS failed: ${res.status} ${data}`)
  }
}

export function getAppBaseUrl(request?: Request | { headers: Headers | { get(name: string): string | null }; url?: string }): string {
  if (request) {
    try {
      const headers = "headers" in request ? request.headers : undefined
      const forwardedProto = headers?.get?.("x-forwarded-proto") || "https"
      const forwardedHost = headers?.get?.("x-forwarded-host") || headers?.get?.("host")
      if (forwardedHost) {
        return `${forwardedProto}://${forwardedHost}`
      }
      if ("url" in request && request.url) {
        const url = new URL(request.url)
        return url.origin
      }
    } catch {}
  }
  return (
    process.env.NEXTAUTH_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "https://meeem.com"
  )
}

export function formatFullPhoneNumber(phone?: string | null, countryCode?: string | null): string {
  if (!phone) return ""
  let cleanPhone = phone.trim()
  if (cleanPhone.startsWith("+")) {
    return normalizePhoneNumber(cleanPhone)
  }
  const cleanDigits = cleanPhone.replace(/\D/g, "")
  if (!cleanDigits) return ""

  if (countryCode) {
    let cleanCode = countryCode.trim()
    const codeDigits = cleanCode.replace(/\D/g, "")
    if (!codeDigits) {
      return `+${cleanDigits.replace(/^0+/, "")}`
    }
    cleanCode = `+${codeDigits}`

    // If phone already starts with code digits (e.g. 232088994462 or 919876543210)
    // Require full national digits after prefix so India 10-digit numbers like 9163123456 stay intact
    const minNational = getMinNationalDigitsForCode(codeDigits)
    if (cleanDigits.startsWith(codeDigits)) {
      const rest = cleanDigits.slice(codeDigits.length).replace(/^0+/, "")
      if (rest.length >= minNational) {
        return `${cleanCode}${rest}`
      }
    }

    const phoneNoLeadingZero = cleanDigits.replace(/^0+/, "")
    // Handle legacy DB rows or callers where an Indian 10-digit [6-9] number was saved under default +232
    if (codeDigits === "232") {
      if (phoneNoLeadingZero.length === 10 && /^[6-9]\d{9}$/.test(phoneNoLeadingZero)) {
        return `+91${phoneNoLeadingZero}`
      }
      if (
        phoneNoLeadingZero.startsWith("91") &&
        phoneNoLeadingZero.slice(2).replace(/^0+/, "").length === 10
      ) {
        return `+91${phoneNoLeadingZero.slice(2).replace(/^0+/, "")}`
      }
    }

    return `${cleanCode}${phoneNoLeadingZero}`
  }

  // If no countryCode was supplied, default to Sierra Leone (+232)
  return normalizePhoneNumber(cleanDigits, "+232")
}

export async function sendEmailVerificationSms({
  to,
  countryCode,
  verificationLink,
  otp,
  name,
}: {
  to?: string | null
  countryCode?: string | null
  verificationLink?: string
  otp?: string
  name?: string | null
}): Promise<void> {
  const fullPhone = formatFullPhoneNumber(to, countryCode)
  if (!fullPhone) {
    return
  }

  const greeting = name ? `Hi ${name}, ` : ""
  let body = ""
  if (otp) {
    body = `${greeting}Your Meeem verification code is: ${otp}. Valid for 10 minutes.`
  } else if (verificationLink) {
    body = `${greeting}Please verify your email on Meeem. Check your inbox for details.`
  } else {
    return
  }

  try {
    await sendSmsViaTwilio({ to: fullPhone, body })
  } catch (error) {
    console.warn(`[SMS] Failed to send email verification SMS to ${fullPhone}:`, error)
  }
}

export async function sendAccountVerificationSms({
  to,
  countryCode,
  otp,
  name,
  verificationLink,
}: {
  to?: string | null
  countryCode?: string | null
  otp?: string
  name?: string | null
  verificationLink?: string
}): Promise<boolean> {
  const fullPhone = formatFullPhoneNumber(to, countryCode)
  if (!fullPhone) {
    return false
  }

  const greeting = name ? `Hi ${name}, ` : ""
  let body = ""
  if (otp) {
    body = `${greeting}Your Meeem verification code is: ${otp}. Valid for 10 minutes.`
  } else if (verificationLink) {
    body = `${greeting}Please verify your Meeem account. Check your email for details.`
  } else {
    return false
  }

  try {
    await sendSmsViaTwilio({ to: fullPhone, body })
    return true
  } catch (error) {
    console.warn(`[SMS] Failed to send account verification SMS to ${fullPhone}:`, error)
    return false
  }
}

export async function sendNotificationSms({
  to,
  countryCode,
  body,
}: {
  to?: string | null
  countryCode?: string | null
  body: string
}): Promise<boolean> {
  const fullPhone = formatFullPhoneNumber(to, countryCode)
  if (!fullPhone) {
    return false
  }

  try {
    await sendSmsViaTwilio({ to: fullPhone, body })
    return true
  } catch (error) {
    console.warn(`[SMS] Failed to send notification SMS to ${fullPhone}:`, error)
    return false
  }
}

export async function sendPasswordResetSms({
  to,
  countryCode,
  otp,
  name,
  resetLink,
}: {
  to?: string | null
  countryCode?: string | null
  otp: string
  name?: string | null
  resetLink?: string
}): Promise<boolean> {
  const fullPhone = formatFullPhoneNumber(to, countryCode)
  if (!fullPhone) {
    return false
  }

  const greeting = name ? `Hi ${name}, ` : ""
  const body = `${greeting}Your Meeem password reset OTP is: ${otp}. Valid for 10 minutes. Do not share this code with anyone.`

  try {
    await sendSmsViaTwilio({ to: fullPhone, body })
    return true
  } catch (error) {
    console.warn(`[SMS] Failed to send password reset SMS to ${fullPhone}:`, error)
    return false
  }
}

export async function sendLogin2faSms({
  to,
  countryCode,
  otp,
  name,
}: {
  to?: string | null
  countryCode?: string | null
  otp: string
  name?: string | null
}): Promise<boolean> {
  const fullPhone = formatFullPhoneNumber(to, countryCode)
  if (!fullPhone) {
    return false
  }

  const greeting = name ? `Hi ${name}, ` : ""
  const body = `${greeting}Your Meeem login verification code is: ${otp}. Valid for 10 minutes. Do not share this code with anyone.`

  try {
    await sendSmsViaTwilio({ to: fullPhone, body })
    return true
  } catch (error) {
    console.warn(`[SMS] Failed to send login 2FA SMS to ${fullPhone}:`, error)
    return false
  }
}

