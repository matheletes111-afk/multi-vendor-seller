"use client"

import React from "react"
import Link from "next/link"
import { cn } from "@/lib/utils"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { evaluateSellerDocuments } from "@/lib/seller-approval-validation"
import {
  AlertCircle,
  BarChart3,
  CheckCircle,
  Mail,
  Smartphone,
} from "lucide-react"

export interface SellerDetailActionsBarProps {
  seller: any
  sellerType: "HOTEL" | "RESTAURANT" | "PRODUCT" | "SERVICE"
  totalSteps: number
  analyticsHref: string
  actionLoading?: string | null
  hideStatusActions?: boolean
  hideAnalytics?: boolean
  onApprove?: (id: string) => void
  onSuspend?: (id: string) => void
  onUnsuspend?: (id: string) => void
  onOpenCorrection?: (id: string) => void
  onOpenReject?: (id: string) => void
  onSendEmail?: (id: string) => void
  onOpenCommission?: (id: string, rate: number | "") => void
}

/**
 * Shared top administrative action bar for seller detail pages and expandable previews.
 */
export function SellerDetailActionsBar({
  seller,
  sellerType,
  totalSteps,
  analyticsHref,
  actionLoading,
  hideStatusActions = false,
  hideAnalytics = false,
  onApprove,
  onSuspend,
  onUnsuspend,
  onOpenCorrection,
  onOpenReject,
  onSendEmail,
  onOpenCommission,
}: SellerDetailActionsBarProps) {
  if (!seller) return null

  const docEval = evaluateSellerDocuments(seller, sellerType)
  const isBusy = !!actionLoading
  const contactEmail = seller.user?.email
  const contactPhone = seller.user?.phone || seller.businessInfo?.pocContact || seller.store?.phone

  const missingDocMessage =
    sellerType === "HOTEL"
      ? "All required business, identity, property media, and legal agreement documents must be completed by the hotel partner before approval."
      : sellerType === "RESTAURANT"
      ? "All required business, identity, Food Hygiene license, culinary media, and legal agreement documents must be completed by the restaurant partner before approval."
      : "All required identity, business, financial, and legal agreement documents must be completed by the seller before admin approval is permitted."

  return (
    <div className="space-y-4">
      {!seller.isApproved && !docEval.isComplete && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
              Approval Blocked: {docEval.missingCount} Required Document(s) Missing
            </p>
            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              Missing: <span className="font-semibold">{docEval.missingDocuments.join(", ")}</span>. {missingDocMessage}
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 p-4 sm:p-5 bg-white dark:bg-slate-950 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <div className="space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/70 flex items-center gap-1.5">
              Onboarding Progress
              {seller.onboardingCompleted && <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className="border-indigo-200 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:border-indigo-800 dark:text-indigo-300 uppercase font-black text-[10px] tracking-wider"
              >
                Step {seller.onboardingStep ?? 1} of {totalSteps}
              </Badge>
              <Badge
                variant="secondary"
                className={cn(
                  "text-[10px] font-semibold px-2.5 py-0.5 rounded-full border",
                  seller.commissionRate != null
                    ? "bg-purple-50 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300 border-purple-200/80"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-slate-200"
                )}
                title={seller.commissionRate != null ? "Individual custom commission rate" : "Platform base commission rate set by admin"}
              >
                {seller.commissionRate != null
                  ? `${seller.commissionRate}% (Custom)`
                  : `${seller.baseCommissionRate ?? 10}% (Base)`}
              </Badge>
              {seller.isSuspended && (
                <Badge className="bg-red-100 text-red-700 border-red-200 px-3 py-0.5 rounded-full font-black uppercase tracking-wider text-[10px]">
                  Account Suspended
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!hideStatusActions && !seller.isApproved && (
            <>
              <Button
                className="rounded-full bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 uppercase tracking-wider text-[10px] h-9"
                disabled={isBusy}
                onClick={() => onOpenCorrection?.(seller.id)}
              >
                Send Correction
              </Button>
              <Button
                className={cn(
                  "rounded-full font-bold px-6 uppercase tracking-wider text-[10px] h-9 transition-all",
                  !docEval.isComplete
                    ? "bg-slate-200 text-slate-400 dark:bg-slate-800 dark:text-slate-500 cursor-not-allowed shadow-none"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
                )}
                disabled={isBusy || !docEval.isComplete}
                onClick={() => onApprove?.(seller.id)}
                title={
                  !docEval.isComplete
                    ? `Cannot approve: ${docEval.missingCount} required documents missing (${docEval.missingDocuments.join(", ")})`
                    : "Approve Partner"
                }
              >
                Approve Partner
              </Button>
              <Button
                className="rounded-full bg-red-600 hover:bg-red-700 text-white font-bold px-5 uppercase tracking-wider text-[10px] h-9"
                disabled={isBusy}
                onClick={() => onOpenReject?.(seller.id)}
              >
                Reject
              </Button>
            </>
          )}

          <Button
            variant="outline"
            className="rounded-full font-bold px-4 uppercase tracking-wider text-[10px] h-9 border-amber-200 text-amber-700 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"
            onClick={() => onOpenCommission?.(seller.id, seller.commissionRate ?? "")}
          >
            Set Commission
          </Button>

          {!hideAnalytics && (
            <Link
              href={analyticsHref}
              className="inline-flex items-center rounded-full font-bold px-4 border border-violet-200 dark:border-violet-800 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950 uppercase tracking-wider text-[10px] h-9 gap-1.5 transition-colors"
            >
              <BarChart3 className="h-3.5 w-3.5" />
              Analytics
            </Link>
          )}

          {contactEmail ? (
            <Button
              variant="outline"
              className="rounded-full font-bold px-4 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950 uppercase tracking-wider text-[10px] h-9 gap-1.5"
              onClick={() => onSendEmail?.(seller.id)}
            >
              <Mail className="h-3.5 w-3.5" />
              Email Partner
            </Button>
          ) : contactPhone ? (
            <Button
              variant="outline"
              className="rounded-full font-bold px-4 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950 uppercase tracking-wider text-[10px] h-9 gap-1.5"
              onClick={() => onSendEmail?.(seller.id)}
            >
              <Smartphone className="h-3.5 w-3.5" />
              SMS Partner
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled
              className="rounded-full font-bold px-4 border-slate-200 text-slate-400 uppercase tracking-wider text-[10px] h-9 gap-1.5 cursor-not-allowed opacity-50"
            >
              <Mail className="h-3.5 w-3.5" />
              Email Partner
            </Button>
          )}

          {!hideStatusActions && (seller.isSuspended || seller.isApproved) && (
            seller.isSuspended ? (
              <Button
                className="rounded-full font-bold px-6 bg-emerald-600 hover:bg-emerald-700 text-white uppercase tracking-wider text-[10px] h-9 shadow-sm"
                disabled={isBusy}
                onClick={() => onUnsuspend?.(seller.id)}
              >
                Activate Partner
              </Button>
            ) : (
              <Button
                variant="destructive"
                className="rounded-full font-bold px-6 uppercase tracking-wider text-[10px] h-9"
                disabled={isBusy}
                onClick={() => onSuspend?.(seller.id)}
              >
                Suspend Partner
              </Button>
            )
          )}
        </div>
      </div>
    </div>
  )
}
