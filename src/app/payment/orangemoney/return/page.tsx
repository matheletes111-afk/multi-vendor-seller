"use client"

import { Suspense, useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { CheckCircle2, Clock, Loader2 } from "lucide-react"
import { Button } from "@/ui/button"

function OrangeMoneyReturnContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const type = (searchParams.get("t") || "ord").toLowerCase()
  const id = searchParams.get("id") || ""
  const [status, setStatus] = useState<"checking" | "completed" | "pending">("checking")

  useEffect(() => {
    let active = true
    async function verify() {
      if (!id) {
        if (active) setStatus("pending")
        return
      }
      const endpoint =
        type === "ord"
          ? `/api/customer/orders/${encodeURIComponent(id)}/verify-payment?recheck=true`
          : type === "food"
          ? `/api/customer/foods/orders/${encodeURIComponent(id)}/verify-payment?recheck=true`
          : type === "htl"
          ? `/api/customer/hotel-bookings/${encodeURIComponent(id)}/verify-payment?recheck=true`
          : type === "ad"
          ? `/api/seller/ads/${encodeURIComponent(id)}/verify-payment?recheck=true`
          : `/api/seller/subscription/verify-payment?purchaseId=${encodeURIComponent(id)}&recheck=true`

      try {
        const res = await fetch(endpoint, { cache: "no-store" })
        const data = await res.json().catch(() => ({}))
        if (!active) return
        const isPaidConfirmed =
          type === "ad"
            ? Boolean(data?.paid || data?.paymentStatus === "COMPLETED")
            : type === "sub"
            ? Boolean(data?.isReady || data?.status === "ACTIVE" || data?.status === "QUEUED")
            : Boolean(
                data?.success ||
                  data?.paymentStatus === "COMPLETED" ||
                  data?.status === "CONFIRMED"
              )

        if (isPaidConfirmed) {
          setStatus("completed")
          if (type === "ord") {
            setTimeout(() => router.push(`/order-success?orderId=${encodeURIComponent(id)}`), 1200)
          }
          return
        }
      } catch {
        // Fallback to pending view so user/mobile WebView can check status
      }
      if (active) setStatus("pending")
    }
    verify()
    return () => {
      active = false
    }
  }, [id, type, router])

  const fallbackHref =
    type === "ord"
      ? id
        ? `/order-success?orderId=${encodeURIComponent(id)}`
        : "/customer/orders"
      : type === "food"
      ? "/customer/food-orders"
      : type === "htl"
      ? "/customer/hotel-bookings"
      : "/"

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
      <div className="max-w-md w-full rounded-2xl bg-white border p-6 text-center space-y-4 shadow-sm">
        {status === "checking" ? (
          <>
            <Loader2 className="w-10 h-10 mx-auto text-orange-500 animate-spin" />
            <h1 className="text-lg font-bold text-slate-900">Confirming Orange Money Payment...</h1>
            <p className="text-sm text-slate-500">
              Please wait a moment while we verify your payment status with Orange Money.
            </p>
          </>
        ) : status === "completed" ? (
          <>
            <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-600" />
            <h1 className="text-lg font-bold text-slate-900">Orange Money Payment Confirmed</h1>
            <p className="text-sm text-slate-500">
              Your payment succeeded. You can close this window or return to your order.
            </p>
            <Button onClick={() => router.push(fallbackHref)} className="w-full">
              Continue
            </Button>
          </>
        ) : (
          <>
            <Clock className="w-10 h-10 mx-auto text-amber-500" />
            <h1 className="text-lg font-bold text-slate-900">Payment Processing</h1>
            <p className="text-sm text-slate-500">
              We are waiting for final confirmation from Orange Money. Your original tab or app will update automatically.
            </p>
            <Button variant="outline" onClick={() => router.push(fallbackHref)} className="w-full">
              Back to Account
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export default function OrangeMoneyReturnPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <OrangeMoneyReturnContent />
    </Suspense>
  )
}
