"use client"

import { useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Button } from "@/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { 
  ArrowLeft, 
  Mail, 
  BarChart3,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { RestaurantSellerDetailsView } from "@/components/admin/sellers/restaurant-seller-details-view"
import { CommissionModal } from "@/components/admin/sellers/commission-modal"
import { SellerEmailModal, type SellerEmailTarget } from "@/components/admin/sellers/seller-email-modal"
import { AdminPaymentUnlockButton } from "@/components/admin/admin-payment-unlock-button"
import Link from "next/link"


interface RestaurantSellerDetailClientProps {
  seller: any
  plans?: any[]
}

export function RestaurantSellerDetailClient({ seller, plans = [] }: RestaurantSellerDetailClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const returnUrlParam = searchParams.get("returnUrl") || searchParams.get("from")
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [rejectDialog, setRejectDialog] = useState({ open: false, id: "", action: "" })
  const [feedback, setFeedback] = useState("")
  const [emailModalTarget, setEmailModalTarget] = useState<SellerEmailTarget | null>(null)
  const [isCommissionDialogOpen, setIsCommissionDialogOpen] = useState(false)

  const handleStatusUpdate = async (id: string, action: string, feedbackText?: string) => {
    try {
      setActionLoading(id)
      const res = await fetch(`/api/admin/restaurant-sellers/${id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, feedback: feedbackText }),
      })
      const json = await res.json()

      if (res.ok) {
        router.refresh()
        setRejectDialog({ open: false, id: "", action: "" })
        setFeedback("")
      } else {
        alert(json.error || "Failed to update status")
      }
    } catch (error: any) {
      alert(error.message || "Failed to update status")
    } finally {
      setActionLoading(null)
    }
  }

  const openFeedbackDialog = (id: string, action: string) => {
    setRejectDialog({ open: true, id, action })
  }

  const handleBack = () => {
    if (returnUrlParam) {
      router.push(returnUrlParam)
      return
    }
    if (typeof window !== "undefined") {
      const stored = sessionStorage.getItem("admin_sellers_last_list_url")
      if (stored && stored.startsWith("/admin/")) {
        router.push(stored)
        return
      }
      if (window.history.length > 1) {
        router.back()
        return
      }
    }
    router.push("/admin/restaurant-sellers")
  }

  const getBackLabel = () => {
    const target = returnUrlParam || (typeof window !== "undefined" ? sessionStorage.getItem("admin_sellers_last_list_url") : null) || ""
    if (target.includes("all-sellers")) return "Back to All Sellers"
    return "Back to Restaurant Sellers"
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <Button variant="ghost" size="icon" className="rounded-full h-11 w-11 bg-white shadow-sm border border-slate-200 shrink-0" onClick={handleBack} title={getBackLabel()}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5 mb-0.5">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 truncate">{seller.businessInfo?.businessName || "Restaurant Partner"}</h1>
              <Badge className={cn(
                "rounded-full px-3.5 py-1 text-[10px] font-bold uppercase tracking-widest border-none shrink-0",
                seller.isApproved ? "bg-emerald-500 text-white" : "bg-amber-500 text-white"
              )}>
                {seller.isApproved ? "Verified Partner" : "Verification Pending"}
              </Badge>
              {seller.isSuspended && (
                <Badge variant="destructive" className="rounded-full px-3.5 py-1 text-[10px] font-black uppercase tracking-widest animate-pulse shrink-0">Account Suspended</Badge>
              )}
            </div>
            <p className="text-slate-500 text-sm font-medium flex items-center gap-2 truncate">
              <Mail className="h-4 w-4 shrink-0" /> {seller.user?.email?.toLowerCase() || "No email"} • {returnUrlParam?.includes("all-sellers") ? "All Sellers Directory" : `ID: ${seller.id}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap shrink-0">
          <AdminPaymentUnlockButton
            partnerType="SELLER_RESTAURANT"
            partnerId={seller.id}
            partnerName={seller.businessInfo?.businessName || seller.user?.name}
            isAccepted={Boolean(seller.isApproved || seller.status === "APPROVED")}
            className="rounded-full h-10 shadow-sm"
          />
          <Link
            href={`/admin/restaurant-sellers/${seller.id}/analytics${returnUrlParam ? `?returnUrl=${encodeURIComponent(returnUrlParam)}` : ""}`}
            className="inline-flex items-center gap-1.5 px-4 h-10 rounded-full border border-violet-200 dark:border-violet-800 bg-violet-50/80 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/60 text-xs font-bold transition-all shadow-sm"
            title="View Dedicated Analytics"
          >
            <BarChart3 className="h-4 w-4" />
            <span>Analytics</span>
          </Link>
        </div>
      </div>

      <RestaurantSellerDetailsView
        seller={{ ...seller, plans }}
        actionLoading={actionLoading}
        hideAnalytics
        onApprove={(id) => handleStatusUpdate(id, "approve")}
        onSuspend={(id) => handleStatusUpdate(id, "suspend")}
        onUnsuspend={(id) => handleStatusUpdate(id, "unsuspend")}
        onOpenCorrection={(id) => openFeedbackDialog(id, "correction")}
        onOpenReject={(id) => openFeedbackDialog(id, "reject")}
        onOpenCommission={() => setIsCommissionDialogOpen(true)}
        onSendEmail={(id) =>
          setEmailModalTarget({
            id,
            name: seller.user?.name,
            businessName: seller.businessInfo?.businessName,
            email: seller.user?.email,
            phone: seller.user?.phone || seller.businessInfo?.pocContact,
            phoneCountryCode: seller.user?.phoneCountryCode,
            sellerType: "RESTAURANT",
          })
        }
      />

      {/* Feedback Dialog */}
      <Dialog open={rejectDialog.open} onOpenChange={val => !val && setRejectDialog({ open: false, id: "", action: "" })}>
        <DialogContent className="rounded-[2.5rem] border-none shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-2xl font-black">Administrative Feedback</DialogTitle>
            <DialogDescription className="text-slate-500 font-medium">
              Provide clear instructions to the partner on why this action is being taken.
            </DialogDescription>
          </DialogHeader>
          <div className="py-6 space-y-4">
            <div className="space-y-2">
              <Label className="text-[10px] font-bold uppercase tracking-widest text-slate-400 ml-1">Feedback Message</Label>
              <Textarea 
                placeholder="Details of corrections needed or reasons for rejection..." 
                className="min-h-[150px] rounded-2xl bg-slate-50 border-slate-100 focus:ring-blue-500"
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" className="rounded-full font-bold px-6" onClick={() => setRejectDialog({ open: false, id: "", action: "" })}>Cancel</Button>
            <Button 
              className={cn(
                "rounded-full font-bold px-8 uppercase tracking-widest text-[10px]",
                rejectDialog.action === "reject" || rejectDialog.action === "REJECTED" ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"
              )}
              onClick={() => handleStatusUpdate(rejectDialog.id, rejectDialog.action, feedback)}
              disabled={!feedback.trim() || !!actionLoading}
            >
              Confirm {rejectDialog.action === "reject" || rejectDialog.action === "REJECTED" ? "Rejection" : "Correction Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Direct Email Modal */}
      <CommissionModal
        open={isCommissionDialogOpen}
        onOpenChange={setIsCommissionDialogOpen}
        seller={{
          id: seller.id,
          name: seller.user?.name,
          businessName: seller.businessInfo?.businessName,
          email: seller.user?.email,
          sellerType: "RESTAURANT",
          commissionRate: seller.commissionRate,
          baseCommissionRate: seller.baseCommissionRate,
        }}
        onSuccess={() => router.refresh()}
      />
      <SellerEmailModal
        seller={emailModalTarget}
        open={!!emailModalTarget}
        onOpenChange={(val) => !val && setEmailModalTarget(null)}
      />
    </div>
  )
}
