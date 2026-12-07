"use client"

import React from "react"
import { cn } from "@/lib/utils"
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { DocumentThumbnail } from "@/components/admin/document-viewer"
import { SellerSubscriptionDetailsCard } from "@/components/admin/sellers/seller-subscription-details-card"
import { SellerDetailActionsBar } from "@/components/admin/sellers/seller-detail-actions-bar"
import {
  Phone,
  Scale,
  CreditCard,
  Fingerprint,
  AlertCircle,
  CheckCircle,
  ImageIcon,
  Hotel,
  Globe,
  Landmark,
  ShieldCheck,
  UserCheck,
} from "lucide-react"

interface HotelSellerDetailsViewProps {
  seller: any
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

function parseJsonArray(val: any): string[] {
  if (!val) return []
  if (Array.isArray(val)) {
    return val.flatMap((item) => {
      if (typeof item === "string" && (item.startsWith("[") || item.startsWith("{"))) {
        try {
          const parsed = JSON.parse(item)
          return Array.isArray(parsed) ? parsed : [String(item)]
        } catch {
          return [String(item)]
        }
      }
      return item ? [String(item)] : []
    })
  }
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val)
      if (Array.isArray(parsed)) {
        return parsed.flatMap((item) => {
          if (typeof item === "string" && (item.startsWith("[") || item.startsWith("{"))) {
            try {
              const sub = JSON.parse(item)
              return Array.isArray(sub) ? sub : [String(item)]
            } catch {
              return [String(item)]
            }
          }
          return item ? [String(item)] : []
        })
      }
      return parsed ? [String(parsed)] : []
    } catch {
      return val.trim() ? [val.trim()] : []
    }
  }
  return []
}

export function HotelSellerDetailsView({
  seller,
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
}: HotelSellerDetailsViewProps) {
  if (!seller) return null

  const categories = parseJsonArray(seller.categories)

  return (
    <div className="space-y-6 animate-in slide-in-from-top-4 duration-500">
      <SellerDetailActionsBar
        seller={seller}
        sellerType="HOTEL"
        totalSteps={6}
        analyticsHref={`/admin/hotel-sellers/${seller.id}/analytics`}
        actionLoading={actionLoading}
        hideStatusActions={hideStatusActions}
        hideAnalytics={hideAnalytics}
        onApprove={onApprove}
        onSuspend={onSuspend}
        onUnsuspend={onUnsuspend}
        onOpenCorrection={onOpenCorrection}
        onOpenReject={onOpenReject}
        onSendEmail={onSendEmail}
        onOpenCommission={onOpenCommission}
      />

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">

        {/* Brand Assets */}
        <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-orange-500/40">
          <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
            <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-orange-600">
              <ImageIcon className="h-4 w-4" /> Brand Assets & Media
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4 flex-1">
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-2">
                <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Logo</span>
                <DocumentThumbnail url={seller.logo} title="Hotel Logo" />
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Banner</span>
                <DocumentThumbnail url={seller.banner} title="Hotel Banner" />
              </div>
            </div>
            <div className="pt-2">
              <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Main Property Photo</span>
              <div className="mt-2 h-40 overflow-hidden rounded-2xl border bg-muted/20">
                {seller.mainPhoto ? (
                  <img src={seller.mainPhoto} alt="Main Property" className="w-full h-full object-cover" />
                ) : (
                  <div className="flex items-center justify-center h-full text-muted-foreground/30"><Hotel className="h-10 w-10" /></div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Property Setup */}
        <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-blue-500/40">
          <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
            <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-blue-600">
              <Hotel className="h-4 w-4" /> Property Details
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-6 flex-1">
            <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100 flex flex-col items-center justify-center">
                <span className="text-[10px] font-bold text-blue-600 uppercase mb-1">Hotel Count</span>
                <span className="text-3xl font-black text-blue-900">{seller.estimateHotelCount || 0}</span>
              </div>
              <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100 flex flex-col items-center justify-center">
                <span className="text-[10px] font-bold text-indigo-600 uppercase mb-1">Room Count</span>
                <span className="text-3xl font-black text-indigo-900">{seller.estimateRoomCount || 0}</span>
              </div>
            </div>
            <div className="space-y-3 pt-2">
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest ml-1">Property Categories</span>
              <div className="flex flex-wrap gap-2">
                {categories.map((cat: string, idx: number) => (
                  <Badge key={`${cat}-${idx}`} variant="secondary" className="rounded-full px-3 py-1 bg-slate-100 text-slate-700 border-none font-bold text-[10px] uppercase">
                    {cat}
                  </Badge>
                ))}
                {categories.length === 0 && <span className="text-xs text-muted-foreground italic">No categories selected.</span>}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Business Info & POC */}
        <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-indigo-500/40">
          <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
            <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-indigo-600">
              <Scale className="h-4 w-4" /> Business Entity & POC
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4 flex-1">
            <div className="space-y-3">
               <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-50 rounded-xl"><UserCheck className="h-4 w-4 text-indigo-600" /></div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-widest">Manager / POC Name</span>
                    <span className="text-sm font-bold">{seller.businessInfo?.pocName || seller.user?.name || "—"}</span>
                  </div>
               </div>
               <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-50 rounded-xl"><Phone className="h-4 w-4 text-indigo-600" /></div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-widest">POC Contact</span>
                    <span className="text-sm font-bold">{seller.businessInfo?.pocContact || seller.user?.phone || "—"}</span>
                  </div>
               </div>
                <div className="flex items-center gap-3">
                   <div className="p-2 bg-indigo-50 rounded-xl"><Landmark className="h-4 w-4 text-indigo-600" /></div>
                   <div className="flex flex-col">
                     <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-widest">Business Landmark</span>
                     <span className="text-sm font-bold">{seller.businessInfo?.landmark || "—"}</span>
                   </div>
                </div>
                {(seller.agreement?.hearAboutUs || seller.hearAboutUs) && (
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-purple-50 rounded-xl"><Globe className="h-4 w-4 text-purple-600" /></div>
                    <div className="flex flex-col">
                      <span className="text-[10px] font-medium text-purple-700 dark:text-purple-300 uppercase tracking-widest">Where from you get to know</span>
                      <span className="text-sm font-bold text-purple-950 dark:text-purple-100">{seller.agreement?.hearAboutUs || seller.hearAboutUs}</span>
                    </div>
                  </div>
                )}
             </div>
            
            <div className="pt-4 border-t space-y-2">
                <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Legal Business Name</span><span className="text-xs font-black text-right break-words">{seller.businessInfo?.businessName || "—"}</span></div>
                <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Business Type</span><span className="text-xs font-bold text-right break-words">{seller.businessInfo?.businessType || "—"}</span></div>
                <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Tax / GST ID</span><span className="text-xs font-bold text-right break-all">{seller.businessInfo?.taxIdNumber || "—"}</span></div>
            </div>
          </CardContent>
        </Card>

        {/* KYC & Identity */}
        <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-amber-500/40">
          <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
            <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-amber-600">
              <Fingerprint className="h-4 w-4" /> Identity Verification (KYC)
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4 flex-1">
            <div className="grid grid-cols-2 gap-4 mb-2">
               <div className="flex flex-col gap-2">
                  <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">ID Front</span>
                  <DocumentThumbnail url={seller.kyc?.idFrontUrl} title="ID Front" />
               </div>
               <div className="flex flex-col gap-2">
                  <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">ID Back</span>
                  <DocumentThumbnail url={seller.kyc?.idBackUrl} title="ID Back" />
               </div>
            </div>
             <div className="flex flex-col gap-2">
                 <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Live Selfie / Face Verification</span>
                 <DocumentThumbnail url={seller.kyc?.selfieUrl} title="Seller Selfie" />
             </div>
             <div className="grid grid-cols-2 gap-4 mt-2">
                <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Business Reg</span>
                    <DocumentThumbnail url={seller.businessInfo?.busRegCertUrl} title="Business Registration" mimeType="application/pdf" />
                </div>
                <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">City Council</span>
                    <DocumentThumbnail url={seller.businessInfo?.cityCouncilCertUrl} title="City Council Cert" mimeType="application/pdf" />
                </div>
                <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">GST TIN Cert</span>
                    <DocumentThumbnail url={seller.businessInfo?.gstTinCertUrl} title="GST TIN Cert" mimeType="application/pdf" />
                </div>
                <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1">Proof of Address (Optional)</span>
                    <DocumentThumbnail url={seller.businessInfo?.addressProofUrl} title="Proof of Address (Optional)" mimeType="application/pdf" />
                </div>
             </div>
             <div className="pt-4 border-t space-y-2">
                <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">ID Type</span><span className="text-xs font-bold text-right">{seller.kyc?.idType || "—"}</span></div>
                <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">ID Number</span><span className="text-xs font-black text-right break-all">{seller.kyc?.idNumber || "—"}</span></div>
             </div>
          </CardContent>
        </Card>

        {/* Payout / Bank Details */}
        {(() => {
          const paymentOption = seller.bankDetails?.paymentOption || 
            (seller.bankDetails?.preferredPayoutMethod === "Mobile Wallet" || seller.bankDetails?.preferredPayoutMethod === "Mobile Money" || seller.bankDetails?.mobileMoneyOption
              ? (seller.bankDetails?.mobileMoneyOption?.toLowerCase().includes("afri") ? "AfriMoney" : "Orange Money")
              : "Bank")
          const isMobileMoney = paymentOption === "Orange Money" || paymentOption === "AfriMoney" || seller.bankDetails?.preferredPayoutMethod === "Mobile Wallet"

          return (
            <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-emerald-500/40">
              <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
                <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-emerald-600">
                  <CreditCard className="h-4 w-4" /> Settlement & Bank Details
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-6 space-y-5 flex-1">
                {isMobileMoney ? (
                  <div className="space-y-4">
                    <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-xs shadow-sm">
                          {paymentOption === "Orange Money" ? "OM" : "AM"}
                        </div>
                        <div>
                          <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest block">Payment Option</span>
                          <span className="text-base font-black text-emerald-950">{paymentOption}</span>
                        </div>
                      </div>
                      <Badge className="bg-emerald-500/10 text-emerald-700 border-none rounded-full font-medium text-[9px] uppercase tracking-widest">
                        Mobile Wallet
                      </Badge>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col p-3 bg-muted/20 rounded-xl border border-muted/50">
                        <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tight mb-1">Mobile Number</span>
                        <span className="text-sm font-black text-slate-800 truncate">{seller.bankDetails?.mobileNumber || "—"}</span>
                      </div>
                      <div className="flex flex-col p-3 bg-muted/20 rounded-xl border border-muted/50">
                        <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tight mb-1">Agent Number</span>
                        <span className="text-sm font-black text-slate-800 truncate">{seller.bankDetails?.agentNumber || "—"}</span>
                      </div>
                    </div>

                    <div className="pt-2 border-t flex justify-between items-center px-1">
                      <span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter">Payout Channel</span>
                      <Badge className="bg-emerald-500/10 text-emerald-700 border-none rounded-full font-medium text-[9px] uppercase tracking-widest">
                        Mobile Wallet
                      </Badge>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100 flex flex-col gap-1">
                        <div className="flex justify-between items-center">
                          <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">Account Holder</span>
                          <Badge className="bg-emerald-500/10 text-emerald-700 border-none rounded-full font-medium text-[9px] uppercase tracking-widest">Bank</Badge>
                        </div>
                        <span className="text-base font-black text-emerald-900">{seller.bankDetails?.accountHolderName || "—"}</span>
                    </div>
                    <div className="space-y-3">
                       <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Bank Name</span><span className="text-sm font-bold text-right break-words">{seller.bankDetails?.bankName || "—"}</span></div>
                       <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Account Number</span><span className="text-sm font-black tracking-wider text-right break-all">{seller.bankDetails?.accountNumber || "—"}</span></div>
                       <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Branch Name</span><span className="text-sm font-bold text-right break-words">{seller.bankDetails?.branchName || "—"}</span></div>
                       <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">BBAN Number</span><span className="text-sm font-black text-right break-all">{seller.bankDetails?.bbanNumber || "—"}</span></div>
                       <div className="flex justify-between items-center gap-3"><span className="text-[10px] font-medium text-muted-foreground/60 uppercase tracking-tighter shrink-0">Payout Channel</span><Badge className="bg-emerald-500/10 text-emerald-700 border-none rounded-full font-medium text-[9px] uppercase tracking-widest">{seller.bankDetails?.preferredPayoutMethod || "Bank Transfer"}</Badge></div>
                    </div>
                    <div className="pt-4 border-t grid grid-cols-2 gap-3">
                       <div>
                         <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1 mb-2 block">Bank Passbook (Optional)</span>
                         <DocumentThumbnail url={seller.bankDetails?.passbookUrl || seller.bankDetails?.bankProofUrl} title="Bank Passbook (Optional)" />
                       </div>
                       <div>
                         <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1 mb-2 block">Bank Letter</span>
                         <DocumentThumbnail url={seller.bankDetails?.bankLetterUrl} title="Bank Letter" mimeType="application/pdf" />
                       </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )
        })()}

        {/* Agreement Status */}
        <Card className="border border-muted/50 shadow-xl bg-background rounded-3xl overflow-hidden flex flex-col border-l-4 border-l-slate-500/40">
          <CardHeader className="bg-muted/30 pb-4 border-b border-muted/20">
            <CardTitle className="text-xs font-bold uppercase tracking-wider flex items-center gap-2 text-slate-600">
              <ShieldCheck className="h-4 w-4" /> Legal Agreement
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4 flex-1">
            <div className="flex flex-col gap-3">
               <div className="flex items-center gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  {seller.agreement?.isAccepted ? (
                    <CheckCircle className="h-6 w-6 text-emerald-500" />
                  ) : (
                    <AlertCircle className="h-6 w-6 text-amber-500" />
                  )}
                  <div>
                    <span className="text-sm font-black block">{seller.agreement?.isAccepted ? "Agreement Accepted" : "Agreement Pending"}</span>
                    <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-widest">
                      {seller.agreement?.acceptedAt ? `Accepted on ${new Date(seller.agreement.acceptedAt).toLocaleDateString()}` : "Waiting for seller signature"}
                    </span>
                  </div>
               </div>
               
                {(seller.agreement?.hearAboutUs || seller.hearAboutUs) && (
                   <div className="flex items-center justify-between p-3 rounded-xl bg-purple-500/10 border border-purple-500/20">
                     <span className="text-xs font-medium text-purple-700 dark:text-purple-300">Referral Source</span>
                     <span className="text-xs font-bold text-purple-900 dark:text-purple-100">{seller.agreement?.hearAboutUs || seller.hearAboutUs || "—"}</span>
                   </div>
                 )}
               
               <div className="pt-2">
                  <span className="text-[10px] font-bold text-muted-foreground uppercase ml-1 mb-2 block">Signed Document</span>
                  <DocumentThumbnail url={seller.agreement?.documentUrl} title="Signed Agreement" />
               </div>
            </div>
          </CardContent>
        </Card>

        {/* Subscription Package Details */}
        <SellerSubscriptionDetailsCard
          subscription={seller.subscription}
          purchases={seller.subscriptionPurchases || []}
          plans={seller.plans || []}
          sellerType="HOTEL"
          sellerId={seller.id}
          className="md:col-span-2 xl:col-span-3"
        />
      </div>
    </div>
  )
}
