import type { Metadata } from "next"
import { headers } from "next/headers"
import { SmartAppRedirectClient } from "@/components/qr/smart-app-redirect-client"
import { detectServerDevicePlatform } from "@/lib/app-download-links"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Download MEEEM Customer App — Android & iOS",
  description:
    "Automatically redirects your Android or Apple iPhone to the official MEEEM Customer App.",
}

export default async function CustomerAppRedirectPage() {
  const headerStore = await headers()
  const serverDetectedDevice = detectServerDevicePlatform(headerStore)
  return (
    <SmartAppRedirectClient
      appType="customer"
      serverDetectedDevice={serverDetectedDevice}
    />
  )
}
