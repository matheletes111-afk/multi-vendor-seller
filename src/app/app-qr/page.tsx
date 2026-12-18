import type { Metadata } from "next"
import { AppQrStudioClient } from "@/components/qr/app-qr-studio-client"

export const metadata: Metadata = {
  title: "MEEEM App QR Code — Download Printable Poster & Sticker",
  description:
    "Download scalable SVG and high-resolution PNG QR codes, print posters, and stickers for MEEEM Customer & Partner apps.",
}

export default function AppQrPage() {
  return <AppQrStudioClient variant="combined" />
}
