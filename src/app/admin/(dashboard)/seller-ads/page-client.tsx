"use client"

import { useState, useEffect, useCallback } from "react"
import Image from "next/image"
import Link from "next/link"
import { useSearchParams, useRouter } from "next/navigation"
import { cn } from "@/lib/utils"
import { buildAdminPageUrl } from "@/lib/admin-pagination"
import { Button } from "@/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Alert, AlertDescription } from "@/ui/alert"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table"
import { formatCurrency } from "@/lib/utils"
import { getYoutubeThumbnailUrl } from "@/lib/youtube"
import { Megaphone, Check, X, ImageIcon, Video, Eye, MessageSquare, Trash2, Search, RefreshCw, FileSpreadsheet } from "lucide-react"
import { AdminPagination } from "@/components/admin/admin-pagination"
import { PageLoader } from "@/components/ui/page-loader"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog"
import { Textarea } from "@/ui/textarea"
import { Input } from "@/ui/input"
import { PaymentStatusBadge } from "@/components/ads/payment-status-badge"
import { exportAdsToExcel } from "@/lib/admin-module-export"

type Ad = {
  id: string
  title: string
  description: string | null
  creativeType: string
  creativeUrl: string
  status: string
  paymentStatus?: string
  paymentMethod?: string | null
  afriTxnId?: string | null
  afriFtxnId?: string | null
  afriMsisdn?: string | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
  paidAt?: string | null
  rejectionReason: string | null
  totalBudget: number
  spentAmount: number
  maxCpc: number
  startAt: Date
  endAt: Date
  seller: {
    user: { email: string | null; name: string | null }
    store: { name: string | null } | null
  } | null
  hotelSeller: {
    user: { email: string | null; name: string | null }
  } | null
  customer: { email: string | null; name: string | null } | null
  product: { id: string; name: string } | null
  service: { id: string; name: string } | null
  hotel: { id: string; name: string } | null
  _count: { adClicks: number }
}

export function AdminSellerAdsPageClient() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1)
  const perPage = Math.min(50, Math.max(1, parseInt(searchParams.get("perPage") ?? "10", 10) || 10))
  const search = searchParams.get("search") ?? ""
  const tab = searchParams.get("tab") ?? "all"
  const params = {
    error: searchParams.get("error") ?? undefined,
    success: searchParams.get("success") ?? undefined,
    tab: tab === "all" ? undefined : tab,
    search: search || undefined,
  }

  const [searchTerm, setSearchTerm] = useState(search)

  useEffect(() => {
    setSearchTerm(search)
  }, [search])

  const [data, setData] = useState<{
    ads: Ad[]
    totalCount: number
    totalPages: number
    totalRevenue: number
    activeCount: number
    pendingCount: number
    rejectedCount: number
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false)
  const [rejectionReason, setRejectionReason] = useState("")
  const [adToReject, setAdToReject] = useState<string | null>(null)

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [adToDelete, setAdToDelete] = useState<string | null>(null)
  const [adToDeleteTitle, setAdToDeleteTitle] = useState<string>("")

  const [isExporting, setIsExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)

  const handleExportExcel = async () => {
    if (isExporting) return
    setIsExporting(true)
    setExportMessage(null)
    try {
      const q = new URLSearchParams()
      if (tab !== "all") q.set("tab", tab)
      if (searchTerm.trim()) q.set("search", searchTerm.trim())
      q.set("export", "true")

      const res = await fetch(`/api/admin/seller-ads?${q.toString()}`)
      const resJson = await res.json()
      if (!res.ok) throw new Error(resJson.error || "Failed to fetch ads for export")
      const list = resJson.ads || []
      if (list.length === 0) {
        setExportMessage({ type: "error", text: "No ads found matching current filters to export." })
        return
      }
      await exportAdsToExcel(list)
      setExportMessage({ type: "success", text: `Export successful! Downloaded all ${list.length} filtered ads.` })
      setTimeout(() => setExportMessage(null), 6000)
    } catch (err: any) {
      console.error("Export error:", err)
      setExportMessage({ type: "error", text: err?.message || "Failed to export ads." })
    } finally {
      setIsExporting(false)
    }
  }

  const fetchAds = useCallback(async () => {
    setLoading(true)
    setFetchError(null)
    try {
      const tabQs = tab === "all" ? "" : `&tab=${encodeURIComponent(tab)}`
      const searchQs = search ? `&search=${encodeURIComponent(search)}` : ""
      const res = await fetch(`/api/admin/seller-ads?page=${page}&perPage=${perPage}${tabQs}${searchQs}`)
      if (!res.ok) throw new Error("Failed to fetch seller ads")
      const json = await res.json()
      setData(json)
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : "Failed to fetch")
    } finally {
      setLoading(false)
    }
  }, [page, perPage, tab, search])

  useEffect(() => {
    fetchAds()
  }, [fetchAds])

  const approveAd = async (adId: string) => {
    const res = await fetch(`/api/admin/seller-ads/${adId}/approve`, { method: "POST" })
    const json = await res.json()
    if (!res.ok) return { error: json.error || "Failed" }
    await fetchAds()
    const url = buildAdminPageUrl("/admin/seller-ads", page, {
      ...params,
      success: "Approved",
      error: undefined,
    })
    router.replace(url)
    return {}
  }

  const rejectAd = async (adId: string, reason: string) => {
    const res = await fetch(`/api/admin/seller-ads/${adId}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    })
    const json = await res.json()
    if (!res.ok) return { error: json.error || "Failed" }
    await fetchAds()
    const url = buildAdminPageUrl("/admin/seller-ads", page, {
      ...params,
      success: "Rejected",
      error: undefined,
    })
    router.replace(url)
    return {}
  }

  const deleteAd = async (adId: string) => {
    const res = await fetch(`/api/admin/seller-ads/${adId}`, { method: "DELETE" })
    const json = await res.json()
    if (!res.ok) return { error: json.error || "Failed to delete ad" }
    const targetPage = (data?.ads?.length === 1 && page > 1) ? page - 1 : page
    await fetchAds()
    const url = buildAdminPageUrl("/admin/seller-ads", targetPage, {
      ...params,
      success: "Ad deleted successfully",
      error: undefined,
    })
    router.replace(url)
    return {}
  }

  const adTabs = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "active", label: "Active" },
    { id: "paused", label: "Paused" },
    { id: "rejected", label: "Rejected" },
    { id: "ended", label: "Ended" },
  ] as const

  const statusBadge = (ad: Ad) => {
    if (new Date(ad.endAt) < new Date()) {
      return <Badge variant="secondary" className="font-medium">Ended</Badge>
    }
    switch (ad.status) {
      case "PENDING_APPROVAL":
        return <Badge variant="secondary" className="font-medium">Pending approval</Badge>
      case "ACTIVE":
        return <Badge variant="default" className="font-medium">Active</Badge>
      case "PAUSED":
        return <Badge variant="outline" className="font-medium">Paused</Badge>
      case "ENDED":
        return <Badge variant="secondary" className="font-medium">Ended</Badge>
      case "REJECTED":
        return <Badge variant="destructive" className="font-medium">Rejected</Badge>
      default:
        return <Badge variant="outline" className="font-medium">{ad.status}</Badge>
    }
  }

  return (
    <div className="container mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-medium text-foreground"> Ads</h1>
        <p className="text-muted-foreground mt-2 text-sm font-medium">
          Approve or reject ads. Only approved ads show in Sponsored.
        </p>
      </div>

      {params.error && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{decodeURIComponent(params.error)}</AlertDescription>
        </Alert>
      )}
      {params.success && (
        <Alert className="mb-6 border-emerald-200 bg-emerald-50 text-emerald-900">
          <AlertDescription className="font-medium text-xs">{decodeURIComponent(params.success)}</AlertDescription>
        </Alert>
      )}

      {/* Stats Summary */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="border-none shadow-md bg-gradient-to-br from-primary/5 to-background ring-1 ring-primary/10">
          <CardHeader className="pb-2">
            <CardDescription className="text-[10px] font-medium uppercase tracking-[0.2em] text-primary/60">Global Revenue</CardDescription>
            <CardTitle className="text-3xl font-medium text-foreground tabular-nums">
              {loading ? "..." : formatCurrency(data?.totalRevenue || 0)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <div className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">Platform ad earnings</p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-none shadow-md bg-background ring-1 ring-border/50">
          <CardHeader className="pb-2">
            <CardDescription className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">Active Campaigns</CardDescription>
            <CardTitle className="text-3xl font-medium text-foreground tabular-nums">
              {loading ? "..." : data?.activeCount || 0}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">Currently running ads</p>
          </CardContent>
        </Card>

        <Card className="border-none shadow-md bg-background ring-1 ring-border/50">
          <CardHeader className="pb-2">
            <CardDescription className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">Pending Review</CardDescription>
            <CardTitle className="text-3xl font-medium text-foreground tabular-nums">
              {loading ? "..." : data?.pendingCount || 0}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">Awaiting admin action</p>
          </CardContent>
        </Card>
      </div>

      <Card className="border-none shadow-xl rounded-2xl overflow-hidden mt-2">
        <CardHeader className="bg-muted/30 pb-4">
          <div className="flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-primary" />
            <CardTitle className="text-sm font-medium uppercase tracking-[0.2em]">Ads list</CardTitle>
          </div>
          <CardDescription className="text-xs font-medium text-muted-foreground/60">Manage across-platform campaigns</CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          {loading && !data ? (
            <PageLoader message="Loading ads…" />
          ) : fetchError ? (
            <div className="py-12 text-center text-destructive">{fetchError}</div>
          ) : !data ? null : (
            <>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 pb-4 mb-4 border-b">
            <div className="flex flex-wrap gap-2">
              {adTabs.map((t) => (
                <Link
                  key={t.id}
                  href={buildAdminPageUrl("/admin/seller-ads", 1, {
                    ...params,
                    tab: t.id === "all" ? undefined : t.id,
                  })}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                    tab === t.id
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/80"
                  )}
                >
                  {t.label}
                </Link>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const url = buildAdminPageUrl("/admin/seller-ads", 1, {
                    ...params,
                    search: searchTerm.trim() || undefined,
                  })
                  router.push(url)
                }}
                className="relative w-full sm:w-72"
              >
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="text"
                  placeholder="Search ads, sellers, products..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9 pr-8 h-9 text-sm"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm("")
                      const url = buildAdminPageUrl("/admin/seller-ads", 1, {
                        ...params,
                        search: undefined,
                      })
                      router.push(url)
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </form>

              <Button
                onClick={handleExportExcel}
                disabled={isExporting || (data?.totalCount ?? 0) === 0}
                className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs text-xs h-9 px-3 rounded-lg cursor-pointer"
              >
                {isExporting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                Export Excel
              </Button>
            </div>
          </div>

          {exportMessage && (
            <div
              className={cn(
                "p-3 mb-4 rounded-xl border flex items-center justify-between text-xs sm:text-sm font-medium animate-in fade-in duration-200",
                exportMessage.type === "success"
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
                  : "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
              )}
            >
              <span>{exportMessage.text}</span>
              <button
                type="button"
                onClick={() => setExportMessage(null)}
                className="text-muted-foreground hover:text-foreground text-xs p-1"
              >
                ✕
              </button>
            </div>
          )}
          <div className="rounded-xl border border-muted/50 overflow-hidden">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Preview</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Title</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Seller</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Context</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Format</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Status</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Allocation / Spend</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4">Performance</TableHead>
                <TableHead className="text-[10px] font-medium uppercase tracking-widest py-4 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.ads.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">
                    <Megaphone className="h-12 w-12 mx-auto mb-4 opacity-50" />
                    <p>No seller ads yet</p>
                  </TableCell>
                </TableRow>
              ) : (
                data.ads.map((ad) => (
                  <TableRow key={ad.id} className="hover:bg-muted/5 transition-colors group">
                    <TableCell className="py-4">
                      <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-muted ring-2 ring-background shadow-sm transition-transform group-hover:scale-105">
                        {ad.creativeType === "VIDEO" ? (
                          getYoutubeThumbnailUrl(ad.creativeUrl) ? (
                            <img
                              src={getYoutubeThumbnailUrl(ad.creativeUrl)!}
                              alt={ad.title}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <video
                              src={ad.creativeUrl}
                              className="h-full w-full object-cover"
                              muted
                              preload="metadata"
                              playsInline
                            />
                          )
                        ) : (
                          <Image
                            src={ad.creativeUrl}
                            alt={ad.title}
                            fill
                            className="object-cover"
                            unoptimized
                          />
                        )}
                        <div className="absolute bottom-0.5 right-0.5 rounded-full bg-black/50 p-0.5">
                          {ad.creativeType === "VIDEO" ? (
                            <Video className="h-3 w-3 text-white drop-shadow" />
                          ) : (
                            <ImageIcon className="h-3 w-3 text-white drop-shadow" />
                          )}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="font-medium text-sm text-foreground max-w-[180px]">{ad.title}</TableCell>
                    <TableCell>
                      {ad.seller ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">{ad.seller.store?.name || ad.seller.user.name}</span>
                          <span className="text-[10px] font-medium text-muted-foreground tabular-nums">{ad.seller.user.email}</span>
                        </div>
                      ) : ad.hotelSeller ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">{ad.hotelSeller.user.name || "Hotel Seller"}</span>
                          <span className="text-[10px] font-medium text-muted-foreground tabular-nums">{ad.hotelSeller.user.email}</span>
                        </div>
                      ) : ad.customer ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">Customer</span>
                          <span className="text-[10px] font-medium text-muted-foreground tabular-nums">{ad.customer.email}</span>
                        </div>
                      ) : (
                        <span className="text-xs font-medium text-muted-foreground italic">System</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground font-medium text-xs">
                      {ad.product ? ad.product.name : ad.service ? ad.service.name : ad.hotel ? ad.hotel.name : "Direct Business"}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-medium uppercase text-[9px] tracking-tight bg-muted/5">{ad.creativeType}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1 items-start">
                        {statusBadge(ad)}
                        <PaymentStatusBadge status={ad.paymentStatus} />
                        {(() => {
                          const method = (ad.paymentMethod || "").toUpperCase();
                          const isOrange = method === "ORANGE_MONEY" || Boolean(ad.omOrderId) || Boolean(ad.omTxnId);
                          const isAfri = method === "AFRIMONEY" || Boolean(ad.afriTxnId) || Boolean(ad.afriMsisdn);
                          const isFlot = method === "FLOAT" || Boolean(ad.flotOrderId);
                          const isCoupon = method === "COUPON_100_PERCENT";

                          if (isOrange) {
                            return (
                              <div className="flex flex-col gap-0.5">
                                <span
                                  className="text-[9px] font-bold text-orange-800 dark:text-orange-300 bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-700 px-1.5 py-0.5 rounded inline-flex items-center gap-1 cursor-help"
                                  title={ad.omTxnId || ad.omOrderId ? `Orange Money: ${ad.omTxnId || ad.omOrderId}` : "Orange Money"}
                                >
                                  <span>🟠</span> Orange Money
                                </span>
                                {(ad.omTxnId || ad.omOrderId) && (
                                  <span className="text-[9px] font-mono text-slate-400 truncate max-w-[120px]" title={ad.omTxnId || ad.omOrderId || ""}>
                                    {ad.omTxnId || ad.omOrderId}
                                  </span>
                                )}
                              </div>
                            );
                          }

                          if (isAfri) {
                            return (
                              <span
                                className="text-[9px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 px-1.5 py-0.5 rounded inline-flex items-center gap-1 cursor-help"
                                title={ad.afriMsisdn ? `AfriMoney: ${ad.afriMsisdn} (${ad.afriTxnId || ad.afriFtxnId || "Paid"})` : "AfriMoney"}
                              >
                                <span>📱</span> AfriMoney
                              </span>
                            );
                          }

                          if (isFlot) {
                            return (
                              <div className="flex flex-col gap-0.5">
                                <span
                                  className="text-[9px] font-bold text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-300 dark:border-blue-700 px-1.5 py-0.5 rounded inline-flex items-center gap-1 cursor-help"
                                  title={ad.flotOrderId ? `Float Order: ${ad.flotOrderId}` : "Float"}
                                >
                                  <span>💳</span> Float
                                </span>
                                {ad.flotOrderId && (
                                  <span className="text-[9px] font-mono text-slate-400 truncate max-w-[120px]" title={ad.flotOrderId}>
                                    {ad.flotOrderId}
                                  </span>
                                )}
                              </div>
                            );
                          }

                          if (isCoupon) {
                            return (
                              <span className="text-[9px] font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                                <span>🎟️</span> 100% Coupon
                              </span>
                            );
                          }

                          return null;
                        })()}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs font-medium">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-foreground">{formatCurrency(ad.spentAmount)}</span>
                        <span className="text-[10px] text-muted-foreground/60 tracking-wider">OF {formatCurrency(ad.totalBudget)}</span>
                        {(ad as any).couponCode && (
                          <div className="text-[10px] text-purple-600 font-semibold bg-purple-50 dark:bg-purple-950/40 px-1 py-0.5 rounded inline-block mt-0.5">
                            Coupon: {(ad as any).couponCode} (-{formatCurrency((ad as any).couponDiscount || 0)})
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground font-medium">
                       <div className="flex items-center gap-1.5">
                         <Eye className="h-3.5 w-3.5 text-primary/40" />
                         <span className="text-sm tabular-nums">{ad._count.adClicks}</span>
                       </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button asChild variant="outline" size="sm">
                          <Link href={`/admin/seller-ads/${ad.id}`}>
                            <Eye className="mr-1 h-3 w-3" />
                            Details
                          </Link>
                        </Button>
                      {ad.status === "PENDING_APPROVAL" && (
                        <>
                          <Button
                            size="sm"
                            disabled={loadingId === ad.id || ad.paymentStatus !== "COMPLETED"}
                            title={ad.paymentStatus !== "COMPLETED" ? "Cannot approve unpaid ad" : "Approve ad"}
                            onClick={async () => {
                              setLoadingId(ad.id)
                              await approveAd(ad.id)
                              setLoadingId(null)
                            }}
                          >
                            <Check className="mr-1 h-4 w-4" />
                            Approve
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={loadingId === ad.id}
                            onClick={() => {
                              setAdToReject(ad.id)
                              setRejectionReason("")
                              setIsRejectDialogOpen(true)
                            }}
                          >
                            <X className="mr-1 h-4 w-4" />
                            Reject
                          </Button>
                        </>
                      )}
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={loadingId === ad.id}
                          onClick={() => {
                            setAdToDelete(ad.id)
                            setAdToDeleteTitle(ad.title)
                            setIsDeleteDialogOpen(true)
                          }}
                        >
                          <Trash2 className="mr-1 h-3.5 w-3.5" />
                          Delete
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          </div>

          <Dialog open={isRejectDialogOpen} onOpenChange={setIsRejectDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Reject Ad</DialogTitle>
                <DialogDescription>
                  Please provide a reason for rejecting this ad. This will be visible to the seller.
                </DialogDescription>
              </DialogHeader>
              <div className="py-4">
                <Textarea
                  placeholder="Reason for rejection..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  className="min-h-[100px]"
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsRejectDialogOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={!rejectionReason.trim() || loadingId === adToReject}
                  onClick={async () => {
                    if (!adToReject) return
                    setLoadingId(adToReject)
                    await rejectAd(adToReject, rejectionReason)
                    setLoadingId(null)
                    setIsRejectDialogOpen(false)
                  }}
                >
                  {loadingId === adToReject ? "Rejecting..." : "Reject Ad"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete Ad</DialogTitle>
                <DialogDescription>
                  Are you sure you want to delete &quot;{adToDeleteTitle}&quot;? This will permanently remove the ad from the system.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={loadingId === adToDelete}
                  onClick={async () => {
                    if (!adToDelete) return
                    setLoadingId(adToDelete)
                    await deleteAd(adToDelete)
                    setLoadingId(null)
                    setIsDeleteDialogOpen(false)
                  }}
                >
                  {loadingId === adToDelete ? "Deleting..." : "Delete Ad"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <AdminPagination
            basePath="/admin/seller-ads"
            currentPage={page}
            totalPages={data.totalPages}
            totalCount={data.totalCount}
            pageSize={perPage}
            params={params}
          />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
