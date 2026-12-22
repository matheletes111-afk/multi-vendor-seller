"use client"

import { useState, useEffect, useRef } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { Star, MapPin, CheckCircle2, User, Users, Coffee, Bed, ArrowLeft, Loader2, Calendar, Lock, AlertCircle, Building2, Banknote, CreditCard, ExternalLink, RefreshCw } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Card, CardContent } from "@/ui/card"
import { formatCurrency } from "@/lib/utils"
import { AvailableCoupons } from "@/components/coupons/available-coupons"
import {
  FloatMethodSelector,
  FloatPaymentInstructions,
  type FloatSubType,
} from "@/components/payments/float-payment-options"
import {
  OrangeMoneyCheckoutNotice,
  OrangeMoneyWaitingPanel,
} from "@/components/payments/orange-money-payment-options"
import {
  AfriMoneyPhoneField,
  useAfriMoneyPhone,
  validateAfriMoneyPhone,
} from "@/components/payments/afrimoney-phone-field"
import {
  AFRIMONEY_POLL_INTERVAL_MS,
  AFRIMONEY_POLL_MAX_ATTEMPTS,
  AFRIMONEY_POLL_TIMEOUT_SECONDS,
  formatPollingCountdown,
} from "@/components/payments/afrimoney-polling"

type Hotel = {
  id: string
  name: string
  address: string | null
  city: string | null
  state: string | null
  starRating: number
}

type Room = {
  id: string
  name: string
  description: string | null
  price: number
  capacityAdults: number
  capacityChildren: number
  amenities: any
  images: any
  totalRooms: number
  hotel: Hotel
}

export default function RoomBookingPage() {
  const { id } = useParams()
  const router = useRouter()
  const { data: session, status } = useSession()
  const [room, setRoom] = useState<Room | null>(null)
  const [loading, setLoading] = useState(true)

  // Booking fields
  const [checkIn, setCheckIn] = useState("")
  const [checkOut, setCheckOut] = useState("")
  const [guestName, setGuestName] = useState("")
  const [guestPhone, setGuestPhone] = useState("")
  const [numberOfRooms, setNumberOfRooms] = useState(1)
  const [adults, setAdults] = useState(2)
  const [children, setChildren] = useState(0)

  // Feedback states
  const [bookingLoading, setBookingLoading] = useState(false)
  const [bookingError, setBookingError] = useState<string | null>(null)
  const [bookingSuccess, setBookingSuccess] = useState<any>(null)

  const [paymentMethod, setPaymentMethod] = useState<"COD" | "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT">("AFRIMONEY")
  const {
    phone: afriPhone,
    setPhone: setAfriPhone,
    resetToSuggested: resetAfriPhone,
  } = useAfriMoneyPhone(guestPhone)
  const [waitingForAfriMoney, setWaitingForAfriMoney] = useState(false)
  const [afriPromptInfo, setAfriPromptInfo] = useState<{
    bookingId: string
    message: string
    bookingData?: any
  } | null>(null)
  const [afriPollingCountdown, setAfriPollingCountdown] = useState(AFRIMONEY_POLL_TIMEOUT_SECONDS)
  const [afriChecking, setAfriChecking] = useState(false)
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  const [flotSubType, setFlotSubType] = useState<FloatSubType>("card")
  const [waitingForFlot, setWaitingForFlot] = useState(false)
  const [flotPaymentInfo, setFlotPaymentInfo] = useState<{
    bookingId: string
    paymentLink: string | null
    ussdCode: string | null
    flotType: FloatSubType
    flotOrderId: string
  } | null>(null)
  const [flotPollingCountdown, setFlotPollingCountdown] = useState(300)
  const [checkingFlotStatus, setCheckingFlotStatus] = useState(false)
  const flotPollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  const [waitingForOrange, setWaitingForOrange] = useState(false)
  const [orangePaymentInfo, setOrangePaymentInfo] = useState<{
    bookingId: string
    paymentUrl: string
    omOrderId: string
  } | null>(null)
  const [checkingOrangeStatus, setCheckingOrangeStatus] = useState(false)
  const orangePollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current)
        pollIntervalRef.current = null
      }
      if (flotPollIntervalRef.current) {
        clearInterval(flotPollIntervalRef.current)
        flotPollIntervalRef.current = null
      }
      if (orangePollIntervalRef.current) {
        clearInterval(orangePollIntervalRef.current)
        orangePollIntervalRef.current = null
      }
    }
  }, [])

  const handleCancelOrange = async (bookingIdToCancel?: string) => {
    if (orangePollIntervalRef.current) {
      clearInterval(orangePollIntervalRef.current)
      orangePollIntervalRef.current = null
    }
    const targetId = bookingIdToCancel || orangePaymentInfo?.bookingId
    if (targetId) {
      try {
        const cancelRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          await handleManualCheckOrange()
          return
        }
      } catch (err) {
        console.warn("Error cancelling pending hotel booking on Orange Money cancel:", err)
      }
    }
    setWaitingForOrange(false)
    setBookingLoading(false)
  }

  const handleManualCheckOrange = async () => {
    if (!orangePaymentInfo) return
    setCheckingOrangeStatus(true)
    try {
      const res = await fetch(
        `/api/customer/hotel-bookings/${encodeURIComponent(orangePaymentInfo.bookingId)}/verify-payment?recheck=true`
      )
      const data = await res.json()
      if (data.success || data.paymentStatus === "COMPLETED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        setWaitingForOrange(false)
        setBookingSuccess(
          data.data || {
            id: orangePaymentInfo.bookingId,
            totalPrice: finalPrice,
            subtotal: calculatedTotalPrice,
            couponDiscount: appliedCoupon?.discountAmount ?? 0,
            couponCode: appliedCoupon?.code ?? null,
            paymentMethod: "ORANGE_MONEY",
            omOrderId: orangePaymentInfo.omOrderId,
            checkIn,
            checkOut,
          }
        )
      } else if (data.paymentStatus === "FAILED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        setWaitingForOrange(false)
        setBookingLoading(false)
        setBookingError("Orange Money payment was declined or cancelled. You may retry or choose another payment method.")
      }
    } catch (err) {
      console.warn("Manual Orange Money hotel status error:", err)
    } finally {
      setCheckingOrangeStatus(false)
    }
  }

  const handleCancelFlot = async (bookingIdToCancel?: string) => {
    if (flotPollIntervalRef.current) {
      clearInterval(flotPollIntervalRef.current)
      flotPollIntervalRef.current = null
    }
    setWaitingForFlot(false)
    setBookingLoading(false)
    const targetId = bookingIdToCancel || flotPaymentInfo?.bookingId
    if (targetId) {
      try {
        await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
      } catch (err) {
        console.warn("Error cancelling pending hotel booking on Float cancel:", err)
      }
    }
  }

  const handleManualCheckFlot = async () => {
    if (!flotPaymentInfo) return
    setCheckingFlotStatus(true)
    try {
      const res = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(flotPaymentInfo.bookingId)}/verify-payment`)
      const data = await res.json()
      if (data.success || data.paymentStatus === "COMPLETED") {
        if (flotPollIntervalRef.current) {
          clearInterval(flotPollIntervalRef.current)
          flotPollIntervalRef.current = null
        }
        setWaitingForFlot(false)
        setBookingSuccess(data.data || {
          id: flotPaymentInfo.bookingId,
          totalPrice: finalPrice,
          subtotal: calculatedTotalPrice,
          couponDiscount: appliedCoupon?.discountAmount ?? 0,
          couponCode: appliedCoupon?.code ?? null,
          paymentMethod: "FLOAT",
          flotOrderId: flotPaymentInfo.flotOrderId,
          checkIn: checkIn,
          checkOut: checkOut,
        })
      } else if (data.paymentStatus === "FAILED") {
        if (flotPollIntervalRef.current) {
          clearInterval(flotPollIntervalRef.current)
          flotPollIntervalRef.current = null
        }
        setWaitingForFlot(false)
        setBookingLoading(false)
        setBookingError("Float card payment was declined or failed. You may retry or choose another payment method.")
      }
    } catch (err) {
      console.warn("Manual check error:", err)
    } finally {
      setCheckingFlotStatus(false)
    }
  }

  const handleCancelAfriMoney = async (bookingIdToCancel?: string, fallbackBookingData?: any): Promise<boolean> => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current)
      pollIntervalRef.current = null
    }
    const targetId = bookingIdToCancel || afriPromptInfo?.bookingId
    if (targetId) {
      try {
        const cancelRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        // Guard against race where webhook/callback completed payment just before cancel/timeout ran
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          setWaitingForAfriMoney(false)
          setBookingLoading(false)
          setBookingSuccess(fallbackBookingData || afriPromptInfo?.bookingData || { id: targetId })
          return true
        }
      } catch (err) {
        console.warn("Error cancelling pending hotel booking:", err)
      }
    }
    setWaitingForAfriMoney(false)
    setBookingLoading(false)
    return false
  }

  const handleCheckAfriStatus = async (bookingId?: string) => {
    const targetId = bookingId || afriPromptInfo?.bookingId
    if (!targetId) return
    setAfriChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        setWaitingForAfriMoney(false)
        setBookingLoading(false)
        setBookingSuccess(verifyData.data || afriPromptInfo?.bookingData || { id: targetId })
      } else if (verifyData.paymentStatus === "FAILED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        setWaitingForAfriMoney(false)
        setBookingLoading(false)
        setBookingError("AfriMoney payment was declined or failed. Please try again or choose another payment method.")
      }
    } catch (err) {
      console.warn("Hotel AfriMoney status check error:", err)
    } finally {
      setAfriChecking(false)
    }
  }

  const [couponCode, setCouponCode] = useState("")
  const [appliedCoupon, setAppliedCoupon] = useState<any | null>(null)
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState<string | null>(null)

  const isLoggedIn = status === "authenticated" && !!session?.user

  useEffect(() => {
    const fetchRoomDetails = async () => {
      try {
        const res = await fetch(`/api/hotels/rooms/${id}`)
        const data = await res.json()
        if (data.success) {
          setRoom(data.data)
        }
      } catch (error) {
        console.error("Failed to load room details:", error)
      } finally {
        setLoading(false)
      }
    }
    if (id) fetchRoomDetails()
  }, [id])

  // Pre-fill user name if logged in
  useEffect(() => {
    if (isLoggedIn && session?.user?.name) {
      setGuestName(session.user.name)
    }
  }, [isLoggedIn, session])

  if (loading) {
    return (
      <div className="container mx-auto px-4 py-24 text-center max-w-7xl">
        <Loader2 className="h-8 w-8 text-emerald-600 animate-spin mx-auto mb-4" />
        <p className="text-slate-400 font-semibold text-sm">Loading suite configurations...</p>
      </div>
    )
  }

  if (!room) {
    return (
      <div className="container mx-auto px-4 py-24 text-center max-w-7xl">
        <AlertCircle className="h-12 w-12 text-rose-500 mx-auto mb-4" />
        <h3 className="text-lg font-bold text-slate-800">Room Configuration Not Found</h3>
        <p className="text-slate-500 text-sm mt-1">This room package is no longer available.</p>
        <Link href="/hotels" className="inline-block mt-6">
          <Button className="bg-slate-900 text-white rounded-xl">Back to Stays</Button>
        </Link>
      </div>
    )
  }

  const roomImages = Array.isArray(room.images) ? room.images : []
  const mainImage = roomImages[0] || "/images/placeholder-room.jpg"
  const roomAmenities = Array.isArray(room.amenities) ? room.amenities : []

  // Dynamic price calculations
  let totalNights = 0
  let calculatedTotalPrice = 0
  let couponDiscount = 0
  let finalPrice = 0

  if (checkIn && checkOut) {
    const d1 = new Date(checkIn)
    const d2 = new Date(checkOut)
    d1.setHours(0,0,0,0)
    d2.setHours(0,0,0,0)
    const diffTime = d2.getTime() - d1.getTime()
    if (diffTime > 0) {
      totalNights = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
      calculatedTotalPrice = totalNights * room.price * numberOfRooms
      if (appliedCoupon) {
        couponDiscount = appliedCoupon.discountAmount
      }
      finalPrice = Math.max(0, calculatedTotalPrice - couponDiscount)
    }
  }

  const handleApplyCoupon = async (codeToApply?: string) => {
    const targetCode = (codeToApply ?? couponCode).trim()
    if (!targetCode) return
    setCouponCode(targetCode)
    setCouponLoading(true)
    setCouponError(null)
    try {
      const res = await fetch("/api/customer/coupons/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: targetCode,
          type: "HOTEL",
          subtotal: calculatedTotalPrice,
          items: []
        })
      })
      const data = await res.json()
      if (res.ok && data.success) {
        setAppliedCoupon(data.data)
        setCouponError(null)
      } else {
        setCouponError(data.error || "Failed to apply coupon")
        setAppliedCoupon(null)
      }
    } catch {
      setCouponError("Network error applying coupon")
      setAppliedCoupon(null)
    } finally {
      setCouponLoading(false)
    }
  }

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null)
    setCouponCode("")
    setCouponError(null)
  }

  const handleBookingSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isLoggedIn) return
    if (!room) return

    if (paymentMethod === "AFRIMONEY") {
      const afriValidationError = validateAfriMoneyPhone(afriPhone)
      if (afriValidationError) {
        setBookingError(afriValidationError)
        return
      }
    }

    setBookingLoading(true)
    setBookingError(null)

    try {
      const res = await fetch(`/api/hotels/rooms/${room.id}/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checkIn,
          checkOut,
          numberOfRooms,
          guestName,
          guestPhone,
          adults,
          children,
          couponCode: appliedCoupon ? appliedCoupon.code : undefined,
          paymentMethod,
          flotPaymentType: paymentMethod === "FLOAT" ? flotSubType : undefined,
          payerMsisdn: paymentMethod === "AFRIMONEY" ? afriPhone.trim() : undefined,
        })
      })

      const data = await res.json()
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Room booking failed.")
      }

      if (paymentMethod === "AFRIMONEY" && data.ussdPromptSent) {
        setWaitingForAfriMoney(true)
        setAfriPromptInfo({
          bookingId: data.data.id,
          message: data.promptMessage || "A USSD payment prompt has been sent to your phone. Please check your screen and enter your PIN.",
          bookingData: data.data,
        })
        setAfriPollingCountdown(AFRIMONEY_POLL_TIMEOUT_SECONDS)

        const bookingId = data.data.id
        let attempts = 0
        const maxAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS // 100 * 3s = 300s (5 minutes)
        if (pollIntervalRef.current) clearInterval(pollIntervalRef.current)
        pollIntervalRef.current = setInterval(async () => {
          attempts++
          setAfriPollingCountdown((prev) =>
            Math.max(0, prev - AFRIMONEY_POLL_INTERVAL_MS / 1000)
          )
          try {
            const verifyRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(bookingId)}/verify-payment`)
            const verifyData = await verifyRes.json()
            if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
              if (pollIntervalRef.current) {
                clearInterval(pollIntervalRef.current)
                pollIntervalRef.current = null
              }
              setWaitingForAfriMoney(false)
              setBookingLoading(false)
              setBookingSuccess(verifyData.data || data.data)
              return
            } else if (verifyData.paymentStatus === "FAILED") {
              if (pollIntervalRef.current) {
                clearInterval(pollIntervalRef.current)
                pollIntervalRef.current = null
              }
              setWaitingForAfriMoney(false)
              setBookingLoading(false)
              setBookingError("AfriMoney payment was declined or failed. Please try again or choose another payment method.")
              return
            }
          } catch (err) {
            console.warn("Hotel booking payment verification error:", err)
          }

          if (attempts >= maxAttempts) {
            if (pollIntervalRef.current) {
              clearInterval(pollIntervalRef.current)
              pollIntervalRef.current = null
            }
            const alreadyCompleted = await handleCancelAfriMoney(bookingId, data.data)
            if (!alreadyCompleted) {
              setBookingError("AfriMoney payment prompt timed out after 5 minutes. Please try again or choose another payment method.")
            }
          }
        }, AFRIMONEY_POLL_INTERVAL_MS)
        return
      }

      const nextLink = data.flotPaymentLink || null
      const nextCode = data.flotCode || data.ussdCode || null
      const nextType: FloatSubType = data.flotPaymentType || flotSubType
      if (paymentMethod === "FLOAT" && (nextLink || nextCode)) {
        setWaitingForFlot(true)
        setFlotPaymentInfo({
          bookingId: data.data.id,
          paymentLink: nextLink,
          ussdCode: nextCode,
          flotType: nextType,
          flotOrderId: data.flotOrderId || `HOTEL_${data.data.id}`,
        })
        setFlotPollingCountdown(300)

        if (nextType === "card" && nextLink && /^https?:\/\//i.test(nextLink)) {
          try {
            window.open(nextLink, "_blank", "noopener,noreferrer")
          } catch (popupErr) {
            console.warn("Could not auto-open Float payment portal:", popupErr)
          }
        }

        const bookingId = data.data.id
        let flotAttempts = 0
        const maxFlotAttempts = 100 // 100 * 3s = 300s
        if (flotPollIntervalRef.current) clearInterval(flotPollIntervalRef.current)
        flotPollIntervalRef.current = setInterval(async () => {
          flotAttempts++
          setFlotPollingCountdown((prev) => Math.max(0, prev - 3))
          try {
            const verifyRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(bookingId)}/verify-payment`)
            const verifyData = await verifyRes.json()
            if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
              if (flotPollIntervalRef.current) {
                clearInterval(flotPollIntervalRef.current)
                flotPollIntervalRef.current = null
              }
              setWaitingForFlot(false)
              setBookingSuccess(verifyData.data || data.data || {
                id: bookingId,
                totalPrice: finalPrice,
                subtotal: calculatedTotalPrice,
                couponDiscount: appliedCoupon?.discountAmount ?? 0,
                couponCode: appliedCoupon?.code ?? null,
                paymentMethod: "FLOAT",
                flotOrderId: data.flotOrderId,
                checkIn: checkIn,
                checkOut: checkOut,
              })
              return
            } else if (verifyData.paymentStatus === "FAILED") {
              if (flotPollIntervalRef.current) {
                clearInterval(flotPollIntervalRef.current)
                flotPollIntervalRef.current = null
              }
              setWaitingForFlot(false)
              setBookingLoading(false)
              setBookingError("Float card payment was declined or failed. You may retry or choose another payment method.")
              return
            }
          } catch (err) {
            console.warn("Hotel booking Float verification error:", err)
          }

          if (flotAttempts >= maxFlotAttempts) {
            if (flotPollIntervalRef.current) {
              clearInterval(flotPollIntervalRef.current)
              flotPollIntervalRef.current = null
            }
            setWaitingForFlot(false)
            setBookingLoading(false)
            setBookingError("Float card payment session timed out. If you completed payment, your booking will be confirmed shortly.")
            fetch(`/api/customer/hotel-bookings/${encodeURIComponent(bookingId)}/cancel-pending`, {
              method: "POST",
            }).catch(() => null)
          }
        }, 3000)
        return
      }

      if (paymentMethod === "ORANGE_MONEY" && data.omPaymentUrl) {
        setWaitingForOrange(true)
        setOrangePaymentInfo({
          bookingId: data.data.id,
          paymentUrl: data.omPaymentUrl,
          omOrderId: data.omOrderId || `HTL_${data.data.id}`,
        })
        try {
          window.open(data.omPaymentUrl, "_blank", "noopener,noreferrer")
        } catch {
          // Popup blocked; modal button lets user open
        }

        const bookingId = data.data.id
        let omAttempts = 0
        const maxOmAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS
        if (orangePollIntervalRef.current) clearInterval(orangePollIntervalRef.current)
        orangePollIntervalRef.current = setInterval(async () => {
          omAttempts++
          try {
            const verifyRes = await fetch(`/api/customer/hotel-bookings/${encodeURIComponent(bookingId)}/verify-payment`)
            const verifyData = await verifyRes.json()
            if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
              if (orangePollIntervalRef.current) {
                clearInterval(orangePollIntervalRef.current)
                orangePollIntervalRef.current = null
              }
              setWaitingForOrange(false)
              setBookingSuccess(
                verifyData.data ||
                  data.data || {
                    id: bookingId,
                    totalPrice: finalPrice,
                    subtotal: calculatedTotalPrice,
                    couponDiscount: appliedCoupon?.discountAmount ?? 0,
                    couponCode: appliedCoupon?.code ?? null,
                    paymentMethod: "ORANGE_MONEY",
                    omOrderId: data.omOrderId,
                    checkIn,
                    checkOut,
                  }
              )
              return
            } else if (verifyData.paymentStatus === "FAILED") {
              if (orangePollIntervalRef.current) {
                clearInterval(orangePollIntervalRef.current)
                orangePollIntervalRef.current = null
              }
              setWaitingForOrange(false)
              setBookingLoading(false)
              setBookingError("Orange Money payment failed or was cancelled. You may retry or choose another payment method.")
              return
            }
          } catch (err) {
            console.warn("Hotel booking Orange Money verification error:", err)
          }

          if (omAttempts >= maxOmAttempts) {
            if (orangePollIntervalRef.current) {
              clearInterval(orangePollIntervalRef.current)
              orangePollIntervalRef.current = null
            }
            setWaitingForOrange(false)
            setBookingLoading(false)
            setBookingError("Orange Money payment verification timed out. If you paid, click My Bookings to confirm.")
          }
        }, AFRIMONEY_POLL_INTERVAL_MS)
        return
      }

      setBookingSuccess(data.data)
    } catch (err: any) {
      setBookingError(err.message || "An unexpected error occurred during your booking.")
    } finally {
      if (paymentMethod !== "AFRIMONEY" && paymentMethod !== "FLOAT" && paymentMethod !== "ORANGE_MONEY") {
        setBookingLoading(false)
      }
    }
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl space-y-8 animate-in fade-in duration-500">
      {/* Back link */}
      <Link href={`/hotels/${room.hotel.id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-slate-500 hover:text-emerald-600 transition-colors">
        <ArrowLeft className="h-4 w-4" /> Back to Hotel Stays
      </Link>

      {bookingSuccess ? (
        /* Success screen wrapper */
        <div className="max-w-2xl mx-auto bg-white border border-slate-100 rounded-3xl p-8 sm:p-12 text-center shadow-lg space-y-6">
          <div className="h-16 w-16 bg-emerald-50 rounded-full flex items-center justify-center mx-auto text-emerald-600 border border-emerald-100">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900">Booking Confirmed!</h2>
            <p className="text-slate-500 font-medium">Your stay at <span className="font-bold text-slate-700">{room.hotel.name}</span> has been confirmed.</p>
          </div>

          <div className="bg-slate-50 border border-slate-100 rounded-2xl p-6 text-left space-y-4 text-sm font-medium text-slate-600">
            <div className="flex justify-between border-b border-slate-100 pb-3">
              <span>Booking reference ID:</span>
              <span className="font-bold text-slate-900 truncate max-w-xs">{bookingSuccess.id}</span>
            </div>
            <div className="flex justify-between border-b border-slate-100 pb-3">
              <span>Suite / Category:</span>
              <span className="font-bold text-slate-900">{room.name}</span>
            </div>
            <div className="grid grid-cols-2 gap-4 border-b border-slate-100 pb-3">
              <div>
                <span className="text-xs text-slate-400 block font-bold uppercase tracking-wider">Check-in</span>
                <span className="font-bold text-slate-900 text-base mt-0.5 block">
                  {bookingSuccess.checkIn && !isNaN(new Date(bookingSuccess.checkIn).getTime())
                    ? new Date(bookingSuccess.checkIn).toLocaleDateString()
                    : checkIn ? new Date(checkIn).toLocaleDateString() : "Confirmed"}
                </span>
              </div>
              <div>
                <span className="text-xs text-slate-400 block font-bold uppercase tracking-wider">Check-out</span>
                <span className="font-bold text-slate-900 text-base mt-0.5 block">
                  {bookingSuccess.checkOut && !isNaN(new Date(bookingSuccess.checkOut).getTime())
                    ? new Date(bookingSuccess.checkOut).toLocaleDateString()
                    : checkOut ? new Date(checkOut).toLocaleDateString() : "Confirmed"}
                </span>
              </div>
            </div>

            <div className="flex justify-between border-b border-slate-100 pb-3">
              <span>Payment Method:</span>
              <div>
                {bookingSuccess.paymentMethod === "FLOAT" || bookingSuccess.flotOrderId ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-800 border border-blue-200">
                    💳 Float (Card / Online)
                  </span>
                ) : bookingSuccess.paymentMethod === "ORANGE_MONEY" || bookingSuccess.omOrderId || bookingSuccess.omTxnId ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-orange-50 text-orange-800 border border-orange-200">
                    🟠 Orange Money
                  </span>
                ) : bookingSuccess.paymentMethod === "AFRIMONEY" || bookingSuccess.afriTxnId ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                    📱 AfriMoney
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                    💵 Pay on Arrival
                  </span>
                )}
              </div>
            </div>

            {(bookingSuccess.flotOrderId || bookingSuccess.afriTxnId || bookingSuccess.omTxnId || bookingSuccess.omOrderId) && (
              <div className="flex justify-between border-b border-slate-100 pb-3 text-xs">
                <span>Transaction Ref ID:</span>
                <span className="font-mono font-semibold text-slate-800 truncate max-w-xs">
                  {bookingSuccess.flotOrderId || bookingSuccess.afriTxnId || bookingSuccess.omTxnId || bookingSuccess.omOrderId}
                </span>
              </div>
            )}

            {bookingSuccess.subtotal != null && bookingSuccess.couponDiscount && Number(bookingSuccess.couponDiscount) > 0 ? (
              <>
                <div className="flex justify-between text-xs">
                  <span>Room Subtotal:</span>
                  <span>{formatCurrency(Number(bookingSuccess.subtotal))}</span>
                </div>
                <div className="flex justify-between text-xs text-emerald-600 border-b border-slate-100 pb-3">
                  <span>Coupon Discount {bookingSuccess.couponCode ? `(${bookingSuccess.couponCode})` : ""}:</span>
                  <span>-{formatCurrency(Number(bookingSuccess.couponDiscount))}</span>
                </div>
              </>
            ) : null}

            <div className="flex justify-between">
              <span>Total Price Paid:</span>
              <span className="font-black text-emerald-600 text-lg">{formatCurrency(bookingSuccess.totalPrice)}</span>
            </div>
          </div>

          <div className="pt-4 flex gap-4 justify-center">
            <Link href="/hotels">
              <Button className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold h-11 px-6">Explore Other Stays</Button>
            </Link>
          </div>
        </div>
      ) : (
        /* Booking flow split page */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Room photos, description, and details */}
          <div className="lg:col-span-2 space-y-6">
            {/* Gallery placeholder images */}
            <div className="grid grid-cols-4 gap-4">
              <div className="col-span-4 relative aspect-[16/9] rounded-[2rem] overflow-hidden bg-slate-100 shadow-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={mainImage} alt={room.name} className="object-cover h-full w-full" />
              </div>
              {roomImages.slice(1, 5).map((imgUrl, index) => (
                <div key={index} className="aspect-[4/3] rounded-2xl overflow-hidden bg-slate-100 border border-slate-50">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={imgUrl} alt={`${room.name} gallery ${index + 1}`} className="object-cover h-full w-full" />
                </div>
              ))}
            </div>

            {/* Room description */}
            <div className="bg-white border border-slate-100 rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
              <div className="space-y-2">
                <h1 className="text-2xl sm:text-3xl font-black text-slate-900 leading-tight">{room.name}</h1>
                {room.hotel?.name && (
                  <div className="flex items-center gap-1.5 text-xs text-slate-600">
                    <span>At</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-950 bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200/80 text-xs shadow-2xs">
                      <Building2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      {room.hotel.name}
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-1.5 text-slate-500 text-sm font-medium">
                  <MapPin className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>{room.hotel.address}, {room.hotel.city}</span>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 py-4 border-y border-slate-50 text-slate-600 text-sm font-semibold">
                <div className="flex items-center gap-1.5">
                  <Bed className="h-4.5 w-4.5 text-emerald-600" />
                  <span>{room.capacityAdults} Adults</span>
                </div>
                {room.capacityChildren > 0 && (
                  <div className="flex items-center gap-1.5">
                    <Users className="h-4.5 w-4.5 text-emerald-600" />
                    <span>{room.capacityChildren} Children</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <Building2 className="h-4.5 w-4.5 text-emerald-600" />
                  <span>{room.totalRooms} Rooms Available</span>
                </div>
              </div>

              <div className="space-y-3">
                <h2 className="text-lg font-black text-slate-900">Suite Configurations & Amenities</h2>
                <p className="text-slate-600 font-medium leading-relaxed">{room.description}</p>
              </div>

              {/* Room amenities details */}
              {roomAmenities.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-4 border-t border-slate-50">
                  {roomAmenities.map((amenity, index) => (
                    <div key={index} className="flex items-center gap-2 text-slate-600 text-sm font-semibold">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span>{amenity}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right booking sidebar */}
          <div className="lg:col-span-1">
            <Card className="rounded-[2.5rem] border-none shadow-xl bg-white overflow-hidden sticky top-24">
              <CardContent className="p-6 sm:p-8 space-y-6">
                <div>
                  <h3 className="text-xl font-black text-slate-900">Book Suite</h3>
                  <p className="text-slate-500 font-medium text-xs mt-1">Check availability and calculate price dynamically.</p>
                </div>

                {isLoggedIn && session?.user?.role !== "CUSTOMER" ? (
                  <div className="space-y-6">
                    <div className="bg-slate-100 border border-slate-200 text-slate-800 p-5 rounded-2xl flex items-start gap-3 text-sm font-semibold leading-relaxed">
                      <Lock className="h-5 w-5 shrink-0 text-slate-500 mt-0.5" />
                      <div>
                        <p className="font-extrabold text-slate-900">Customer Account Required</p>
                        <p className="mt-1 text-xs text-slate-600 font-medium">Only customer accounts can book stays. Sign in as a customer or sign out to book.</p>
                      </div>
                    </div>
                  </div>
                ) : !isLoggedIn ? (
                  /* Guest User Form Block Warning */
                  <div className="space-y-6">
                    <div className="bg-amber-50 border border-amber-100 text-amber-800 p-5 rounded-2xl flex items-start gap-3 text-sm font-semibold leading-relaxed">
                      <Lock className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" />
                      <div>
                        <p className="font-extrabold text-amber-900">Sign In Required</p>
                        <p className="mt-1 text-xs text-amber-800 font-medium">To keep escrow transactions secure, users must sign in to request room bookings.</p>
                      </div>
                    </div>

                    <Link href={`/customer/login?callbackUrl=/hotels/rooms/${room.id}`} className="block">
                      <Button className="w-full h-12 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold uppercase tracking-wider text-xs shadow-md shadow-emerald-500/10">
                        Sign In to Request Room
                      </Button>
                    </Link>
                  </div>
                ) : (
                  /* Logged-in Booking Form Block */
                  <form onSubmit={handleBookingSubmit} className="space-y-5">
                    {bookingError && (
                      <div className="bg-rose-50 border border-rose-100 text-rose-800 px-4 py-3 rounded-2xl flex items-center gap-2 text-xs font-semibold leading-relaxed">
                        <AlertCircle className="h-4.5 w-4.5 text-rose-700 shrink-0" />
                        <span>{bookingError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Check-in</label>
                        <div className="relative">
                          <Input
                            type="date"
                            required
                            value={checkIn}
                            onChange={(e) => setCheckIn(e.target.value)}
                            min={new Date().toISOString().split("T")[0]}
                            className="h-11 rounded-xl pr-3 pl-3 border-slate-200 bg-slate-50 focus-visible:ring-emerald-500/20 text-slate-800 font-semibold text-sm"
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Check-out</label>
                        <div className="relative">
                          <Input
                            type="date"
                            required
                            value={checkOut}
                            onChange={(e) => setCheckOut(e.target.value)}
                            min={checkIn || new Date().toISOString().split("T")[0]}
                            className="h-11 rounded-xl pr-3 pl-3 border-slate-200 bg-slate-50 focus-visible:ring-emerald-500/20 text-slate-800 font-semibold text-sm"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Rooms Needed</label>
                      <select
                        value={numberOfRooms}
                        onChange={(e) => setNumberOfRooms(parseInt(e.target.value))}
                        className="w-full h-11 border border-slate-200 rounded-xl px-3 text-slate-800 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 text-sm font-semibold"
                      >
                        {Array.from({ length: room.totalRooms }).map((_, i) => (
                          <option key={i + 1} value={i + 1}>{i + 1} Room{i > 0 ? "s" : ""}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Primary Guest Name</label>
                      <Input
                        type="text"
                        required
                        placeholder="John Doe"
                        value={guestName}
                        onChange={(e) => setGuestName(e.target.value)}
                        className="h-11 rounded-xl border-slate-200 bg-slate-50 focus-visible:ring-emerald-500/20 text-slate-800 font-semibold text-sm"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Phone Number</label>
                      <Input
                        type="tel"
                        required
                        placeholder="e.g. +23288123456 or 088994462"
                        value={guestPhone}
                        onChange={(e) => setGuestPhone(e.target.value)}
                        className="h-11 rounded-xl border-slate-200 bg-slate-50 focus-visible:ring-emerald-500/20 text-slate-800 font-semibold text-sm"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Adults</label>
                        <select
                          value={adults}
                          onChange={(e) => setAdults(parseInt(e.target.value))}
                          className="w-full h-11 border border-slate-200 rounded-xl px-3 text-slate-800 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 text-sm font-semibold"
                        >
                          {[1, 2, 3, 4, 5, 6].map((a) => (
                            <option key={a} value={a}>{a}</option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Children</label>
                        <select
                          value={children}
                          onChange={(e) => setChildren(parseInt(e.target.value))}
                          className="w-full h-11 border border-slate-200 rounded-xl px-3 text-slate-800 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 text-sm font-semibold"
                        >
                          {[0, 1, 2, 3, 4].map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {totalNights > 0 && (
                      <div className="space-y-4">
                        {/* Coupon Promo Block */}
                        <div className="border-t border-slate-100 pt-3">
                          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Promo Code</label>
                          <div className="flex gap-2">
                            <Input
                              placeholder="Enter coupon"
                              value={couponCode}
                              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                              disabled={couponLoading || !!appliedCoupon}
                              className="h-9 text-xs rounded-xl bg-slate-50 border-slate-200"
                            />
                            {appliedCoupon ? (
                              <Button type="button" variant="outline" onClick={handleRemoveCoupon} className="h-9 text-xs rounded-xl text-rose-600 border-rose-200 hover:bg-rose-50">
                                Remove
                              </Button>
                            ) : (
                              <Button type="button" disabled={couponLoading || !couponCode.trim()} onClick={() => handleApplyCoupon()} className="h-9 text-xs rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white">
                                {couponLoading ? "..." : "Apply"}
                              </Button>
                            )}
                          </div>
                          {couponError && (
                            <p className="mt-1 text-[11px] text-rose-600 font-semibold">{couponError}</p>
                          )}
                          {appliedCoupon && (
                            <p className="mt-1 text-[11px] text-emerald-600 font-bold">
                              Saved {formatCurrency(appliedCoupon.discountAmount)}!
                            </p>
                          )}
                          <AvailableCoupons
                            type="HOTEL"
                            subtotal={calculatedTotalPrice}
                            onApplyCoupon={(code) => handleApplyCoupon(code)}
                            appliedCode={appliedCoupon?.code}
                            loading={couponLoading}
                          />
                        </div>

                        <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4 text-xs font-semibold text-slate-600 space-y-2">
                          <div className="flex justify-between">
                            <span>Price Per Night:</span>
                            <span className="font-bold text-slate-900">{formatCurrency(room.price)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Nights of Stay:</span>
                            <span className="font-bold text-slate-900">{totalNights} Night{totalNights > 1 ? "s" : ""}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Number of Rooms:</span>
                            <span className="font-bold text-slate-900">{numberOfRooms} Room{numberOfRooms > 1 ? "s" : ""}</span>
                          </div>
                          {appliedCoupon && (
                            <div className="flex justify-between text-emerald-600 font-bold">
                              <span>Coupon Discount ({appliedCoupon.code}):</span>
                              <span>-{formatCurrency(couponDiscount)}</span>
                            </div>
                          )}
                          <div className="flex justify-between border-t border-slate-100 pt-2 text-sm">
                            <span>Total Price:</span>
                            <span className="font-black text-emerald-600 text-base">{formatCurrency(finalPrice)}</span>
                          </div>
                        </div>

                        {/* Payment Method Selector */}
                        <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4 text-xs space-y-2">
                          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Payment Method</label>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setPaymentMethod("COD")}
                              className={`hidden items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                                paymentMethod === "COD"
                                  ? "border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-400/40"
                                  : "border-slate-200 bg-white hover:bg-slate-50"
                              }`}
                            >
                              <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "COD" ? "border-emerald-600 bg-emerald-600" : "border-slate-300"}`}>
                                {paymentMethod === "COD" && <div className="w-1 h-1 rounded-full bg-white" />}
                              </div>
                              <div>
                                <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                                  <Banknote className="h-3 w-3 text-slate-500" /> Pay on Arrival
                                </p>
                                <p className="text-[9px] text-slate-500">Pay at the Hotel</p>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPaymentMethod("AFRIMONEY")}
                              className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                                paymentMethod === "AFRIMONEY"
                                  ? "border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-400/40"
                                  : "border-slate-200 bg-white hover:bg-slate-50"
                              }`}
                            >
                              <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "AFRIMONEY" ? "border-emerald-600 bg-emerald-600" : "border-slate-300"}`}>
                                {paymentMethod === "AFRIMONEY" && <div className="w-1 h-1 rounded-full bg-white" />}
                              </div>
                              <div>
                                <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                                  <span>📱</span> AfriMoney
                                </p>
                                <p className="text-[9px] text-slate-500">Instant Push USSD</p>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPaymentMethod("ORANGE_MONEY")}
                              className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                                paymentMethod === "ORANGE_MONEY"
                                  ? "border-orange-500 bg-orange-50/80 ring-2 ring-orange-400/40"
                                  : "border-slate-200 bg-white hover:bg-slate-50"
                              }`}
                            >
                              <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "ORANGE_MONEY" ? "border-orange-600 bg-orange-600" : "border-slate-300"}`}>
                                {paymentMethod === "ORANGE_MONEY" && <div className="w-1 h-1 rounded-full bg-white" />}
                              </div>
                              <div>
                                <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                                  <span>🟠</span> Orange Money
                                </p>
                                <p className="text-[9px] text-slate-500">WebPay OTP</p>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPaymentMethod("FLOAT")}
                              className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                                paymentMethod === "FLOAT"
                                  ? "border-blue-500 bg-blue-50/70 ring-2 ring-blue-400/40"
                                  : "border-slate-200 bg-white hover:bg-slate-50"
                              }`}
                            >
                              <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "FLOAT" ? "border-blue-600 bg-blue-600" : "border-slate-300"}`}>
                                {paymentMethod === "FLOAT" && <div className="w-1 h-1 rounded-full bg-white" />}
                              </div>
                              <div>
                                <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                                  <span>💳</span> Float
                                </p>
                                <p className="text-[9px] text-slate-500">App / MoMo / Card</p>
                              </div>
                            </button>
                          </div>

                          {paymentMethod === "AFRIMONEY" && (
                            <AfriMoneyPhoneField
                              value={afriPhone}
                              onChange={setAfriPhone}
                              suggestedPhone={guestPhone}
                              onResetToSuggested={resetAfriPhone}
                              suggestedLabel="Use guest number"
                              disabled={bookingLoading}
                              tone="emerald"
                              compact
                              helperText="A prompt will be sent to your phone to enter your PIN and approve booking payment."
                            />
                          )}

                          {paymentMethod === "ORANGE_MONEY" && <OrangeMoneyCheckoutNotice compact />}

                          {paymentMethod === "FLOAT" && (
                            <div className="mt-2">
                              <FloatMethodSelector
                                value={flotSubType}
                                onChange={setFlotSubType}
                                disabled={bookingLoading}
                                compact
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="bg-emerald-50/50 border border-emerald-100/50 rounded-2xl p-4 text-xs font-semibold text-slate-600 space-y-1">
                      <p className="font-extrabold text-emerald-900 flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" /> Cancellation Policy
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500 font-medium leading-normal">
                        Free cancellation with 100% wallet refund is available up to 24 hours before your check-in date. Bookings are non-refundable after this window.
                      </p>
                    </div>

                    <Button
                      type="submit"
                      disabled={bookingLoading}
                      className={`w-full h-12 rounded-2xl font-bold uppercase tracking-wider text-xs shadow-md flex items-center justify-center gap-1.5 ${
                        paymentMethod === "ORANGE_MONEY"
                          ? "bg-orange-500 hover:bg-orange-600 text-white shadow-orange-500/15"
                          : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-500/10"
                      }`}
                    >
                      {bookingLoading ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {paymentMethod === "AFRIMONEY"
                            ? "Sending AfriMoney Prompt..."
                            : paymentMethod === "ORANGE_MONEY"
                            ? "Opening Orange Money WebPay..."
                            : paymentMethod === "FLOAT"
                            ? "Opening Float Gateway..."
                            : "Processing Booking..."}
                        </>
                      ) : (
                        paymentMethod === "AFRIMONEY"
                          ? "Pay with AfriMoney"
                          : paymentMethod === "ORANGE_MONEY"
                          ? "Pay with Orange Money"
                          : paymentMethod === "FLOAT"
                          ? "Pay with Float"
                          : "Confirm Booking (Pay on Arrival)"
                      )}
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* AfriMoney Push USSD Waiting Modal */}
      {waitingForAfriMoney && afriPromptInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto ring-8 ring-emerald-50">
              <Loader2 className="h-7 w-7 animate-spin" />
            </div>

            <div className="space-y-1">
              <h3 className="text-lg font-black text-slate-900">Approve on Your Phone</h3>
              <p className="text-xs text-slate-500 font-medium">
                Hotel Room Booking
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3.5 text-xs text-emerald-950 space-y-2">
              <p className="font-semibold">{afriPromptInfo.message}</p>
              <div className="text-[11px] text-emerald-800/90 space-y-0.5 text-left border-t border-emerald-200/60 pt-2">
                <p>1. Check your phone screen for the prompt</p>
                <p>2. Enter your AfriMoney secret PIN</p>
                <p>3. Do not close this browser window</p>
              </div>
            </div>

            <div className="text-xs font-bold text-slate-400 flex items-center justify-center gap-1.5">
              <span>Time remaining:</span>
              <span className="font-mono text-emerald-600 text-sm font-black">{formatPollingCountdown(afriPollingCountdown)}</span>
            </div>

            <div className="space-y-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={afriChecking}
                onClick={() => handleCheckAfriStatus()}
                className="w-full h-10 rounded-xl text-xs font-bold text-emerald-700 border-emerald-200 hover:bg-emerald-50 flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${afriChecking ? "animate-spin" : ""}`} />
                {afriChecking ? "Checking Status…" : "I Have Paid / Check Status"}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCancelAfriMoney()}
                className="w-full rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                Cancel / Choose Another Method
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Float Card Payment Waiting Modal */}
      {waitingForFlot && flotPaymentInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 text-center">
            <div className="w-14 h-14 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto ring-8 ring-blue-50">
              <CreditCard className="h-7 w-7" />
            </div>

            <div className="space-y-1">
              <h3 className="text-lg font-black text-slate-900">Approve Float Payment</h3>
              <p className="text-xs text-slate-500 font-medium">
                Hotel Room Booking &bull; Order #{flotPaymentInfo.flotOrderId}
              </p>
            </div>

            <FloatPaymentInstructions
              flotType={flotPaymentInfo.flotType}
              paymentLink={flotPaymentInfo.paymentLink}
              ussdCode={flotPaymentInfo.ussdCode}
            />

            <p className="text-[11px] text-slate-500">
              This window will automatically confirm your booking once payment is received.
            </p>

            <div className="space-y-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={checkingFlotStatus}
                onClick={handleManualCheckFlot}
                className="w-full border-blue-200 hover:bg-blue-50 text-blue-700 font-semibold rounded-xl h-9 text-xs flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`h-3 w-3 ${checkingFlotStatus ? "animate-spin" : ""}`} />
                {checkingFlotStatus ? "Checking..." : "I have completed payment — check now"}
              </Button>
            </div>

            <div className="text-xs font-bold text-slate-400 flex items-center justify-center gap-1.5 pt-1">
              <span>Time remaining:</span>
              <span className="font-mono text-blue-600 text-sm font-black">{Math.ceil(flotPollingCountdown)}s</span>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleCancelFlot()}
              className="w-full rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100"
            >
              Cancel / Choose Another Method
            </Button>
          </div>
        </div>
      )}

      {/* Orange Money WebPay Waiting Modal */}
      {waitingForOrange && orangePaymentInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <OrangeMoneyWaitingPanel
              title="Pay with Orange Money"
              subtitle="Complete your hotel booking payment in Orange Money WebPay."
              paymentUrl={orangePaymentInfo.paymentUrl}
              orderRef={orangePaymentInfo.omOrderId}
              checking={checkingOrangeStatus}
              onCheckStatus={handleManualCheckOrange}
              onCancel={() => handleCancelOrange()}
              cancelLabel="Cancel / Choose Another Method"
            />
          </div>
        </div>
      )}
    </div>
  )
}
