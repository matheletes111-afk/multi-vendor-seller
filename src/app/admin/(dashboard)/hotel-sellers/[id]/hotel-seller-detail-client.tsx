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
  Building2,
  ArrowLeft,
  Mail,
  Phone,
  MapPin,
  Hotel as HotelIcon,
  Bed,
  BarChart3
} from "lucide-react"
import { cn, formatCurrency } from "@/lib/utils"
import { HotelSellerDetailsView } from "@/components/admin/sellers/hotel-seller-details-view"
import { CommissionModal } from "@/components/admin/sellers/commission-modal"
import { SellerEmailModal, type SellerEmailTarget } from "@/components/admin/sellers/seller-email-modal"
import { AdminPaymentUnlockButton } from "@/components/admin/admin-payment-unlock-button"
import Link from "next/link"

interface Hotel {
  id: string
  name: string
  city: string
  state: string
  starRating: number
  isActive: boolean
  images: any
  _count: { rooms: number }
}

interface Seller {
  id: string
  userId: string
  onboardingStep: number
  onboardingCompleted: boolean
  isApproved: boolean
  isSuspended: boolean
  status: string
  adminFeedback: string | null
  user: {
    name: string
    email: string | null
    phone: string
    phoneCountryCode: string
  }
  businessInfo: any
  kyc: any
  bankDetails: any
  subscription: any
  hotels: Hotel[]
}

export function HotelSellerDetailClient({ seller, plans = [] }: { seller: any; plans?: any[] }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const returnUrlParam = searchParams.get("returnUrl") || searchParams.get("from")
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [rejectDialog, setRejectDialog] = useState<{ open: boolean; id: string; action: string }>({ open: false, id: "", action: "" })
  const [feedback, setFeedback] = useState("")
  const [emailModalTarget, setEmailModalTarget] = useState<SellerEmailTarget | null>(null)
  const [isCommissionDialogOpen, setIsCommissionDialogOpen] = useState(false)

  const handleStatusAction = async (id: string, action: string, fb?: string) => {
    setActionLoading(id)
    try {
      const res = await fetch(`/api/admin/hotel-sellers/${id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, feedback: fb })
      })
      const json = await res.json()
      if (res.ok) {
        setRejectDialog({ open: false, id: "", action: "" })
        setFeedback("")
        router.refresh()
      } else {
        alert(json.error || "Failed to update status")
      }
    } catch (e: any) {
      alert(e.message || "Failed to update status")
    } finally {
      setActionLoading(null)
    }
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
    router.push("/admin/hotel-sellers")
  }

  const getBackLabel = () => {
    const target = returnUrlParam || (typeof window !== "undefined" ? sessionStorage.getItem("admin_sellers_last_list_url") : null) || ""
    if (target.includes("all-sellers")) return "Back to All Sellers"
    return "Back to Hotel Sellers"
  }

  return (
    <div className="mx-auto p-4 sm:p-6 lg:p-8 max-w-[1600px] space-y-6 animate-in fade-in duration-700">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <Button variant="outline" size="icon" className="rounded-full h-11 w-11 shadow-sm shrink-0" onClick={handleBack} title={getBackLabel()}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2.5 truncate">
                <Building2 className="h-7 w-7 text-blue-600 shrink-0" />
                <span className="truncate">{seller.businessInfo?.businessName || seller.user.name}</span>
              </h1>
              <Badge className={cn(
                "rounded-full px-3.5 py-1 uppercase tracking-widest text-[10px] font-black shrink-0",
                seller.isApproved ? "bg-green-500 text-white" : "bg-blue-500 text-white"
              )}>
                {seller.isApproved ? "Approved" : "Pending Review"}
              </Badge>
              {seller.isSuspended && <Badge variant="destructive" className="rounded-full px-3.5 py-1 uppercase tracking-widest text-[10px] font-black animate-pulse shrink-0">Account Suspended</Badge>}
            </div>
            <p className="text-muted-foreground text-sm font-medium mt-0.5 truncate">
              {seller.user.name}{seller.businessInfo?.businessName ? ` • ${returnUrlParam?.includes("all-sellers") ? "All Sellers Directory" : `ID: ${seller.id}`}` : ""}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 flex-wrap shrink-0">
          <AdminPaymentUnlockButton
            partnerType="SELLER_HOTEL"
            partnerId={seller.id}
            partnerName={seller.businessInfo?.businessName || seller.user?.name}
            isAccepted={Boolean(seller.isApproved || seller.status === "APPROVED")}
            className="rounded-full h-10 shadow-sm"
          />
          <Link
            href={`/admin/hotel-sellers/${seller.id}/analytics${returnUrlParam ? `?returnUrl=${encodeURIComponent(returnUrlParam)}` : ""}`}
            className="inline-flex items-center gap-1.5 px-4 h-10 rounded-full border border-violet-200 dark:border-violet-800 bg-violet-50/80 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/60 text-xs font-bold transition-all shadow-sm"
            title="View Dedicated Analytics"
          >
            <BarChart3 className="h-4 w-4" />
            <span>Analytics</span>
          </Link>
        </div>
      </div>

      {/* Quick Stats & Contact Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-blue-600 text-white p-4 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase opacity-75 tracking-widest">Total Hotels</p>
            <p className="text-2xl font-black mt-0.5">{seller.hotels.length}</p>
          </div>
          <div className="p-2.5 rounded-xl bg-white/15">
            <HotelIcon className="h-5 w-5" />
          </div>
        </div>
        <div className="rounded-2xl bg-indigo-600 text-white p-4 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase opacity-75 tracking-widest">Total Rooms</p>
            <p className="text-2xl font-black mt-0.5">{seller.hotels.reduce((acc: number, h: any) => acc + h._count.rooms, 0)}</p>
          </div>
          <div className="p-2.5 rounded-xl bg-white/15">
            <Bed className="h-5 w-5" />
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-4 shadow-sm flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 shrink-0">
            <Mail className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-widest">Email Address</p>
            <p className="text-sm font-semibold truncate lowercase">{seller.user.email?.toLowerCase() || "Not provided (SMS only)"}</p>
          </div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-4 shadow-sm flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 shrink-0">
            <Phone className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-widest">Contact Number</p>
            <p className="text-sm font-semibold truncate">+{seller.user.phoneCountryCode} {seller.user.phone}</p>
          </div>
        </div>
      </div>

      {/* Onboarding & Business Details (Top Action Bar + Full-Width Cards) */}
      <HotelSellerDetailsView
        seller={{ ...seller, plans }}
        actionLoading={actionLoading}
        hideAnalytics
        onApprove={() => handleStatusAction(seller.id, "approve")}
        onSuspend={() => handleStatusAction(seller.id, "suspend")}
        onUnsuspend={() => handleStatusAction(seller.id, "unsuspend")}
        onOpenCorrection={(id) => setRejectDialog({ open: true, id, action: "correction" })}
        onOpenReject={(id) => setRejectDialog({ open: true, id, action: "reject" })}
        onOpenCommission={() => setIsCommissionDialogOpen(true)}
        onSendEmail={(id) =>
          setEmailModalTarget({
            id,
            name: seller.user?.name,
            businessName: seller.businessInfo?.businessName,
            email: seller.user?.email,
            phone: seller.user?.phone || seller.businessInfo?.pocContact,
            phoneCountryCode: seller.user?.phoneCountryCode,
            sellerType: "HOTEL",
          })
        }
      />

      {/* Listed Properties */}
      <Card className="rounded-3xl border border-muted/50 shadow-xl overflow-hidden bg-gradient-to-br from-background to-blue-50/30">
        <CardHeader className="pb-4 pt-6 px-6 sm:px-8">
          <CardTitle className="text-xl font-bold flex items-center gap-2">
            <HotelIcon className="h-5 w-5 text-blue-600" /> Listed Properties
          </CardTitle>
          <CardDescription>Hotels and rooms currently managed by this seller</CardDescription>
        </CardHeader>
        <CardContent className="px-6 sm:px-8 pb-8">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {seller.hotels.length === 0 ? (
              <div className="col-span-full py-12 text-center bg-muted/20 rounded-3xl border-2 border-dashed border-muted">
                <HotelIcon className="h-12 w-12 text-muted-foreground/20 mx-auto mb-2" />
                <p className="text-muted-foreground font-bold text-sm uppercase tracking-wider">No hotels listed yet</p>
              </div>
            ) : (
              seller.hotels.map((hotel: any) => (
                <Card key={hotel.id} className="rounded-3xl border-muted/50 overflow-hidden hover:shadow-xl transition-all group">
                  <div className="aspect-[16/9] relative overflow-hidden bg-muted">
                    {hotel.images?.[0] ? (
                      <img src={hotel.images[0]} alt={hotel.name} className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700" />
                    ) : (
                      <div className="flex items-center justify-center h-full text-muted-foreground/20 uppercase font-black text-xs">No Image</div>
                    )}
                    <div className="absolute top-3 right-3">
                      <Badge className="bg-black/60 backdrop-blur-md text-white border-none rounded-full px-3 py-1 font-bold text-[10px] uppercase">
                        {hotel.starRating} Stars
                      </Badge>
                    </div>
                  </div>
                  <CardContent className="p-5">
                    <h4 className="font-bold text-lg leading-tight mb-1">{hotel.name}</h4>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-4">
                      <MapPin className="h-3 w-3" />
                      {hotel.city}, {hotel.state}
                    </div>
                    <div className="flex items-center justify-between pt-4 border-t border-muted/50">
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary" className="rounded-lg font-bold">
                          {hotel._count.rooms} Room Types
                        </Badge>
                      </div>
                      <Badge variant={hotel.isActive ? "default" : "outline"} className={cn("rounded-lg", hotel.isActive ? "bg-green-500" : "")}>
                        {hotel.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      {/* Feedback Dialog */}
      <Dialog open={rejectDialog.open} onOpenChange={val => !val && setRejectDialog({ open: false, id: "", action: "" })}>
        <DialogContent className="rounded-[2.5rem] border-none shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-2xl font-black">Administrative Feedback</DialogTitle>
            <DialogDescription className="pt-2 font-medium">Provide details for the seller to correct or reason for rejection.</DialogDescription>
          </DialogHeader>
          <div className="py-6">
            <Label className="text-xs font-black uppercase tracking-widest mb-3 block text-muted-foreground ml-1">Your Memo</Label>
            <Textarea
              placeholder="Type your message here..."
              className="rounded-3xl min-h-[150px] p-6 bg-muted/20 border-none shadow-inner focus-visible:ring-primary/20"
              value={feedback}
              onChange={e => setFeedback(e.target.value)}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="rounded-full px-8 h-12 font-bold" onClick={() => setRejectDialog({ open: false, id: "", action: "" })}>Cancel</Button>
            <Button
              className={cn(
                "rounded-full font-bold px-10 h-12 shadow-lg",
                rejectDialog.action === "reject" ? "bg-red-600 hover:bg-red-700 shadow-red-500/20" : "bg-blue-600 hover:bg-blue-700 shadow-blue-500/20"
              )}
              onClick={() => handleStatusAction(rejectDialog.id, rejectDialog.action, feedback)}
              disabled={!feedback.trim() || !!actionLoading}
            >
              {rejectDialog.action === "reject" ? "Confirm Rejection" : "Send Feedback"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Direct Email/SMS Modal */}
      <CommissionModal
        open={isCommissionDialogOpen}
        onOpenChange={setIsCommissionDialogOpen}
        seller={{
          id: seller.id,
          name: seller.user?.name,
          businessName: seller.businessInfo?.businessName,
          email: seller.user?.email,
          sellerType: "HOTEL",
          commissionRate: seller.commissionRate,
          baseCommissionRate: seller.baseCommissionRate,
        }}
        onSuccess={() => router.refresh()}
      />
      <SellerEmailModal
        seller={emailModalTarget}
        open={!!emailModalTarget}
        onOpenChange={val => !val && setEmailModalTarget(null)}
      />
    </div>
  )
}
