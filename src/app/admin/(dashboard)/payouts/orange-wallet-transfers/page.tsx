import { Metadata } from "next"
import { AdminOrangeWalletTransfersView } from "@/components/admin/admin-orange-wallet-transfers-view"

export const metadata: Metadata = {
  title: "Orange Wallet Transfers & Platform Ledger | Admin Dashboard",
  description: "Orange Money 4-wallet WebPay collections, Cellcube P2P transfers, and split ledger.",
}

export default function AdminOrangeWalletTransfersPage() {
  return <AdminOrangeWalletTransfersView />
}
