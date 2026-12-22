"use client"

import { useCallback, useEffect, useState, useRef } from "react"
import Link from "next/link"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { PublicLayout } from "@/components/site-layout"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { useCart } from "@/app/cart/cart-context"
import { getCartItemId } from "@/app/cart/cart-types"
import { formatCurrency } from "@/lib/utils"
import type { AddressApi } from "@/app/api/customer/checkout/types"
import type { PlaceOrderResponse } from "@/app/api/customer/checkout/types"
import { Plus, MapPin, Banknote, Loader2, ShoppingBag, Check, Pencil, X, ShieldCheck, Truck, Sparkles, CreditCard, ExternalLink, RefreshCw } from "lucide-react"
import { PageLoader } from "@/components/ui/page-loader"
import { GoogleAddressAutocomplete } from "@/components/google-address-autocomplete"
import { GoogleMapView } from "@/components/google-map-view"
import { AvailableCoupons } from "@/components/coupons/available-coupons"
import { resolveAdministrativeRegion } from "@/lib/shipping-calculator"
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
  sanitizeAfriMoneyCandidate,
  useAfriMoneyPhone,
  validateAfriMoneyPhone,
} from "@/components/payments/afrimoney-phone-field"
import {
  AFRIMONEY_POLL_INTERVAL_MS,
  AFRIMONEY_POLL_MAX_ATTEMPTS,
  AFRIMONEY_POLL_TIMEOUT_SECONDS,
  formatPollingCountdown,
} from "@/components/payments/afrimoney-polling"

type AddressFormState = {
  addressType: AddressApi["addressType"]
  fullName: string
  phone: string
  addressLine1: string
  addressLine2: string
  city: string
  state: string
  postalCode: string
  country: string
  latitude: number | null
  longitude: number | null
}

const emptyAddressForm: AddressFormState = {
  addressType: "HOME",
  fullName: "",
  phone: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
  latitude: null,
  longitude: null,
}

export function CheckoutClient({ customerPhone = null }: { customerPhone?: string | null } = {}) {
  const router = useRouter()
  const { items, isLoading: cartLoading, clearCart } = useCart()

  const [addresses, setAddresses] = useState<AddressApi[]>([])
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null)
  const [addressesLoading, setAddressesLoading] = useState(true)
  const [placing, setPlacing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [showAddressForm, setShowAddressForm] = useState(false)
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null)
  const [addressForm, setAddressForm] = useState<AddressFormState>(emptyAddressForm)
  const [formSubmitting, setFormSubmitting] = useState(false)

  const [couponCode, setCouponCode] = useState("")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [appliedCoupon, setAppliedCoupon] = useState<any | null>(null)
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState<string | null>(null)

  // Store names map: cartItemId/productId -> storeName
  const [itemStoreNames, setItemStoreNames] = useState<Record<string, string>>({})
  // Multi-vendor seller groups with shipping costs
  const [sellerGroups, setSellerGroups] = useState<
    { sellerId: string; sellerName: string; totalWeight: number; sellerDeliveryFee: number }[]
  >([])
  const [deliveryCharge, setDeliveryCharge] = useState<number>(0)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [shippingBreakup, setShippingBreakup] = useState<any>(null)
  const [aiRegionResult, setAiRegionResult] = useState<{
    matchedRegion: string
    zone: string
    confidence: number
    reasoning: string
    isAiMatched: boolean
    charge: number
  } | null>(null)
  const [aiMatchingLoading, setAiMatchingLoading] = useState(false)

  const selectedAddress = addresses.find((a) => a.id === selectedAddressId)
  // Priority: AI-matched region > summary API matched region > deterministic resolve from state string
  const activeRegionName =
    aiRegionResult?.matchedRegion ||
    shippingBreakup?.matchedRegionName ||
    resolveAdministrativeRegion(selectedAddress?.state)
  const activeZoneName =
    aiRegionResult?.zone ||
    shippingBreakup?.matchedZoneName ||
    ""

  useEffect(() => {
    if (!selectedAddress) {
      setAiRegionResult(null)
      return
    }

    setAiMatchingLoading(true)
    fetch("/api/customer/checkout/ai-match-region", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        addressLine1: selectedAddress.addressLine1,
        addressLine2: selectedAddress.addressLine2,
        city: selectedAddress.city,
        state: selectedAddress.state,
        postalCode: selectedAddress.postalCode,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.success && data.data) {
          setAiRegionResult(data.data)
        }
      })
      .catch((err) => console.error("AI region matching error:", err))
      .finally(() => setAiMatchingLoading(false))
  }, [selectedAddressId, selectedAddress])

  const fetchAddresses = useCallback(async () => {
    setAddressesLoading(true)
    try {
      const res = await fetch("/api/customer/checkout/addresses", { credentials: "include" })
      if (res.ok) {
        const data = (await res.json()) as AddressApi[]
        const list = Array.isArray(data) ? data : []
        setAddresses(list)
        const first = list.length > 0 ? list[0] : null
        if (first && !selectedAddressId) setSelectedAddressId(first.id)
        if (first && selectedAddressId && !list.some((a: AddressApi) => a.id === selectedAddressId)) {
          setSelectedAddressId(first.id)
        }
        if (list.length === 0) {
          setShowAddressForm(true)
          setEditingAddressId(null)
          setAddressForm(emptyAddressForm)
        } else {
          setShowAddressForm(false)
          setEditingAddressId(null)
        }
      }
    } finally {
      setAddressesLoading(false)
    }
  }, [selectedAddressId])

  useEffect(() => {
    fetchAddresses()
  }, [fetchAddresses])

  // Fetch store names & delivery calculation for items in cart, re-fetch when address changes
  useEffect(() => {
    const url = selectedAddressId
      ? `/api/customer/checkout/summary?addressId=${encodeURIComponent(selectedAddressId)}`
      : "/api/customer/checkout/summary"
    fetch(url, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && data.itemStoreNames) {
          setItemStoreNames(data.itemStoreNames)
        }
        if (data && typeof data.shipping === "number") {
          setDeliveryCharge(data.shipping)
        }
        if (data && Array.isArray(data.sellerGroups)) {
          setSellerGroups(data.sellerGroups)
        }
        if (data && data.shippingBreakup) {
          setShippingBreakup(data.shippingBreakup)
        }
      })
      .catch(() => {})
  }, [items, selectedAddressId])

  const [paymentMethod, setPaymentMethod] = useState<"COD" | "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT">("AFRIMONEY")
  const validAddressPhone = sanitizeAfriMoneyCandidate(selectedAddress?.phone)
  const validCustomerPhone = sanitizeAfriMoneyCandidate(customerPhone)
  const suggestedAfriPhone = validAddressPhone || validCustomerPhone
  const {
    phone: afriPhone,
    setPhone: setAfriPhone,
    resetToSuggested: resetAfriPhone,
  } = useAfriMoneyPhone(suggestedAfriPhone)
  const [waitingForAfriMoney, setWaitingForAfriMoney] = useState(false)
  const [afriPromptInfo, setAfriPromptInfo] = useState<{
    orderId: string
    orderNumber: string
    message: string
  } | null>(null)
  const [afriPollingCountdown, setAfriPollingCountdown] = useState(AFRIMONEY_POLL_TIMEOUT_SECONDS)
  const [afriChecking, setAfriChecking] = useState(false)
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  const [floatSubType, setFloatSubType] = useState<FloatSubType>("card")
  const [waitingForFloat, setWaitingForFloat] = useState(false)
  const [floatPaymentInfo, setFloatPaymentInfo] = useState<{
    orderId: string
    orderNumber: string
    paymentLink: string | null
    ussdCode: string | null
    flotType: FloatSubType
    flotOrderId: string
  } | null>(null)
  const [floatChecking, setFloatChecking] = useState(false)
  const floatPollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  const [waitingForOrange, setWaitingForOrange] = useState(false)
  const [orangePaymentInfo, setOrangePaymentInfo] = useState<{
    orderId: string
    orderNumber: string
    paymentUrl: string
    omOrderId: string
  } | null>(null)
  const [orangeChecking, setOrangeChecking] = useState(false)
  const orangePollIntervalRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current)
        pollIntervalRef.current = null
      }
      if (floatPollIntervalRef.current) {
        clearInterval(floatPollIntervalRef.current)
        floatPollIntervalRef.current = null
      }
      if (orangePollIntervalRef.current) {
        clearInterval(orangePollIntervalRef.current)
        orangePollIntervalRef.current = null
      }
    }
  }, [])

  const handleCancelOrange = async (orderIdToCancel?: string) => {
    if (orangePollIntervalRef.current) {
      clearInterval(orangePollIntervalRef.current)
      orangePollIntervalRef.current = null
    }
    const targetId = orderIdToCancel || orangePaymentInfo?.orderId
    if (targetId) {
      try {
        const cancelRes = await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          setWaitingForOrange(false)
          clearCart()
          router.push("/order-success?orderId=" + encodeURIComponent(targetId))
          return
        }
      } catch (err) {
        console.warn("Error cancelling pending Orange order:", err)
      }
    }
    setWaitingForOrange(false)
    setPlacing(false)
  }

  const handleCheckOrangeStatus = async (orderId?: string) => {
    const targetId = orderId || orangePaymentInfo?.orderId
    if (!targetId) return
    setOrangeChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        clearCart()
        router.push("/order-success?orderId=" + encodeURIComponent(targetId))
      } else if (verifyData.paymentStatus === "FAILED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        setWaitingForOrange(false)
        setPlacing(false)
        setError("Orange Money payment was declined, cancelled, or expired. You can retry or choose another payment method.")
      }
    } catch (err) {
      console.warn("Orange Money status check error:", err)
    } finally {
      setOrangeChecking(false)
    }
  }

  const handleCancelFloat = async (orderIdToCancel?: string) => {
    if (floatPollIntervalRef.current) {
      clearInterval(floatPollIntervalRef.current)
      floatPollIntervalRef.current = null
    }
    setWaitingForFloat(false)
    setPlacing(false)
    const targetId = orderIdToCancel || floatPaymentInfo?.orderId
    if (targetId) {
      try {
        await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
      } catch (err) {
        console.warn("Error cancelling pending order:", err)
      }
    }
  }

  const handleCheckFloatStatus = async (orderId?: string) => {
    const targetId = orderId || floatPaymentInfo?.orderId
    if (!targetId) return
    setFloatChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (floatPollIntervalRef.current) {
          clearInterval(floatPollIntervalRef.current)
          floatPollIntervalRef.current = null
        }
        clearCart()
        router.push("/order-success?orderId=" + encodeURIComponent(targetId))
      }
    } catch (err) {
      console.warn("Float status check error:", err)
    } finally {
      setFloatChecking(false)
    }
  }

  const handleCancelAfriMoney = async (orderIdToCancel?: string): Promise<boolean> => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current)
      pollIntervalRef.current = null
    }
    const targetId = orderIdToCancel || afriPromptInfo?.orderId
    if (targetId) {
      try {
        const cancelRes = await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        // Guard against race where webhook/callback completed payment just before cancel/timeout ran
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          clearCart()
          router.push("/order-success?orderId=" + encodeURIComponent(targetId))
          return true
        }
      } catch (err) {
        console.warn("Error cancelling pending order:", err)
      }
    }
    setWaitingForAfriMoney(false)
    setPlacing(false)
    return false
  }

  const handleCheckAfriMoneyStatus = async (orderId?: string) => {
    const targetId = orderId || afriPromptInfo?.orderId
    if (!targetId) return
    setAfriChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        clearCart()
        router.push("/order-success?orderId=" + encodeURIComponent(targetId))
      } else if (verifyData.paymentStatus === "FAILED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        setWaitingForAfriMoney(false)
        setPlacing(false)
        setError("AfriMoney payment was declined or failed. Please check your balance or try another payment method.")
      }
    } catch (err) {
      console.warn("AfriMoney status check error:", err)
    } finally {
      setAfriChecking(false)
    }
  }

  const handlePlaceOrder = async () => {
    if (!selectedAddressId) {
      setError("Please select a delivery address.")
      return
    }
    if (paymentMethod === "AFRIMONEY") {
      const afriValidationError = validateAfriMoneyPhone(afriPhone)
      if (afriValidationError) {
        setError(afriValidationError)
        return
      }
    }
    setError(null)
    setPlacing(true)
    try {
      const res = await fetch("/api/customer/checkout/place-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          addressId: selectedAddressId,
          paymentMethod,
          flotPaymentType: paymentMethod === "FLOAT" ? floatSubType : undefined,
          payerMsisdn: paymentMethod === "AFRIMONEY" ? afriPhone.trim() : undefined,
          couponCode: appliedCoupon ? appliedCoupon.code : undefined,
        }),
      })
      const data = (await res.json()) as PlaceOrderResponse & {
        paymentMethod?: string
        ussdPromptSent?: boolean
        afriTxnId?: string
        flotPaymentLink?: string | null
        flotCode?: string | null
        ussdCode?: string | null
        flotPaymentType?: FloatSubType
        flotOrderId?: string | null
        message?: string
      }
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Failed to place order.")
        setPlacing(false)
        return
      }
      if (data.success && data.orders?.length) {
        const firstOrder = data.orders[0]

        if (paymentMethod === "AFRIMONEY" && data.ussdPromptSent) {
          setWaitingForAfriMoney(true)
          setAfriPromptInfo({
            orderId: firstOrder.orderId,
            orderNumber: firstOrder.orderNumber,
            message: data.message || "A USSD payment prompt has been sent to your phone. Please check your screen and enter your PIN.",
          })
          setAfriPollingCountdown(AFRIMONEY_POLL_TIMEOUT_SECONDS)

          // Poll for approval (5 minutes total = 100 * 3s)
          const orderId = firstOrder.orderId
          let attempts = 0
          const maxAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS
          if (pollIntervalRef.current) clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = setInterval(async () => {
            attempts++
            setAfriPollingCountdown((prev) =>
              Math.max(0, prev - AFRIMONEY_POLL_INTERVAL_MS / 1000)
            )
            try {
              const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (pollIntervalRef.current) {
                  clearInterval(pollIntervalRef.current)
                  pollIntervalRef.current = null
                }
                clearCart()
                router.push("/order-success?orderId=" + encodeURIComponent(orderId))
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (pollIntervalRef.current) {
                  clearInterval(pollIntervalRef.current)
                  pollIntervalRef.current = null
                }
                setWaitingForAfriMoney(false)
                setPlacing(false)
                setError("AfriMoney payment was declined or failed. Please check your balance or try another payment method.")
                return
              }
            } catch (err) {
              console.warn("Payment verification polling error:", err)
            }

            if (attempts >= maxAttempts) {
              if (pollIntervalRef.current) {
                clearInterval(pollIntervalRef.current)
                pollIntervalRef.current = null
              }
              const alreadyCompleted = await handleCancelAfriMoney(orderId)
              if (!alreadyCompleted) {
                setError("AfriMoney payment prompt timed out after 5 minutes. Please try again or try another payment method.")
              }
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        const nextLink = data.flotPaymentLink || null
        const nextCode = data.flotCode || data.ussdCode || null
        const nextType: FloatSubType = data.flotPaymentType || floatSubType
        if (paymentMethod === "FLOAT" && (nextLink || nextCode)) {
          setWaitingForFloat(true)
          setFloatPaymentInfo({
            orderId: firstOrder.orderId,
            orderNumber: firstOrder.orderNumber,
            paymentLink: nextLink,
            ussdCode: nextCode,
            flotType: nextType,
            flotOrderId: data.flotOrderId || "",
          })

          // Open Float hosted checkout in a new window/tab only for card web URL
          if (nextType === "card" && nextLink && /^https?:\/\//i.test(nextLink)) {
            window.open(nextLink, "_blank", "noopener,noreferrer")
          }

          // Poll Float status every 3 seconds (up to 5 minutes = 100 * 3s)
          const orderId = firstOrder.orderId
          let floatAttempts = 0
          const maxFloatAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS
          if (floatPollIntervalRef.current) clearInterval(floatPollIntervalRef.current)
          floatPollIntervalRef.current = setInterval(async () => {
            floatAttempts++
            try {
              const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (floatPollIntervalRef.current) {
                  clearInterval(floatPollIntervalRef.current)
                  floatPollIntervalRef.current = null
                }
                clearCart()
                router.push("/order-success?orderId=" + encodeURIComponent(orderId))
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (floatPollIntervalRef.current) {
                  clearInterval(floatPollIntervalRef.current)
                  floatPollIntervalRef.current = null
                }
                setWaitingForFloat(false)
                setPlacing(false)
                setError("Float card payment was declined or failed. You may retry or choose another payment method.")
                return
              }
            } catch (err) {
              console.warn("Float payment verification polling error:", err)
            }

            if (floatAttempts >= maxFloatAttempts) {
              if (floatPollIntervalRef.current) {
                clearInterval(floatPollIntervalRef.current)
                floatPollIntervalRef.current = null
              }
              setError("Automatic checking paused after 5 minutes. If you already completed Float payment, click 'Check Payment Status'.")
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        if (paymentMethod === "ORANGE_MONEY" && data.omPaymentUrl) {
          setWaitingForOrange(true)
          setOrangePaymentInfo({
            orderId: firstOrder.orderId,
            orderNumber: firstOrder.orderNumber,
            paymentUrl: data.omPaymentUrl,
            omOrderId: data.omOrderId || "",
          })
          try {
            window.open(data.omPaymentUrl, "_blank", "noopener,noreferrer")
          } catch {
            // Popup blocked; user can click button inside modal
          }

          const orderId = firstOrder.orderId
          let omAttempts = 0
          const maxOmAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS
          if (orangePollIntervalRef.current) clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = setInterval(async () => {
            omAttempts++
            try {
              const verifyRes = await fetch(`/api/customer/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (orangePollIntervalRef.current) {
                  clearInterval(orangePollIntervalRef.current)
                  orangePollIntervalRef.current = null
                }
                clearCart()
                router.push("/order-success?orderId=" + encodeURIComponent(orderId))
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (orangePollIntervalRef.current) {
                  clearInterval(orangePollIntervalRef.current)
                  orangePollIntervalRef.current = null
                }
                setWaitingForOrange(false)
                setPlacing(false)
                setError("Orange Money payment failed or was cancelled. You may retry or choose another payment method.")
                return
              }
            } catch (err) {
              console.warn("Orange Money order polling error:", err)
            }

            if (omAttempts >= maxOmAttempts) {
              if (orangePollIntervalRef.current) {
                clearInterval(orangePollIntervalRef.current)
                orangePollIntervalRef.current = null
              }
              setError("Automatic checking paused after 5 minutes. If you completed Orange Money payment, click 'I Have Paid'.")
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        clearCart()
        router.push("/order-success?orderId=" + encodeURIComponent(firstOrder.orderId))
        return
      }
      setError("Failed to place order.")
      setPlacing(false)
    } catch {
      setError("Network error. Please try again.")
      setPlacing(false)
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
          type: "PRODUCT",
          subtotal: cartSubtotal,
          items: productItems.map((i) => ({
            productId: i.productId,
            price: i.price,
            quantity: i.quantity,
          })),
        }),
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

  const openAddForm = () => {
    setEditingAddressId(null)
    setAddressForm(emptyAddressForm)
    setShowAddressForm(true)
  }

  const openEditForm = (addr: AddressApi) => {
    setEditingAddressId(addr.id)
    setAddressForm({
      addressType: addr.addressType,
      fullName: addr.fullName,
      phone: addr.phone,
      addressLine1: addr.addressLine1,
      addressLine2: addr.addressLine2 ?? "",
      city: addr.city,
      state: addr.state,
      postalCode: addr.postalCode,
      country: addr.country,
      latitude: addr.latitude != null ? Number(addr.latitude) : null,
      longitude: addr.longitude != null ? Number(addr.longitude) : null,
    })
    setShowAddressForm(true)
  }

  const closeAddressForm = () => {
    setShowAddressForm(false)
    setEditingAddressId(null)
  }

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormSubmitting(true)
    try {
      if (editingAddressId) {
        const res = await fetch(`/api/customer/checkout/addresses/${editingAddressId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(addressForm),
        })
        if (!res.ok) {
          const d = await res.json().catch(() => ({}))
          alert(typeof d.error === "string" ? d.error : "Failed to update address")
          return
        }
        const updated = (await res.json()) as AddressApi
        setAddresses((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
        closeAddressForm()
      } else {
        const res = await fetch("/api/customer/checkout/addresses", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(addressForm),
        })
        if (!res.ok) {
          const d = await res.json().catch(() => ({}))
          alert(typeof d.error === "string" ? d.error : "Failed to save address")
          return
        }
        const created = (await res.json()) as AddressApi
        setAddresses((prev) => [...prev, created])
        setSelectedAddressId(created.id)
        closeAddressForm()
      }
    } finally {
      setFormSubmitting(false)
    }
  }

  const productItems = items.filter((i) => i.productId)
  const cartSubtotal = productItems.reduce((sum, i) => sum + i.price * i.quantity, 0)
  const cartTax = productItems.reduce((sum, i) => sum + (i.gstAmount ?? 0), 0)
  const couponDiscount = appliedCoupon ? appliedCoupon.discountAmount : 0
  const cartGrandTotal = Math.max(0, cartSubtotal + cartTax + deliveryCharge - couponDiscount)

  if (cartLoading) {
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-6xl px-4 py-8">
          <h1 className="text-2xl font-extrabold text-slate-900">Checkout</h1>
          <PageLoader message="Loading checkout details…" className="min-h-[40vh]" />
        </div>
      </PublicLayout>
    )
  }

  if (productItems.length === 0 && !addressesLoading) {
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-md px-4 py-16 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-amber-50 text-amber-500 mb-4">
            <ShoppingBag className="h-8 w-8" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Your Cart is Empty</h1>
          <p className="mt-1 text-sm text-slate-500">Add items to your cart before proceeding to checkout.</p>
          <Button asChild className="mt-6 h-11 rounded-xl bg-amber-400 font-bold text-slate-900 hover:bg-amber-500 px-6">
            <Link href="/browse">Return to Shopping</Link>
          </Button>
        </div>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout>
      <div className="min-h-screen bg-slate-50/70 py-4 sm:py-8 md:py-10">
        <div className="container mx-auto max-w-6xl px-3 sm:px-4 md:px-6 w-full max-w-full overflow-hidden">
          {/* Header */}
          <div className="mb-4 sm:mb-6 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-3 sm:pb-4">
            <div>
              <h1 className="text-xl sm:text-2xl md:text-3xl font-black tracking-tight text-slate-900">
                Checkout
              </h1>
              <p className="mt-0.5 text-xs text-slate-500 sm:text-sm">
                Select your delivery address and review your order details
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12 lg:items-start w-full min-w-0">
            {/* Left Column: Address Selection & Payment Method */}
            <div className="space-y-6 lg:col-span-7 min-w-0 w-full">
              {/* 1. Delivery Address Section */}
              <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 sm:p-6 shadow-xs sm:shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3 sm:pb-3.5">
                  <div className="flex items-center gap-2 sm:gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amber-800 font-bold shrink-0">
                      <MapPin className="h-4 w-4" />
                    </div>
                    <h2 className="text-sm sm:text-base md:text-lg font-bold text-slate-900">
                      Delivery Address
                    </h2>
                  </div>
                  {!showAddressForm && addresses.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={openAddForm}
                      className="h-8 rounded-xl text-xs font-bold border-amber-300 bg-amber-50/50 text-amber-950 hover:bg-amber-100 transition-all shrink-0"
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      Add Address
                    </Button>
                  )}
                </div>

                {addressesLoading ? (
                  <div className="py-6 text-center text-sm text-slate-400">Loading saved addresses…</div>
                ) : null}

                {!addressesLoading && addresses.length > 0 && !showAddressForm && (
                  <div className="mt-3 sm:mt-4 space-y-3">
                    {addresses.map((addr) => {
                      const isSelected = selectedAddressId === addr.id
                      return (
                        <div
                          key={addr.id}
                          onClick={() => setSelectedAddressId(addr.id)}
                          className={[
                            "relative flex cursor-pointer items-start justify-between gap-2.5 sm:gap-3 rounded-xl border p-3.5 sm:p-4 transition-all min-w-0",
                            isSelected
                              ? "border-amber-400 bg-gradient-to-r from-amber-50/60 to-orange-50/30 shadow-xs ring-1 ring-amber-400/40"
                              : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50",
                          ].join(" ")}
                        >
                          <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                            <div className="mt-0.5 shrink-0">
                              {isSelected ? (
                                <div className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-amber-950 shadow-xs">
                                  <Check className="h-3 w-3 stroke-[3]" />
                                </div>
                              ) : (
                                <div className="h-5 w-5 rounded-full border border-slate-300 bg-white" />
                              )}
                            </div>
                            <div className="space-y-1 text-xs sm:text-sm min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                <span className="font-bold text-slate-900 text-xs sm:text-base break-words">
                                  {addr.fullName}
                                </span>
                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] sm:text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                                  {addr.addressType}
                                </span>
                                {addr.isDefault && (
                                  <span className="rounded-full bg-emerald-100 text-emerald-800 px-1.5 py-0.5 text-[9px] sm:text-[10px] font-extrabold">
                                    Default
                                  </span>
                                )}
                              </div>
                              <p className="text-slate-600 font-semibold">{addr.phone}</p>
                              <p className="text-slate-700 leading-relaxed break-words text-xs sm:text-sm">
                                {addr.addressLine1}
                                {addr.addressLine2 ? `, ${addr.addressLine2}` : ""}, {addr.city},{" "}
                                {addr.state} {addr.postalCode}, {addr.country}
                              </p>

                              {isSelected && (
                                <div className="mt-2 min-w-0">
                                  {aiMatchingLoading ? (
                                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-teal-50 border border-teal-200 text-xs font-semibold text-teal-800 animate-pulse">
                                      <Sparkles className="h-3.5 w-3.5 text-teal-600 animate-spin" />
                                      <span>Determining delivery zone…</span>
                                    </div>
                                  ) : aiRegionResult ? (
                                    <div className="inline-flex flex-wrap items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-950 max-w-full">
                                      <Sparkles className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                      <span className="text-[11px] text-slate-600 font-medium shrink-0">Zone:</span>
                                      <span className="font-bold text-emerald-900 bg-white px-1.5 py-0.5 rounded border border-emerald-200 shadow-2xs break-words max-w-full">
                                        📍 {aiRegionResult.zone === "Administrative Provinces" || aiRegionResult.matchedRegion === "Other" || aiRegionResult.matchedRegion === aiRegionResult.zone
                                          ? aiRegionResult.matchedRegion
                                          : `${aiRegionResult.matchedRegion} (${aiRegionResult.zone})`}
                                      </span>
                                      {aiRegionResult.charge > 0 ? (
                                        <span className="text-[11px] font-bold text-emerald-700 bg-white px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                                          +{formatCurrency(aiRegionResult.charge)}
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              openEditForm(addr)
                            }}
                            className="h-8 w-8 shrink-0 p-0 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
                            title="Edit Address"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Add / Edit Address Form */}
                {!addressesLoading && (addresses.length === 0 || showAddressForm) && (
                  <form onSubmit={handleSaveAddress} className="mt-4 space-y-4 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 sm:p-5">
                    <div className="flex items-center justify-between border-b border-slate-200/60 pb-2.5">
                      <h3 className="text-sm font-bold text-slate-900">
                        {editingAddressId ? "Edit Delivery Address" : "Add New Delivery Address"}
                      </h3>
                      {addresses.length > 0 && (
                        <button
                          type="button"
                          onClick={closeAddressForm}
                          className="text-slate-400 hover:text-slate-600 p-1"
                          aria-label="Close address form"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>

                    {/* Google Autocomplete & Map Locator */}
                    <div className="w-full min-w-0">
                      <Label className="text-xs font-bold text-amber-900 mb-1.5 flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-amber-600" />
                        Search Location with Google Maps
                      </Label>
                      <GoogleAddressAutocomplete
                        key={editingAddressId || "new-address"}
                        defaultValue={[addressForm.addressLine1, addressForm.city, addressForm.state].filter(Boolean).join(", ")}
                        onAddressSelect={(parsed) => {
                          setAddressForm((f) => ({
                            ...f,
                            addressLine1: parsed.addressLine1 || f.addressLine1,
                            addressLine2: parsed.addressLine2 || f.addressLine2,
                            city: parsed.city || f.city,
                            state: parsed.state || f.state,
                            postalCode: parsed.postalCode || f.postalCode,
                            country: parsed.country || f.country,
                            latitude: parsed.lat != null ? parsed.lat : f.latitude,
                            longitude: parsed.lng != null ? parsed.lng : f.longitude,
                          }))
                        }}
                      />

                      {(addressForm.latitude != null || addressForm.addressLine1) && (
                        <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 shadow-2xs w-full max-w-full">
                          <GoogleMapView
                            lat={addressForm.latitude}
                            lng={addressForm.longitude}
                            address={[addressForm.addressLine1, addressForm.city, addressForm.state, addressForm.postalCode].filter(Boolean).join(", ")}
                            title={addressForm.fullName || "Pin Location"}
                            height="190px"
                            draggable
                            onLocationChange={(loc) => {
                              setAddressForm((f) => ({
                                ...f,
                                latitude: loc.lat,
                                longitude: loc.lng,
                                ...(loc.addressLine1 ? { addressLine1: loc.addressLine1 } : {}),
                                ...(loc.city ? { city: loc.city } : {}),
                                ...(loc.state ? { state: loc.state } : {}),
                                ...(loc.postalCode ? { postalCode: loc.postalCode } : {}),
                                ...(loc.country ? { country: loc.country } : {}),
                              }))
                            }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="addressType" className="text-xs font-semibold text-slate-700">Address Type</Label>
                        <select
                          id="addressType"
                          value={addressForm.addressType}
                          onChange={(e) => setAddressForm((f) => ({ ...f, addressType: e.target.value as AddressApi["addressType"] }))}
                          className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-base sm:text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                        >
                          <option value="HOME">Home</option>
                          <option value="OFFICE">Office</option>
                          <option value="OTHER">Other</option>
                        </select>
                      </div>

                      <div>
                        <Label htmlFor="fullName" className="text-xs font-semibold text-slate-700">Full Name *</Label>
                        <Input
                          id="fullName"
                          value={addressForm.fullName}
                          onChange={(e) => setAddressForm((f) => ({ ...f, fullName: e.target.value }))}
                          placeholder="John Doe"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="phone" className="text-xs font-semibold text-slate-700">Phone Number *</Label>
                        <Input
                          id="phone"
                          type="tel"
                          inputMode="tel"
                          value={addressForm.phone}
                          onChange={(e) => {
                            const sanitized = e.target.value.replace(/(?!^\+)[^\d]/g, "")
                            setAddressForm((f) => ({ ...f, phone: sanitized }))
                          }}
                          placeholder="e.g. +23288123456"
                          required
                          pattern="^\+?[0-9]{6,15}$"
                          title="Phone number must contain only numbers (6 to 15 digits)."
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>

                      <div>
                        <Label htmlFor="addressLine1" className="text-xs font-semibold text-slate-700">Address Line 1 *</Label>
                        <Input
                          id="addressLine1"
                          value={addressForm.addressLine1}
                          onChange={(e) => setAddressForm((f) => ({ ...f, addressLine1: e.target.value }))}
                          placeholder="Street address"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
                      <div>
                        <Label htmlFor="addressLine2" className="text-xs font-semibold text-slate-700">Address Line 2</Label>
                        <Input
                          id="addressLine2"
                          value={addressForm.addressLine2}
                          onChange={(e) => setAddressForm((f) => ({ ...f, addressLine2: e.target.value }))}
                          placeholder="Apt, Suite, Floor"
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>

                      <div>
                        <Label htmlFor="city" className="text-xs font-semibold text-slate-700">City *</Label>
                        <Input
                          id="city"
                          value={addressForm.city}
                          onChange={(e) => setAddressForm((f) => ({ ...f, city: e.target.value }))}
                          placeholder="City"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>

                      <div>
                        <Label htmlFor="state" className="text-xs font-semibold text-slate-700">State / Region *</Label>
                        <Input
                          id="state"
                          value={addressForm.state}
                          onChange={(e) => setAddressForm((f) => ({ ...f, state: e.target.value }))}
                          placeholder="State"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="postalCode" className="text-xs font-semibold text-slate-700">Postal Code *</Label>
                        <Input
                          id="postalCode"
                          value={addressForm.postalCode}
                          onChange={(e) => setAddressForm((f) => ({ ...f, postalCode: e.target.value }))}
                          placeholder="Postal Code"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>

                      <div>
                        <Label htmlFor="country" className="text-xs font-semibold text-slate-700">Country *</Label>
                        <Input
                          id="country"
                          value={addressForm.country}
                          onChange={(e) => setAddressForm((f) => ({ ...f, country: e.target.value }))}
                          placeholder="Country"
                          required
                          className="mt-1 h-10 text-base sm:text-sm rounded-xl"
                        />
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2 pt-2">
                      <Button type="submit" disabled={formSubmitting} className="h-10 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold text-xs sm:text-sm px-5 rounded-xl shadow-xs w-full sm:w-auto">
                        {formSubmitting ? "Saving Address…" : editingAddressId ? "Update Address" : "Save Address"}
                      </Button>
                      {addresses.length >= 1 && (
                        <Button type="button" variant="outline" onClick={closeAddressForm} disabled={formSubmitting} className="h-10 text-xs sm:text-sm rounded-xl w-full sm:w-auto">
                          Cancel
                        </Button>
                      )}
                    </div>
                  </form>
                )}
              </div>
            </div>

            {/* Right Column: Order Summary */}
            <div className="lg:col-span-5 min-w-0 w-full">
              <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 sm:p-6 shadow-xs sm:shadow-sm lg:sticky lg:top-6 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3 sm:pb-3.5">
                  <h2 className="text-sm sm:text-base md:text-lg font-bold text-slate-900">Order Summary</h2>
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900">
                    {productItems.length} {productItems.length === 1 ? "Item" : "Items"}
                  </span>
                </div>

                {/* Items Scrollable List */}
                <ul className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                  {productItems.map((item) => {
                    const itemId = getCartItemId(item)
                    const subtotal = item.price * item.quantity
                    const gstAmount = item.gstAmount ?? 0
                    const lineTotal = item.lineTotal ?? subtotal + gstAmount
                    const storeName =
                      itemStoreNames[itemId] ||
                      (item.id ? itemStoreNames[item.id] : undefined) ||
                      (item.productId ? itemStoreNames[item.productId] : undefined)

                    return (
                      <li key={itemId} className="flex gap-2.5 sm:gap-3 rounded-xl border border-slate-100 bg-slate-50/60 p-2.5 transition-all hover:bg-slate-50">
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                          {item.image ? (
                            <Image
                              src={item.image}
                              alt={item.name}
                              fill
                              unoptimized
                              className="object-cover"
                              sizes="48px"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-slate-300">
                              <ShoppingBag className="h-5 w-5" />
                            </div>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="font-bold text-slate-900 text-xs sm:text-sm line-clamp-2 break-words leading-tight">{item.name}</p>
                          {storeName && (
                            <p className="text-[11px] font-semibold text-amber-900 flex items-center gap-1 truncate">
                              <span>🏪</span> {storeName}
                            </p>
                          )}
                          <div className="flex flex-wrap items-baseline justify-between gap-1 text-[11px] text-slate-600">
                            <div>
                              <span>Qty: {item.quantity} × {formatCurrency(item.price)}</span>
                              {gstAmount > 0 && (
                                <span className="block text-[10px] text-slate-500 font-medium">
                                  + Tax (GST): {formatCurrency(gstAmount)}
                                </span>
                              )}
                            </div>
                            <span className="font-extrabold text-slate-900 shrink-0">{formatCurrency(lineTotal)}</span>
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>

                {/* Coupon Section */}
                <div className="border-t border-slate-100 pt-3 space-y-2">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Promo / Coupon Code
                  </label>
                  <div className="flex gap-2">
                    <Input
                      placeholder="Enter code"
                      value={couponCode}
                      onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                      disabled={couponLoading || !!appliedCoupon}
                      className="h-10 text-base sm:text-sm rounded-xl bg-slate-50 min-w-0 flex-1"
                    />
                    {appliedCoupon ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleRemoveCoupon}
                        className="h-10 text-xs rounded-xl text-rose-600 border-rose-200 hover:bg-rose-50 font-bold shrink-0 px-3"
                      >
                        Remove
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        disabled={couponLoading || !couponCode.trim()}
                        onClick={() => handleApplyCoupon()}
                        className="h-10 text-xs rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 shrink-0"
                      >
                        {couponLoading ? "..." : "Apply"}
                      </Button>
                    )}
                  </div>
                  {couponError && <p className="text-[11px] font-semibold text-rose-600">{couponError}</p>}
                  {appliedCoupon && (
                    <p className="text-[11px] font-bold text-emerald-600">
                      Saved {formatCurrency(appliedCoupon.discountAmount)}!
                    </p>
                  )}

                  <AvailableCoupons
                    type="PRODUCT"
                    subtotal={cartSubtotal}
                    onApplyCoupon={(code) => handleApplyCoupon(code)}
                    appliedCode={appliedCoupon?.code}
                    loading={couponLoading}
                  />
                </div>

                {/* Price Summary Breakdown */}
                <div className="border-t border-slate-100 pt-3 space-y-2 text-xs sm:text-sm">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-semibold text-slate-900">{formatCurrency(cartSubtotal)}</span>
                  </div>

                  <div className="flex justify-between text-slate-600">
                    <span>Total GST (Tax)</span>
                    <span className="font-semibold text-slate-900">{formatCurrency(cartTax)}</span>
                  </div>

                  {sellerGroups.length > 1 ? (
                    <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3 text-xs space-y-2.5 my-2">
                      <p className="font-bold text-amber-900 flex items-center gap-1.5 text-xs">
                        <Truck className="h-3.5 w-3.5 text-amber-700 shrink-0" /> Multi-Vendor Delivery ({sellerGroups.length} Sellers)
                      </p>
                      {sellerGroups.map((group, idx) => {
                        const sb = (group as any).shippingBreakup
                        return (
                          <div key={group.sellerId || idx} className="bg-white/80 p-2.5 rounded-lg border border-amber-200/50 space-y-1">
                            <div className="flex justify-between items-center text-amber-950 font-bold text-xs gap-2">
                              <span className="truncate min-w-0 flex-1">🏪 {group.sellerName}</span>
                              <span className="font-extrabold text-slate-900 shrink-0">
                                {group.sellerDeliveryFee <= 0 ? (
                                  <span className="text-emerald-700">FREE</span>
                                ) : (
                                  formatCurrency(group.sellerDeliveryFee)
                                )}
                              </span>
                            </div>
                            {sb && (sb.weightShippingFee > 0 || sb.dimensionShippingFee > 0 || sb.regionShippingFee > 0) && (
                              <div className="text-[10px] text-slate-500 pl-3 space-y-0.5 border-l-2 border-amber-300/60 mt-1">
                                {sb.weightShippingFee > 0 && (
                                  <div className="flex justify-between gap-2">
                                    <span>Weight charge</span>
                                    <span className="font-medium text-slate-700 shrink-0">{formatCurrency(sb.weightShippingFee)}</span>
                                  </div>
                                )}
                                {sb.dimensionShippingFee > 0 && (
                                  <div className="flex justify-between gap-2">
                                    <span>Dimension charge</span>
                                    <span className="font-medium text-slate-700 shrink-0">{formatCurrency(sb.dimensionShippingFee)}</span>
                                  </div>
                                )}
                                {sb.regionShippingFee > 0 && (
                                  <div className="flex justify-between items-start gap-2">
                                    <span className="min-w-0 flex-1 break-words">
                                      Regional Surcharge (
                                      {aiRegionResult
                                        ? aiRegionResult.zone === "Administrative Provinces" || aiRegionResult.matchedRegion === "Other" || aiRegionResult.matchedRegion === aiRegionResult.zone
                                          ? aiRegionResult.matchedRegion
                                          : `${aiRegionResult.matchedRegion} — ${aiRegionResult.zone}`
                                        : activeRegionName || "Other"}
                                      )
                                    </span>
                                    <span className="font-medium text-slate-700 shrink-0">{formatCurrency(sb.regionShippingFee)}</span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                      <div className="flex justify-between border-t border-amber-200/80 pt-1.5 text-amber-950 font-extrabold text-xs">
                        <span>Total Shipping</span>
                        <span className="text-amber-700">{deliveryCharge <= 0 ? "FREE" : formatCurrency(deliveryCharge)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex justify-between text-slate-600">
                      <span>Delivery Fee</span>
                      <span className="font-semibold">
                        {deliveryCharge <= 0 ? (
                          <span className="text-emerald-700 font-bold">FREE</span>
                        ) : (
                          formatCurrency(deliveryCharge)
                        )}
                      </span>
                    </div>
                  )}

                  {/* Shipping Breakup — shown when there are delivery fees */}
                  {shippingBreakup && deliveryCharge > 0 && (
                    <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3 text-[11px] text-slate-600 space-y-1.5 shadow-2xs">
                      <div className="flex items-center justify-between border-b border-slate-200/70 pb-1.5 gap-2">
                        <p className="font-black text-slate-800 text-[11px] uppercase tracking-wide shrink-0">Delivery Breakdown</p>
                        <span className="text-[10px] text-emerald-900 font-extrabold bg-emerald-100/90 px-2 py-0.5 rounded-full border border-emerald-200/80 truncate max-w-[60%] text-right">
                          📍 {activeZoneName && activeZoneName !== "Administrative Provinces" && activeZoneName !== "Other" && activeRegionName !== activeZoneName
                            ? `${activeRegionName} (${activeZoneName})`
                            : activeRegionName || "Other"}
                        </span>
                      </div>
                      {shippingBreakup.weightShippingFee > 0 && (
                        <div className="flex justify-between gap-2">
                          <span>Weight-based Fee</span>
                          <span className="font-semibold text-slate-700 shrink-0">{formatCurrency(shippingBreakup.weightShippingFee)}</span>
                        </div>
                      )}
                      {shippingBreakup.dimensionShippingFee > 0 && (
                        <div className="flex justify-between gap-2">
                          <span>Dimension-based Fee</span>
                          <span className="font-semibold text-slate-700 shrink-0">{formatCurrency(shippingBreakup.dimensionShippingFee)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-800 font-bold pt-1 border-t border-slate-200/60 items-start gap-2">
                        <span className="min-w-0 flex-1 break-words">
                          Regional Surcharge
                          {activeRegionName
                            ? ` (${activeZoneName && activeZoneName !== "Administrative Provinces" && activeZoneName !== "Other" && activeRegionName !== activeZoneName
                                ? `${activeRegionName} — ${activeZoneName}`
                                : activeRegionName})`
                            : ""}
                        </span>
                        <span className="font-black text-emerald-800 shrink-0">
                          {formatCurrency(shippingBreakup.regionShippingFee ?? aiRegionResult?.charge ?? 0)}
                        </span>
                      </div>
                    </div>
                  )}

                  {appliedCoupon && (
                    <div className="flex justify-between text-emerald-600 font-bold">
                      <span>Coupon Discount ({appliedCoupon.code})</span>
                      <span>-{formatCurrency(couponDiscount)}</span>
                    </div>
                  )}

                  {/* Payment Method Selection */}
                  <div className="border-t border-slate-100 pt-3 space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Payment Method
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPaymentMethod("COD")}
                        className={`hidden items-center gap-2 p-3 rounded-xl border text-left transition-all ${
                          paymentMethod === "COD"
                            ? "border-amber-500 bg-amber-50/70 ring-2 ring-amber-400/40"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "COD" ? "border-amber-600 bg-amber-600" : "border-slate-300"}`}>
                          {paymentMethod === "COD" && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                            <Banknote className="h-3.5 w-3.5 text-slate-600" /> Cash on Delivery
                          </p>
                          <p className="text-[10px] text-slate-500">Pay when order arrives</p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPaymentMethod("AFRIMONEY")}
                        className={`flex items-center gap-2 p-3 rounded-xl border text-left transition-all ${
                          paymentMethod === "AFRIMONEY"
                            ? "border-orange-500 bg-orange-50/70 ring-2 ring-orange-400/40"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "AFRIMONEY" ? "border-orange-600 bg-orange-600" : "border-slate-300"}`}>
                          {paymentMethod === "AFRIMONEY" && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                            <span>📱</span> AfriMoney
                          </p>
                          <p className="text-[10px] text-slate-500">Push USSD PIN</p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPaymentMethod("ORANGE_MONEY")}
                        className={`flex items-center gap-2 p-3 rounded-xl border text-left transition-all ${
                          paymentMethod === "ORANGE_MONEY"
                            ? "border-orange-500 bg-orange-50/80 ring-2 ring-orange-400/40"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "ORANGE_MONEY" ? "border-orange-600 bg-orange-600" : "border-slate-300"}`}>
                          {paymentMethod === "ORANGE_MONEY" && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                            <span>🟠</span> Orange Money
                          </p>
                          <p className="text-[10px] text-slate-500">WebPay OTP Checkout</p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPaymentMethod("FLOAT")}
                        className={`flex items-center gap-2 p-3 rounded-xl border text-left transition-all ${
                          paymentMethod === "FLOAT"
                            ? "border-blue-500 bg-blue-50/70 ring-2 ring-blue-400/40"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "FLOAT" ? "border-blue-600 bg-blue-600" : "border-slate-300"}`}>
                          {paymentMethod === "FLOAT" && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                            <CreditCard className="h-3.5 w-3.5 text-blue-600" /> Float
                          </p>
                          <p className="text-[10px] text-slate-500">Flot App / MoMo / Card</p>
                        </div>
                      </button>
                    </div>

                    {paymentMethod === "AFRIMONEY" && (
                      <AfriMoneyPhoneField
                        value={afriPhone}
                        onChange={setAfriPhone}
                        suggestedPhone={suggestedAfriPhone}
                        onResetToSuggested={resetAfriPhone}
                        suggestedLabel={validAddressPhone ? "Use address number" : "Use account number"}
                        disabled={placing}
                        tone="amber"
                      />
                    )}

                    {paymentMethod === "ORANGE_MONEY" && <OrangeMoneyCheckoutNotice compact />}

                    {paymentMethod === "FLOAT" && (
                      <div className="mt-2 animate-in fade-in-50">
                        <FloatMethodSelector
                          value={floatSubType}
                          onChange={setFloatSubType}
                          disabled={placing}
                          compact
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-black text-slate-900">
                    <span>Grand Total</span>
                    <span className="text-amber-600 text-lg">{formatCurrency(cartGrandTotal)}</span>
                  </div>
                </div>

                {/* Place Order CTA */}
                <div className="pt-2 space-y-3">
                  <Button
                    type="button"
                    onClick={handlePlaceOrder}
                    disabled={placing || !selectedAddressId || productItems.length === 0}
                    className={`w-full h-12 sm:h-13 rounded-xl font-black text-base shadow-sm transition-all disabled:opacity-50 ${
                      paymentMethod === "FLOAT"
                        ? "bg-blue-600 text-white hover:bg-blue-700"
                        : paymentMethod === "ORANGE_MONEY"
                        ? "bg-orange-500 text-white hover:bg-orange-600"
                        : "bg-amber-400 text-slate-950 hover:bg-amber-500"
                    }`}
                  >
                    {placing ? (
                      <>
                        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                        {paymentMethod === "AFRIMONEY"
                          ? "Sending AfriMoney Prompt…"
                          : paymentMethod === "ORANGE_MONEY"
                          ? "Opening Orange Money WebPay…"
                          : paymentMethod === "FLOAT"
                          ? "Connecting to Float Gateway…"
                          : "Placing Order…"}
                      </>
                    ) : (
                      paymentMethod === "AFRIMONEY"
                        ? `Pay with AfriMoney • ${formatCurrency(cartGrandTotal)}`
                        : paymentMethod === "ORANGE_MONEY"
                        ? `Pay with Orange Money • ${formatCurrency(cartGrandTotal)}`
                        : paymentMethod === "FLOAT"
                        ? `Pay with Float • ${formatCurrency(cartGrandTotal)}`
                        : `Place Order (COD) • ${formatCurrency(cartGrandTotal)}`
                    )}
                  </Button>

                  {error && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-center text-xs font-semibold text-rose-700" role="alert">
                      {error}
                    </div>
                  )}

                  <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 font-medium pt-1">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                    <span>100% Safe & Secure Checkout</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* AfriMoney Push USSD Waiting Modal */}
      {waitingForAfriMoney && afriPromptInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 text-center">
            <div className="w-14 h-14 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center mx-auto ring-8 ring-amber-50">
              <Loader2 className="h-7 w-7 animate-spin" />
            </div>

            <div className="space-y-1">
              <h3 className="text-lg font-black text-slate-900">Approve on Your Phone</h3>
              <p className="text-xs text-slate-500 font-medium">
                Order <span className="font-bold text-slate-800">#{afriPromptInfo.orderNumber}</span>
              </p>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-950 space-y-2">
              <p className="font-semibold">{afriPromptInfo.message}</p>
              <div className="text-[11px] text-amber-800/90 space-y-0.5 text-left border-t border-amber-200/60 pt-2">
                <p>1. Check your phone screen for the prompt</p>
                <p>2. Enter your AfriMoney secret PIN</p>
                <p>3. Do not close this browser window</p>
              </div>
            </div>

            <div className="text-xs font-bold text-slate-400 flex items-center justify-center gap-1.5">
              <span>Time remaining:</span>
              <span className="font-mono text-amber-600 text-sm font-black">{formatPollingCountdown(afriPollingCountdown)}</span>
            </div>

            <div className="space-y-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={afriChecking}
                onClick={() => handleCheckAfriMoneyStatus()}
                className="w-full h-10 rounded-xl text-xs font-bold text-amber-700 border-amber-200 hover:bg-amber-50 flex items-center justify-center gap-2"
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

      {/* Float Hosted Checkout Waiting Modal */}
      {waitingForFloat && floatPaymentInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 text-center">
            <div className="w-14 h-14 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto ring-8 ring-blue-50">
              <CreditCard className="h-7 w-7" />
            </div>

            <div className="space-y-1">
              <h3 className="text-lg font-black text-slate-900">Finish Payment with Float</h3>
              <p className="text-xs text-slate-500 font-medium">
                Order <span className="font-bold text-slate-800">#{floatPaymentInfo.orderNumber}</span>
              </p>
            </div>

            <FloatPaymentInstructions
              flotType={floatPaymentInfo.flotType}
              paymentLink={floatPaymentInfo.paymentLink}
              ussdCode={floatPaymentInfo.ussdCode}
            />

            <p className="text-[11px] text-slate-500">
              This page is automatically waiting for confirmation and will redirect once payment is received.
            </p>

            <div className="space-y-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={floatChecking}
                onClick={() => handleCheckFloatStatus()}
                className="w-full h-11 rounded-xl text-xs font-bold text-slate-700 border-slate-200 hover:bg-slate-50 flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${floatChecking ? "animate-spin" : ""}`} />
                {floatChecking ? "Checking Status…" : "I Have Paid / Check Status"}
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleCancelFloat()}
                className="w-full rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100"
              >
                Cancel / Choose Another Method
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Orange Money WebPay Waiting Modal */}
      {waitingForOrange && orangePaymentInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <OrangeMoneyWaitingPanel
              title="Pay with Orange Money"
              subtitle={`Complete your payment for Order #${orangePaymentInfo.orderNumber} in Orange Money WebPay.`}
              paymentUrl={orangePaymentInfo.paymentUrl}
              orderRef={orangePaymentInfo.omOrderId || orangePaymentInfo.orderNumber}
              checking={orangeChecking}
              onCheckStatus={() => handleCheckOrangeStatus()}
              onCancel={() => handleCancelOrange()}
              cancelLabel="Cancel / Choose Another Method"
            />
          </div>
        </div>
      )}
    </PublicLayout>
  )
}
