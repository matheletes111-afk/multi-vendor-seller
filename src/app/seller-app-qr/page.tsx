import type { Metadata } from "next"
import { AppQrStudioClient } from "@/components/qr/app-qr-studio-client"

export const metadata: Metadata = {
  title: "MEEEM Seller / Partner App QR — Download Printable Poster & Sticker",
  description:
    "Download scalable SVG and HD PNG QR code posters & stickers for MEEEM Seller / Partner App (Android & iOS auto-redirect).",
}

export default function SellerAppQrPage() {
  return <AppQrStudioClient variant="seller" />
}
