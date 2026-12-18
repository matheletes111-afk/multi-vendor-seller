import type { Metadata } from "next"
import { GetAppClient } from "./get-app-client"

export const metadata: Metadata = {
  title: "Download MEEEM App — Customer & Partner App",
  description:
    "Choose Customer App or Partner / Seller App and download MEEEM for Android or Apple iOS.",
}

export default function GetAppPage() {
  return <GetAppClient />
}
