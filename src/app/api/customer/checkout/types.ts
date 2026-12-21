/**
 * Checkout API types (addresses, place order) for app/api/customer/checkout.
 */

export type AddressApi = {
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

export type PlaceOrderPayload = {
  addressId: string
}

export type PlaceOrderOrderSummary = {
  orderId: string
  orderNumber: string
  sellerId: string
  totalAmount: number
  itemCount: number
  couponCode?: string
  couponDiscount?: number
}

export type PlaceOrderResponse =
  | {
      success: true
      orderIds: string[]
      orders: PlaceOrderOrderSummary[]
      paymentMethod?: string
      ussdPromptSent?: boolean
      afriTxnId?: string
      flotPaymentLink?: string | null
      flotOrderId?: string | null
      omPaymentUrl?: string | null
      omOrderId?: string | null
      omPayToken?: string | null
      omCurrency?: string
      message?: string
      shippingBreakup?: any
      error?: undefined
    }
  | {
      success?: false
      error: string
      orderIds?: undefined
      orders?: undefined
    }
