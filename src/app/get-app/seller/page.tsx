import type { Metadata } from "next"
import { SmartAppRedirectClient } from "@/components/qr/smart-app-redirect-client"

export const metadata: Metadata = {
  title: "Download MEEEM Partner / Seller App — Android & iOS",
  description:
    "Automatically redirects your Android or Apple iPhone to the official MEEEM Partner / Seller App.",
}

export default function SellerAppRedirectPage() {
  return <SmartAppRedirectClient appType="partner" />
}
