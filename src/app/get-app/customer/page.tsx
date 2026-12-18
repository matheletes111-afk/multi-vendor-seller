import type { Metadata } from "next"
import { SmartAppRedirectClient } from "@/components/qr/smart-app-redirect-client"

export const metadata: Metadata = {
  title: "Download MEEEM Customer App — Android & iOS",
  description:
    "Automatically redirects your Android or Apple iPhone to the official MEEEM Customer App.",
}

export default function CustomerAppRedirectPage() {
  return <SmartAppRedirectClient appType="customer" />
}
