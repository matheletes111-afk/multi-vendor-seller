"use client"

import Link from "next/link"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { AdminPlatformSplitsPanel } from "@/components/admin/admin-platform-splits-panel"
import { ArrowUpRight } from "lucide-react"

export function AdminWalletTransfersView() {
  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              Afri Wallet Transfers
            </h1>
            <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
              LIVE · 4-Wallet C2C &amp; CashIn
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Dedicated AfriMoney dashboard for all 4 live wallet balances, daily/weekly/monthly C2C transfers (Cron &amp; Admin Manual), small-amount C2C tests, and Seller/Rider CashIn payout logs.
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

      <AdminPlatformSplitsPanel lockedGateway="AFRIMONEY" />
    </div>
  )
}
