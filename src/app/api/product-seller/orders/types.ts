/**
 * Product-seller orders API types for app/api/product-seller/orders.
 */

export type SellerOrderDetailItemApi = {
  id: string
  itemStatus: string
  productNameSnapshot: string | null
  serviceNameSnapshot: string | null
  quantity: number
  price: number
  subtotal: number
  hasGst: boolean
  gstAmount: number
  subtotalInclGst: number | null
  imageUrl: string | null
  shippingAmount: number
  returnAvailable: boolean
  replacementAllowed: boolean
  returnResolutionType: "REFUND" | "EXCHANGE" | null
  replacementOrderItemId: string | null
  returnReason: string | null
  returnImages: string[]
  /** Present on the new line created for an exchange (points to original item). */
  exchangeSourceOrderItemId: string | null
  exchangeTopUpAmount: number
  exchangeTopUpStatus: "NOT_REQUIRED" | "PENDING" | "COMPLETED" | null
  exchangeRefundDifferenceAmount: number
  exchangeRefundDifferenceStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  returnRequestStatus: "REQUESTED" | "ACCEPTED" | "REJECTED" | null
  pickupStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  refundStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  deliveryProofImage: string | null
  pickupProofPhotos?: string[]
  deliveredAt: string | null
  deliveryOtp: string | null
  deliveryOtpExpires: string | null
  isSelfDelivery: boolean
  commissionAmount: number
  commissionRateSnapshot: number
  itemGross: number
  itemTotalWithShipping: number
  sellerNet: number
  netRevenue: number
  netPayout: number
  deliveryFeeDeducted: number
  deliveryFeeEarned: number
  settlementStatus?: string
  payoutReference?: string | null
  payoutMethod?: string | null
  payoutAccountSnapshot?: string | null
  payoutNote?: string | null
  payoutRequestedAt?: string | null
  payoutDisbursedAt?: string | null
  statusHistory: {
    status: string
    location: string | null
    note: string | null
    createdAt: string
  }[]
}

/** Allowed status values for seller PATCH (no REFUNDED). */
export const SELLER_ORDER_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const

export type SellerOrderStatusValue = (typeof SELLER_ORDER_STATUSES)[number]

export type PatchOrderStatusPayload = {
  status: SellerOrderStatusValue
  otp?: string
}

export type SellerOrderDetailApi = {
  id: string
  orderNumber: string
  /** True if any line on the order is delivered (cancelling any line is blocked). */
  orderHasDeliveredLine: boolean
  status: string
  totalAmount: number
  subtotal: number
  tax: number
  shipping: number
  weightShippingFee?: number | null
  dimensionShippingFee?: number | null
  regionShippingFee?: number | null
  shippingBreakup?: {
    weightShippingFee: number
    dimensionShippingFee: number
    regionShippingFee: number
    totalShippingFee: number
  }
  commission: number
  commissionRate: number
  paymentMethod: string | null
  paymentStatus: string
  afriTxnId?: string | null
  afriFtxnId?: string | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
  flotPaymentLink?: string | null
  flotPaymentType?: "in-app" | "momo" | "card" | null
  flotCode?: string | null
  ussdCode?: string | null
  paidAt?: string | null
  shippingFullName: string | null
  shippingPhone: string | null
  shippingAddressLine1: string | null
  shippingAddressLine2: string | null
  shippingCity: string | null
  shippingState: string | null
  shippingPostalCode: string | null
  shippingCountry: string | null
  shippingLatitude?: number | null
  shippingLongitude?: number | null
  dropoffLocation?: any
  createdAt: string
  customerName: string | null
  customerEmail: string | null
  customerPhone: string | null
  customerPhoneCountryCode: string | null
  items: SellerOrderDetailItemApi[]
  couponCode?: string | null
  couponDiscount?: number
  deliveryAssignments?: any[]
  deliveryBoyCharges?: number
  deliveryFeeDeducted?: number
  deliveryFeeEarned?: number
  customerPaidShipping?: number
  isSelfDelivery?: boolean
  itemGross?: number
  itemTotalWithShipping?: number
  sellerNet?: number
  netRevenue?: number
  netEarnings?: number
  activeDeliveryTracking?: any
  activeAssignment?: any
}
