import { getEquivalentPhoneVariants, validateRegistrationPhoneAndCountryCode } from "./phone-validation"
import { prisma } from "./prisma"
import { normalizePhoneNumber } from "./twilio-sms"

/**
 * Normalizes an email or phone+countryCode into a canonical rate-limit identifier
 * so variants like "076886661", "76886661", "0023276886661", and "+23276886661" share one bucket.
 */
export function normalizeOtpRateLimitIdentifier(options: {
  email?: string | null
  phone?: string | null
  phoneCountryCode?: string | null
}): string {
  const cleanEmail = typeof options.email === "string" ? options.email.trim().toLowerCase() : ""
  if (cleanEmail) return cleanEmail

  const cleanPhone = typeof options.phone === "string" ? options.phone.trim() : ""
  if (!cleanPhone) return ""

  const cleanCc =
    typeof options.phoneCountryCode === "string" && options.phoneCountryCode.trim()
      ? options.phoneCountryCode.trim()
      : "+232"
  return normalizePhoneNumber(cleanPhone, cleanCc) || cleanPhone
}

/**
 * Checks whether another user already owns any equivalent representation of the given phone number.
 */
export async function findDuplicateUserByPhone(options: {
  phone: string
  countryCode?: string | null
  excludeUserId?: string
}): Promise<{ id: string } | null> {
  const filters = buildPhoneLookupOrFilters(options.phone, options.countryCode)
  if (filters.length === 0) return null

  return prisma.user.findFirst({
    where: {
      ...(options.excludeUserId ? { NOT: { id: options.excludeUserId } } : {}),
      OR: filters as any,
    },
    select: { id: true },
  })
}

/**
 * Validates and normalizes phone + countryCode (+232 / +91 only) for settings/profile updates
 * and ensures no other account holds an equivalent variant.
 */
export async function validateAndCheckUniqueSettingsPhone(options: {
  phoneInput?: string | null
  countryCodeInput?: string | null
  currentPhone?: string | null
  currentCountryCode?: string | null
  excludeUserId: string
}): Promise<
  | { ok: true; phone: string; phoneCountryCode: string }
  | { ok: false; error: string; status: number }
> {
  const finalPhone = options.phoneInput?.trim() || options.currentPhone || ""
  const finalCountryCode = options.countryCodeInput?.trim() || options.currentCountryCode || "+232"

  if (!finalPhone || !finalCountryCode) {
    return { ok: false, error: "Phone number and country code are required.", status: 400 }
  }

  const validation = validateRegistrationPhoneAndCountryCode(finalPhone, finalCountryCode)
  if (!validation.isValid || !validation.cleanedPhone || !validation.cleanedCountryCode) {
    return {
      ok: false,
      error: validation.error || "Invalid phone number or country code.",
      status: 400,
    }
  }

  const duplicate = await findDuplicateUserByPhone({
    phone: validation.cleanedPhone,
    countryCode: validation.cleanedCountryCode,
    excludeUserId: options.excludeUserId,
  })
  if (duplicate) {
    return {
      ok: false,
      error: "This phone number is already registered to another account.",
      status: 400,
    }
  }

  return {
    ok: true,
    phone: validation.cleanedPhone,
    phoneCountryCode: validation.cleanedCountryCode,
  }
}

/**
 * Build candidate (phoneCountryCode, phone) pairs and phone strings from E.164
 * for DB lookup when fields are split or stored in alternate formats (with or without leading zero).
 */
export function getCandidateCountryCodePhonePairs(e164Phone: string): Array<{ countryCode: string; phone: string }> {
  const digits = e164Phone.replace(/^\+/, "").replace(/\D/g, "")
  if (!digits) return []

  const pairs: Array<{ countryCode: string; phone: string }> = []
  const seen = new Set<string>()

  const addPair = (countryCode: string, phone: string) => {
    const key = `${countryCode}:${phone}`
    if (!seen.has(key)) {
      seen.add(key)
      pairs.push({ countryCode, phone })
    }
  }

  for (let ccLen = 1; ccLen <= 4; ccLen++) {
    if (digits.length <= ccLen + 4) continue
    const countryCodeDigits = digits.slice(0, ccLen)
    const localPhone = digits.slice(ccLen)
    const localNoZero = localPhone.replace(/^0+/, "")
    const localWithZero = `0${localNoZero}`

    // Matches with +countryCode
    addPair(`+${countryCodeDigits}`, localPhone)
    if (localNoZero) {
      addPair(`+${countryCodeDigits}`, localNoZero)
      addPair(`+${countryCodeDigits}`, `+${countryCodeDigits} ${localNoZero}`)
    }
    if (localWithZero) addPair(`+${countryCodeDigits}`, localWithZero)
    if (localPhone !== localNoZero) {
      addPair(`+${countryCodeDigits}`, `+${countryCodeDigits} ${localPhone}`)
    }

    // Matches with countryCode without +
    addPair(countryCodeDigits, localPhone)
    if (localNoZero) addPair(countryCodeDigits, localNoZero)
    if (localWithZero) addPair(countryCodeDigits, localWithZero)
  }

  return pairs
}

/**
 * Build comprehensive Prisma `OR` filters matching a phone number across E.164,
 * bare local/international digits, leading-zero, space-formatted, and split/legacy phoneCountryCode rows.
 */
export function buildPhoneLookupOrFilters(
  rawPhone: string,
  countryCode?: string | null
): Array<Record<string, unknown>> {
  const trimmed = typeof rawPhone === "string" ? rawPhone.trim() : ""
  if (!trimmed) return []

  const effectiveCc = countryCode && countryCode.trim() ? countryCode.trim() : "+232"
  const normalizedPhone = normalizePhoneNumber(trimmed, effectiveCc)
  const variants = new Set<string>([trimmed, ...getEquivalentPhoneVariants(trimmed, countryCode)])

  if (normalizedPhone) {
    variants.add(normalizedPhone)
    const phoneDigits = normalizedPhone.replace(/^\+/, "")
    if (phoneDigits) variants.add(phoneDigits)
    for (const v of getEquivalentPhoneVariants(normalizedPhone)) {
      variants.add(v)
    }
  }

  const splitPairs = normalizedPhone ? getCandidateCountryCodePhonePairs(normalizedPhone) : []

  return [
    { phone: { in: Array.from(variants) } },
    ...splitPairs.map((pair) => ({
      phoneCountryCode: pair.countryCode,
      phone: pair.phone,
    })),
  ]
}
