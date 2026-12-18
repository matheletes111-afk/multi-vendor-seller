export type MeeemAppType = "customer" | "partner"
export type DevicePlatform = "android" | "ios"

export interface MeeemAppOption {
  id: MeeemAppType
  title: string
  shortTitle: string
  subtitle: string
  badge: string
  highlights: string[]
  iconPath: string
  accentGradient: string
  androidUrl: string | null
  iosUrl: string | null
}

export const MEEEM_APP_STORE_LINKS: Record<MeeemAppType, MeeemAppOption> = {
  customer: {
    id: "customer",
    title: "Customer App",
    shortTitle: "Customer",
    subtitle:
      "Shop verified stores, book trusted services, reserve hotels & order food delivered fast.",
    badge: "Shop & Explore",
    highlights: ["Products & Deals", "Local Services", "Hotels & Dining"],
    iconPath: "/icons/customer-icon.jpeg",
    accentGradient: "from-sky-500 via-blue-600 to-indigo-600",
    androidUrl: "https://play.google.com/store/apps/details?id=com.meeemsl.meeem",
    iosUrl: "https://apps.apple.com/in/app/meeem-shop-sell-pay/id6787969318",
  },
  partner: {
    id: "partner",
    title: "Partner / Seller App",
    shortTitle: "Partner & Seller",
    subtitle:
      "Manage your storefront, live orders, services, bookings, inventory & payouts anywhere.",
    badge: "Sell & Grow",
    highlights: ["Order Management", "Store & Catalog", "Instant Analytics"],
    iconPath: "/icons/seller-icon.jpeg",
    accentGradient: "from-amber-500 via-orange-500 to-rose-500",
    androidUrl:
      "https://play.google.com/store/apps/details?id=com.meeemsl.meeemseller",
    iosUrl:
      "https://apps.apple.com/in/app/meeem-vendor-seller-app/id6787906548",
  },
}

export const MEEEM_APP_CHOOSER_PATH = "/get-app"
export const MEEEM_CUSTOMER_SCAN_PATH = "/get-app/customer"
export const MEEEM_SELLER_SCAN_PATH = "/get-app/seller"
export const MEEEM_APP_QR_PATH = "/app-qr"
export const MEEEM_CUSTOMER_QR_PATH = "/customer-app-qr"
export const MEEEM_SELLER_QR_PATH = "/seller-app-qr"

/**
 * Synchronous, zero-delay detection for Android and Apple iOS/iPadOS,
 * including when "Desktop site" mode spoofs Linux or Macintosh user agents.
 */
export function detectClientDevicePlatformSync(): DevicePlatform | "desktop" {
  if (typeof window === "undefined") return "desktop"

  const ua = (navigator.userAgent || "").toLowerCase()
  const navPlatform = (navigator.platform || "").toLowerCase()
  const vendor = (navigator.vendor || "").toLowerCase()
  const uaData = (navigator as unknown as {
    userAgentData?: {
      platform?: string
      mobile?: boolean
    }
  }).userAgentData

  const lowPlat = String(uaData?.platform || "").toLowerCase()
  if (lowPlat === "android") return "android"
  if (lowPlat === "ios") return "ios"

  if (/android/.test(ua)) return "android"
  if (/iphone|ipad|ipod/.test(ua) || /iphone|ipad|ipod/.test(navPlatform)) return "ios"

  const hasTouch =
    (typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 0) ||
    "ontouchstart" in window
  const isCoarsePointer =
    typeof window.matchMedia === "function" &&
    (window.matchMedia("(pointer: coarse)").matches ||
      window.matchMedia("(any-pointer: coarse)").matches)
  const isNoHover =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none)").matches
  const minScreenSide =
    typeof window.screen !== "undefined"
      ? Math.min(window.screen.width || 9999, window.screen.height || 9999)
      : 9999

  // Apple iPhone / iPad when Safari or Chrome "Request Desktop Website" is active
  if (
    (/macintosh|mac os x/.test(ua) || /macintel/.test(navPlatform) || vendor.includes("apple")) &&
    (hasTouch || isCoarsePointer)
  ) {
    return "ios"
  }

  // Android Chrome / Firefox / Samsung / Edge when "Desktop site" is enabled -> UA becomes "X11; Linux ..."
  if (
    /linux|x11/.test(ua) &&
    !/cros/.test(ua) &&
    hasTouch &&
    (isCoarsePointer || isNoHover || minScreenSide <= 900)
  ) {
    return "android"
  }

  // Generic mobile hardware fallback when not Windows / ChromeOS desktop
  if (!/windows|win32|win64|cros/.test(ua) && hasTouch && isCoarsePointer && isNoHover) {
    return /mac/.test(ua) || vendor.includes("apple") ? "ios" : "android"
  }

  return "desktop"
}

/**
 * Full client platform detector: uses instant synchronous hardware/UA check first,
 * and falls back to Client Hints high-entropy API if needed.
 */
export async function detectClientDevicePlatform(): Promise<DevicePlatform | "desktop"> {
  if (typeof window === "undefined") return "desktop"

  const syncResult = detectClientDevicePlatformSync()
  if (syncResult !== "desktop") {
    return syncResult
  }

  const uaData = (navigator as unknown as {
    userAgentData?: {
      getHighEntropyValues?: (hints: string[]) => Promise<{ platform?: string }>
    }
  }).userAgentData

  try {
    if (uaData?.getHighEntropyValues) {
      const high = await Promise.race([
        uaData.getHighEntropyValues(["platform"]),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
      ])
      const plat = String(high?.platform || "").toLowerCase()
      if (plat === "android") return "android"
      if (plat === "ios") return "ios"
    }
  } catch {
    // Ignore Client Hints API errors
  }

  return "desktop"
}

/**
 * Extracts a preliminary device platform hint from incoming HTTP request headers.
 */
export function detectServerDevicePlatform(headerStore: {
  get: (name: string) => string | null
}): DevicePlatform | null {
  const secPlatform = (headerStore.get("sec-ch-ua-platform") || "").toLowerCase().replace(/"/g, "")
  if (secPlatform === "android") return "android"
  if (secPlatform === "ios") return "ios"

  const ua = (headerStore.get("user-agent") || "").toLowerCase()
  if (/android/.test(ua)) return "android"
  if (/iphone|ipad|ipod/.test(ua)) return "ios"

  return null
}
