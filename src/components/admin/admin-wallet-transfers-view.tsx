"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { AdminPlatformSplitsPanel } from "@/components/admin/admin-platform-splits-panel"
import { formatCurrency } from "@/lib/utils"
import {
  ArrowRightLeft,
  ArrowUpRight,
  Clock,
  CreditCard,
  Layers,
  ShieldCheck,
  Smartphone,
  Wallet,
} from "lucide-react"

type PlatformTab = "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT" | "COD"

type GatewayOverviewItem = {
  gateway: string
  totalAmount: number
  entryCount: number
}

type PayoutChannelItem = {
  payoutChannel: string
  sourceBucket: string | null
  totalDisbursed: number
  payoutCount: number
}

export function AdminWalletTransfersView() {
  const [platformTab, setPlatformTab] = useState<PlatformTab>("AFRIMONEY")
  const [gatewayOverview, setGatewayOverview] = useState<GatewayOverviewItem[]>([])
  const [payoutSummary, setPayoutSummary] = useState<PayoutChannelItem[]>([])

  useEffect(() => {
    let active = true
    fetch("/api/admin/payouts/splits?gateway=ALL&limit=1&sweepLimit=1")
      .then((res) => res.json())
      .then((json) => {
        if (!active || !json?.success) return
        setGatewayOverview(json.data?.sweepAnalytics?.gatewayOverview || [])
        setPayoutSummary(json.data?.sweepAnalytics?.payoutChannelSummary || [])
      })
      .catch(() => null)
    return () => {
      active = false
    }
  }, [])

  const afriOverview = gatewayOverview.find((g) => g.gateway === "AFRIMONEY")
  const floatOverview = gatewayOverview.find((g) => g.gateway === "FLOAT")
  const afriDisbursed = payoutSummary
    .filter((p) => p.payoutChannel === "AFRIMONEY_CASHIN")
    .reduce((sum, p) => sum + p.totalDisbursed, 0)
  const afriDisbursedCount = payoutSummary
    .filter((p) => p.payoutChannel === "AFRIMONEY_CASHIN")
    .reduce((sum, p) => sum + p.payoutCount, 0)
  const orangeManualDisbursed = payoutSummary
    .filter((p) => p.payoutChannel === "ORANGE_MONEY")
    .reduce((sum, p) => sum + p.totalDisbursed, 0)

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              Wallet Transfers &amp; Platform Ledger
            </h1>
            <Badge className="bg-indigo-600 text-white text-[10px] font-bold">
              Gateway Separated
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Track customer-to-platform collections, daily/weekly/monthly C2C wallet sweeps (Cron &amp; Admin Manual), live small-amount C2C tests, and seller/rider disbursements separated by payment platform.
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

      {/* Platform Isolation Overview Strip */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <Card className="rounded-2xl border shadow-sm p-3.5 bg-gradient-to-br from-indigo-500/10 via-background to-background">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-indigo-700">AfriMoney Collection Splits</span>
            <Smartphone className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-lg font-black mt-1 tabular-nums">
            {formatCurrency(afriOverview?.totalAmount || 0)}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {afriOverview?.entryCount || 0} split entries across 4 AfriMoney wallets
          </p>
        </Card>

        <Card className="rounded-2xl border shadow-sm p-3.5 bg-gradient-to-br from-emerald-500/10 via-background to-background">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-emerald-700">AfriMoney CashIn Payouts</span>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-lg font-black mt-1 tabular-nums">{formatCurrency(afriDisbursed)}</p>
          <p className="text-[11px] text-muted-foreground">
            {afriDisbursedCount} seller/rider disbursements via MAIN / DELIVERY
          </p>
        </Card>

        <Card className="rounded-2xl border shadow-sm p-3.5 bg-gradient-to-br from-orange-500/10 via-background to-background">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-orange-700">Orange Money (Manual + Next)</span>
            <Wallet className="w-4 h-4 text-orange-600" />
          </div>
          <p className="text-lg font-black mt-1 tabular-nums">{formatCurrency(orangeManualDisbursed)}</p>
          <p className="text-[11px] text-muted-foreground">
            Manual payouts logged; API checkout/splits isolated here next
          </p>
        </Card>

        <Card className="rounded-2xl border shadow-sm p-3.5 bg-gradient-to-br from-sky-500/10 via-background to-background">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-sky-700">Float Single-Wallet Splits</span>
            <CreditCard className="w-4 h-4 text-sky-600" />
          </div>
          <p className="text-lg font-black mt-1 tabular-nums">
            {formatCurrency(floatOverview?.totalAmount || 0)}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {floatOverview?.entryCount || 0} virtual bucket entries (zero C2C sweeps)
          </p>
        </Card>
      </div>

      {/* Gateway Platform Switcher */}
      <div className="flex flex-wrap items-center gap-2 bg-muted/40 p-2 rounded-2xl border w-fit">
        {(
          [
            { id: "AFRIMONEY", label: "AfriMoney (4-Wallet C2C)", badge: "LIVE" },
            { id: "ORANGE_MONEY", label: "Orange Money", badge: "NEXT" },
            { id: "FLOAT", label: "Float Gateway", badge: null },
            { id: "COD", label: "COD (Test Only)", badge: null },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setPlatformTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
              platformTab === tab.id
                ? "bg-slate-900 text-white shadow-sm"
                : "text-muted-foreground hover:text-slate-900"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{tab.label}</span>
            {tab.badge && (
              <span
                className={`px-1.5 py-0.5 rounded text-[9px] font-black ${
                  tab.badge === "LIVE"
                    ? "bg-emerald-500 text-white"
                    : "bg-orange-500 text-white"
                }`}
              >
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Gateway Content */}
      {platformTab === "AFRIMONEY" && <AdminPlatformSplitsPanel lockedGateway="AFRIMONEY" />}

      {platformTab === "FLOAT" && <AdminPlatformSplitsPanel lockedGateway="FLOAT" />}

      {platformTab === "COD" && <AdminPlatformSplitsPanel lockedGateway="COD" />}

      {platformTab === "ORANGE_MONEY" && (
        <Card className="rounded-3xl border shadow-sm overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-orange-500/10 to-amber-500/5 border-b">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base font-bold flex items-center gap-2 text-slate-900">
                  <ArrowRightLeft className="w-4 h-4 text-orange-600" /> Orange Money SL — Isolated Platform Ledger
                </CardTitle>
                <CardDescription className="text-xs mt-1">
                  Orange Money customer checkouts, seller/rider payouts, and wallet transfers will appear strictly isolated in this tab once Orange Money WebPay / P2P is connected.
                </CardDescription>
              </div>
              <Badge className="bg-orange-100 text-orange-800 border-orange-300 text-xs font-bold">
                Ready for Phase 2 Integration
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 rounded-2xl border bg-muted/20 space-y-1">
                <p className="font-bold text-slate-900">1. Customer Payment Separation</p>
                <p className="text-muted-foreground">
                  Orders paid via Orange Money will create <span className="font-mono">ORANGE_MONEY</span> split ledger entries so Orange Money funds never mix with AfriMoney (<span className="font-mono">123000258</span>) or Float balances.
                </p>
              </div>
              <div className="p-4 rounded-2xl border bg-muted/20 space-y-1">
                <p className="font-bold text-slate-900">2. Wallet Transfers &amp; Cron Logs</p>
                <p className="text-muted-foreground">
                  Any Orange Money merchant/distribution transfers (WebPay collection → P2P / Bank settlement) will have identical Daily / Weekly / Monthly Cron &amp; Admin Manual logs here.
                </p>
              </div>
              <div className="p-4 rounded-2xl border bg-muted/20 space-y-1">
                <p className="font-bold text-slate-900">3. Seller &amp; Rider Payout Tracking</p>
                <p className="text-muted-foreground">
                  Manual Orange Money disbursements recorded today (<span className="font-bold">{formatCurrency(orangeManualDisbursed)}</span>) and upcoming automated Orange P2P CashIn payouts map strictly to this platform view.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-muted-foreground pt-2">
              <Clock className="w-4 h-4 text-orange-600" />
              <span>
                Currently waiting on Orange Money SL preprod WebPay/P2P API specs &amp; credentials from your Orange SL technical thread.
              </span>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
