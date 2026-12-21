"use client"

import Link from "next/link"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { AdminPlatformSplitsPanel } from "@/components/admin/admin-platform-splits-panel"
import { ArrowUpRight } from "lucide-react"

export function AdminOrangeWalletTransfersView() {
  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              Orange Wallet Transfers
            </h1>
            <Badge className="bg-orange-500 text-white text-[10px] font-bold">
              4-Wallet WebPay &amp; Cellcube P2P
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Dedicated Orange Money dashboard for MAIN, PRIVATE, GENERAL, and DELIVERY wallet accounting, WebPay collections, Cellcube P2P transfers, and Seller/Rider payout logs.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link href="/admin/payouts">
            <Button size="sm" variant="outline" className="h-8 rounded-xl text-xs font-semibold gap-1.5">
              Seller Payouts
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </Link>
          <Link href="/admin/payment-logs">
            <Button size="sm" variant="outline" className="h-8 rounded-xl text-xs font-semibold gap-1.5">
              Payment Logs
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      <AdminPlatformSplitsPanel lockedGateway="ORANGE_MONEY" />
    </div>
  )
}
