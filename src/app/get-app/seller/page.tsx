import type { Metadata } from "next"
import { headers } from "next/headers"
import { SmartAppRedirectClient } from "@/components/qr/smart-app-redirect-client"
import { detectServerDevicePlatform } from "@/lib/app-download-links"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Download MEEEM Partner / Seller App — Android & iOS",
  description:
    "Automatically redirects your Android or Apple iPhone to the official MEEEM Partner / Seller App.",
}

export default async function SellerAppRedirectPage() {
  const headerStore = await headers()
  const serverDetectedDevice = detectServerDevicePlatform(headerStore)
  return (
    <SmartAppRedirectClient
      appType="partner"
      serverDetectedDevice={serverDetectedDevice}
    />
  )
}
