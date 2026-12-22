"use client"

import { useState, useEffect, Suspense, useRef } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { ShieldCheck, Plus, MapPin, Check, CreditCard, ShieldAlert, Pencil, Banknote, Loader2, ExternalLink, RefreshCw } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Card, CardContent } from "@/ui/card"
import { formatCurrency, extractFoodImages } from "@/lib/utils"
import { useSession } from "next-auth/react"
import { PublicLayout } from "@/components/site-layout"
import { GoogleAddressAutocomplete } from "@/components/google-address-autocomplete"
import { GoogleMapView } from "@/components/google-map-view"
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

type Address = {
  id: string
  fullName: string
  addressType: "HOME" | "OFFICE" | "OTHER"
  phone: string
  addressLine1: string
  addressLine2: string | null
  city: string
  state: string
  postalCode: string
  country: string
  latitude?: number | null
  longitude?: number | null
  isDefault: boolean
}

type FoodItem = {
  id: string
  name: string
  price: number
  discount?: number
  sellingPrice?: number
  restaurantSellerId: string
  restaurantName: string
  images: any
  image: string | null
}

type CartItem = {
  foodItemId: string
  name: string
  price: number
  quantity: number
  image: string | null
  isVeg: boolean
  category: string
}

type LocalFoodCart = {
  restaurantId: string
  restaurantName: string
  items: CartItem[]
}

function CheckoutContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { data: session, status } = useSession()

  const foodItemId = searchParams.get("foodItemId")
  const quantityRaw = searchParams.get("quantity")
  const quantity = parseInt(quantityRaw || "1")

  // Checkout source state
  const [isSingleItem, setIsSingleItem] = useState(true)
  const [singleFood, setSingleFood] = useState<FoodItem | null>(null)
  const [cartData, setCartData] = useState<LocalFoodCart | null>(null)
  
  const [loadingFood, setLoadingFood] = useState(true)
  const [addresses, setAddresses] = useState<Address[]>([])
  const [loadingAddresses, setLoadingAddresses] = useState(true)
  const [selectedAddressId, setSelectedAddressId] = useState<string>("")

  // New Address Form State
  const [showNewForm, setShowNewForm] = useState(false)
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null)
  const [fullName, setFullName] = useState("")
  const [phone, setPhone] = useState("")
  const [addressLine1, setAddressLine1] = useState("")
  const [addressLine2, setAddressLine2] = useState("")
  const [city, setCity] = useState("")
  const [state, setState] = useState("")
  const [postalCode, setPostalCode] = useState("")
  const [country, setCountry] = useState("Sierra Leone")
  const [addressType, setAddressType] = useState<"HOME" | "OFFICE" | "OTHER">("HOME")
  const [latitude, setLatitude] = useState<number | null>(null)
  const [longitude, setLongitude] = useState<number | null>(null)
  const [saveToProfile, setSaveToProfile] = useState(true)

  const handleOpenEdit = (addr: Address) => {
    setEditingAddressId(addr.id)
    setFullName(addr.fullName)
    setPhone(addr.phone)
    setAddressLine1(addr.addressLine1)
    setAddressLine2(addr.addressLine2 || "")
    setCity(addr.city)
    setState(addr.state)
    setPostalCode(addr.postalCode)
    setCountry(addr.country)
    setAddressType(addr.addressType)
    setLatitude(addr.latitude ?? null)
    setLongitude(addr.longitude ?? null)
    setSaveToProfile(true)
    setShowNewForm(true)
  }

  const [submittingOrder, setSubmittingOrder] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")

  const [paymentMethod, setPaymentMethod] = useState<"COD" | "AFRIMONEY" | "ORANGE_MONEY" | "FLOAT">("AFRIMONEY")
  const selectedFoodAddress = addresses.find((a) => a.id === selectedAddressId)
  const validFoodAddressPhone = sanitizeAfriMoneyCandidate(selectedFoodAddress?.phone)
  const validFoodFormPhone = sanitizeAfriMoneyCandidate(phone)
  const suggestedAfriPhone = validFoodAddressPhone || validFoodFormPhone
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
        const cancelRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          setWaitingForOrange(false)
          if (!isSingleItem) {
            localStorage.removeItem("meeem-food-cart")
          }
          router.push("/customer/food-orders")
          return
        }
      } catch (err) {
        console.warn("Error cancelling pending Orange food order:", err)
      }
    }
    setWaitingForOrange(false)
    setSubmittingOrder(false)
  }

  const handleCheckOrangeStatus = async (orderId?: string) => {
    const targetId = orderId || orangePaymentInfo?.orderId
    if (!targetId) return
    setOrangeChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        if (!isSingleItem) {
          localStorage.removeItem("meeem-food-cart")
        }
        router.push("/customer/food-orders")
      } else if (verifyData.paymentStatus === "FAILED") {
        if (orangePollIntervalRef.current) {
          clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = null
        }
        setWaitingForOrange(false)
        setSubmittingOrder(false)
        setErrorMessage("Orange Money payment failed or was cancelled. You may retry or choose another payment method.")
      }
    } catch (err) {
      console.warn("Orange Money food status check error:", err)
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
    setSubmittingOrder(false)
    const targetId = orderIdToCancel || floatPaymentInfo?.orderId
    if (targetId) {
      try {
        await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
      } catch (err) {
        console.warn("Error cancelling pending food order:", err)
      }
    }
  }

  const handleCheckFloatStatus = async (orderId?: string) => {
    const targetId = orderId || floatPaymentInfo?.orderId
    if (!targetId) return
    setFloatChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (floatPollIntervalRef.current) {
          clearInterval(floatPollIntervalRef.current)
          floatPollIntervalRef.current = null
        }
        if (!isSingleItem) {
          localStorage.removeItem("meeem-food-cart")
        }
        router.push("/customer/food-orders")
      }
    } catch (err) {
      console.warn("Float food order status check error:", err)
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
        const cancelRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/cancel-pending`, {
          method: "POST",
        })
        const cancelData = await cancelRes.json().catch(() => null)
        // Guard against race where webhook/callback completed payment just before cancel/timeout ran
        if (cancelData?.paymentStatus === "COMPLETED" || cancelData?.status === "CONFIRMED") {
          if (!isSingleItem) {
            localStorage.removeItem("meeem-food-cart")
          }
          router.push("/customer/food-orders")
          return true
        }
      } catch (err) {
        console.warn("Error cancelling pending food order:", err)
      }
    }
    setWaitingForAfriMoney(false)
    setSubmittingOrder(false)
    return false
  }

  const handleCheckAfriStatus = async (orderId?: string) => {
    const targetId = orderId || afriPromptInfo?.orderId
    if (!targetId) return
    setAfriChecking(true)
    try {
      const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(targetId)}/verify-payment?recheck=true`)
      const verifyData = await verifyRes.json()
      if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        if (!isSingleItem) {
          localStorage.removeItem("meeem-food-cart")
        }
        router.push("/customer/food-orders")
      } else if (verifyData.paymentStatus === "FAILED") {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = null
        }
        setWaitingForAfriMoney(false)
        setSubmittingOrder(false)
        setErrorMessage("AfriMoney payment was declined or failed. Please check your balance or try another payment method.")
      }
    } catch (err) {
      console.warn("Food order AfriMoney status check error:", err)
    } finally {
      setAfriChecking(false)
    }
  }

  const [couponCode, setCouponCode] = useState("")
  const [appliedCoupon, setAppliedCoupon] = useState<any | null>(null)
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState<string | null>(null)

  const fetchFood = async () => {
    if (!foodItemId) return
    try {
      const res = await fetch(`/api/customer/foods/${foodItemId}`)
      const data = await res.json()
      if (data.success) {
        setSingleFood(data.data)
      }
    } catch (err) {
      console.error("Failed to load food item:", err)
    } finally {
      setLoadingFood(false)
    }
  }

  const fetchAddresses = async () => {
    try {
      const res = await fetch("/api/customer/checkout/addresses")
      if (res.ok) {
        const data = await res.json()
        if (Array.isArray(data)) {
          setAddresses(data)
          const def = data.find(a => a.isDefault) || data[0]
          if (def) setSelectedAddressId(def.id)
        }
      }
    } catch (err) {
      console.error("Failed to load addresses:", err)
    } finally {
      setLoadingAddresses(false)
    }
  }

  useEffect(() => {
    if (status === "loading") return
    
    // Auth guard redirect
    if (!session) {
      const currentPath = window.location.pathname + window.location.search
      router.push(`/customer/login?callbackUrl=${encodeURIComponent(currentPath)}`)
      return
    }
    if (session.user.role !== "CUSTOMER") {
      router.push("/")
      return
    }

    // Determine checkout source (Query parameter OR LocalStorage cart)
    if (foodItemId) {
      setIsSingleItem(true)
      fetchFood()
    } else {
      setIsSingleItem(false)
      const stored = localStorage.getItem("meeem-food-cart")
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as LocalFoodCart
          if (parsed && parsed.items && parsed.items.length > 0) {
            setCartData(parsed)
            const targetRestoId = parsed.restaurantId || (parsed as any).restaurantSellerId
            if (targetRestoId) {
              fetch(`/api/customer/restaurants/${targetRestoId}`)
                .then((r) => r.json())
                .then((data) => {
                  if (data.success && Array.isArray(data.data?.foods)) {
                    const foodMap = new Map<string, any>(data.data.foods.map((f: any) => [f.id, f]))
                    let changed = false
                    const refreshedItems = parsed.items.map((item) => {
                      const latest = foodMap.get(item.foodItemId)
                      if (latest) {
                        const effective =
                          typeof latest.sellingPrice === "number"
                            ? latest.sellingPrice
                            : Math.max(0, latest.price - (latest.discount || 0))
                        if (effective !== item.price) {
                          changed = true
                          return { ...item, price: effective }
                        }
                      }
                      return item
                    })
                    if (changed) {
                      const updatedCart = { ...parsed, items: refreshedItems }
                      setCartData(updatedCart)
                      localStorage.setItem("meeem-food-cart", JSON.stringify(updatedCart))
                    }
                  }
                })
                .catch((e) => {
                  console.error("Could not refresh food cart prices:", e)
                })
            }
          }
        } catch (e) {
          console.error("Error reading food cart from localStorage", e)
        }
      }
      setLoadingFood(false)
    }

    fetchAddresses()
  }, [session, status, foodItemId])

  const handlePlaceOrder = async () => {
    setErrorMessage("")
    setSubmittingOrder(true)

    try {
      let deliveryDetails: Omit<Address, "id" | "isDefault">

      if (showNewForm || !selectedAddressId) {
        if (!fullName || !phone || !addressLine1 || !city || !state || !postalCode || !country) {
          setErrorMessage("Please fill all required address fields.")
          setSubmittingOrder(false)
          return
        }

        deliveryDetails = {
          fullName,
          phone,
          addressLine1,
          addressLine2: addressLine2 || null,
          city,
          state,
          postalCode,
          country,
          addressType,
          latitude,
          longitude,
        }

        // Save to address book if selected
        if (saveToProfile) {
          const url = editingAddressId
            ? `/api/customer/checkout/addresses/${editingAddressId}`
            : "/api/customer/checkout/addresses"
          const method = editingAddressId ? "PATCH" : "POST"

          const res = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...deliveryDetails, isDefault: !editingAddressId && addresses.length === 0 })
          })
          if (!res.ok) {
            console.warn("Failed to save address to address book, continuing with order placement")
          }
        }
      } else {
        const addr = addresses.find(a => a.id === selectedAddressId)
        if (!addr) {
          setErrorMessage("Selected address not found.")
          setSubmittingOrder(false)
          return
        }
        deliveryDetails = addr
      }

      // Gather items and restaurant details based on source
      let restaurantSellerId = ""
      let orderItems: Array<{ foodItemId: string; quantity: number }> = []

      if (isSingleItem) {
        if (!singleFood) {
          setErrorMessage("Single food item details not loaded.")
          setSubmittingOrder(false)
          return
        }
        restaurantSellerId = singleFood.restaurantSellerId
        orderItems = [{ foodItemId: singleFood.id, quantity }]
      } else {
        if (!cartData || cartData.items.length === 0) {
          setErrorMessage("Your cart is empty.")
          setSubmittingOrder(false)
          return
        }
        restaurantSellerId = cartData.restaurantId
        orderItems = cartData.items.map(i => ({
          foodItemId: i.foodItemId,
          quantity: i.quantity
        }))
      }

      if (paymentMethod === "AFRIMONEY") {
        const afriValidationError = validateAfriMoneyPhone(afriPhone)
        if (afriValidationError) {
          setErrorMessage(afriValidationError)
          setSubmittingOrder(false)
          return
        }
      }

      // Submit checkout
      const orderRes = await fetch("/api/customer/foods/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurantSellerId,
          items: orderItems,
          deliveryFullName: deliveryDetails.fullName,
          deliveryPhone: deliveryDetails.phone,
          deliveryAddressLine1: deliveryDetails.addressLine1,
          deliveryAddressLine2: deliveryDetails.addressLine2,
          deliveryCity: deliveryDetails.city,
          deliveryState: deliveryDetails.state,
          deliveryPostalCode: deliveryDetails.postalCode,
          deliveryCountry: deliveryDetails.country,
          couponCode: appliedCoupon ? appliedCoupon.code : undefined,
          paymentMethod,
          flotPaymentType: paymentMethod === "FLOAT" ? floatSubType : undefined,
          payerMsisdn: paymentMethod === "AFRIMONEY" ? afriPhone.trim() : undefined,
        })
      })

      const orderData = await orderRes.json()
      if (orderData.success) {
        if (paymentMethod === "COD") {
          if (!isSingleItem) {
            localStorage.removeItem("meeem-food-cart")
          }
          router.push("/customer/food-orders")
          return
        }

        if (paymentMethod === "AFRIMONEY" && orderData.ussdPromptSent) {
          setWaitingForAfriMoney(true)
          setAfriPromptInfo({
            orderId: orderData.data.id,
            orderNumber: orderData.data.orderNumber,
            message: orderData.message || "A USSD payment prompt has been sent to your phone. Please check your screen and enter your PIN.",
          })
          setAfriPollingCountdown(AFRIMONEY_POLL_TIMEOUT_SECONDS)

          const orderId = orderData.data.id
          let attempts = 0
          const maxAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS // 100 * 3s = 300s (5 minutes)
          if (pollIntervalRef.current) clearInterval(pollIntervalRef.current)
          pollIntervalRef.current = setInterval(async () => {
            attempts++
            setAfriPollingCountdown((prev) =>
              Math.max(0, prev - AFRIMONEY_POLL_INTERVAL_MS / 1000)
            )
            try {
              const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (pollIntervalRef.current) {
                  clearInterval(pollIntervalRef.current)
                  pollIntervalRef.current = null
                }
                if (!isSingleItem) {
                  localStorage.removeItem("meeem-food-cart")
                }
                router.push("/customer/food-orders")
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (pollIntervalRef.current) {
                  clearInterval(pollIntervalRef.current)
                  pollIntervalRef.current = null
                }
                setWaitingForAfriMoney(false)
                setSubmittingOrder(false)
                setErrorMessage("AfriMoney payment was declined or failed. Please check your balance or try another payment method.")
                return
              }
            } catch (err) {
              console.warn("Food order payment verification error:", err)
            }

            if (attempts >= maxAttempts) {
              if (pollIntervalRef.current) {
                clearInterval(pollIntervalRef.current)
                pollIntervalRef.current = null
              }
              const alreadyCompleted = await handleCancelAfriMoney(orderId)
              if (!alreadyCompleted) {
                setErrorMessage("AfriMoney payment prompt timed out after 5 minutes. Please try again or try another payment method.")
              }
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        const nextLink = orderData.flotPaymentLink || null
        const nextCode = orderData.flotCode || orderData.ussdCode || null
        const nextType: FloatSubType = orderData.flotPaymentType || floatSubType
        if (paymentMethod === "FLOAT" && (nextLink || nextCode)) {
          setWaitingForFloat(true)
          setFloatPaymentInfo({
            orderId: orderData.data.id,
            orderNumber: orderData.data.orderNumber,
            paymentLink: nextLink,
            ussdCode: nextCode,
            flotType: nextType,
            flotOrderId: orderData.flotOrderId || "",
          })

          if (nextType === "card" && nextLink && /^https?:\/\//i.test(nextLink)) {
            window.open(nextLink, "_blank", "noopener,noreferrer")
          }

          const orderId = orderData.data.id
          let floatAttempts = 0
          const maxFloatAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS // 100 * 3s = 300s (5 minutes)
          if (floatPollIntervalRef.current) clearInterval(floatPollIntervalRef.current)
          floatPollIntervalRef.current = setInterval(async () => {
            floatAttempts++
            try {
              const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (floatPollIntervalRef.current) {
                  clearInterval(floatPollIntervalRef.current)
                  floatPollIntervalRef.current = null
                }
                if (!isSingleItem) {
                  localStorage.removeItem("meeem-food-cart")
                }
                router.push("/customer/food-orders")
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (floatPollIntervalRef.current) {
                  clearInterval(floatPollIntervalRef.current)
                  floatPollIntervalRef.current = null
                }
                setWaitingForFloat(false)
                setSubmittingOrder(false)
                setErrorMessage("Float card payment was declined or failed. You may retry or choose another payment method.")
                return
              }
            } catch (err) {
              console.warn("Food order Float verification error:", err)
            }

            if (floatAttempts >= maxFloatAttempts) {
              if (floatPollIntervalRef.current) {
                clearInterval(floatPollIntervalRef.current)
                floatPollIntervalRef.current = null
              }
              setErrorMessage("Automatic checking paused after 5 minutes. If you finished Float payment, click 'Check Payment Status'.")
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        if (paymentMethod === "ORANGE_MONEY" && orderData.omPaymentUrl) {
          setWaitingForOrange(true)
          setOrangePaymentInfo({
            orderId: orderData.data.id,
            orderNumber: orderData.data.orderNumber,
            paymentUrl: orderData.omPaymentUrl,
            omOrderId: orderData.omOrderId || "",
          })
          try {
            window.open(orderData.omPaymentUrl, "_blank", "noopener,noreferrer")
          } catch {
            // Popup blocked; modal button lets user open
          }

          const orderId = orderData.data.id
          let omAttempts = 0
          const maxOmAttempts = AFRIMONEY_POLL_MAX_ATTEMPTS
          if (orangePollIntervalRef.current) clearInterval(orangePollIntervalRef.current)
          orangePollIntervalRef.current = setInterval(async () => {
            omAttempts++
            try {
              const verifyRes = await fetch(`/api/customer/foods/orders/${encodeURIComponent(orderId)}/verify-payment`)
              const verifyData = await verifyRes.json()
              if (verifyData.success || verifyData.paymentStatus === "COMPLETED") {
                if (orangePollIntervalRef.current) {
                  clearInterval(orangePollIntervalRef.current)
                  orangePollIntervalRef.current = null
                }
                if (!isSingleItem) {
                  localStorage.removeItem("meeem-food-cart")
                }
                router.push("/customer/food-orders")
                return
              } else if (verifyData.paymentStatus === "FAILED") {
                if (orangePollIntervalRef.current) {
                  clearInterval(orangePollIntervalRef.current)
                  orangePollIntervalRef.current = null
                }
                setWaitingForOrange(false)
                setSubmittingOrder(false)
                setErrorMessage("Orange Money payment failed or was cancelled. You may retry or choose another payment method.")
                return
              }
            } catch (err) {
              console.warn("Food order Orange Money verification error:", err)
            }

            if (omAttempts >= maxOmAttempts) {
              if (orangePollIntervalRef.current) {
                clearInterval(orangePollIntervalRef.current)
                orangePollIntervalRef.current = null
              }
              setErrorMessage("Automatic checking paused after 5 minutes. If you completed Orange Money payment, click 'I Have Paid'.")
            }
          }, AFRIMONEY_POLL_INTERVAL_MS)
          return
        }

        if (!isSingleItem) {
          localStorage.removeItem("meeem-food-cart")
        }
        router.push("/customer/food-orders")
        return
      } else {
        setErrorMessage(orderData.error || "Failed to place order. Please try again.")
      }
    } catch (error: any) {
      setErrorMessage("An unexpected error occurred.")
      console.error(error)
    } finally {
      if (paymentMethod !== "AFRIMONEY" && paymentMethod !== "FLOAT" && paymentMethod !== "ORANGE_MONEY") {
        setSubmittingOrder(false)
      }
    }
  }

  const handleApplyCoupon = async (codeToApply?: string) => {
    const targetCode = (codeToApply ?? couponCode).trim()
    if (!targetCode) return
    setCouponCode(targetCode)
    setCouponLoading(true)
    setCouponError(null)
    try {
      const singlePrice = singleFood
        ? (singleFood.sellingPrice ?? (singleFood.discount ? Math.max(0, singleFood.price - singleFood.discount) : singleFood.price))
        : 0
      const itemsPayload = isSingleItem && singleFood
        ? [{ foodItemId: singleFood.id, price: singlePrice, quantity }]
        : (cartData ? cartData.items.map(i => ({ foodItemId: i.foodItemId, price: i.price, quantity: i.quantity })) : [])

      const res = await fetch("/api/customer/coupons/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: targetCode,
          type: "FOOD",
          subtotal: orderSubtotal,
          items: itemsPayload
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

  if (loadingFood || loadingAddresses) {
    return (
      <div className="container mx-auto px-4 py-16 text-center space-y-4 max-w-lg">
        <div className="h-12 w-12 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-slate-500 font-bold">Setting up checkout...</p>
      </div>
    )
  }

  // Calculate order items representation
  const hasItems = isSingleItem ? !!singleFood : (cartData && cartData.items.length > 0)

  if (!hasItems) {
    return (
      <div className="container mx-auto px-4 py-16 text-center space-y-6 max-w-md">
        <ShieldAlert className="h-16 w-16 text-amber-600 mx-auto" />
        <h2 className="text-xl font-black text-slate-800">Checkout Error</h2>
        <p className="text-slate-500">Your basket is empty or the selected item is unavailable.</p>
        <Link href="/foods">
          <Button className="bg-amber-500 text-amber-950 rounded-full font-bold px-6">Return to Menu</Button>
        </Link>
      </div>
    )
  }

  const singleFoodPrice = singleFood
    ? (singleFood.sellingPrice ?? (singleFood.discount ? Math.max(0, singleFood.price - singleFood.discount) : singleFood.price))
    : 0
  const restaurantName = isSingleItem ? singleFood?.restaurantName : cartData?.restaurantName
  const orderSubtotal = isSingleItem 
    ? singleFoodPrice * quantity
    : (cartData ? cartData.items.reduce((acc, i) => acc + i.price * i.quantity, 0) : 0)
  const couponDiscount = appliedCoupon ? appliedCoupon.discountAmount : 0

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl space-y-8 animate-in fade-in duration-500">
      <div className="space-y-2">
        <h1 className="text-3xl font-black text-slate-900 tracking-tight">Checkout</h1>
        <p className="text-slate-500 font-medium text-sm">Please review your delivery details and place your order.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
        {/* Left Columns: Address Details */}
        <div className="lg:col-span-2 space-y-6">
          {/* Address Selector */}
          <div className="bg-white rounded-3xl border border-slate-100 p-6 shadow-sm space-y-4">
            <h2 className="text-lg font-black text-slate-950 flex items-center gap-2">
              <MapPin className="h-5 w-5 text-amber-600" /> Delivery Address
            </h2>

            {!showNewForm && addresses.length > 0 ? (
              <div className="space-y-3">
                <div className="grid gap-3">
                  {addresses.map((addr) => (
                    <div
                      key={addr.id}
                      onClick={() => setSelectedAddressId(addr.id)}
                      className={`border rounded-2xl p-4 flex items-start gap-3 cursor-pointer transition-all ${
                        selectedAddressId === addr.id
                          ? "border-amber-500 bg-amber-50/10 shadow-sm"
                          : "border-slate-100 bg-slate-50 hover:bg-slate-100"
                      }`}
                    >
                      <div className={`h-5 w-5 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                        selectedAddressId === addr.id
                          ? "border-amber-500 bg-amber-500 text-white"
                          : "border-slate-300 bg-white"
                      }`}>
                        {selectedAddressId === addr.id && <Check className="h-3 w-3" />}
                      </div>

                      <div className="flex-1 min-w-0 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-800 text-sm">{addr.fullName}</span>
                            <span className="bg-slate-200/60 text-slate-600 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider">
                              {addr.addressType}
                            </span>
                            {addr.isDefault && (
                              <span className="bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border border-amber-200">
                                Default
                              </span>
                            )}
                          </div>
                          <p className="text-slate-600 text-xs mt-1.5 leading-relaxed font-semibold">
                            {addr.addressLine1}, {addr.addressLine2 ? `${addr.addressLine2}, ` : ""}{addr.city}, {addr.state} - {addr.postalCode}, {addr.country}
                          </p>
                          <p className="text-slate-500 text-[11px] font-bold mt-1">Phone: {addr.phone}</p>
                        </div>
                        
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 shrink-0 p-0 text-slate-400 hover:text-slate-900 rounded-lg hover:bg-slate-200/50"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleOpenEdit(addr)
                          }}
                          aria-label="Edit address"
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                {(() => {
                  const selectedAddr = addresses.find((a) => a.id === selectedAddressId)
                  if (!selectedAddr) return null
                  return (
                    <div className="mt-3 space-y-1.5">
                      <span className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-emerald-600" /> Delivery Location Map
                      </span>
                      <GoogleMapView
                        lat={selectedAddr.latitude != null ? Number(selectedAddr.latitude) : null}
                        lng={selectedAddr.longitude != null ? Number(selectedAddr.longitude) : null}
                        address={`${selectedAddr.addressLine1}, ${selectedAddr.city}, ${selectedAddr.state} ${selectedAddr.postalCode}`}
                        title={selectedAddr.fullName}
                        height="180px"
                      />
                    </div>
                  )
                })()}

                <Button
                  variant="outline"
                  onClick={() => setShowNewForm(true)}
                  className="rounded-xl border-slate-200 font-bold text-xs uppercase tracking-widest text-slate-600 h-10 w-full flex items-center justify-center gap-2"
                >
                  <Plus className="h-4 w-4" /> Add New Address
                </Button>
              </div>
            ) : (
              // New Address Form
              <div className="space-y-4 pt-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-amber-800 uppercase tracking-wider block">Search Address with Google Maps (Auto-fills form & map)</label>
                  <GoogleAddressAutocomplete
                    key={editingAddressId || "new-food-address"}
                    defaultValue={[addressLine1, city, state].filter(Boolean).join(", ")}
                    onAddressSelect={(parsed) => {
                      if (parsed.addressLine1) setAddressLine1(parsed.addressLine1)
                      if (parsed.addressLine2) setAddressLine2(parsed.addressLine2)
                      if (parsed.city) setCity(parsed.city)
                      if (parsed.state) setState(parsed.state)
                      if (parsed.postalCode) setPostalCode(parsed.postalCode)
                      if (parsed.country) setCountry(parsed.country)
                      if (parsed.lat != null) setLatitude(parsed.lat)
                      if (parsed.lng != null) setLongitude(parsed.lng)
                    }}
                  />
                  {(latitude != null || addressLine1) && (
                    <div className="mt-2.5">
                      <GoogleMapView
                        lat={latitude}
                        lng={longitude}
                        address={[addressLine1, city, state, postalCode].filter(Boolean).join(", ")}
                        title={fullName || "Address Location"}
                        height="190px"
                        draggable
                        onLocationChange={(loc) => {
                          setLatitude(loc.lat)
                          setLongitude(loc.lng)
                          if (loc.addressLine1) setAddressLine1(loc.addressLine1)
                          if (loc.city) setCity(loc.city)
                          if (loc.state) setState(loc.state)
                          if (loc.postalCode) setPostalCode(loc.postalCode)
                          if (loc.country) setCountry(loc.country)
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Full Name *</label>
                    <Input
                      placeholder="e.g. John Doe"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Phone Number *</label>
                    <Input
                      type="tel"
                      inputMode="tel"
                      placeholder="e.g. +23288123456"
                      value={phone}
                      onChange={(e) => {
                        const sanitized = e.target.value.replace(/(?!^\+)[^\d]/g, "")
                        setPhone(sanitized)
                      }}
                      pattern="^\+?[0-9]{6,15}$"
                      title="Phone number must contain only numbers (6 to 15 digits)."
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Address Line 1 *</label>
                  <Input
                    placeholder="Street address, P.O. box, company name"
                    value={addressLine1}
                    onChange={(e) => setAddressLine1(e.target.value)}
                    className="rounded-xl border-slate-200 text-sm h-10"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Address Line 2 (Optional)</label>
                  <Input
                    placeholder="Apartment, suite, unit, building, floor, etc."
                    value={addressLine2}
                    onChange={(e) => setAddressLine2(e.target.value)}
                    className="rounded-xl border-slate-200 text-sm h-10"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">City *</label>
                    <Input
                      placeholder="e.g. Freetown"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">State / Region *</label>
                    <Input
                      placeholder="e.g. Western Area"
                      value={state}
                      onChange={(e) => setState(e.target.value)}
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Postal / ZIP Code *</label>
                    <Input
                      placeholder="e.g. 00232"
                      value={postalCode}
                      onChange={(e) => setPostalCode(e.target.value)}
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Country *</label>
                    <Input
                      placeholder="e.g. Sierra Leone"
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className="rounded-xl border-slate-200 text-sm h-10"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Address Type</label>
                  <div className="flex gap-2">
                    {(["HOME", "OFFICE", "OTHER"] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setAddressType(type)}
                        className={`flex-1 py-2 text-xs font-bold rounded-xl border transition-all ${
                          addressType === type
                            ? "bg-slate-900 border-slate-900 text-white shadow-md"
                            : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {type}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 py-1">
                  <input
                    type="checkbox"
                    id="save_addr"
                    checked={saveToProfile}
                    onChange={(e) => setSaveToProfile(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-amber-500 focus:ring-amber-500"
                  />
                  <label htmlFor="save_addr" className="text-xs font-bold text-slate-600 cursor-pointer">
                    Save address to my address book for future orders
                  </label>
                </div>

                {addresses.length > 0 && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setShowNewForm(false)
                      setEditingAddressId(null)
                    }}
                    className="text-xs font-bold text-amber-500 hover:text-amber-600"
                  >
                    Cancel &amp; select saved address
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Order Summary */}
        <div className="space-y-6">
          <div className="bg-white border border-slate-100 rounded-[2rem] p-6 shadow-lg space-y-6">
            <h3 className="font-black text-slate-900 text-base">Order Summary</h3>

            {/* Display list of dishes */}
            <div className="space-y-4">
              {isSingleItem && singleFood ? (
                <div className="flex items-start justify-between gap-3 text-sm">
                  <div className="flex items-center gap-3">
                    {(() => {
                      const imgs = extractFoodImages(singleFood.images)
                      const imageUrl = imgs[0] || singleFood.image || null;
                      return imageUrl ? (
                        <div className="relative w-14 h-14 rounded-xl overflow-hidden border border-slate-100 shadow-sm shrink-0">
                          <img src={imageUrl} alt={singleFood.name} className="w-full h-full object-cover" />
                        </div>
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-slate-100 flex items-center justify-center text-[10px] text-muted-foreground font-bold shrink-0">No Image</div>
                      );
                    })()}
                    <div>
                      <p className="font-bold text-slate-800 line-clamp-2">{singleFood.name}</p>
                      <p className="text-slate-400 text-xs font-bold mt-0.5">By {restaurantName}</p>
                      {singleFood.discount && singleFood.discount > 0 ? (
                        <div className="flex items-baseline gap-1 mt-0.5">
                          <span className="text-xs font-black text-amber-600">{formatCurrency(singleFoodPrice)}</span>
                          <span className="text-[10px] text-slate-400 line-through">{formatCurrency(singleFood.price)}</span>
                        </div>
                      ) : (
                        <p className="text-slate-600 text-[10px] font-bold mt-0.5">{formatCurrency(singleFood.price)} each</p>
                      )}
                    </div>
                  </div>
                  <span className="font-bold text-slate-600 shrink-0">x {quantity}</span>
                </div>
              ) : (
                cartData?.items.map(item => (
                  <div key={item.foodItemId} className="flex items-start justify-between gap-3 text-sm">
                    <div className="flex items-center gap-3">
                      {item.image ? (
                        <div className="relative w-14 h-14 rounded-xl overflow-hidden border border-slate-100 shadow-sm shrink-0">
                          <img src={item.image} alt={item.name} className="w-full h-full object-cover" />
                        </div>
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-slate-150 flex items-center justify-center text-[10px] text-muted-foreground font-bold shrink-0">No Image</div>
                      )}
                      <div>
                        <p className="font-bold text-slate-800 line-clamp-2">{item.name}</p>
                        <p className="text-slate-400 text-[10px] font-bold mt-0.5">{formatCurrency(item.price)} each</p>
                      </div>
                    </div>
                    <span className="font-bold text-slate-600 shrink-0">x {item.quantity}</span>
                  </div>
                ))
              )}

              {/* Coupon Section */}
              <div className="mt-4 border-t border-slate-100 pt-3">
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Promo Code</label>
                <div className="flex gap-2">
                  <Input
                    placeholder="Enter coupon code"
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
                    <Button type="button" disabled={couponLoading || !couponCode.trim()} onClick={() => handleApplyCoupon()} className="h-9 text-xs rounded-xl bg-amber-500 hover:bg-amber-600 text-amber-950 font-bold">
                      Apply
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
                  type="FOOD"
                  subtotal={orderSubtotal}
                  onApplyCoupon={(code) => handleApplyCoupon(code)}
                  appliedCode={appliedCoupon?.code}
                  loading={couponLoading}
                />
              </div>

              <hr className="border-slate-100" />

              <div className="space-y-2">
                <div className="flex justify-between text-xs font-bold text-slate-500">
                  <span>Subtotal</span>
                  <span>{formatCurrency(orderSubtotal)}</span>
                </div>
                <div className="flex justify-between text-xs font-bold text-slate-500">
                  <span>Delivery Charge</span>
                  <span className="text-emerald-600 font-black">FREE</span>
                </div>
                {appliedCoupon && (
                  <div className="flex justify-between text-xs font-bold text-emerald-600">
                    <span>Coupon Discount ({appliedCoupon.code})</span>
                    <span>-{formatCurrency(couponDiscount)}</span>
                  </div>
                )}
              </div>

              {/* Payment Method Selector */}
              <div className="border-t border-slate-100 pt-3 space-y-2">
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Payment Method</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod("COD")}
                    className={`hidden items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                      paymentMethod === "COD"
                        ? "border-amber-500 bg-amber-50/70 ring-2 ring-amber-400/40"
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "COD" ? "border-amber-600 bg-amber-600" : "border-slate-300"}`}>
                      {paymentMethod === "COD" && <div className="w-1 h-1 rounded-full bg-white" />}
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-900 flex items-center gap-1">
                        <Banknote className="h-3 w-3 text-slate-500" /> Cash on Delivery
                      </p>
                      <p className="text-[9px] text-slate-500">Pay on Delivery</p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPaymentMethod("AFRIMONEY")}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                      paymentMethod === "AFRIMONEY"
                        ? "border-orange-500 bg-orange-50/70 ring-2 ring-orange-400/40"
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${paymentMethod === "AFRIMONEY" ? "border-orange-600 bg-orange-600" : "border-slate-300"}`}>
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
                        <CreditCard className="h-3 w-3 text-blue-600" /> Float
                      </p>
                      <p className="text-[9px] text-slate-500">Flot App / MoMo / Card</p>
                    </div>
                  </button>
                </div>

                {paymentMethod === "AFRIMONEY" && (
                  <AfriMoneyPhoneField
                    value={afriPhone}
                    onChange={setAfriPhone}
                    suggestedPhone={suggestedAfriPhone}
                    onResetToSuggested={resetAfriPhone}
                    suggestedLabel={validFoodAddressPhone ? "Use address number" : "Use phone number"}
                    disabled={submittingOrder}
                    tone="amber"
                    compact
                    helperText="You will receive an instant prompt on your phone to enter your PIN and approve payment."
                  />
                )}

                {paymentMethod === "ORANGE_MONEY" && <OrangeMoneyCheckoutNotice compact />}

                {paymentMethod === "FLOAT" && (
                  <div className="mt-2">
                    <FloatMethodSelector
                      value={floatSubType}
                      onChange={setFloatSubType}
                      disabled={submittingOrder}
                      compact
                    />
                  </div>
                )}
              </div>

              <hr className="border-slate-100" />

              <div className="flex justify-between items-end">
                <span className="font-black text-slate-800 text-sm uppercase">Total Amount</span>
                <span className="text-2xl font-black text-amber-700 leading-none">{formatCurrency(Math.max(0, orderSubtotal - couponDiscount))}</span>
              </div>
            </div>

            {errorMessage && (
              <div className="bg-rose-50 border border-rose-100 text-rose-600 px-4 py-3 rounded-2xl text-xs font-bold flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <Button
              onClick={handlePlaceOrder}
              disabled={submittingOrder}
              className={`rounded-2xl font-black text-xs uppercase tracking-widest w-full h-12 flex items-center justify-center gap-2 shadow-lg border ${
                paymentMethod === "FLOAT"
                  ? "bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/25 border-blue-700/20"
                  : paymentMethod === "ORANGE_MONEY"
                  ? "bg-orange-500 hover:bg-orange-600 text-white shadow-orange-500/25 border-orange-600/20"
                  : "bg-amber-500 hover:bg-amber-600 text-amber-950 shadow-amber-500/25 border-amber-600/10"
              }`}
            >
              {submittingOrder ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {paymentMethod === "AFRIMONEY"
                    ? "Sending Prompt..."
                    : paymentMethod === "ORANGE_MONEY"
                    ? "Opening Orange Money WebPay..."
                    : paymentMethod === "FLOAT"
                    ? "Connecting to Float Gateway..."
                    : "Placing Order..."}
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4.5 w-4.5" />
                  {paymentMethod === "AFRIMONEY"
                    ? "Pay with AfriMoney"
                    : paymentMethod === "ORANGE_MONEY"
                    ? "Pay with Orange Money"
                    : paymentMethod === "FLOAT"
                    ? "Pay with Float"
                    : "Confirm & Place Order (COD)"}
                </>
              )}
            </Button>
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
                onClick={() => handleCheckAfriStatus()}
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
                Food Order <span className="font-bold text-slate-800">#{floatPaymentInfo.orderNumber}</span>
              </p>
            </div>

            <FloatPaymentInstructions
              flotType={floatPaymentInfo.flotType}
              paymentLink={floatPaymentInfo.paymentLink}
              ussdCode={floatPaymentInfo.ussdCode}
            />

            <p className="text-[11px] text-slate-500">
              This page is automatically monitoring payment status and will confirm your food order once received.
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
              subtitle={`Complete your payment for Food Order #${orangePaymentInfo.orderNumber} on Orange Money WebPay.`}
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
    </div>
  )
}

export default function CheckoutPage() {
  return (
    <PublicLayout>
      <Suspense fallback={
        <div className="container mx-auto px-4 py-16 text-center space-y-4 max-w-lg">
          <div className="h-12 w-12 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-slate-500 font-bold">Setting up checkout...</p>
        </div>
      }>
        <CheckoutContent />
      </Suspense>
    </PublicLayout>
  )
}
