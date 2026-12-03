import { generateGeminiJson, getGeminiApiKey } from "@/lib/gemini-ai"

export interface DimensionResult {
  weight: number // in kg
  height: number // in cm
  width: number  // in cm
  depth: number  // in cm
}

export interface AIDimensionResponse {
  success: boolean
  dimensions: DimensionResult
  unit?: {
    weight: string
    dimensions: string
  }
  warning?: string
}

export function getSmartFallbackDimensions(productName: string): DimensionResult {
  const name = (productName || "").toLowerCase()

  if (name.includes("fridge") || name.includes("refrigerator") || name.includes("freezer")) {
    return { weight: 55, height: 165, width: 65, depth: 60 }
  }
  if (name.includes("washing machine") || name.includes("washer") || name.includes("dryer")) {
    return { weight: 60, height: 85, width: 60, depth: 60 }
  }
  if (name.includes("tv") || name.includes("television") || name.includes("monitor")) {
    return { weight: 12, height: 70, width: 120, depth: 15 }
  }
  if (/\bac\b/.test(name) || name.includes("air conditioner") || name.includes("aircon")) {
    return { weight: 35, height: 45, width: 85, depth: 30 }
  }
  if (name.includes("sofa") || name.includes("couch") || name.includes("bed") || name.includes("mattress")) {
    return { weight: 45, height: 85, width: 180, depth: 90 }
  }
  if (name.includes("laptop") || name.includes("macbook") || name.includes("notebook")) {
    return { weight: 1.8, height: 2, width: 32, depth: 22 }
  }
  if (name.includes("phone") || name.includes("mobile") || name.includes("iphone") || name.includes("smartphone")) {
    return { weight: 0.2, height: 1.5, width: 7.5, depth: 15 }
  }
  if (name.includes("tablet") || name.includes("ipad")) {
    return { weight: 0.5, height: 1.0, width: 18, depth: 25 }
  }
  if (name.includes("shoe") || name.includes("sneaker") || name.includes("footwear") || name.includes("boot")) {
    return { weight: 0.9, height: 12, width: 22, depth: 32 }
  }
  if (name.includes("shirt") || name.includes("tshirt") || name.includes("pant") || name.includes("dress") || name.includes("cloth") || name.includes("jacket")) {
    return { weight: 0.3, height: 3, width: 25, depth: 30 }
  }
  if (name.includes("watch") || name.includes("smartwatch") || name.includes("jewelry")) {
    return { weight: 0.1, height: 5, width: 8, depth: 8 }
  }
  if (name.includes("headphone") || name.includes("earphone") || name.includes("airpods") || name.includes("audio")) {
    return { weight: 0.25, height: 6, width: 15, depth: 18 }
  }
  if (name.includes("bag") || name.includes("backpack") || name.includes("luggage") || name.includes("suitcase")) {
    return { weight: 1.2, height: 45, width: 30, depth: 20 }
  }
  if (name.includes("microwave") || name.includes("oven")) {
    return { weight: 14, height: 30, width: 48, depth: 38 }
  }
  if (name.includes("blender") || name.includes("juicer") || name.includes("mixer")) {
    return { weight: 3.5, height: 40, width: 20, depth: 20 }
  }

  // General default fallback
  return { weight: 1.5, height: 20, width: 20, depth: 15 }
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5MB cap for inline Gemini image fetch
const IMAGE_FETCH_TIMEOUT_MS = 5000
const MAX_IMAGE_REDIRECTS = 3

function isPrivateIpv4Tuple(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0) return true
  if (a === 169 && b === 254) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase().trim()
  if (!host) return true
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true
  }

  // Only apply IPv6 literal checks when the hostname actually contains colons
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80:") ||
      host.startsWith("fec0:")
    ) {
      return true
    }

    // Handle IPv4-mapped IPv6 addresses both dotted (::ffff:127.0.0.1) and hex-normalized (::ffff:7f00:1)
    if (host.startsWith("::ffff:")) {
      const suffix = host.slice("::ffff:".length)
      const dotted = suffix.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
      if (dotted) {
        return isPrivateIpv4Tuple(Number(dotted[1]), Number(dotted[2]))
      }
      const hexPair = suffix.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
      if (hexPair) {
        const hi = parseInt(hexPair[1], 16)
        const a = (hi >> 8) & 0xff
        const b = hi & 0xff
        return isPrivateIpv4Tuple(a, b)
      }
    }

    return true
  }

  // IPv4 literal check (covers loopback, private RFC1918, link-local/cloud metadata, CGNAT)
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4Match) {
    return isPrivateIpv4Tuple(Number(ipv4Match[1]), Number(ipv4Match[2]))
  }

  return false
}

function isPublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false
    }
    return !isPrivateOrLocalHost(parsed.hostname)
  } catch {
    return false
  }
}

function toPositiveFiniteOrFallback(val: unknown, fallbackValue: number): number {
  const num = Number(val)
  return Number.isFinite(num) && num > 0 ? num : fallbackValue
}

async function fetchSafeImageInlinePart(
  imageUrl: string
): Promise<{ inlineData: { mimeType: string; data: string } } | null> {
  let currentUrl = imageUrl
  if (!isPublicHttpUrl(currentUrl)) {
    return null
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS)
  try {
    let imgRes: Response | null = null

    // Inspect each redirect hop manually so private/loopback redirect targets are never contacted
    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop++) {
      const res = await fetch(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
      })

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location")
        void res.body?.cancel().catch(() => {})
        if (!location || hop === MAX_IMAGE_REDIRECTS) {
          return null
        }
        const resolvedNext = new URL(location, currentUrl).toString()
        if (!isPublicHttpUrl(resolvedNext)) {
          return null
        }
        currentUrl = resolvedNext
        continue
      }

      imgRes = res
      break
    }

    if (!imgRes || !imgRes.ok) {
      void imgRes?.body?.cancel().catch(() => {})
      return null
    }

    const rawContentType = (imgRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
    if (!rawContentType.startsWith("image/")) {
      void imgRes.body?.cancel().catch(() => {})
      return null
    }

    const declaredLength = Number(imgRes.headers.get("content-length") || "0")
    if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
      void imgRes.body?.cancel().catch(() => {})
      return null
    }

    const buffer = await imgRes.arrayBuffer()
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
      return null
    }

    return {
      inlineData: {
        mimeType: rawContentType,
        data: Buffer.from(buffer).toString("base64"),
      },
    }
  } catch (e) {
    console.warn("Failed to fetch image URL in AI dimension helper:", e)
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function estimateProductDimensions(options: {
  imageUrl?: string
  imageBase64?: string
  imageBuffer?: Buffer
  mimeType?: string
  productName?: string
  variantName?: string
}): Promise<AIDimensionResponse> {
  const { imageUrl, imageBase64, imageBuffer, mimeType = "image/jpeg", productName = "", variantName = "" } = options
  const fullProductTitle = [productName, variantName && variantName !== "Default" ? variantName : ""].filter(Boolean).join(" - ")
  const fallback = getSmartFallbackDimensions(fullProductTitle || productName)

  const apiKey = getGeminiApiKey()

  if (!apiKey) {
    return {
      success: true,
      warning: "GEMINI_API_KEY not configured in environment, using category heuristics",
      dimensions: fallback,
      unit: { weight: "kg", dimensions: "cm" }
    }
  }

  const promptText = `You are a product logistics expert. Analyze product image and item title "${fullProductTitle || productName}". Estimate realistic physical package/item shipping dimensions:
- weight in kg (floating number)
- height in cm (floating number)
- width in cm (floating number)
- depth in cm (floating number)

Return ONLY a valid, raw JSON object with no markdown syntax, formatted exactly as:
{"weight": 55, "height": 165, "width": 65, "depth": 60}`

  const normalizedMime = (mimeType || "image/jpeg").split(";")[0].trim() || "image/jpeg"
  let imagePart: { inlineData: { mimeType: string; data: string } } | null = null

  if (imageBuffer) {
    if (imageBuffer.byteLength > 0 && imageBuffer.byteLength <= MAX_IMAGE_BYTES) {
      imagePart = {
        inlineData: {
          mimeType: normalizedMime,
          data: imageBuffer.toString("base64"),
        },
      }
    }
  } else if (imageBase64) {
    const dataUrlMatch = imageBase64.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i)
    const extractedMime = dataUrlMatch?.[1]?.trim().toLowerCase()
    const cleanBase64 = (dataUrlMatch ? dataUrlMatch[2] : imageBase64).trim()
    const resolvedMime =
      extractedMime && extractedMime.startsWith("image/") ? extractedMime : normalizedMime
    if (cleanBase64 && Buffer.byteLength(cleanBase64, "base64") <= MAX_IMAGE_BYTES) {
      imagePart = {
        inlineData: {
          mimeType: resolvedMime,
          data: cleanBase64,
        },
      }
    }
  } else if (imageUrl && !imageUrl.startsWith("blob:")) {
    imagePart = await fetchSafeImageInlinePart(imageUrl)
  }

  const contents = imagePart
    ? [{ parts: [{ text: promptText }, imagePart] }]
    : [{ parts: [{ text: `${promptText}\nProduct Name: ${fullProductTitle || productName}` }] }]

  const { data: parsed } = await generateGeminiJson<DimensionResult>({
    apiKey,
    contents,
    timeoutMs: 8000,
    totalTimeoutMs: 18000,
    logPrefix: "[AI Dimensions]",
    validate: (obj) => {
      const hasValidMetric = ["weight", "height", "width", "depth"].some((k) => {
        const val = Number(obj[k])
        return Number.isFinite(val) && val > 0
      })
      if (!hasValidMetric) return null
      return {
        weight: toPositiveFiniteOrFallback(obj.weight, fallback.weight),
        height: toPositiveFiniteOrFallback(obj.height, fallback.height),
        width: toPositiveFiniteOrFallback(obj.width, fallback.width),
        depth: toPositiveFiniteOrFallback(obj.depth, fallback.depth),
      }
    },
  })

  if (!parsed) {
    return {
      success: true,
      warning: "AI models unavailable, using smart heuristics fallback",
      dimensions: fallback,
      unit: { weight: "kg", dimensions: "cm" }
    }
  }

  return {
    success: true,
    dimensions: parsed,
    unit: { weight: "kg", dimensions: "cm" }
  }
}
