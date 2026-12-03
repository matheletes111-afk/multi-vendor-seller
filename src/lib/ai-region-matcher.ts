import {
  ALL_LOCATION_REGIONS,
  LOCATION_ZONES,
  SPECIFIC_LOCATION_REGIONS,
  PROVINCE_REGIONS,
  getZoneForRegion,
} from "./location-zones"
import { generateGeminiJson, getGeminiApiKey } from "./gemini-ai"
import { resolveAdministrativeRegion } from "./shipping-calculator"

const REGION_LOOKUP = new Map<string, string>(
  ALL_LOCATION_REGIONS.map((region) => [region.trim().toUpperCase(), region])
)

const REGION_CACHE_TTL_MS = 30 * 60 * 1000 // 30 minutes
const MAX_REGION_CACHE_ENTRIES = 500
const regionAiCache = new Map<string, { value: AIRegionMatchResult; expiresAt: number }>()

function sanitizeAddressField(val: unknown): string {
  return typeof val === "string" ? val.trim() : ""
}

function normalizeAddressInput(address?: AddressInput | null): {
  addressLine1: string
  addressLine2: string
  city: string
  state: string
  postalCode: string
} {
  return {
    addressLine1: sanitizeAddressField(address?.addressLine1),
    addressLine2: sanitizeAddressField(address?.addressLine2),
    city: sanitizeAddressField(address?.city),
    state: sanitizeAddressField(address?.state),
    postalCode: sanitizeAddressField(address?.postalCode),
  }
}

function resolveValidAdminRegion(input?: string | null): string | null {
  if (typeof input !== "string" || !input.trim()) return null
  const resolved = resolveAdministrativeRegion(input)
  return resolved && resolved !== "Other" ? resolved : null
}

function getCachedRegionMatch(key: string): AIRegionMatchResult | null {
  const entry = regionAiCache.get(key)
  if (!entry) return null
  if (entry.expiresAt < Date.now()) {
    regionAiCache.delete(key)
    return null
  }
  return entry.value
}

function setCachedRegionMatch(key: string, value: AIRegionMatchResult): void {
  if (regionAiCache.size >= MAX_REGION_CACHE_ENTRIES) {
    const oldestKey = regionAiCache.keys().next().value
    if (oldestKey !== undefined) {
      regionAiCache.delete(oldestKey)
    }
  }
  regionAiCache.set(key, { value, expiresAt: Date.now() + REGION_CACHE_TTL_MS })
}

export interface AIRegionMatchResult {
  matchedRegion: string
  zone: string
  confidence: number
  reasoning: string
  isAiMatched: boolean
}

export interface AddressInput {
  addressLine1?: string | null
  addressLine2?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
}

/**
 * Escapes regex special characters in a string.
 */
function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Priority 1: Fast deterministic matching for specific delivery areas (ZONE 1 to ZONE 15).
 * Evaluates street/line1, sublocality/line2, and city against specific zone regions.
 */
export function fastMatchSpecificZoneRegion(address: AddressInput): string | null {
  const clean = normalizeAddressInput(address)
  const streetAndArea = [clean.addressLine1, clean.addressLine2, clean.city]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()

  if (!streetAndArea) return null

  // 1. Search against specific zone regions (sorted by longest name first)
  for (const reg of SPECIFIC_LOCATION_REGIONS) {
    if (!reg || reg === "Other") continue
    const regLower = reg.toLowerCase()

    // For short names (<= 4 chars like PZ), require word boundary match
    if (regLower.length <= 4) {
      const regex = new RegExp(`\\b${escapeRegExp(regLower)}\\b`, "i")
      if (regex.test(streetAndArea)) {
        return reg
      }
    } else {
      if (streetAndArea.includes(regLower)) {
        return reg
      }
    }
  }

  return null
}

/**
 * Fast deterministic match for administrative provinces if no specific zone matched.
 */
export function fastMatchProvinceRegion(address: AddressInput): string | null {
  const clean = normalizeAddressInput(address)
  const fullText = [clean.addressLine1, clean.addressLine2, clean.city, clean.state]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()

  if (!fullText) return null

  for (const prov of PROVINCE_REGIONS) {
    if (fullText.includes(prov.toLowerCase())) {
      return prov
    }
  }

  return null
}

/**
 * Resolves a clean formatted delivery zone string for any address:
 * e.g. "Wallace Johnson Street (ZONE 5)", "Western Area", or "Other".
 */
export function getFormattedDeliveryZone(address?: AddressInput | null): string {
  if (!address) return "Other"
  const clean = normalizeAddressInput(address)
  const specificMatch = fastMatchSpecificZoneRegion(clean)
  if (specificMatch) {
    const zone = getZoneForRegion(specificMatch)
    return `${specificMatch} (${zone})`
  }
  const provMatch =
    fastMatchProvinceRegion(clean) ||
    resolveValidAdminRegion(clean.state) ||
    resolveValidAdminRegion(clean.city)
  if (provMatch) {
    return provMatch
  }
  return "Other"
}

export interface OrderDeliveryRegionMeta {
  deliveryRegion: string
  deliveryZone: string
  deliveryZoneLabel: string
}

/**
 * Resolves structured delivery region, zone, and formatted zone label for an order address.
 */
export function resolveOrderDeliveryRegionMeta(address?: AddressInput | null): OrderDeliveryRegionMeta {
  if (!address) {
    return { deliveryRegion: "Other", deliveryZone: "Other", deliveryZoneLabel: "Other" }
  }
  const clean = normalizeAddressInput(address)
  const specificMatch = fastMatchSpecificZoneRegion(clean)
  const provinceMatch =
    fastMatchProvinceRegion(clean) ||
    resolveValidAdminRegion(clean.state) ||
    resolveValidAdminRegion(clean.city)

  const deliveryRegion =
    specificMatch ||
    provinceMatch ||
    clean.state ||
    clean.city ||
    "Other"

  const deliveryZone = specificMatch
    ? getZoneForRegion(specificMatch)
    : provinceMatch
      ? "Administrative Provinces"
      : "Other"

  let deliveryZoneLabel = getFormattedDeliveryZone(clean)
  if (deliveryZoneLabel === "Other" && deliveryRegion !== "Other") {
    deliveryZoneLabel = deliveryRegion
  }

  return { deliveryRegion, deliveryZone, deliveryZoneLabel }
}

/**
 * Multi-tier AI spatial region matcher:
 * Priority 1: Specific Zones (ZONE 1 to ZONE 15)
 * Priority 2: Gemini AI spatial intelligence prioritizing specific zones
 * Priority 3: Administrative Provinces
 * Priority 4: Other
 */
export async function matchRegionWithAI(address: AddressInput): Promise<AIRegionMatchResult> {
  const cleanAddress = normalizeAddressInput(address)
  const addressString = [
    cleanAddress.addressLine1 ? `Address Line 1: ${cleanAddress.addressLine1}` : "",
    cleanAddress.addressLine2 ? `Address Line 2: ${cleanAddress.addressLine2}` : "",
    cleanAddress.city ? `City: ${cleanAddress.city}` : "",
    cleanAddress.state ? `State/Province: ${cleanAddress.state}` : "",
    cleanAddress.postalCode ? `Postal Code: ${cleanAddress.postalCode}` : "",
  ]
    .filter(Boolean)
    .join("\n")

  // Priority 1: Check deterministic match against specific zone regions (ZONE 1 - 15)
  const specificMatch = fastMatchSpecificZoneRegion(cleanAddress)
  if (specificMatch) {
    const zone = getZoneForRegion(specificMatch)
    return {
      matchedRegion: specificMatch,
      zone,
      confidence: 1.0,
      reasoning: `Direct match with ${zone} location area.`,
      isAiMatched: false,
    }
  }

  const cacheKey = [
    cleanAddress.addressLine1,
    cleanAddress.addressLine2,
    cleanAddress.city,
    cleanAddress.state,
    cleanAddress.postalCode,
  ]
    .join("|")
    .toLowerCase()
  const cached = cacheKey.replace(/\|/g, "") ? getCachedRegionMatch(cacheKey) : null
  if (cached) {
    return cached
  }

  const resolveProvinceFallback = (): AIRegionMatchResult | null => {
    const provinceMatch =
      fastMatchProvinceRegion(cleanAddress) ||
      resolveValidAdminRegion(cleanAddress.state) ||
      resolveValidAdminRegion(cleanAddress.city)
    if (provinceMatch) {
      return {
        matchedRegion: provinceMatch,
        zone: "Administrative Provinces",
        confidence: 0.8,
        reasoning: `Identified by province (${provinceMatch}).`,
        isAiMatched: false,
      }
    }
    return null
  }

  // Priority 2: Leverage Gemini AI spatial/semantic reasoning prioritizing specific zones
  const apiKey = getGeminiApiKey()

  if (apiKey && addressString.trim()) {
    // Separate Specific Zones from Administrative Provinces in prompt for AI clarity
    const specificZonesList = LOCATION_ZONES.filter((z) => z.zone.startsWith("ZONE"))
      .map((z) => `${z.zone}: ${z.regions.join(", ")}`)
      .join("\n")

    const provinceZonesList = LOCATION_ZONES.filter(
      (z) => z.zone === "Administrative Provinces"
    )
      .map((z) => `${z.zone}: ${z.regions.join(", ")}`)
      .join("\n")

    const promptText = `
You are a spatial location reasoning AI for Sierra Leone delivery logistics.
Your task is to match the customer delivery address to the BEST matching region name from the system regions list.

Customer Address Details:
${addressString}

SYSTEM REGIONS HIERARCHY:

--- PRIORITY 1: Specific Delivery Zones (ZONE 1 to ZONE 15) ---
${specificZonesList}

--- PRIORITY 2: Administrative Provinces (Use ONLY if no specific zone above matches) ---
${provinceZonesList}

--- PRIORITY 3: Other ---
Other

CRITICAL MATCHING RULES (STRICT PRIORITY ORDER):
1. [HIGHEST PRIORITY] First check if the address (street, neighborhood, junction, road, landmark, building, town) is in or corresponds to one of the SPECIFIC REGIONS in ZONE 1 through ZONE 15.
   - For example: Central Freetown, PZ, Rawdon St, Wallace Johnson St, Circular Rd -> ZONE 5 (e.g. "PZ", "RAWDON STREET", "CIRCULAR ROAD")
   - Tower Hill / Central Freetown -> ZONE 5 ("PZ", "WATERLOO STREET", "CIRCULAR ROAD")
   - Lumley, Goderich, Juba -> ZONE 2 or ZONE 8
   - Aberdeen, Murray Town, Congo Cross, Wilkinson Rd -> ZONE 4
   - Cline Town, Kissy, Wellington -> ZONE 6
   Always prefer the most specific zone region from ZONE 1 - 15 whenever the address is located in that area.
2. [SECONDARY PRIORITY] If and ONLY if the location is outside all specific delivery zones in ZONE 1 - 15, match to an Administrative Province ("Western Area", "Northern Province", "Southern Province", "Eastern Province", "North West Province"). Do NOT default to "Western Area" if a specific zone applies!
3. [LOWEST PRIORITY] If the address is completely unidentifiable or outside Sierra Leone, return "Other".

Output ONLY valid raw JSON with this exact structure (no markdown fences):
{
  "matchedRegion": "<Exact region string from System Regions List or 'Other'>",
  "confidence": 0.95,
  "reasoning": "<Short 1-sentence spatial match reason>"
}
`

    const { data: aiMatched } = await generateGeminiJson<AIRegionMatchResult>({
      apiKey,
      contents: [{ parts: [{ text: promptText }] }],
      timeoutMs: 6000,
      totalTimeoutMs: 11000,
      logPrefix: "[AI Region Matcher]",
      validate: (parsed) => {
        if (typeof parsed.matchedRegion !== "string" || !parsed.matchedRegion.trim()) {
          return null
        }
        const canonical = REGION_LOOKUP.get(parsed.matchedRegion.trim().toUpperCase()) ?? "Other"
        const zone = getZoneForRegion(canonical)
        const rawConfidence = Number(parsed.confidence)
        const confidence = Number.isFinite(rawConfidence)
          ? Math.min(1, Math.max(0, rawConfidence))
          : 0.9
        const reasoning =
          typeof parsed.reasoning === "string" && parsed.reasoning.trim()
            ? parsed.reasoning.trim()
            : `Matched to ${canonical} (${zone}).`

        return {
          matchedRegion: canonical,
          zone,
          confidence,
          reasoning,
          isAiMatched: true,
        }
      },
    })

    if (aiMatched) {
      // Only fall through to Priority 3 province detection if AI resolved to unmapped "Other"
      if (aiMatched.matchedRegion !== "Other") {
        setCachedRegionMatch(cacheKey, aiMatched)
        return aiMatched
      }
      const provFallback = resolveProvinceFallback()
      if (provFallback) {
        setCachedRegionMatch(cacheKey, provFallback)
        return provFallback
      }
      setCachedRegionMatch(cacheKey, aiMatched)
      return aiMatched
    }
  }

  // Priority 3: Fallback check for Administrative Provinces if AI was offline/unavailable
  const provFallback = resolveProvinceFallback()
  if (provFallback) {
    return provFallback
  }

  // Priority 4: Final fallback
  return {
    matchedRegion: "Other",
    zone: "Other",
    confidence: 0.5,
    reasoning: "Standard fallback region.",
    isAiMatched: false,
  }
}

/**
 * Shared server-side helper to resolve full delivery region & zone metadata for checkout summary & order creation.
 */
export async function resolveCheckoutRegionForAddress(address?: AddressInput | null): Promise<{
  regionName: string
  zoneName: string
  aiMatch: AIRegionMatchResult | null
}> {
  const clean = normalizeAddressInput(address)
  if (!clean.addressLine1 && !clean.addressLine2 && !clean.city && !clean.state && !clean.postalCode) {
    return { regionName: "Other", zoneName: "Other", aiMatch: null }
  }
  const aiMatch = await matchRegionWithAI(clean)
  return {
    regionName: aiMatch.matchedRegion,
    zoneName: aiMatch.zone,
    aiMatch,
  }
}
