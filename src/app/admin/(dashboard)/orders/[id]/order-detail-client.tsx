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
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  PackageCheck,
  Camera,
  Calendar,
} from "lucide-react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { flattenOrderItemsForDisplay } from "@/lib/customer-order-item-order"
import {
  ORDER_CANCEL_BLOCKED_DELIVERED,
  ORDER_ITEM_LOCKED_AFTER_DELIVERED,
} from "@/lib/order-cancel-guard"
import { OrderRiderCard } from "@/components/delivery/order-rider-card"
import { AdminDisburseModal } from "@/components/admin/admin-disburse-modal"
import { AdminAccordionSection } from "@/components/admin/orders/admin-accordion-section"
import { AdminPaymentSettlementCard } from "@/components/admin/orders/admin-payment-settlement-card"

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
    maxRemainingBalance?: number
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

  const hasServiceItems = order.items.some((i) => !!i.serviceNameSnapshot)
  const productItems = order.items.filter((i) => !i.serviceNameSnapshot)
  const isServiceOrder = order.items.length > 0 && productItems.length === 0
  const isMixedOrder = hasServiceItems && productItems.length > 0
  const sellerDeliveryAmount = Math.max(0, order.shipping - order.deliveryBoyCharges)
  const deliveryHandling: "RIDER" | "SELF_DELIVERY" | "MIXED" | "NONE" = (() => {
    if (isServiceOrder || order.shipping <= 0) return "NONE"
    if (productItems.length > 0 && productItems.every((i) => i.isSelfDelivery)) return "SELF_DELIVERY"
    if (productItems.some((i) => i.isSelfDelivery)) return "MIXED"
    return "RIDER"
  })()
  const deliveryZoneLabel = getFormattedDeliveryZone({
    addressLine1: order.shippingAddressLine1,
    addressLine2: order.shippingAddressLine2,
    city: order.shippingCity,
    state: order.shippingState,
  })
  const singleGroup = order.sellerGroups.length === 1 ? order.sellerGroups[0] : null
  const aggregateSettlementStatus = (() => {
    if (singleGroup) return singleGroup.settlementStatus
    if (order.sellerGroups.length === 0) return undefined
    const statuses = order.sellerGroups.map((g) => g.settlementStatus)
    if (statuses.every((s) => s === "PAID_OUT")) return "PAID_OUT"
    if (statuses.some((s) => s === "PAID_OUT") && statuses.some((s) => s === "YET_TO_PAY")) {
      return "PARTIALLY_PAID"
    }
    if (statuses.some((s) => s === "YET_TO_PAY")) return "YET_TO_PAY"
    if (statuses.every((s) => s === "COD_COLLECTED_BY_SELLER")) return "COD_COLLECTED_BY_SELLER"
    return "ESCROW_HELD"
  })()
  const aggregatePayoutReference =
    singleGroup?.payoutReference ||
    order.sellerGroups.map((g) => g.payoutReference).filter(Boolean).join(", ") ||
    undefined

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

      <div className="flex flex-col gap-2 mb-6 sm:mb-8">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">
            {isServiceOrder
              ? "Service Order Fulfillment"
              : isMixedOrder
              ? "Product & Service Order Fulfillment"
              : "Order Fulfillment"}
          </h1>
          <Badge variant="outline" className="text-[11px] font-bold uppercase tracking-wider">
            {isServiceOrder ? "Service" : isMixedOrder ? "Product + Service" : "Product"}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-1">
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
                            {item.serviceNameSnapshot ? "Service Gross" : "Item Gross"}: {formatCurrency(lineTotal(item))}{" "}
                            <span className="text-[10px] font-medium opacity-80">
                              ({item.commissionRateSnapshot || order.commissionRate}% Commission Base)
                            </span>
                          </span>
                          {item.shippingAmount > 0 && (
                            <span className="font-medium text-orange-600 bg-orange-50/50 border border-orange-200/50 px-2 py-0.5 rounded text-[11px]">
                              Delivery: {formatCurrency(item.shippingAmount)}
                            </span>
                          )}
                          <span className="font-black text-foreground ml-auto tabular-nums">
                            Total: {formatCurrency(lineTotal(item) + item.shippingAmount)}
                          </span>
                        </div>
                        {item.serviceSlotStartTime && (
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200/80 px-2.5 py-1 rounded-lg">
                            <Calendar className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Booked Slot:{" "}
                              {item.serviceSlotEndTime
                                ? formatSlotTimeRange(item.serviceSlotStartTime, item.serviceSlotEndTime)
                                : formatDate(item.serviceSlotStartTime)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Shipment History UI Improvement */}
                    {item.statusHistory.length > 0 && (
                      <AdminAccordionSection
                        title={item.serviceNameSnapshot ? "Service Status Log" : "Shipment History Log"}
                        subtitle={`${item.statusHistory.length} update(s) • Latest: ${String(
                          item.statusHistory[item.statusHistory.length - 1]?.status || ""
                        ).replace(/_/g, " ")}`}
                        icon={<History className="h-4 w-4" />}
                        defaultOpen={true}
                      >
                        <ul className="relative ml-1 mt-3 space-y-3 border-l-2 border-primary/10 pl-4">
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
                      </AdminAccordionSection>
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
          <Card className="border-none shadow-2xl rounded-[2rem] overflow-hidden bg-white/60 dark:bg-slate-950/60 backdrop-blur-md min-w-0">
            <CardHeader className="bg-foreground py-5 sm:py-6 px-5 sm:px-6">
              <CardTitle className="text-lg flex items-center justify-between gap-3 text-background">
                <span className="flex items-center gap-3 min-w-0">
                  <span className="p-2 bg-background/10 rounded-xl border border-background/20 shrink-0">
                    <Receipt className="w-5 h-5 text-background" />
                  </span>
                  <span className="font-bold uppercase tracking-wider text-xs truncate">
                    Payment &amp; Order Summary
                  </span>
                </span>
                <Badge className="bg-background text-foreground border-none font-bold text-[10px] uppercase tracking-wider px-3 py-1 rounded-full shrink-0">
                  {order.status.replace(/_/g, " ")}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 sm:p-6 space-y-4 min-w-0">
              {/* Plain-English Payment & Settlement Card with Accordions */}
              <AdminPaymentSettlementCard
                sector={isServiceOrder ? "SERVICE" : "PRODUCT"}
                recipientLabel={
                  isServiceOrder
                    ? "Service Provider"
                    : isMixedOrder
                    ? "Seller / Provider"
                    : "Seller"
                }
                paymentMethod={order.paymentMethod}
                paymentStatus={order.paymentStatus}
                paidAt={order.paidAt}
                flotPaymentLink={order.flotPaymentLink}
                omTxnId={order.omTxnId}
                omOrderId={order.omOrderId}
                afriTxnId={order.afriTxnId}
                flotOrderId={order.flotOrderId}
                subtotalLabel={
                  isServiceOrder
                    ? "Service Subtotal"
                    : isMixedOrder
                    ? "Items & Services Subtotal"
                    : "Item Price Subtotal"
                }
                subtotal={order.subtotal}
                tax={order.tax}
                deliveryFee={order.shipping}
                deliveryBreakup={
                  !isServiceOrder && order.shipping > 0
                    ? {
                        weightFee: order.weightShippingFee ?? 0,
                        dimensionFee: order.dimensionShippingFee ?? 0,
                        regionFee: order.regionShippingFee ?? 0,
                        zoneLabel: deliveryZoneLabel,
                      }
                    : null
                }
                couponCode={order.couponCode}
                couponDiscount={order.couponDiscount}
                customerTotal={order.totalAmount}
                commissionBase={order.subtotal + order.tax}
                commissionRate={order.commissionRate}
                commissionAmount={order.commission}
                deliveryHandling={deliveryHandling}
                riderDeliveryAmount={order.deliveryBoyCharges}
                sellerDeliveryAmount={sellerDeliveryAmount}
                netPayout={order.sellerNetPayout}
                settlementStatus={aggregateSettlementStatus}
                payoutReference={aggregatePayoutReference}
              />

              {/* Customer & Merchant Info Accordion */}
              <AdminAccordionSection
                title="Customer &amp; Merchant Info"
                subtitle={`${order.customerName ?? "Customer"} • ${order.sellerStoreName ?? "Store"}`}
                icon={<User className="w-4 h-4" />}
                defaultOpen={true}
              >
                <div className="space-y-4 pt-2 min-w-0">
                  <div className="flex justify-between items-start gap-2">
                    <div className="space-y-0.5 min-w-0 flex-1">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Customer
                      </p>
                      <p className="font-bold text-sm text-foreground truncate">
                        {order.customerName ?? "Anonymous"}
                      </p>
                      {order.customerEmail && (
                        <p className="text-[11px] text-muted-foreground break-all">
                          {order.customerEmail}
                        </p>
                      )}
                      {order.customerPhone && (
                        <p className="text-[11px] font-semibold text-primary">
                          {order.customerPhoneCountryCode
                            ? `(+${order.customerPhoneCountryCode.replace(/\D/g, "")}) `
                            : ""}
                          {order.customerPhone}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="h-px bg-muted/30" />

                  <div className="flex justify-between items-start gap-2">
                    <div className="space-y-0.5 min-w-0 flex-1">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {isServiceOrder ? "Service Provider" : "Merchant Store"}
                      </p>
                      <p className="font-bold text-sm text-foreground truncate flex items-center gap-1.5">
                        <Store className="w-3.5 h-3.5 text-primary shrink-0" />
                        {order.sellerStoreName ?? "Multi-Store / Private Label"}
                      </p>
                    </div>
                  </div>
                </div>
              </AdminAccordionSection>

              {/* Shipping / Service Location Accordion */}
              <AdminAccordionSection
                title={isServiceOrder ? "Service Location" : "Shipping Destination"}
                subtitle={
                  order.shippingCity
                    ? `${order.shippingFullName ?? ""} • ${order.shippingCity}`
                    : order.shippingFullName ?? "Address details"
                }
                icon={<MapPin className="w-4 h-4" />}
                defaultOpen={false}
              >
                {order.shippingFullName ? (
                  <div className="space-y-1.5 pt-2 text-xs sm:text-sm leading-relaxed min-w-0">
                    <p className="font-bold text-foreground truncate">{order.shippingFullName}</p>
                    {order.shippingPhone && (
                      <p className="font-semibold text-primary tabular-nums text-xs bg-primary/10 w-fit px-2.5 py-0.5 rounded-full">
                        {order.shippingPhone}
                      </p>
                    )}
                    <div className="pt-1 space-y-0.5 text-muted-foreground font-medium text-xs">
                      <p>{order.shippingAddressLine1}</p>
                      {order.shippingAddressLine2 && <p>{order.shippingAddressLine2}</p>}
                      <p className="text-foreground uppercase tracking-wider text-[11px] font-bold pt-0.5">
                        {order.shippingCity}, {order.shippingState} {order.shippingPostalCode}
                      </p>
                      {!isServiceOrder && (
                        <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 pt-0.5">
                          📍 {deliveryZoneLabel}
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs font-medium text-muted-foreground italic pt-2">
                    No address details provided
                  </p>
                )}
              </AdminAccordionSection>

              {/* Assigned Delivery Rider Card & Live GPS Map (Product orders / active rider) */}
              {(!isServiceOrder || (order.deliveryAssignments?.length ?? 0) > 0) && (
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
              )}
            </CardContent>
          </Card>

          {/* Store Breakup Redesign */}
          {order.sellerGroups.length > 0 && (
            <AdminAccordionSection
              title={isServiceOrder ? "Provider Payout Breakup" : "Store Payout Breakup"}
              subtitle={`${order.sellerGroups.length} seller(s) • Total Net ${formatCurrency(order.sellerNetPayout)}`}
              icon={<Store className="w-4 h-4" />}
              defaultOpen={true}
              className="border-none shadow-xl bg-background"
            >
              <div className="space-y-4 pt-2">
                {order.sellerGroups.map((group) => {
                  const groupGross = group.summary.subtotal + group.summary.tax
                  const groupSellerNet = Math.max(
                    0,
                    groupGross - group.summary.commission + (group.isSelfDelivery ? group.summary.shipping : 0)
                  )
                  const groupCommissionPct =
                    groupGross > 0
                      ? Math.round((group.summary.commission / groupGross) * 1000) / 10
                      : order.commissionRate

                  return (
                    <div
                      key={group.sellerId ?? `seller-${group.sellerStoreName ?? "unknown"}`}
                      className="rounded-xl bg-muted/10 border border-muted/20 p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-sm text-foreground">
                            {group.sellerStoreName ?? "Store"}
                          </p>
                          {group.payoutAccountSnapshot && (
                            <p className="text-[10px] text-muted-foreground mt-0.5 break-all">
                              {group.payoutAccountSnapshot}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Badge
                            variant="outline"
                            className="text-[9px] font-medium uppercase tracking-widest border-primary/20 bg-primary/5 text-primary"
                          >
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
                            <Badge
                              variant="outline"
                              className="text-slate-500 font-bold text-[9px] uppercase tracking-wider"
                            >
                              ESCROW HELD
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-medium text-muted-foreground">
                        <div className="bg-background/70 p-2.5 rounded-lg border border-muted/20">
                          <p className="uppercase tracking-wider mb-0.5 opacity-70">
                            {isServiceOrder ? "Service Value" : "Item Gross"}
                          </p>
                          <p className="text-foreground text-xs font-bold tabular-nums">
                            {formatCurrency(groupGross)}
                          </p>
                        </div>
                        <div className="bg-background/70 p-2.5 rounded-lg border border-muted/20">
                          <p className="uppercase tracking-wider mb-0.5 opacity-70">
                            Fee ({groupCommissionPct}%)
                          </p>
                          <p className="text-rose-600 text-xs font-bold tabular-nums">
                            -{formatCurrency(group.summary.commission)}
                          </p>
                        </div>
                        <div className="bg-background/70 p-2.5 rounded-lg border border-muted/20">
                          <p className="uppercase tracking-wider mb-0.5 opacity-70">
                            {group.isSelfDelivery ? "In-House Deliv." : "Rider Deliv."}
                          </p>
                          <p className="text-foreground text-xs font-medium tabular-nums">
                            {group.summary.shipping <= 0 ? (
                              <span className="text-emerald-600 font-bold">FREE</span>
                            ) : group.isSelfDelivery ? (
                              <span className="text-emerald-600 font-bold">
                                +{formatCurrency(group.summary.shipping)}
                              </span>
                            ) : (
                              formatCurrency(group.summary.shipping)
                            )}
                          </p>
                        </div>
                        <div className="bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/20">
                          <p className="uppercase tracking-wider mb-0.5 text-emerald-700 dark:text-emerald-300 font-bold">
                            Gets (Net)
                          </p>
                          <p className="text-emerald-700 dark:text-emerald-400 text-xs font-black tabular-nums">
                            {formatCurrency(groupSellerNet)}
                          </p>
                        </div>
                      </div>

                      <p className="text-[11px] text-muted-foreground bg-background/60 rounded-lg px-2.5 py-1.5 border border-muted/20">
                        <strong>{group.sellerStoreName ?? "Seller"}</strong> gets{" "}
                        <strong className="text-emerald-700 dark:text-emerald-300">
                          {formatCurrency(groupSellerNet)}
                        </strong>{" "}
                        ({formatCurrency(groupGross)} − {formatCurrency(group.summary.commission)}{" "}
                        [{groupCommissionPct}% commission]
                        {group.isSelfDelivery && group.summary.shipping > 0
                          ? ` + ${formatCurrency(group.summary.shipping)} self-delivery`
                          : group.summary.shipping > 0
                          ? `; ${formatCurrency(group.summary.shipping)} delivery goes to rider`
                          : ""}
                        ).
                      </p>

                      {group.payoutReference && (
                        <p className="text-[10px] text-emerald-600 font-mono font-bold">
                          Payout Ref: {group.payoutReference}
                        </p>
                      )}

                      {group.settlementStatus === "YET_TO_PAY" && group.sellerId && (
                        <Button
                          size="sm"
                          onClick={() => {
                            const sellerRem =
                              typeof group.sellerCurrentNetBalance === "number" &&
                              group.sellerCurrentNetBalance > 0
                                ? group.sellerCurrentNetBalance
                                : groupSellerNet
                            setDisburseModal({
                              isOpen: true,
                              sellerSector: group.sellerSector || "PRODUCT",
                              sellerId: group.sellerId!,
                              sellerName: group.sellerStoreName || "Store",
                              suggestedAmount: Math.min(groupSellerNet, sellerRem),
                              maxRemainingBalance: sellerRem,
                              payoutMethod: group.payoutMethod || undefined,
                              accountSnapshot: group.payoutAccountSnapshot || undefined,
                            })
                          }}
                          className="w-full text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex items-center justify-center gap-1.5 mt-2"
                        >
                          <Banknote className="w-3.5 h-3.5" /> Mark Payout Disbursed
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            </AdminAccordionSection>
          )}

          <AdminAccordionSection
            title="Payment Lifecycle Logs"
            subtitle="Gateway webhooks, retries &amp; audit trail"
            icon={<History className="w-4 h-4" />}
            defaultOpen={false}
            className="border-none shadow-xl bg-background"
          >
            <div className="pt-2">
              <PaymentLogsTimeline
                paymentSection="ORDER"
                entityId={order.id}
                searchFallback={order.orderNumber || order.id}
                title="Payment Lifecycle Logs"
                compact
              />
            </div>
          </AdminAccordionSection>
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
          maxRemainingBalance={disburseModal.maxRemainingBalance}
          defaultPayoutMethod={disburseModal.payoutMethod}
          defaultAccountSnapshot={disburseModal.accountSnapshot}
          orderId={order.id}
        />
      )}
    </div>
  )
}
