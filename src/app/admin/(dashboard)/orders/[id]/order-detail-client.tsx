"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Separator } from "@/ui/separator"
import { Input } from "@/ui/input"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { formatCurrency, formatDate, formatSlotTimeRange, cn } from "@/lib/utils"
import { formatFloatPaymentLabel } from "@/components/payments/float-payment-options"
import { PaymentLogsTimeline } from "@/components/admin/payments/payment-logs-timeline"
import { getFormattedDeliveryZone } from "@/lib/ai-region-matcher"
import type { AdminOrderDetailApi } from "@/app/api/admin/orders/types"
import { ADMIN_ORDER_STATUSES } from "@/app/api/admin/orders/types"
import {
  Package,
  MapPin,
  User,
  ArrowLeft,
  Store,
  Loader2,
  Receipt,
  Banknote,
  ShoppingBag,
  History,
  Upload,
  RefreshCw,
  ArrowLeftRight,
  Wallet,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  PackageCheck,
  Camera,
} from "lucide-react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { exchangeTopUpCodLabel } from "@/lib/exchange-top-up-display"
import { flattenOrderItemsForDisplay } from "@/lib/customer-order-item-order"
import {
  ORDER_CANCEL_BLOCKED_DELIVERED,
  ORDER_ITEM_LOCKED_AFTER_DELIVERED,
} from "@/lib/order-cancel-guard"
import { OrderRiderCard } from "@/components/delivery/order-rider-card"
import { AdminDisburseModal } from "@/components/admin/admin-disburse-modal"

type ReturnAction = "ACCEPT" | "REJECT" | "PICKUP_COMPLETED" | "REFUND_COMPLETED" | "EXCHANGE_TOP_UP_RECEIVED"

export function AdminOrderDetailClient({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<AdminOrderDetailApi | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [itemStatusDrafts, setItemStatusDrafts] = useState<Record<string, string>>({})
  const [deliveryProofDrafts, setDeliveryProofDrafts] = useState<Record<string, string>>({})
  const [deliveryProofFiles, setDeliveryProofFiles] = useState<Record<string, File | null>>({})
  const [locationDrafts, setLocationDrafts] = useState<Record<string, string>>({})
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({})
  const [otpDrafts, setOtpDrafts] = useState<Record<string, string>>({})
  const [deliveryProofUploadingItemId, setDeliveryProofUploadingItemId] = useState<string | null>(null)
  const [updateLoading, setUpdateLoading] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [returnActionLoadingItemId, setReturnActionLoadingItemId] = useState<string | null>(null)
  const [confirmReturn, setConfirmReturn] = useState<{
    itemId: string
    action: ReturnAction
    title: string
    description: string
  } | null>(null)
  const [previewPhotoModal, setPreviewPhotoModal] = useState<{ url: string; title: string } | null>(null)
  const [disburseModal, setDisburseModal] = useState<{
    isOpen: boolean
    sellerSector: "PRODUCT" | "SERVICE"
    sellerId: string
    sellerName: string
    suggestedAmount: number
    payoutMethod?: string
    accountSnapshot?: string
  } | null>(null)

  const uploadDeliveryProofOnSave = async (itemId: string): Promise<string> => {
    const file = deliveryProofFiles[itemId]
    if (!file) throw new Error("Choose a delivery proof image first")
    const fd = new FormData()
    fd.append("file", file)
    fd.append("purpose", "delivery-proof")
    setDeliveryProofUploadingItemId(itemId)
    const res = await fetch("/api/admin/upload", {
      method: "POST",
      body: fd,
      credentials: "include",
    })
    const data = (await res.json()) as { url?: string; error?: string }
    if (!res.ok) throw new Error(data.error ?? "Upload failed")
    if (!data.url) throw new Error("No URL returned from upload")
    setDeliveryProofDrafts((prev) => ({ ...prev, [itemId]: data.url! }))
    return data.url
  }

  const fetchOrder = useCallback(() => {
    return fetch(`/api/admin/orders/${orderId}`, { credentials: "include", cache: "no-store" })
      .then((res) => {
        if (res.status === 404) {
          setNotFound(true)
          return null
        }
        if (!res.ok) return null
        return res.json()
      })
      .then((data: AdminOrderDetailApi | null) => {
        if (data) {
          setOrder(data)
          setItemStatusDrafts(
            data.items.reduce<Record<string, string>>((acc, item) => {
              acc[item.id] = item.itemStatus
              return acc
            }, {})
          )
          setDeliveryProofDrafts(
            data.items.reduce<Record<string, string>>((acc, item) => {
              acc[item.id] = item.deliveryProofImage ?? ""
              return acc
            }, {})
          )
          setDeliveryProofFiles(
            data.items.reduce<Record<string, File | null>>((acc, item) => {
              acc[item.id] = null
              return acc
            }, {})
          )
          setLocationDrafts(
            data.items.reduce<Record<string, string>>((acc, item) => {
              acc[item.id] = item.statusHistory[item.statusHistory.length - 1]?.location ?? ""
              return acc
            }, {})
          )
          setNoteDrafts(
            data.items.reduce<Record<string, string>>((acc, item) => {
              acc[item.id] = ""
              return acc
            }, {})
          )
          setOtpDrafts(
            data.items.reduce<Record<string, string>>((acc, item) => {
              acc[item.id] = ""
              return acc
            }, {})
          )
        }
      })
  }, [orderId])

  useEffect(() => {
    setLoading(true)
    fetchOrder().finally(() => setLoading(false))
  }, [fetchOrder])

  useEffect(() => {
    if (!successMessage) return
    const t = window.setTimeout(() => setSuccessMessage(null), 5000)
    return () => window.clearTimeout(t)
  }, [successMessage])

  const handleReturnAction = (itemId: string, action: ReturnAction) => {
    setStatusError(null)
    setReturnActionLoadingItemId(itemId)
    fetch(`/api/admin/orders/${orderId}/items/${itemId}/return-request`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ action }),
    })
      .then((res) => {
        if (!res.ok) return res.json().then((d: { error?: string }) => { throw new Error(d.error ?? "Failed") })
        return fetchOrder()
      })
      .then(() => setSuccessMessage("Return action completed."))
      .catch((err: Error) => setStatusError(err.message))
      .finally(() => {
        setReturnActionLoadingItemId(null)
        setConfirmReturn(null)
      })
  }

  const canUpdateLineItems =
    order && order.status !== "CANCELLED" && order.status !== "REFUNDED"

  const handleUpdateItemStatus = async (itemId: string) => {
    if (!order || !canUpdateLineItems) return
    const next = itemStatusDrafts[itemId]
    const current = order.items.find((item) => item.id === itemId)?.itemStatus
    if (!next || !current || next === current) return
    if (current === "DELIVERED") {
      setStatusError(ORDER_ITEM_LOCKED_AFTER_DELIVERED)
      return
    }
    if (next === "CANCELLED" && current !== "PENDING") {
      setStatusError("Can only cancel items that are PENDING")
      return
    }
    if (next === "CANCELLED" && order.orderHasDeliveredLine) {
      setStatusError(ORDER_CANCEL_BLOCKED_DELIVERED)
      return
    }
    setStatusError(null)
    setUpdateLoading(true)
    try {
      let deliveryProofImage = (deliveryProofDrafts[itemId] || "").trim()
      if (next === "DELIVERED" && !deliveryProofImage) {
        deliveryProofImage = await uploadDeliveryProofOnSave(itemId)
      }
      if (next === "DELIVERED" && !deliveryProofImage) {
        throw new Error("Delivery proof image is required for delivered status")
      }
      const res = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          status: next,
          itemId,
          deliveryProofImage: next === "DELIVERED" ? deliveryProofImage : undefined,
          location: (locationDrafts[itemId] || "").trim() || undefined,
          note: (noteDrafts[itemId] || "").trim() || undefined,
          otp: (otpDrafts[itemId] || "").trim() || undefined,
        }),
      })
      if (!res.ok) {
        const d = (await res.json()) as { error?: string }
        throw new Error(d.error ?? "Failed")
      }
      // If status triggers rider dispatch (SHIPPED), wait briefly so the
      // fire-and-forget triggerOrderAutoDispatch has time to write the OFFERED assignment
      // before we re-fetch the order — prevents the 1-second "No Rider Assigned" flicker.
      if (next === "SHIPPED") {
        await new Promise<void>((resolve) => setTimeout(resolve, 2500))
      }
      await fetchOrder()
      setDeliveryProofFiles((prev) => ({ ...prev, [itemId]: null }))
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Failed")
    } finally {
      setUpdateLoading(false)
      setDeliveryProofUploadingItemId(null)
    }
  }

  const orderedItems = useMemo(
    () => (order ? flattenOrderItemsForDisplay(order.items) : []),
    [order],
  )

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <p className="text-muted-foreground">Loading order…</p>
      </div>
    )
  }

  if (notFound || !order) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground mb-4">Order not found.</p>
            <Button asChild variant="outline">
              <Link href="/admin/orders">Back to orders</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const itemName = (item: AdminOrderDetailApi["items"][number]) =>
    item.productNameSnapshot || item.serviceNameSnapshot || "Item"

  const lineTotal = (item: AdminOrderDetailApi["items"][number]) =>
    item.subtotalInclGst ?? item.subtotal + item.gstAmount

  return (
    <div className="container mx-auto p-4 sm:p-6 space-y-6">
      {successMessage && (
        <Alert className="border-emerald-200 bg-emerald-50 text-emerald-900">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <AlertTitle>Success</AlertTitle>
          <AlertDescription>{successMessage}</AlertDescription>
        </Alert>
      )}
      {statusError && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{statusError}</AlertDescription>
        </Alert>
      )}

      <Button variant="ghost" size="sm" asChild>
        <Link href="/admin/orders" className="flex items-center gap-1">
          <ArrowLeft className="h-4 w-4" />
          Back to orders
        </Link>
      </Button>

      <div className="flex flex-col gap-2 mb-8">
        <h1 className="text-3xl font-bold text-foreground">
          Order Fulfillment
        </h1>
        <div className="flex flex-wrap items-center gap-3 mt-1.5">
          <span className="font-medium text-sm bg-muted px-2 py-0.5 rounded-md text-muted-foreground border border-muted-foreground/10">
            ORD#{order.orderNumber}
          </span>
          <span>•</span>
          <span>{formatDate(order.createdAt)}</span>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-5 lg:items-start min-w-0">
        <div className="space-y-6 lg:col-span-3 min-w-0">
          <Card className="border-none shadow-xl rounded-2xl overflow-hidden bg-gradient-to-br from-background via-background to-muted/10">
            <CardHeader className="border-b bg-muted/40 py-6">
              <CardTitle className="text-xl flex items-center gap-3">
                <div className="p-2 bg-primary/10 rounded-xl">
                  <ShoppingBag className="w-5 h-5 text-primary" />
                </div>
                Ordered Items
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
              <ul className="space-y-8">
                {orderedItems.map((item) => (
                  <li key={item.id} className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
                    <div className="flex gap-6">
                      <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl bg-white shadow-inner sm:h-24 sm:w-24">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={itemName(item)}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-slate-300">
                            <Package className="h-10 w-10 sm:h-12 sm:w-12 text-muted-foreground/30" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="font-medium text-lg text-foreground">{itemName(item)}</p>
                            <div className="flex flex-col gap-1 mt-1.5 mb-2 border-l-2 border-primary/20 pl-2">
                              <p className="text-[11px] font-medium text-muted-foreground flex items-center gap-1.5 uppercase tracking-wide">
                                <Store className="w-3.5 h-3.5 text-primary/60" />
                                {item.sellerStoreName ?? "Platform / No Store"}
                              </p>
                              <p className="text-[11px] font-medium text-muted-foreground flex items-center gap-1.5 uppercase tracking-wide">
                                <User className="w-3.5 h-3.5 text-primary/60" />
                                {item.sellerName ?? "Unknown Seller"}
                                {item.sellerPhone ? ` • ${item.sellerPhone}` : ""}
                                {item.sellerEmail ? ` • ${item.sellerEmail}` : ""}
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge 
                              className={`capitalize font-medium text-[10px] tracking-widest px-3 py-1 rounded-full border-none shadow-sm ${
                                item.itemStatus === "DELIVERED" ? "bg-green-500 text-white" :
                                item.itemStatus === "CANCELLED" ? "bg-destructive text-white" :
                                "bg-primary/10 text-primary"
                              }`}
                            >
                              {item.itemStatus.replace(/_/g, " ")}
                            </Badge>
                            <Button variant="outline" size="sm" asChild className="h-6 text-[10px] px-2 rounded-lg border-primary/20 hover:bg-primary/5 text-primary font-bold uppercase tracking-tighter">
                              <Link href={`/admin/orders/${order.id}/invoice?sellerId=${item.sellerId}`} target="_blank">
                                Invoice
                              </Link>
                            </Button>
                          </div>
                        </div>

                        {item.exchangeSourceOrderItemId && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-xs shadow-sm">
                            <p className="font-medium uppercase tracking-widest text-amber-950 flex items-center gap-2">
                              <RefreshCw className="w-3.5 h-3.5" />
                              Exchange product
                            </p>
                            <p className="mt-1 font-medium text-amber-900 leading-relaxed">
                              This line replaces another item. Original return pickup follows the seller workflow.
                            </p>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-foreground/80 mt-2 p-2.5 rounded-xl bg-muted/20 border border-muted/20">
                          <span className="font-medium">Qty: <strong className="text-foreground">{item.quantity}</strong></span>
                          <span className="font-medium">Price: <strong className="text-foreground">{formatCurrency(item.price)}</strong></span>
                          <span className="font-medium">GST: <strong className="text-emerald-600">+{formatCurrency(item.gstAmount)}</strong></span>
                          <span className="font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded-md border border-emerald-500/20">
                            Item Gross: {formatCurrency(lineTotal(item))} <span className="text-[9px] font-normal opacity-75">(10% Base)</span>
                          </span>
                          {item.shippingAmount > 0 && (
                            <span className="font-medium text-orange-600 bg-orange-50/50 border border-orange-200/50 px-2 py-0.5 rounded text-[11px]">
                              Shipping: {formatCurrency(item.shippingAmount)}
                            </span>
                          )}
                          <span className="font-black text-foreground ml-auto tabular-nums">
                            Total: {formatCurrency(lineTotal(item) + item.shippingAmount)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Shipment History UI Improvement */}
                    {item.statusHistory.length > 0 && (
                      <div className="rounded-2xl border border-muted/50 bg-muted/5 p-5 shadow-sm">
                        <div className="mb-4 flex items-center gap-2">
                          <History className="h-4 w-4 text-primary" />
                          <span className="text-[10px] font-bold uppercase tracking-tight text-foreground/70">
                            Shipment history log
                          </span>
                        </div>
                        <ul className="relative ml-1 space-y-3 border-l-2 border-primary/10 pl-4">
                          {item.statusHistory.map((h, idx) => {
                            const isLast = idx === item.statusHistory.length - 1
                            return (
                              <li key={`${item.id}-hist-${idx}`} className="relative pb-6 last:pb-0">
                                <span
                                  className={`absolute -left-[calc(1.5rem+3px)] top-1 flex h-2 w-2 rounded-full ring-2 ring-background ${
                                    isLast ? "bg-primary" : "bg-muted-foreground/30"
                                  }`}
                                />
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <Badge variant="outline" className="text-[9px] h-4 font-bold uppercase tracking-tight border-primary/20 bg-primary/5 text-primary">
                                      {String(h.status).replace(/_/g, " ")}
                                    </Badge>
                                    <span className="text-[9px] font-medium text-muted-foreground/60 tabular-nums">
                                      {new Date(h.createdAt).toLocaleString()}
                                    </span>
                                  </div>
                                  {(h.location || h.note) && (
                                    <div className="pl-1 space-y-0.5">
                                      {h.location && (
                                        <p className="text-[10px] font-bold text-foreground/70 flex items-center gap-1">
                                          <MapPin className="h-2.5 w-2.5 opacity-60" /> {h.location}
                                        </p>
                                      )}
                                      {h.note && (
                                        <p className="text-[10px] text-muted-foreground italic leading-tight">
                                          {h.note}
                                        </p>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}
                    {Array.isArray(item.pickupProofPhotos) && item.pickupProofPhotos.length > 0 && (
                      <div className="rounded-2xl border border-amber-200/60 bg-amber-50/20 p-5 shadow-sm mt-4">
                        <div className="mb-4 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <PackageCheck className="h-4 w-4 text-amber-600" />
                            <span className="text-[10px] font-bold uppercase tracking-tight text-amber-950">
                              Package Pickup Proof ({item.pickupProofPhotos.length})
                            </span>
                          </div>
                          <span className="text-[10px] font-semibold text-amber-800 bg-amber-100/70 border border-amber-200 px-2.5 py-0.5 rounded-full">
                            Captured by Delivery Rider
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                          {item.pickupProofPhotos.map((url, pIdx) => (
                            <button
                              key={pIdx}
                              type="button"
                              onClick={() => setPreviewPhotoModal({ url, title: `Package Pickup Proof #${pIdx + 1}` })}
                              className="group relative aspect-square rounded-xl overflow-hidden border border-amber-200/50 hover:border-amber-500 transition-all shadow-sm block bg-slate-50 text-left cursor-pointer w-full"
                            >
                              <img
                                src={url}
                                alt={`Pickup proof ${pIdx + 1}`}
                                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                              />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold">
                                View Photo
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {item.deliveryProofImage && (
                      <div className="rounded-2xl border border-muted/50 bg-muted/5 p-5 shadow-sm mt-4">
                        <div className="mb-4 flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          <span className="text-[10px] font-bold uppercase tracking-tight text-foreground/70">
                            Visual Delivery Proof
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => item.deliveryProofImage && setPreviewPhotoModal({ url: item.deliveryProofImage, title: "Visual Delivery Proof" })}
                          className="block w-fit rounded-xl overflow-hidden border-2 border-muted/20 hover:border-primary/50 transition-colors cursor-pointer text-left group relative"
                        >
                          <img src={item.deliveryProofImage} alt="Delivery Proof" className="h-40 w-auto object-cover transition-transform duration-500 group-hover:scale-105" />
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold">
                            View Full Size
                          </div>
                        </button>
                      </div>
                    )}

                    {/* Item Management Section (Update Status) */}
                    {canUpdateLineItems && item.itemStatus !== "DELIVERED" && order.status !== "DELIVERED" && (
                      <div className="rounded-2xl border-2 border-primary/5 bg-background p-5 shadow-inner">
                        <div className="flex items-center gap-2 mb-4">
                          <RefreshCw className="w-4 h-4 text-primary" />
                          <h4 className="text-xs font-medium uppercase tracking-widest text-foreground">Update line status</h4>
                        </div>
                        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4 items-end">
                          <label className="space-y-1.5 flex-1">
                            <span className="text-[10px] font-medium uppercase text-muted-foreground tracking-widest px-1">Location</span>
                            <Input
                              value={locationDrafts[item.id] ?? ""}
                              onChange={(e) => setLocationDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                              placeholder="Hub / City"
                              className="h-9 bg-muted/20 border-none rounded-xl"
                            />
                          </label>
                          <label className="space-y-1.5 flex-1">
                            <span className="text-[10px] font-medium uppercase text-muted-foreground tracking-widest px-1">Note</span>
                            <Input
                              value={noteDrafts[item.id] ?? ""}
                              onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                              placeholder="Dispatched..."
                              className="h-9 bg-muted/20 border-none rounded-xl"
                            />
                          </label>
                          <label className="space-y-1.5 flex-1">
                            <span className="text-[10px] font-medium uppercase text-muted-foreground tracking-widest px-1">Status</span>
                            <Select
                              value={itemStatusDrafts[item.id] ?? item.itemStatus}
                              onValueChange={(value) => setItemStatusDrafts((prev) => ({ ...prev, [item.id]: value }))}
                            >
                              <SelectTrigger className="h-9 bg-muted/20 border-none rounded-xl">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="rounded-xl border-none shadow-2xl">
                                {ADMIN_ORDER_STATUSES.filter(s => {
                                  if (s === "REFUNDED") return false
                                  const isService = !!item.serviceNameSnapshot
                                  if (isService) {
                                    return ["PENDING", "CONFIRMED", "DELIVERED", "CANCELLED"].includes(s)
                                  }
                                  return true
                                }).map((s) => {
                                  const currentIndex = ADMIN_ORDER_STATUSES.indexOf(item.itemStatus as any)
                                  const sIndex = ADMIN_ORDER_STATUSES.indexOf(s as any)
                                  const isDisabled =
                                    sIndex <= currentIndex ||
                                    (s === "CANCELLED" && (item.itemStatus !== "PENDING" || order.orderHasDeliveredLine))

                                  return (
                                    <SelectItem key={s} value={s} disabled={isDisabled}>
                                      <span className="flex items-center gap-2">
                                        <span
                                          className={cn(
                                            "inline-block h-2 w-2 rounded-full",
                                            s === "CONFIRMED" && "bg-emerald-500",
                                            s === "PROCESSING" && "bg-amber-500",
                                            s === "SHIPPED" && "bg-blue-500",
                                            s === "OUT_FOR_DELIVERY" && "bg-violet-500",
                                            s === "DELIVERED" && "bg-emerald-600",
                                            s === "PENDING" && "bg-slate-400",
                                            s === "CANCELLED" && "bg-red-500"
                                          )}
                                        />
                                        {s.charAt(0) + s.slice(1).toLowerCase()}
                                      </span>
                                    </SelectItem>
                                  )
                                })}
                              </SelectContent>
                            </Select>
                          </label>
                            <Button
                              size="sm"
                              className="h-9 rounded-xl font-medium shadow-lg shadow-primary/20"
                            onClick={() => handleUpdateItemStatus(item.id)}
                            disabled={updateLoading || (itemStatusDrafts[item.id] ?? item.itemStatus) === item.itemStatus}
                          >
                            {updateLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Changes"}
                          </Button>
                        </div>

                        {(itemStatusDrafts[item.id] ?? item.itemStatus) === "DELIVERED" && (
                          <div className="mt-4 space-y-2">
                            <span className="text-[10px] font-medium uppercase text-muted-foreground tracking-widest px-1">Upload Delivery Proof</span>
                            <div className="flex flex-wrap items-center gap-4">
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                id={`delivery-proof-file-${item.id}`}
                                onChange={(e) => {
                                  const f = e.target.files?.[0]
                                  if (f) {
                                    setDeliveryProofFiles((prev) => ({ ...prev, [item.id]: f }))
                                    setDeliveryProofDrafts((prev) => ({ ...prev, [item.id]: "" }))
                                  }
                                  e.target.value = ""
                                }}
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-9 gap-2 rounded-xl border-primary/20 bg-primary/5 text-primary hover:bg-primary/10 transition-colors"
                                disabled={deliveryProofUploadingItemId === item.id}
                                onClick={() => document.getElementById(`delivery-proof-file-${item.id}`)?.click()}
                              >
                                {deliveryProofUploadingItemId === item.id ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <Upload className="h-4 w-4" />
                                )}
                                <span className="font-bold text-[10px] uppercase tracking-wide">
                                  {deliveryProofUploadingItemId === item.id ? "Uploading…" : "Choose Image"}
                                </span>
                              </Button>

                              {(deliveryProofDrafts[item.id] || "").trim() ? (
                                <Badge variant="secondary" className="px-3 py-1 rounded-lg bg-emerald-50 text-emerald-700 border-emerald-200">
                                  Image Pre-loaded
                                </Badge>
                              ) : deliveryProofFiles[item.id] ? (
                                <Badge variant="secondary" className="px-3 py-1 rounded-lg bg-emerald-50 text-emerald-700 border-emerald-200">
                                  {deliveryProofFiles[item.id]?.name}
                                </Badge>
                              ) : (
                                <span className="text-[10px] text-amber-600 font-medium px-1">
                                  * Required to mark as delivered
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {(itemStatusDrafts[item.id] ?? item.itemStatus) === "DELIVERED" && item.itemStatus === "OUT_FOR_DELIVERY" && item.sellerId && (
                          <div className="mt-4 space-y-2 max-w-sm">
                            <span className="text-[10px] font-medium uppercase text-muted-foreground tracking-widest px-1">Customer Delivery OTP</span>
                            <div className="relative">
                              <ShieldCheck className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary/60" aria-hidden />
                              <Input
                                type="text"
                                maxLength={6}
                                value={otpDrafts[item.id] ?? ""}
                                onChange={(e) => setOtpDrafts((prev) => ({ ...prev, [item.id]: e.target.value.replace(/\D/g, "") }))}
                                placeholder="6-digit OTP"
                                className="pl-10 h-9 bg-muted/20 border-none rounded-xl"
                              />
                            </div>
                            <p className="text-[10px] text-muted-foreground italic px-1">
                              This product is currently <span className="font-semibold text-violet-600">Out for Delivery</span>. Verify OTP to mark as delivered.
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                      <Separator className="!mt-10" />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>

        <aside className="space-y-6 lg:col-span-2 lg:sticky lg:top-6 self-start animate-in fade-in duration-500 min-w-0">
          <Card className="border-none shadow-2xl rounded-[2.5rem] overflow-hidden bg-white/40 backdrop-blur-md min-w-0">
            <CardHeader className="bg-foreground py-6 sm:py-8 px-5 sm:px-8">
              <CardTitle className="text-xl flex items-center gap-4 text-background">
                <div className="p-2.5 bg-background/10 rounded-2xl border border-background/20 backdrop-blur-sm shrink-0">
                  <Receipt className="w-6 h-6 text-background" />
                </div>
                <span className="font-bold uppercase tracking-wider text-xs truncate">Order Analytics</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-5 sm:p-6 lg:p-7 space-y-6 min-w-0">
              <div className="space-y-6 min-w-0">
                <div className="flex justify-between items-center bg-muted/20 p-4 sm:p-5 rounded-3xl border border-muted/10 gap-2 min-w-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground truncate">Current Phase</span>
                  <Badge className="bg-foreground text-background border-none font-bold text-[10px] uppercase tracking-wider px-3 sm:px-4 py-1.5 rounded-full shadow-sm shrink-0">
                    {order.status.replace(/_/g, " ")}
                  </Badge>
                </div>

                <div className="rounded-3xl border border-muted/20 bg-background/50 p-5 sm:p-6 space-y-4 min-w-0">
                   <div className="flex justify-between items-start gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                         <p className="text-[10px] font-bold uppercase tracking-wider text-foreground/70 truncate">Client Identity</p>
                         <p className="font-bold text-base text-foreground truncate">{order.customerName ?? "Anonymous"}</p>
                         <p className="text-[11px] font-medium text-muted-foreground break-all">{order.customerEmail ?? ""}</p>
                         {order.customerPhone && (
                            <p className="text-[11px] font-bold text-primary flex items-center gap-1 truncate">
                              {order.customerPhoneCountryCode ? `(+${order.customerPhoneCountryCode.replace(/\D/g, "")}) ` : ""}
                              {order.customerPhone}
                            </p>
                          )}
                      </div>
                      <div className="p-2.5 sm:p-3 bg-primary/5 rounded-2xl shrink-0">
                         <User className="w-5 h-5 text-primary/60" />
                      </div>
                   </div>

                   <div className="h-px bg-muted/20" />

                   <div className="flex justify-between items-start gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                         <p className="text-[10px] font-bold uppercase tracking-wider text-foreground/70 truncate">Origin Merchant</p>
                         <p className="font-bold text-base text-foreground truncate">{order.sellerStoreName ?? "Private Label"}</p>
                      </div>
                      <div className="p-2.5 sm:p-3 bg-primary/5 rounded-2xl shrink-0">
                         <Store className="w-5 h-5 text-primary/60" />
                      </div>
                   </div>

                   <div className="h-px bg-muted/20" />

                   <div className="flex justify-between items-start gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                         <p className="text-[10px] font-bold uppercase tracking-wider text-foreground/70 truncate">Payment Intelligence</p>
                         <div className="flex flex-wrap items-center gap-2 mt-1">
                            <p className="font-bold text-xs uppercase tracking-wider text-foreground shrink-0">
                              {order.paymentMethod === "FLOAT"
                                ? formatFloatPaymentLabel(order.flotPaymentLink)
                                : order.paymentMethod === "ORANGE_MONEY"
                                ? "🟠 Orange Money"
                                : order.paymentMethod === "AFRIMONEY"
                                ? "📱 AfriMoney"
                                : (order.paymentMethod ?? "COD")}
                            </p>
                            <span className="text-muted-foreground/30">•</span>
                            <Badge variant="outline" className={`text-[9px] h-5 px-2.5 font-bold uppercase tracking-wider shrink-0 ${order.paymentMethod === "FLOAT" ? "border-blue-500/20 bg-blue-500/5 text-blue-600" : order.paymentMethod === "ORANGE_MONEY" ? "border-orange-500/30 bg-orange-500/10 text-orange-600" : "border-primary/20 bg-primary/5 text-primary"}`}>
                               {order.paymentStatus}
                            </Badge>
                         </div>
                         {(order.omTxnId || order.omOrderId) && (
                            <div className="pt-1.5 space-y-0.5 text-[11px] font-semibold text-muted-foreground">
                              <p className="text-orange-600 dark:text-orange-400 font-mono">
                                <span className="font-bold">Orange Money Ref:</span> {order.omTxnId || order.omOrderId}
                              </p>
                              {order.paidAt && (
                                <p className="text-[10px] text-muted-foreground">
                                  Paid: {formatDate(order.paidAt)}
                                </p>
                              )}
                            </div>
                         )}
                         {order.afriTxnId && (
                            <div className="pt-1.5 space-y-0.5 text-[11px] font-semibold text-muted-foreground">
                              <p className="text-emerald-600 dark:text-emerald-400 font-mono">
                                <span className="font-bold">AfriMoney Txn:</span> {order.afriTxnId}
                              </p>
                              {order.paidAt && (
                                <p className="text-[10px] text-muted-foreground">
                                  Paid: {formatDate(order.paidAt)}
                                </p>
                              )}
                            </div>
                         )}
                         {order.flotOrderId && (
                            <div className="pt-1.5 space-y-0.5 text-[11px] font-semibold text-muted-foreground">
                              <p className="text-blue-600 dark:text-blue-400 font-mono">
                                <span className="font-bold">Float Order ID:</span> {order.flotOrderId}
                              </p>
                              {order.paidAt && (
                                <p className="text-[10px] text-muted-foreground">
                                  Paid: {formatDate(order.paidAt)}
                                </p>
                              )}
                            </div>
                         )}
                      </div>
                      <div className="p-2.5 sm:p-3 bg-primary/5 rounded-2xl shrink-0">
                         <Wallet className="w-5 h-5 text-primary/60" />
                      </div>
                   </div>
                </div>
              </div>

              {/* Assigned Delivery Rider Card & Live GPS Map */}
              <OrderRiderCard
                orderId={order.id}
                orderNumber={order.orderNumber}
                orderStatus={order.status}
                deliveryAssignments={order.deliveryAssignments}
                shippingAddress={{
                  fullName: order.shippingFullName,
                  phone: order.shippingPhone,
                  addressLine1: order.shippingAddressLine1,
                  addressLine2: order.shippingAddressLine2,
                  city: order.shippingCity,
                  state: order.shippingState,
                  postalCode: order.shippingPostalCode,
                  country: order.shippingCountry,
                }}
                destinationLat={order.shippingLatitude ?? null}
                destinationLng={order.shippingLongitude ?? null}
                onRefresh={fetchOrder}
              />

              {/* Delivery Address Card Improvement */}
              <div className="rounded-3xl bg-foreground/5 border border-foreground/5 p-5 sm:p-6 space-y-4 group hover:bg-foreground/[0.08] transition-all min-w-0">
                <h4 className="flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-foreground/80">
                  <div className="p-2 bg-foreground/10 rounded-xl shrink-0">
                    <MapPin className="w-4 h-4" />
                  </div>
                  <span className="truncate">Shipping Destination</span>
                </h4>
                {order.shippingFullName ? (
                  <div className="space-y-2 text-sm leading-relaxed min-w-0">
                    <p className="font-bold text-foreground text-base sm:text-lg tracking-tight truncate">{order.shippingFullName}</p>
                    <p className="font-semibold text-primary tabular-nums text-xs bg-primary/10 w-fit px-3 py-1 rounded-full truncate">{order.shippingPhone ?? ""}</p>
                    <div className="pt-2 space-y-1 text-muted-foreground font-medium text-xs sm:text-sm min-w-0">
                        <p className="truncate">{order.shippingAddressLine1}</p>
                        {order.shippingAddressLine2 && <p className="truncate">{order.shippingAddressLine2}</p>}
                        <p className="text-foreground uppercase tracking-wider text-[11px] font-bold pt-1 truncate">
                          {order.shippingCity}, {order.shippingState} {order.shippingPostalCode}
                        </p>
                        <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 pt-0.5 truncate">
                          📍 {getFormattedDeliveryZone({
                            addressLine1: order.shippingAddressLine1,
                            addressLine2: order.shippingAddressLine2,
                            city: order.shippingCity,
                            state: order.shippingState,
                          })}
                        </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm font-bold text-muted-foreground italic">No logistics data provided</p>
                )}
              </div>

              {/* Price Breakdown Redesign */}
              <div className="space-y-4 pt-4 relative min-w-0">
                <div className="absolute -top-3 left-4 bg-background px-2 text-[10px] font-bold uppercase tracking-wider text-primary/60">
                  Billing Details
                </div>
                <div className="space-y-3 rounded-2xl border border-muted/20 bg-muted/10 p-4 sm:p-5 min-w-0">
                  <div className="flex justify-between items-center text-xs sm:text-sm font-medium gap-2 min-w-0">
                    <span className="text-muted-foreground truncate">Unit Price Subtotal</span>
                    <span className="font-semibold tabular-nums shrink-0">{formatCurrency(order.subtotal)}</span>
                  </div>
                  <div className="flex justify-between items-center text-xs sm:text-sm font-medium gap-2 min-w-0">
                    <span className="text-muted-foreground truncate">GST (Included)</span>
                    <span className="font-semibold text-emerald-600 tabular-nums shrink-0">+{formatCurrency(order.tax)}</span>
                  </div>

                  {/* Item Gross as Commission Base */}
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
                    <div className="min-w-0 flex-1">
                      <span className="font-bold text-emerald-800 dark:text-emerald-300 block truncate">Item Gross Value</span>
                      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium block truncate">10% Commission Base</span>
                    </div>
                    <span className="font-black text-sm tabular-nums text-emerald-700 dark:text-emerald-300 shrink-0">
                      {formatCurrency(order.subtotal + order.tax)}
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs sm:text-sm font-medium gap-2 min-w-0">
                    <span className="text-muted-foreground truncate">Delivery Charge</span>
                    <span className="font-semibold tabular-nums text-orange-600 shrink-0">
                      {order.shipping <= 0 ? (
                        <span className="text-emerald-600 font-bold">FREE</span>
                      ) : (
                        formatCurrency(order.shipping)
                      )}
                    </span>
                  </div>

                  {/* Delivery Fee Sub-Breakup */}
                  <div className="rounded-2xl bg-slate-900 text-white p-3.5 space-y-2 text-xs border border-slate-800 my-2 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 pb-1.5 min-w-0">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400 shrink-0">Delivery Fee Breakup</span>
                      <span className="text-[10px] text-emerald-400 font-bold bg-slate-800 px-2 py-0.5 rounded-full border border-slate-700 truncate max-w-full">
                        📍 {getFormattedDeliveryZone({
                          addressLine1: order.shippingAddressLine1,
                          addressLine2: order.shippingAddressLine2,
                          city: order.shippingCity,
                          state: order.shippingState,
                        })}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-2 min-w-0">
                      <span className="text-slate-400 truncate">Weight Charge</span>
                      <span className="font-bold tabular-nums text-slate-200 shrink-0">{formatCurrency(order.weightShippingFee ?? 0)}</span>
                    </div>
                    <div className="flex justify-between items-center gap-2 min-w-0">
                      <span className="text-slate-400 truncate">Dimension Charge</span>
                      <span className="font-bold tabular-nums text-slate-200 shrink-0">{formatCurrency(order.dimensionShippingFee ?? 0)}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <span className="text-slate-400 block truncate">Regional Surcharge</span>
                      </div>
                      <span className="font-bold tabular-nums text-slate-200 shrink-0 text-right">{formatCurrency(order.regionShippingFee ?? 0)}</span>
                    </div>
                  </div>
                  {order.couponDiscount && order.couponDiscount > 0 && (
                    <div className="flex justify-between items-center text-xs sm:text-sm font-medium text-emerald-600 gap-2 min-w-0">
                      <span className="truncate">Coupon Discount ({order.couponCode})</span>
                      <span className="font-semibold tabular-nums shrink-0">-{formatCurrency(order.couponDiscount)}</span>
                    </div>
                  )}
                  <div className="pt-3 border-t border-dashed border-muted-foreground/20 min-w-0">
                    <div className="flex justify-between items-center gap-2 min-w-0">
                      <span className="text-sm sm:text-base font-bold uppercase tracking-tight text-foreground truncate">Customer Total</span>
                      <span className="text-lg sm:text-xl font-black tabular-nums text-foreground shrink-0">
                        {formatCurrency(order.totalAmount)}
                      </span>
                    </div>
                  </div>

                  {/* Financial Settlement Breakdown for Platform Admin */}
                  <div className="mt-3 pt-3 border-t border-muted/30 space-y-2 text-xs min-w-0">
                    <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground/60 px-0.5">
                      Platform Payout Settlement
                    </p>
                    <div className="flex justify-between items-center text-emerald-600 font-semibold gap-2 min-w-0">
                      <span className="truncate">Platform Commission ({order.commissionRate}%)</span>
                      <span className="tabular-nums font-bold shrink-0">+{formatCurrency(order.commission)}</span>
                    </div>
                    <div className="flex justify-between items-center text-muted-foreground gap-2 min-w-0">
                      <span className="truncate">Rider Delivery Charges</span>
                      <span className="tabular-nums font-medium shrink-0">{formatCurrency(order.deliveryBoyCharges)}</span>
                    </div>
                    <div className="flex justify-between items-center pt-2 border-t border-muted/20 font-black text-sm text-foreground gap-2 min-w-0">
                      <span className="text-emerald-700 dark:text-emerald-300 truncate">Net Seller Payout</span>
                      <span className="tabular-nums text-emerald-600 dark:text-emerald-400 font-black shrink-0">
                        {formatCurrency(order.sellerNetPayout)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Seller Breakup Redesign */}
          {order.sellerGroups.length > 0 && (
            <Card className="border-none shadow-xl rounded-2xl overflow-hidden">
              <CardHeader className="bg-muted/30 py-5">
                <CardTitle className="text-sm font-medium uppercase tracking-widest">Store Breakup</CardTitle>
              </CardHeader>
              <CardContent className="p-4 space-y-4">
                {order.sellerGroups.map((group) => {
                  const groupGross = group.summary.subtotal + group.summary.tax
                  const groupSellerNet = Math.max(0, groupGross - group.summary.commission + (group.isSelfDelivery ? group.summary.shipping : 0))

                  return (
                    <div key={group.sellerId ?? `seller-${group.sellerStoreName ?? "unknown"}`} className="rounded-xl bg-muted/10 border border-muted/20 p-4 space-y-3">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div>
                          <p className="font-bold text-sm text-foreground">{group.sellerStoreName ?? "Store"}</p>
                          {group.payoutAccountSnapshot && (
                            <p className="text-[10px] text-muted-foreground mt-0.5 truncate max-w-xs">
                              {group.payoutAccountSnapshot}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Badge variant="outline" className="text-[9px] font-medium uppercase tracking-widest border-primary/20 bg-primary/5 text-primary">
                            {group.derivedStatus.replace(/_/g, " ").toLowerCase()}
                          </Badge>
                          {group.settlementStatus === "PAID_OUT" ? (
                            <Badge className="bg-emerald-500 text-white font-bold text-[9px] uppercase tracking-wider">
                              PAID OUT
                            </Badge>
                          ) : group.settlementStatus === "YET_TO_PAY" ? (
                            <Badge className="bg-amber-500 text-white font-bold text-[9px] uppercase tracking-wider">
                              YET TO PAY
                            </Badge>
                          ) : group.settlementStatus === "COD_COLLECTED_BY_SELLER" ? (
                            <Badge className="bg-blue-500 text-white font-bold text-[9px] uppercase tracking-wider">
                              COD COLLECTED
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-slate-500 font-bold text-[9px] uppercase tracking-wider">
                              ESCROW HELD
                            </Badge>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-medium text-muted-foreground">
                        <div className="bg-background/50 p-2 rounded-lg">
                          <p className="uppercase tracking-widest mb-0.5 opacity-60">Item Gross</p>
                          <p className="text-foreground text-xs font-bold">{formatCurrency(groupGross)}</p>
                        </div>
                        <div className="bg-background/50 p-2 rounded-lg">
                          <p className="uppercase tracking-widest mb-0.5 opacity-60">Commission</p>
                          <p className="text-rose-600 text-xs font-bold">-{formatCurrency(group.summary.commission)}</p>
                        </div>
                        <div className="bg-background/50 p-2 rounded-lg">
                          <p className="uppercase tracking-widest mb-0.5 opacity-60">Shipping</p>
                          <p className="text-foreground text-xs font-medium">
                            {group.summary.shipping <= 0 ? <span className="text-emerald-600 font-bold">FREE</span> : formatCurrency(group.summary.shipping)}
                          </p>
                        </div>
                        <div className="bg-emerald-500/10 p-2 rounded-lg border border-emerald-500/20">
                          <p className="uppercase tracking-widest mb-0.5 text-emerald-700 dark:text-emerald-300 font-bold">Seller Net</p>
                          <p className="text-emerald-700 dark:text-emerald-400 text-xs font-black">{formatCurrency(groupSellerNet)}</p>
                        </div>
                      </div>

                      {group.payoutReference && (
                        <p className="text-[10px] text-emerald-600 font-mono font-bold">
                          Payout Ref: {group.payoutReference}
                        </p>
                      )}

                      {group.settlementStatus === "YET_TO_PAY" && group.sellerId && (
                        <Button
                          size="sm"
                          onClick={() =>
                            setDisburseModal({
                              isOpen: true,
                              sellerSector: group.sellerSector || "PRODUCT",
                              sellerId: group.sellerId!,
                              sellerName: group.sellerStoreName || "Store",
                              suggestedAmount: groupSellerNet,
                              payoutMethod: group.payoutMethod || undefined,
                              accountSnapshot: group.payoutAccountSnapshot || undefined,
                            })
                          }
                          className="w-full text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex items-center justify-center gap-1.5 mt-2"
                        >
                          <Banknote className="w-3.5 h-3.5" /> Mark Payout Disbursed
                        </Button>
                      )}
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          )}
          <PaymentLogsTimeline
            paymentSection="ORDER"
            entityId={order.id}
            searchFallback={order.orderNumber || order.id}
            title="Payment Lifecycle Logs"
            compact
          />
        </aside>
      </div>

      <Dialog open={!!confirmReturn} onOpenChange={(open) => !open && setConfirmReturn(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmReturn?.title}</DialogTitle>
            <DialogDescription>{confirmReturn?.description}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setConfirmReturn(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!confirmReturn || returnActionLoadingItemId === confirmReturn.itemId}
              onClick={() => confirmReturn && handleReturnAction(confirmReturn.itemId, confirmReturn.action)}
            >
              {returnActionLoadingItemId === confirmReturn?.itemId ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Confirm"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Proof Photo Lightbox Modal */}
      <Dialog open={!!previewPhotoModal} onOpenChange={(open) => !open && setPreviewPhotoModal(null)}>
        <DialogContent className="max-w-3xl p-3 bg-black/95 border border-slate-800 text-white rounded-3xl overflow-hidden">
          <div className="relative flex flex-col items-center justify-center p-1">
            {previewPhotoModal?.url && (
              <img
                src={previewPhotoModal.url}
                alt={previewPhotoModal.title || "Proof preview"}
                className="max-h-[75vh] w-auto object-contain rounded-2xl"
              />
            )}
            <div className="w-full flex items-center justify-between pt-3 px-2 text-xs text-slate-300">
              <span className="font-semibold flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-amber-400" />
                {previewPhotoModal?.title || "Proof Photo"}
              </span>
              {previewPhotoModal?.url && !previewPhotoModal.url.startsWith("data:") && (
                <a
                  href={previewPhotoModal.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-amber-400 hover:text-amber-300 flex items-center gap-1 underline"
                >
                  Open original in new tab
                </a>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Disburse Modal */}
      {disburseModal && (
        <AdminDisburseModal
          isOpen={disburseModal.isOpen}
          onClose={() => setDisburseModal(null)}
          onSuccess={fetchOrder}
          sellerSector={disburseModal.sellerSector}
          sellerId={disburseModal.sellerId}
          sellerName={disburseModal.sellerName}
          suggestedAmount={disburseModal.suggestedAmount}
          defaultPayoutMethod={disburseModal.payoutMethod}
          defaultAccountSnapshot={disburseModal.accountSnapshot}
          orderId={order.id}
        />
      )}
    </div>
  )
}
