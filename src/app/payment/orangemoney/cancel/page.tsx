"use client"

import { Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { XCircle } from "lucide-react"
import { Button } from "@/ui/button"

function OrangeMoneyCancelContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const type = (searchParams.get("t") || "ord").toLowerCase()

  const backHref =
    type === "food"
      ? "/foods/checkout"
      : type === "htl"
      ? "/customer/hotel-bookings"
      : type === "ord"
      ? "/checkout"
      : "/"

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
      <div className="max-w-md w-full rounded-2xl bg-white border p-6 text-center space-y-4 shadow-sm">
        <XCircle className="w-10 h-10 mx-auto text-rose-500" />
        <h1 className="text-lg font-bold text-slate-900">Orange Money Payment Cancelled</h1>
        <p className="text-sm text-slate-500">
          Your payment was not completed. You can close this window and retry or pick another payment method.
        </p>
        <Button variant="outline" onClick={() => router.push(backHref)} className="w-full">
          Return
        </Button>
      </div>
    </div>
  )
}

export default function OrangeMoneyCancelPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <OrangeMoneyCancelContent />
    </Suspense>
  )
}
