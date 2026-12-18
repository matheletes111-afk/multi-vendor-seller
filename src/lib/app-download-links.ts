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
