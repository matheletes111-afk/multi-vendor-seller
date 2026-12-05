function minNationalDigitsForCc(ccDigits: string): number {
  if (ccDigits === "91" || ccDigits === "1") return 10
  if (ccDigits === "232") return 7
  return 8
}

function isValidIndiaNational10(digits: string): boolean {
  return /^[6-9]\d{9}$/.test(digits)
}

/**
 * Validates country code and phone number formats.
 *
 * Rules:
 * - Country code: Starts with optional '+' and has 1 to 4 digits (e.g. +232, +1, +91).
 * - Auto-detects +232 (7-9 digits) vs +91 (10-digit [6-9]xxxxxxxxx) when country code
 *   is omitted or left on default +232, or when user types explicit +232/+91 in phone box.
 */
export function validatePhoneAndCountryCode(
  phone: any,
  phoneCountryCode?: any
): {
  isValid: boolean
  error?: string
  cleanedPhone?: string
  cleanedCountryCode?: string
  fullE164?: string
} {
  if (phone === undefined || phone === null || typeof phone !== "string" || !phone.trim()) {
    return { isValid: false, error: "Phone number is required" }
  }

  const rawProvidedCc =
    phoneCountryCode !== undefined &&
    phoneCountryCode !== null &&
    typeof phoneCountryCode === "string"
      ? phoneCountryCode.trim()
      : ""
  const effectiveCountryCode = rawProvidedCc.length > 0 ? rawProvidedCc : "+232"

  // Sanitize country code
  const rawCountryCode = effectiveCountryCode
  let ccDigits = rawCountryCode.replace(/\D/g, "")
  if (!ccDigits || ccDigits.length > 4 || ccDigits.startsWith("0")) {
    return {
      isValid: false,
      error: "Invalid phone country code. Must be 1 to 4 digits (e.g. +232, +1, +91).",
    }
  }
  const hasExplicitNonDefaultCc = rawProvidedCc.length > 0 && ccDigits !== "232"
  let cleanedCountryCode = `+${ccDigits}`

  // Sanitize phone number (strip spaces, hyphens, brackets, dots, commas, slashes)
  let rawPhone = phone.trim().replace(/[\s\-().,/_]/g, "")

  // If user included leading '+' in the phone field
  if (rawPhone.startsWith("+")) {
    const afterPlus = rawPhone.slice(1)
    const slRest = afterPlus.startsWith("232") ? afterPlus.slice(3).replace(/^0+/, "") : ""
    const inRest = afterPlus.startsWith("91") ? afterPlus.slice(2).replace(/^0+/, "") : ""

    if (afterPlus.startsWith("232") && slRest.length >= 7 && slRest.length <= 9) {
      ccDigits = "232"
      cleanedCountryCode = "+232"
      rawPhone = afterPlus.slice(3)
    } else if (afterPlus.startsWith("91") && inRest.length === 10) {
      ccDigits = "91"
      cleanedCountryCode = "+91"
      rawPhone = afterPlus.slice(2)
    } else if (
      afterPlus.startsWith(ccDigits) &&
      afterPlus.slice(ccDigits.length).replace(/^0+/, "").length >= minNationalDigitsForCc(ccDigits)
    ) {
      rawPhone = afterPlus.slice(ccDigits.length)
    } else {
      return {
        isValid: false,
        error: "Phone number country prefix does not match selected country code (+232 or +91).",
      }
    }
  } else {
    const digitsTemp = rawPhone.replace(/\D/g, "")
    const noZeroTemp = digitsTemp.replace(/^0+/, "")

    if (!hasExplicitNonDefaultCc) {
      // Country code omitted OR left on default "+232": safely detect Sierra Leone (including 0-prefix / 00232) vs India
      const slAfter = noZeroTemp.startsWith("232") ? noZeroTemp.slice(3).replace(/^0+/, "") : ""
      const inAfter = noZeroTemp.startsWith("91") ? noZeroTemp.slice(2).replace(/^0+/, "") : ""
      if (noZeroTemp.startsWith("232") && slAfter.length >= 7 && slAfter.length <= 9) {
        ccDigits = "232"
        cleanedCountryCode = "+232"
        rawPhone = noZeroTemp.slice(3)
      } else if (noZeroTemp.startsWith("91") && inAfter.length === 10) {
        ccDigits = "91"
        cleanedCountryCode = "+91"
        rawPhone = noZeroTemp.slice(2)
      } else if (noZeroTemp.length === 10 && isValidIndiaNational10(noZeroTemp)) {
        ccDigits = "91"
        cleanedCountryCode = "+91"
        rawPhone = digitsTemp
      }
    } else if (
      rawPhone.startsWith(ccDigits) &&
      rawPhone.slice(ccDigits.length).replace(/^0+/, "").length >= minNationalDigitsForCc(ccDigits)
    ) {
      rawPhone = rawPhone.slice(ccDigits.length)
    }
  }

  // Remove any remaining non-digit characters
  const digitsOnly = rawPhone.replace(/\D/g, "")

  // Validate phone length: between 6 and 15 digits (covers 8-digit & 9-digit Sierra Leone, plus international)
  if (!digitsOnly || digitsOnly.length < 6 || digitsOnly.length > 15) {
    return {
      isValid: false,
      error: "Invalid phone number. Must contain between 6 and 15 digits.",
    }
  }

  const cleanedPhone = digitsOnly
  const noLeadingZero = digitsOnly.replace(/^0+/, "")
  const fullE164 = `${cleanedCountryCode}${noLeadingZero}`

  return {
    isValid: true,
    cleanedPhone,
    cleanedCountryCode,
    fullE164,
  }
}

export const ALLOWED_REGISTRATION_COUNTRY_CODES = ["+232", "+91"] as const

/**
 * Formats a UI phone input + selected country code into clean E.164 without
 * mistakenly stripping leading digits of 10-digit Indian numbers (e.g. 9163123456).
 */
export function formatInputPhoneToE164(rawPhone: string, countryCode: string = "+232"): string {
  const trimmed = rawPhone.trim()
  if (!trimmed) return ""

  if (trimmed.startsWith("+")) {
    const digits = trimmed.replace(/\D/g, "")
    if (!digits) return ""
    for (const cc of ["232", "91"]) {
      if (digits.startsWith(cc)) {
        const afterCc = digits.slice(cc.length).replace(/^0+/, "")
        if (afterCc.length >= minNationalDigitsForCc(cc)) {
          return `+${cc}${afterCc}`
        }
      }
    }
    return `+${digits}`
  }

  const digits = trimmed.replace(/\D/g, "")
  if (!digits) return ""

  const ccDigits = countryCode.replace(/\D/g, "") || "232"
  const noLeadingZero = digits.replace(/^0+/, "")

  if (ccDigits === "232") {
    const slAfter = noLeadingZero.startsWith("232") ? noLeadingZero.slice(3).replace(/^0+/, "") : ""
    const inAfter = noLeadingZero.startsWith("91") ? noLeadingZero.slice(2).replace(/^0+/, "") : ""
    if (noLeadingZero.startsWith("232") && slAfter.length >= 7 && slAfter.length <= 9) {
      return `+232${slAfter}`
    }
    if (noLeadingZero.startsWith("91") && inAfter.length === 10) {
      return `+91${inAfter}`
    }
    if (noLeadingZero.length === 10 && isValidIndiaNational10(noLeadingZero)) {
      return `+91${noLeadingZero}`
    }
  }

  if (noLeadingZero.startsWith(ccDigits)) {
    const afterCc = noLeadingZero.slice(ccDigits.length).replace(/^0+/, "")
    if (afterCc.length >= minNationalDigitsForCc(ccDigits)) {
      return `+${ccDigits}${afterCc}`
    }
  }

  return `+${ccDigits}${noLeadingZero}`
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamailblock.com",
  "sharklasers.com",
  "yopmail.com",
  "10minutemail.com",
  "tempmail.com",
  "temp-mail.org",
  "trashmail.com",
  "maildrop.cc",
  "dispostable.com",
  "getnada.com",
  "mfxis.com",
  "jgkcr.com",
  "aminavin.com",
  "herclan.com",
  "fanzher.com",
  "airychen.com",
  "blobapps.com",
  "deertees.com",
  "cwsgear.com",
  "copytosh.com",
  "calirona.com",
  "comzx.com",
  "aahzz.com",
  "moravita.com",
  "backyr.com",
  "juicehour.com",
  "94an.com",
  "minitts.net",
  "matkind.com",
  "fxzig.com",
  "robustq.com",
  "slotbeer.com",
])

/** Returns true if an email uses a known disposable/burner domain. */
export function isDisposableEmail(email: string | null | undefined): boolean {
  if (!email || typeof email !== "string") return false
  const atIdx = email.lastIndexOf("@")
  if (atIdx === -1) return false
  const domain = email.slice(atIdx + 1).trim().toLowerCase()
  return DISPOSABLE_EMAIL_DOMAINS.has(domain)
}

/**
 * Strict registration phone validation:
 * Only allows Sierra Leone (+232, 7-9 national digits after leading 0 stripped)
 * and India (+91, 10 national digits after leading 0 stripped).
 */
export function validateRegistrationPhoneAndCountryCode(
  phone: any,
  phoneCountryCode?: any
): ReturnType<typeof validatePhoneAndCountryCode> {
  const base = validatePhoneAndCountryCode(phone, phoneCountryCode)
  if (!base.isValid || !base.cleanedCountryCode || !base.cleanedPhone) {
    return base
  }

  if (base.cleanedCountryCode === "+232") {
    const national = base.cleanedPhone.replace(/^0+/, "")
    if (!/^\d{7,9}$/.test(national)) {
      return {
        isValid: false,
        error: "Sierra Leone (+232) mobile numbers must be 8 digits (e.g. 076123456 or 76123456).",
      }
    }
    return base
  }

  if (base.cleanedCountryCode === "+91") {
    const national = base.cleanedPhone.replace(/^0+/, "")
    if (!/^\d{10}$/.test(national)) {
      return {
        isValid: false,
        error: "India (+91) mobile numbers must be 10 digits.",
      }
    }
    return base
  }

  return {
    isValid: false,
    error: "Registration is only supported for Sierra Leone (+232) and India (+91) phone numbers.",
  }
}

/**
 * Returns all equivalent representations of a phone number for database duplicate checks & lookups.
 * (e.g. "088994462", "88994462", "+23288994462", "23288994462", "+232088994462", "232088994462")
 */
export function getEquivalentPhoneVariants(
  phone?: string | null,
  countryCode?: string | null
): string[] {
  if (!phone) return []
  const raw = String(phone).trim()
  if (!raw) return []

  const variants = new Set<string>()
  variants.add(raw)
  const compact = raw.replace(/[\s\-().,/_]/g, "")
  if (compact) variants.add(compact)

  const digits = raw.replace(/\D/g, "")
  if (!digits) return Array.from(variants)

  variants.add(digits)
  variants.add(`+${digits}`)

  const noLeadingZero = digits.replace(/^0+/, "")
  if (noLeadingZero) {
    variants.add(noLeadingZero)
    variants.add(`0${noLeadingZero}`)
  }

  // Known / common country codes to test for embedded country prefix
  const commonCodes = ["232", "91", "1", "44", "233", "234", "254", "256", "250"]
  if (countryCode) {
    const cc = String(countryCode).replace(/\D/g, "")
    if (cc && !commonCodes.includes(cc)) commonCodes.unshift(cc)
  }

  for (const cc of commonCodes) {
    if (digits.startsWith(cc)) {
      const localPart = digits.slice(cc.length)
      const localNoZero = localPart.replace(/^0+/, "")
      if (localNoZero.length >= minNationalDigitsForCc(cc)) {
        if (localPart) variants.add(localPart)
        variants.add(localNoZero)
        variants.add(`0${localNoZero}`)
        variants.add(`+${cc}${localNoZero}`)
        variants.add(`${cc}${localNoZero}`)
        variants.add(`+${cc}0${localNoZero}`)
        variants.add(`${cc}0${localNoZero}`)
        variants.add(`+${cc} ${localNoZero}`)
        if (localPart !== localNoZero) variants.add(`+${cc} ${localPart}`)
      }
    }
  }

  const providedCcDigits = countryCode ? String(countryCode).replace(/\D/g, "") : ""
  const targetCCs = !providedCcDigits
    ? ["232", "91"]
    : (providedCcDigits === "232" || providedCcDigits === "91") &&
        noLeadingZero.length === 10 &&
        isValidIndiaNational10(noLeadingZero)
      ? ["91", "232"]
      : [providedCcDigits]

  for (const cc of targetCCs) {
    if (cc) {
      if (noLeadingZero) {
        variants.add(`+${cc}${noLeadingZero}`)
        variants.add(`${cc}${noLeadingZero}`)
        variants.add(`+${cc}0${noLeadingZero}`)
        variants.add(`${cc}0${noLeadingZero}`)
        variants.add(`+${cc} ${noLeadingZero}`)
      }
      variants.add(`+${cc}${digits}`)
      variants.add(`${cc}${digits}`)
    }
  }

  return Array.from(variants)
}
