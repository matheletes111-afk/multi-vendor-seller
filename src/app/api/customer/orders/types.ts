/**
 * Customer orders API types for app/api/customer/orders.
 */

export type OrderDetailItemApi = {
  id: string
  sellerId: string | null
  sellerStoreName: string | null
  itemStatus: string
  productId: string | null
  serviceId: string | null
  productNameSnapshot: string | null
  serviceNameSnapshot: string | null
  quantity: number
  price: number
  subtotal: number
  hasGst: boolean
  gstAmount: number
  subtotalInclGst: number | null
  imageUrl: string | null
  /** Service slot (for service orders). ISO date-time strings. */
  serviceSlotStartTime: string | null
  serviceSlotEndTime: string | null
  review: {
    id: string
    rating: number
    comment: string | null
    images: string[]
    isVerified: boolean
  } | null
  canReview: boolean
  shippingAmount: number
  returnAvailable: boolean
  /** When true (per variant), customer may request exchange instead of refund only. */
  replacementAllowed: boolean
  returnPolicyType: "RETURNABLE" | "NON_RETURNABLE" | null
  returnPolicyDays: number | null
  returnResolutionType: "REFUND" | "EXCHANGE" | null
  replacementOrderItemId: string | null
  /** Set on the new line created for an exchange; links back to the original item. */
  exchangeSourceOrderItemId: string | null
  exchangeTopUpAmount: number
  exchangeTopUpStatus: "NOT_REQUIRED" | "PENDING" | "COMPLETED" | null
  exchangeRefundDifferenceAmount: number
  exchangeRefundDifferenceStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  /** Customer's return reason (after a return is requested). */
  returnReason: string | null
  /** Uploaded photo URLs for the return request. */
  returnImages: string[]
  returnRequestStatus: "REQUESTED" | "ACCEPTED" | "REJECTED" | null
  pickupStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  refundStatus: "NOT_REQUESTED" | "PENDING" | "COMPLETED" | null
  deliveryProofImage: string | null
  deliveryOtp: string | null
  deliveryOtpExpires: string | null
  isSelfDelivery?: boolean
  statusHistory: {
    status: string
    location: string | null
    note: string | null
    createdAt: string
  }[]
}

export type CustomerOrderSellerGroupApi = {
  sellerId: string | null
  sellerStoreName: string | null
  summary: {
    subtotal: number
    tax: number
    shipping: number
    commission?: number
    total: number
  }
  itemStatuses: Record<string, number>
  derivedStatus: string
  itemCount: number
  isSelfDelivery?: boolean
  activeDeliveryTracking?: any
}

export type OrderDetailApi = {
  id: string
  orderNumber: string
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
  paymentMethod: string | null
  paymentStatus: string
  afriTxnId?: string | null
  afriFtxnId?: string | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
  omPaymentUrl?: string | null
  flotPaymentLink?: string | null
  flotPaymentType?: "in-app" | "momo" | "card" | null
  flotCode?: string | null
  ussdCode?: string | null
  afriMsisdn?: string | null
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
  deliveryRegion?: string
  deliveryZone?: string
  deliveryZoneLabel?: string
  invoiceUrl?: string
  invoicePdfUrl?: string
  qrVerifyUrl?: string
  dropoffLocation?: any
  createdAt: string
  sellerStoreName: string | null
  sellerGroups: CustomerOrderSellerGroupApi[]
  items: OrderDetailItemApi[]
  couponCode?: string | null
  couponDiscount?: number
  deliveryAssignments?: any[]
  activeDeliveryTracking?: any
  activeDeliveryTrackings?: any[]
}
