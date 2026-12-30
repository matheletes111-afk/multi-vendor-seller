"use client"

import type { ReactNode } from "react"
import { Badge } from "@/ui/badge"
import { formatCurrency, formatDate } from "@/lib/utils"
import { formatFloatPaymentLabel } from "@/components/payments/float-payment-options"
import {
  Banknote,
  Info,
  Receipt,
  Truck,
  Wallet,
  Percent,
  CheckCircle2,
} from "lucide-react"
import { AdminAccordionSection } from "./admin-accordion-section"

export interface DeliveryBreakupInfo {
  weightFee?: number | null
  dimensionFee?: number | null
  regionFee?: number | null
  zoneLabel?: string | null
}

export interface AdminPaymentSettlementCardProps {
  sector: "PRODUCT" | "SERVICE" | "FOOD" | "HOTEL"
  recipientLabel?: string
  paymentMethod?: string | null
  paymentStatus?: string | null
  paidAt?: string | null
  flotPaymentLink?: string | null
  omTxnId?: string | null
  omOrderId?: string | null
  afriTxnId?: string | null
  flotOrderId?: string | null
  subtotalLabel?: string
  subtotal: number
  tax?: number
  deliveryFee?: number | null
  deliveryBreakup?: DeliveryBreakupInfo | null
  couponCode?: string | null
  couponDiscount?: number | null
  customerTotal: number
  commissionBase: number
  commissionRate: number
  commissionAmount: number
  deliveryHandling?: "RIDER" | "SELF_DELIVERY" | "MIXED" | "NONE"
  riderDeliveryAmount?: number
  sellerDeliveryAmount?: number
  netPayout: number
  settlementStatus?: string | null
  payoutReference?: string | null
  payoutDisbursedAt?: string | null
  disburseAction?: ReactNode
}

function renderPaymentMethodLabel(
  paymentMethod?: string | null,
  flotPaymentLink?: string | null,
  sector?: AdminPaymentSettlementCardProps["sector"]
): string {
  if (paymentMethod === "FLOAT") {
    return flotPaymentLink ? formatFloatPaymentLabel(flotPaymentLink) : "💳 Float"
  }
  if (paymentMethod === "ORANGE_MONEY") return "🟠 Orange Money"
  if (paymentMethod === "AFRIMONEY") return "📱 AfriMoney"
  if (!paymentMethod || paymentMethod === "COD") {
    return sector === "HOTEL" ? "💵 Pay at Hotel" : "💵 Cash on Delivery (COD)"
  }
  return paymentMethod
}

function renderSettlementBadge(
  status?: string | null,
  paymentMethod?: string | null,
  sector?: AdminPaymentSettlementCardProps["sector"]
) {
  switch (status) {
    case "PAID_OUT":
      return (
        <Badge className="bg-emerald-600 text-white font-bold text-[10px] uppercase tracking-wider border-none">
          PAID OUT
        </Badge>
      )
    case "PARTIALLY_PAID":
      return (
        <Badge className="bg-blue-600 text-white font-bold text-[10px] uppercase tracking-wider border-none">
          PARTIALLY PAID
        </Badge>
      )
    case "YET_TO_PAY":
      return (
        <Badge className="bg-amber-500 text-white font-bold text-[10px] uppercase tracking-wider border-none">
          YET TO PAY
        </Badge>
      )
    case "COD_COLLECTED_BY_SELLER":
      return (
        <Badge className="bg-blue-600 text-white font-bold text-[10px] uppercase tracking-wider border-none">
          COD COLLECTED
        </Badge>
      )
    default: {
      const normalizedMethod = (paymentMethod || "").toUpperCase()
      const isOfflineCod =
        !normalizedMethod || normalizedMethod === "COD" || normalizedMethod === "PAY_AT_HOTEL"
      if (isOfflineCod) {
        return (
          <Badge
            variant="outline"
            className="text-slate-600 dark:text-slate-300 font-bold text-[10px] uppercase tracking-wider"
          >
            {sector === "HOTEL" ? "PAY AT HOTEL" : "CASH ON DELIVERY"}
          </Badge>
        )
      }
      return (
        <Badge
          variant="outline"
          className="text-slate-600 dark:text-slate-300 font-bold text-[10px] uppercase tracking-wider"
        >
          ESCROW HELD
        </Badge>
      )
    }
  }
}

/**
 * Unified, plain-English payment & seller settlement summary card used across
 * Product, Service, Food, and Hotel admin order details.
 */
export function AdminPaymentSettlementCard({
  sector,
  recipientLabel,
  paymentMethod,
  paymentStatus,
  paidAt,
  flotPaymentLink,
  omTxnId,
  omOrderId,
  afriTxnId,
  flotOrderId,
  subtotalLabel,
  subtotal,
  tax = 0,
  deliveryFee = 0,
  deliveryBreakup,
  couponCode,
  couponDiscount = 0,
  customerTotal,
  commissionBase,
  commissionRate,
  commissionAmount,
  deliveryHandling = "NONE",
  riderDeliveryAmount = 0,
  sellerDeliveryAmount = 0,
  netPayout,
  settlementStatus,
  payoutReference,
  payoutDisbursedAt,
  disburseAction,
}: AdminPaymentSettlementCardProps) {
  const actor =
    recipientLabel ||
    (sector === "FOOD"
      ? "Restaurant"
      : sector === "HOTEL"
      ? "Hotel"
      : sector === "SERVICE"
      ? "Service Provider"
      : "Seller")

  const baseName =
    subtotalLabel ||
    (sector === "FOOD"
      ? "Food Subtotal"
      : sector === "HOTEL"
      ? "Room Fare"
      : sector === "SERVICE"
      ? "Service Value"
      : "Item Subtotal")

  const safeDiscount = typeof couponDiscount === "number" && couponDiscount > 0 ? couponDiscount : 0
  const safeDelivery = typeof deliveryFee === "number" && deliveryFee > 0 ? deliveryFee : 0
  const safeTax = typeof tax === "number" && tax > 0 ? tax : 0
  const hasDeliverySection = sector === "PRODUCT" || sector === "FOOD" || safeDelivery > 0
  const hasBreakupDetails =
    Boolean(deliveryBreakup) &&
    ((deliveryBreakup?.weightFee ?? 0) > 0 ||
      (deliveryBreakup?.dimensionFee ?? 0) > 0 ||
      (deliveryBreakup?.regionFee ?? 0) > 0 ||
      Boolean(deliveryBreakup?.zoneLabel))

  const customerParts: string[] = [`${formatCurrency(subtotal)} ${baseName.toLowerCase()}`]
  if (safeTax > 0) customerParts.push(`${formatCurrency(safeTax)} GST`)
  if (safeDelivery > 0) customerParts.push(`${formatCurrency(safeDelivery)} delivery`)
  if (safeDiscount > 0) customerParts.push(`-${formatCurrency(safeDiscount)} discount`)

  const deliverySentence = (() => {
    if (!hasDeliverySection) return null
    if (safeDelivery <= 0) {
      return "Delivery fee is Free (NLe 0.00)."
    }
    if (deliveryHandling === "SELF_DELIVERY") {
      return `${actor} handles delivery in-house and keeps the ${formatCurrency(
        sellerDeliveryAmount || safeDelivery
      )} delivery fee.`
    }
    if (deliveryHandling === "MIXED") {
      return `Delivery fee split: ${formatCurrency(
        riderDeliveryAmount
      )} goes to the platform rider, and ${formatCurrency(
        sellerDeliveryAmount
      )} goes to ${actor.toLowerCase()} (in-house items).`
    }
    return `Delivery charge of ${formatCurrency(
      riderDeliveryAmount || safeDelivery
    )} goes to the delivery rider (not added to ${actor.toLowerCase()} payout).`
  })()

  const sellerFormulaNote =
    deliveryHandling === "SELF_DELIVERY" && sellerDeliveryAmount > 0
      ? `${formatCurrency(commissionBase)} − ${formatCurrency(
          commissionAmount
        )} (${commissionRate}% commission) + ${formatCurrency(sellerDeliveryAmount)} delivery`
      : deliveryHandling === "MIXED" && sellerDeliveryAmount > 0
      ? `${formatCurrency(commissionBase)} − ${formatCurrency(
          commissionAmount
        )} (${commissionRate}% commission) + ${formatCurrency(sellerDeliveryAmount)} in-house delivery`
      : `${formatCurrency(commissionBase)} − ${formatCurrency(
          commissionAmount
        )} (${commissionRate}% commission)`

  return (
    <div className="space-y-4 min-w-0">
      {/* At-a-Glance Summary Tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-background p-3.5 shadow-2xs min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Customer Paid
          </p>
          <p className="text-lg font-black tabular-nums text-foreground mt-1">
            {formatCurrency(customerTotal)}
          </p>
          <p className="text-[11px] text-muted-foreground mt-1 truncate">
            {renderPaymentMethodLabel(paymentMethod, flotPaymentLink, sector)}
          </p>
        </div>

        <div className="rounded-2xl border border-amber-200/80 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 p-3.5 shadow-2xs min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
            Platform Commission ({commissionRate}%)
          </p>
          <p className="text-lg font-black tabular-nums text-amber-700 dark:text-amber-300 mt-1">
            {formatCurrency(commissionAmount)}
          </p>
          <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 mt-1 truncate">
            {commissionRate}% of {formatCurrency(commissionBase)}
          </p>
        </div>

        <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/25 p-3.5 shadow-2xs min-w-0">
          <div className="flex items-center justify-between gap-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 truncate">
              {actor} Gets (Net)
            </p>
            {renderSettlementBadge(settlementStatus, paymentMethod, sector)}
          </div>
          <p className="text-lg font-black tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
            {formatCurrency(netPayout)}
          </p>
          <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-1 truncate">
            After {commissionRate}% fee
          </p>
        </div>
      </div>

      {/* Plain-English Money Flow Explanation */}
      <div className="rounded-2xl border border-blue-200/80 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20 p-3.5 sm:p-4 space-y-2 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
        <div className="flex items-center gap-2 font-bold text-blue-900 dark:text-blue-200 text-[11px] uppercase tracking-wider">
          <Info className="h-3.5 w-3.5 text-blue-600 shrink-0" />
          <span>Payment Summary (Easy View)</span>
        </div>
        <ul className="space-y-1.5 pl-1">
          <li className="flex items-start gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 text-blue-600 shrink-0 mt-0.5" />
            <span>
              <strong>Customer paid {formatCurrency(customerTotal)}</strong> (
              {customerParts.join(" + ").replace(" + -", " − ")}).
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Percent className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>Platform commission is {commissionRate}%</strong> on {formatCurrency(commissionBase)} ={" "}
              <strong>{formatCurrency(commissionAmount)}</strong>.
            </span>
          </li>
          {deliverySentence ? (
            <li className="flex items-start gap-2">
              <Truck className="h-3.5 w-3.5 text-orange-600 shrink-0 mt-0.5" />
              <span>{deliverySentence}</span>
            </li>
          ) : null}
          <li className="flex items-start gap-2">
            <Banknote className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
            <span>
              <strong>{actor} will receive {formatCurrency(netPayout)}</strong> ({sellerFormulaNote}).
            </span>
          </li>
        </ul>
      </div>

      {/* Accordion 1: Customer Bill Breakdown */}
      <AdminAccordionSection
        title="Customer Bill Breakdown"
        subtitle={`Total charged: ${formatCurrency(customerTotal)}`}
        icon={<Receipt className="h-4 w-4" />}
        defaultOpen={true}
      >
        <div className="space-y-2.5 pt-2 text-xs sm:text-sm">
          <div className="flex justify-between items-center gap-2">
            <span className="text-muted-foreground">{baseName}</span>
            <span className="font-semibold tabular-nums">{formatCurrency(subtotal)}</span>
          </div>

          {(safeTax > 0 || sector === "PRODUCT" || sector === "SERVICE") && (
            <div className="flex justify-between items-center gap-2">
              <span className="text-muted-foreground">
                {safeTax > 0 ? "GST / Tax (Added)" : "GST / Tax"}
              </span>
              <span className="font-semibold text-emerald-600 tabular-nums">
                +{formatCurrency(safeTax)}
              </span>
            </div>
          )}

          {hasDeliverySection && (
            <div className="flex justify-between items-center gap-2">
              <span className="text-muted-foreground">Delivery Charge</span>
              <span className="font-semibold tabular-nums text-orange-600">
                {safeDelivery <= 0 ? (
                  <span className="text-emerald-600 font-bold">FREE</span>
                ) : (
                  `+${formatCurrency(safeDelivery)}`
                )}
              </span>
            </div>
          )}

          {hasBreakupDetails && deliveryBreakup && (
            <div className="rounded-xl bg-slate-900 text-white p-3 space-y-1.5 text-xs border border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 pb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
                  Delivery Fee Breakup
                </span>
                {deliveryBreakup.zoneLabel ? (
                  <span className="text-[10px] text-emerald-400 font-semibold bg-slate-800 px-2 py-0.5 rounded-full border border-slate-700 truncate max-w-full">
                    📍 {deliveryBreakup.zoneLabel}
                  </span>
                ) : null}
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Weight Charge</span>
                <span className="font-semibold tabular-nums">
                  {formatCurrency(deliveryBreakup.weightFee ?? 0)}
                </span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Dimension Charge</span>
                <span className="font-semibold tabular-nums">
                  {formatCurrency(deliveryBreakup.dimensionFee ?? 0)}
                </span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Regional Surcharge</span>
                <span className="font-semibold tabular-nums">
                  {formatCurrency(deliveryBreakup.regionFee ?? 0)}
                </span>
              </div>
            </div>
          )}

          {safeDiscount > 0 && (
            <div className="flex justify-between items-center gap-2 text-emerald-600 font-medium">
              <span className="truncate">
                Coupon Discount{couponCode ? ` (${couponCode})` : ""}
              </span>
              <span className="font-semibold tabular-nums shrink-0">
                -{formatCurrency(safeDiscount)}
              </span>
            </div>
          )}

          <div className="pt-2.5 border-t border-dashed border-slate-200 dark:border-slate-700 flex justify-between items-center gap-2">
            <span className="font-bold text-foreground">Customer Total Paid</span>
            <span className="text-base sm:text-lg font-black tabular-nums text-foreground">
              {formatCurrency(customerTotal)}
            </span>
          </div>
        </div>
      </AdminAccordionSection>

      {/* Accordion 2: Commission & Seller Payout Breakdown */}
      <AdminAccordionSection
        title={`${actor} Payout & Commission`}
        subtitle={`${actor} gets ${formatCurrency(netPayout)} • Platform gets ${formatCurrency(commissionAmount)} (${commissionRate}%)`}
        icon={<Banknote className="h-4 w-4" />}
        badge={renderSettlementBadge(settlementStatus, paymentMethod, sector)}
        defaultOpen={true}
      >
        <div className="space-y-2.5 pt-2 text-xs sm:text-sm">
          <div className="flex justify-between items-center gap-2">
            <span className="text-muted-foreground">Commission Base ({baseName})</span>
            <span className="font-semibold tabular-nums">{formatCurrency(commissionBase)}</span>
          </div>

          <div className="flex justify-between items-center gap-2 text-rose-600 dark:text-rose-400">
            <span>Less: Platform Commission ({commissionRate}%)</span>
            <span className="font-bold tabular-nums">-{formatCurrency(commissionAmount)}</span>
          </div>

          {hasDeliverySection && safeDelivery > 0 && (
            <div className="flex justify-between items-center gap-2">
              <span className="text-muted-foreground">
                {deliveryHandling === "SELF_DELIVERY"
                  ? "Plus: In-House Delivery Fee"
                  : deliveryHandling === "MIXED"
                  ? "Delivery Split (Rider / In-House)"
                  : "Rider Delivery Charge (Goes to Rider)"}
              </span>
              <span className="font-semibold tabular-nums">
                {deliveryHandling === "SELF_DELIVERY" ? (
                  <span className="text-emerald-600">
                    +{formatCurrency(sellerDeliveryAmount || safeDelivery)}
                  </span>
                ) : deliveryHandling === "MIXED" ? (
                  <span className="text-slate-700 dark:text-slate-200">
                    {formatCurrency(riderDeliveryAmount)} / +{formatCurrency(sellerDeliveryAmount)}
                  </span>
                ) : (
                  <span className="text-slate-600 dark:text-slate-300">
                    {formatCurrency(riderDeliveryAmount || safeDelivery)}
                  </span>
                )}
              </span>
            </div>
          )}

          <div className="pt-2.5 border-t border-slate-200 dark:border-slate-700 flex justify-between items-center gap-2">
            <span className="font-bold text-emerald-700 dark:text-emerald-300">
              Net {actor} Payout
            </span>
            <span className="text-base sm:text-lg font-black tabular-nums text-emerald-600 dark:text-emerald-400">
              {formatCurrency(netPayout)}
            </span>
          </div>

          {payoutReference && (
            <p className="text-[11px] font-mono font-semibold text-emerald-600 pt-1 break-all">
              Payout Ref: {payoutReference}
              {payoutDisbursedAt ? ` (${formatDate(payoutDisbursedAt)})` : ""}
            </p>
          )}

          {disburseAction ? <div className="pt-2">{disburseAction}</div> : null}
        </div>
      </AdminAccordionSection>

      {/* Accordion 3: Payment Method & Gateway Reference */}
      <AdminAccordionSection
        title="Payment Method & Gateway Info"
        subtitle={`${renderPaymentMethodLabel(paymentMethod, flotPaymentLink, sector)} • ${paymentStatus || "PENDING"}`}
        icon={<Wallet className="h-4 w-4" />}
        defaultOpen={false}
      >
        <div className="space-y-2 pt-2 text-xs">
          <div className="flex justify-between items-center gap-2">
            <span className="text-muted-foreground">Payment Method</span>
            <span className="font-bold text-foreground">
              {renderPaymentMethodLabel(paymentMethod, flotPaymentLink, sector)}
            </span>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-muted-foreground">Payment Status</span>
            <Badge variant="outline" className="text-[10px] font-bold uppercase">
              {paymentStatus || "PENDING"}
            </Badge>
          </div>
          {paidAt && (
            <div className="flex justify-between items-center gap-2">
              <span className="text-muted-foreground">Paid At</span>
              <span className="font-medium">{formatDate(paidAt)}</span>
            </div>
          )}
          {(omTxnId || omOrderId) && (
            <div className="flex justify-between items-center gap-2 text-orange-600 font-mono">
              <span>Orange Money Ref</span>
              <span className="font-bold break-all text-right">{omTxnId || omOrderId}</span>
            </div>
          )}
          {afriTxnId && (
            <div className="flex justify-between items-center gap-2 text-emerald-600 font-mono">
              <span>AfriMoney Txn</span>
              <span className="font-bold break-all text-right">{afriTxnId}</span>
            </div>
          )}
          {flotOrderId && (
            <div className="flex justify-between items-center gap-2 text-blue-600 font-mono">
              <span>Float Order ID</span>
              <span className="font-bold break-all text-right">{flotOrderId}</span>
            </div>
          )}
        </div>
      </AdminAccordionSection>
    </div>
  )
}
