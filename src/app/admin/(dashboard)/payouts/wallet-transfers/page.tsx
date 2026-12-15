import { Metadata } from "next"
import { AdminWalletTransfersView } from "@/components/admin/admin-wallet-transfers-view"

export const metadata: Metadata = {
  title: "Afri Wallet Transfers & Platform Ledger | Admin Dashboard",
  description:
    "Gateway-separated wallet transfers, daily/weekly/monthly Cron & Admin C2C logs, live small-amount C2C test, and 4-wallet split ledger.",
}

export default function AdminWalletTransfersPage() {
  return <AdminWalletTransfersView />
}
