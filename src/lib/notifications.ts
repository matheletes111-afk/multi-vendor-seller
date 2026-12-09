import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, PlanType, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { resolveActorGroupFromRole, scheduleActivityLog } from "@/lib/activity-logger"
import { formatCurrency } from "@/lib/utils"
import { sendPushNotificationToUser } from "@/lib/firebase-messaging"
import { getAppBaseUrl, sendNotificationSms } from "@/lib/twilio-sms"
import { PAYMENT_REQUEST_REVIEW_MODULES } from "@/lib/permissions"
import {
  PARTNER_TYPE_LABELS,
  formatPaymentSnapshotSummary,
  getOfficialSupportEmail,
  getPartnerAdminDetailHref,
  getPartnerSettingsHref,
  resolvePartnerContextById,
} from "@/lib/payment-lock"
import {
  sendAdminNewOrderEmail,
  sendEmail,
  sendFoodOrderConfirmationEmail,
  sendFoodOrderStatusUpdateEmail,
  sendHotelBookingConfirmationEmail,
  sendHotelBookingStatusUpdateEmail,
  sendHotelNewBookingEmail,
  sendOrderConfirmationEmail,
  sendOrderItemStatusUpdateEmail,
  sendRestaurantNewOrderEmail,
  sendSellerApprovalEmail,
  sendSellerNewOrderEmail,
  sendSellerSuspensionEmail,
  sendSupportTicketReplyEmail,
} from "@/lib/email"

export type NotificationPriority = "HIGH" | "MODERATE" | "LOW"

export interface DispatchUserNotificationInput {
  priority: NotificationPriority
  userId?: string | null
  email?: string | null
  phone?: string | null
  phoneCountryCode?: string | null
  title: string
  body: string
  smsBody?: string
  emailSubject?: string
  emailHtml?: string
  /**
   * Optional wrapper calling an existing `src/lib/email.ts` helper.
   * Existing helpers send Email when `email` exists and fall back to SMS when `!email && phone`.
   * For `HIGH` priority, this dispatcher also sends SMS when both `email` and `phone` exist.
   */
  customEmailDispatch?: () => Promise<unknown>
  data?: Record<string, string>
  channelId?: string
  skipPush?: boolean
  inApp?: {
    type?: string
    link?: string
    metadata?: Record<string, unknown>
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

export function buildSimpleNotificationHtml({
  title,
  recipientName,
  body,
  accentColor = "#2563eb",
  footerNote = "MEEEM Multi-Vendor Marketplace",
}: {
  title: string
  recipientName?: string | null
  body: string
  accentColor?: string
  footerNote?: string
}): string {
  const safeTitle = escapeHtml(title)
  const safeName = recipientName ? escapeHtml(recipientName) : "there"
  const safeBody = escapeHtml(body).replace(/\n/g, "<br/>")
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="background-color: #f8fafc; padding: 28px; border-radius: 12px; border: 1px solid #e2e8f0;">
        <h2 style="color: ${accentColor}; margin: 0 0 14px 0; font-size: 20px;">${safeTitle}</h2>
        <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 12px 0;">Hi ${safeName},</p>
        <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 20px 0;">${safeBody}</p>
        <p style="color: #94a3b8; font-size: 12px; margin: 20px 0 0 0; border-top: 1px solid #e2e8f0; padding-top: 14px;">
          ${escapeHtml(footerNote)}
        </p>
      </div>
    </div>
  `
}

function toStringData(data?: Record<string, string | undefined | null>): Record<string, string> {
  const result: Record<string, string> = {}
  if (!data) return result
  for (const [key, val] of Object.entries(data)) {
    if (val != null) {
      result[key] = String(val)
    }
  }
  return result
}

/**
 * Core priority-aware multi-channel notification dispatcher:
 * - HIGH priority: sends Email + SMS + Mobile FCM Push (all 3 when contact/tokens exist)
 * - MODERATE / LOW priority: sends Email (or SMS fallback if no email) + Mobile FCM Push
 */
export async function dispatchUserNotification(input: DispatchUserNotificationInput): Promise<void> {
  const email = input.email?.trim() || null
  const phone = input.phone?.trim() || null
  const smsText = (input.smsBody || input.body).trim()
  const tasks: Promise<unknown>[] = []

  // 0. Persistent In-App Notification (Web & Mobile inbox)
  if (input.userId && input.inApp) {
    tasks.push(
      prisma.inAppNotification
        .create({
          data: {
            userId: input.userId,
            title: input.title,
            body: input.body,
            type: input.inApp.type || input.data?.type || "GENERAL",
            link: input.inApp.link || null,
            metadata: (input.inApp.metadata ?? input.data ?? null) as any,
          },
        })
        .catch((err) => {
          console.warn(`[Notify] In-app notification save error for user ${input.userId}:`, err?.message || err)
        })
    )
  }

  // 1. Mobile FCM Push Notification (all priorities unless skipped)
  if (input.userId && !input.skipPush) {
    tasks.push(
      sendPushNotificationToUser(input.userId, {
        title: input.title,
        body: input.body,
        data: toStringData(input.data),
        channelId: input.channelId || "general_alerts",
      }).catch((err) => {
        console.warn(`[Notify] FCM push error for user ${input.userId}:`, err?.message || err)
      })
    )
  }

  // 2. Email & SMS according to priority
  if (input.customEmailDispatch) {
    tasks.push(
      Promise.resolve()
        .then(() => input.customEmailDispatch!())
        .catch((err) => {
          console.warn(`[Notify] Custom email dispatch error:`, err?.message || err)
        })
    )

    // Existing `email.ts` helpers only send SMS when `!email`.
    // For HIGH priority, also send SMS when both email and phone exist.
    if (input.priority === "HIGH" && email && phone && smsText) {
      tasks.push(
        sendNotificationSms({
          to: phone,
          countryCode: input.phoneCountryCode,
          body: smsText,
        }).catch((err) => {
          console.warn(`[Notify] High-priority SMS error:`, err?.message || err)
        })
      )
    }
  } else {
    if (email) {
      tasks.push(
        sendEmail({
          to: email,
          subject: input.emailSubject || input.title,
          html:
            input.emailHtml ||
            buildSimpleNotificationHtml({
              title: input.title,
              body: input.body,
            }),
          text: input.body,
        }).catch((err) => {
          console.warn(`[Notify] Email send error:`, err?.message || err)
        })
      )
    }

    // Send SMS if HIGH priority OR if user has no email (phone-only fallback)
    if (phone && smsText && (input.priority === "HIGH" || !email)) {
      tasks.push(
        sendNotificationSms({
          to: phone,
          countryCode: input.phoneCountryCode,
          body: smsText,
        }).catch((err) => {
          console.warn(`[Notify] SMS send error:`, err?.message || err)
        })
      )
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }
}

async function getAdminRecipients() {
  return prisma.user.findMany({
    where: { role: UserRole.ADMIN },
    select: { id: true, email: true, phone: true, phoneCountryCode: true },
  })
}

async function resolveSellerUserBySector(
  sellerSector: string,
  sellerId: string
): Promise<{
  userId: string
  email: string | null
  phone: string | null
  phoneCountryCode: string | null
  name: string | null
} | null> {
  if (sellerSector === "PRODUCT" || sellerSector === "SERVICE") {
    const seller = await prisma.seller.findUnique({
      where: { id: sellerId },
      include: {
        user: { select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true } },
        store: { select: { name: true } },
      },
    })
    if (!seller?.user) return null
    return {
      userId: seller.user.id,
      email: seller.user.email,
      phone: seller.user.phone,
      phoneCountryCode: seller.user.phoneCountryCode,
      name: seller.store?.name || seller.user.name,
    }
  }
  if (sellerSector === "HOTEL") {
    const seller = await prisma.hotelSeller.findUnique({
      where: { id: sellerId },
      include: {
        user: { select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true } },
        businessInfo: { select: { businessName: true } },
      },
    })
    if (!seller?.user) return null
    return {
      userId: seller.user.id,
      email: seller.user.email,
      phone: seller.user.phone,
      phoneCountryCode: seller.user.phoneCountryCode,
      name: seller.businessInfo?.businessName || seller.user.name,
    }
  }
  if (sellerSector === "RESTAURANT") {
    const seller = await prisma.restaurantSeller.findUnique({
      where: { id: sellerId },
      include: {
        user: { select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true } },
        businessInfo: { select: { businessName: true } },
      },
    })
    if (!seller?.user) return null
    return {
      userId: seller.user.id,
      email: seller.user.email,
      phone: seller.user.phone,
      phoneCountryCode: seller.user.phoneCountryCode,
      name: seller.businessInfo?.businessName || seller.user.name,
    }
  }
  if (sellerSector === "RIDER") {
    const rider = await prisma.rider.findUnique({
      where: { id: sellerId },
      include: {
        user: { select: { id: true, email: true, phone: true, phoneCountryCode: true, name: true } },
      },
    })
    if (!rider?.user) return null
    return {
      userId: rider.user.id,
      email: rider.user.email,
      phone: rider.user.phone,
      phoneCountryCode: rider.user.phoneCountryCode,
      name: rider.user.name,
    }
  }
  return null
}

/**
 * HIGH PRIORITY: Product or Service Order confirmed (COD checkout or online payment confirmation).
 * Sends Email + SMS + Mobile FCM Push to Customer and all Sellers, and Email + SMS to Admins.
 */
export async function notifyProductServiceOrderConfirmed(orderId: string): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: {
          select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true },
        },
        items: {
          include: {
            seller: {
              include: {
                user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } },
                store: { select: { name: true } },
              },
            },
          },
        },
      },
    })

    if (!order || !order.customer) return

    const fullAddressString = [
      order.shippingFullName,
      order.shippingPhone,
      order.shippingAddressLine1,
      order.shippingAddressLine2,
      [order.shippingCity, order.shippingState, order.shippingPostalCode].filter(Boolean).join(" "),
      order.shippingCountry,
    ]
      .filter(Boolean)
      .join(", ")

    const emailItems = order.items.map((item) => ({
      name: item.productNameSnapshot ?? item.serviceNameSnapshot ?? "Item",
      quantity: item.quantity,
      price: item.price,
      subtotal: item.subtotalInclGst ?? item.subtotal,
      sellerId: item.sellerId,
    }))

    // 1. Customer notification (Email + SMS + FCM Push)
    await dispatchUserNotification({
      priority: "HIGH",
      userId: order.customer.id,
      email: order.customer.email,
      phone: order.customer.phone,
      phoneCountryCode: order.customer.phoneCountryCode,
      title: `Order Confirmed - #${order.orderNumber}`,
      body: `Your order #${order.orderNumber} (${formatCurrency(order.totalAmount)}) is confirmed.`,
      smsBody: `Hi ${order.customer.name || "Customer"}, your Meeem order #${order.orderNumber} is confirmed! Total: ${formatCurrency(order.totalAmount)}. Thank you for shopping with us!`,
      channelId: "order_alerts",
      data: {
        type: "ORDER_CONFIRMED",
        screen: "order_detail",
        orderId: order.id,
        orderNumber: order.orderNumber,
      },
      customEmailDispatch: () =>
        sendOrderConfirmationEmail({
          to: order.customer.email,
          toPhone: order.customer.phone,
          phoneCountryCode: order.customer.phoneCountryCode,
          name: order.customer.name ?? "Customer",
          orderNumber: order.orderNumber,
          items: emailItems.map((i) => ({
            name: i.name,
            quantity: i.quantity,
            price: i.price,
            subtotal: i.subtotal,
          })),
          subtotal: order.subtotal,
          tax: order.tax,
          shipping: order.shipping,
          totalAmount: order.totalAmount,
          shippingAddress: fullAddressString || "Delivery Address",
          paymentMethod: order.paymentMethod ?? "COD",
        }),
    })

    const hasServiceOrder = order.items.some((i) => Boolean(i.serviceId))
    const firstSellerItem = order.items.find((i) => i.seller)
    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: order.customer.id,
      actorName: order.customer.name,
      actorEmail: order.customer.email,
      actorPhone: order.customer.phone,
      partnerSector: hasServiceOrder ? "SERVICE" : "PRODUCT",
      partnerId: firstSellerItem?.sellerId || order.sellerId || null,
      partnerDisplayName: firstSellerItem?.seller?.store?.name || null,
      category: ActivityCategory.ORDER,
      action: hasServiceOrder ? "SERVICE_ORDER_PLACED" : "ORDER_PLACED",
      status: ActivityStatus.SUCCESS,
      entityType: "ORDER",
      entityId: order.id,
      entityRef: order.orderNumber,
      summary: `Customer ${order.customer.name || "Customer"} placed ${hasServiceOrder ? "Service " : ""}Order #${order.orderNumber} (${formatCurrency(order.totalAmount)})`,
      details: {
        orderNumber: order.orderNumber,
        totalAmount: order.totalAmount,
        itemCount: order.items.length,
        paymentMethod: order.paymentMethod || "COD",
      },
    })

    // 2. Seller notifications grouped by sellerId (Email + SMS + FCM Push)
    const sellerMap = new Map<
      string,
      {
        seller: NonNullable<(typeof order.items)[number]["seller"]>
        items: Array<{ name: string; quantity: number; subtotal: number }>
      }
    >()

    for (const item of order.items) {
      if (!item.sellerId || !item.seller) continue
      const entry = sellerMap.get(item.sellerId) || { seller: item.seller, items: [] }
      entry.items.push({
        name: item.productNameSnapshot ?? item.serviceNameSnapshot ?? "Item",
        quantity: item.quantity,
        subtotal: item.subtotalInclGst ?? item.subtotal,
      })
      sellerMap.set(item.sellerId, entry)
    }

    for (const { seller, items: sellerItems } of sellerMap.values()) {
      const sellerName = seller.store?.name ?? seller.user?.name ?? "Seller"
      await dispatchUserNotification({
        priority: "HIGH",
        userId: seller.user?.id,
        email: seller.user?.email,
        phone: seller.user?.phone,
        phoneCountryCode: seller.user?.phoneCountryCode,
        title: `New Order Received - #${order.orderNumber}`,
        body: `You received a new order #${order.orderNumber} from ${order.customer.name || "Customer"} (${sellerItems.length} item${sellerItems.length === 1 ? "" : "s"}).`,
        smsBody: `Hi ${sellerName}, you have received a new order #${order.orderNumber} on Meeem from ${order.customer.name || "Customer"}. Please check your seller dashboard.`,
        channelId: "order_alerts",
        data: {
          type: "SELLER_NEW_ORDER",
          screen: "seller_order_detail",
          orderId: order.id,
          orderNumber: order.orderNumber,
        },
        customEmailDispatch: () =>
          sendSellerNewOrderEmail({
            to: seller.user?.email,
            toPhone: seller.user?.phone,
            phoneCountryCode: seller.user?.phoneCountryCode,
            sellerName,
            orderNumber: order.orderNumber,
            items: sellerItems,
            customerName: order.customer.name ?? "Customer",
            shippingAddress: fullAddressString || "Delivery Address",
            shippingPhone: order.shippingPhone || order.customer.phone || "",
          }),
      })
    }

    // 3. Admin notifications (Email + SMS)
    const admins = await getAdminRecipients()
    const adminItems = order.items.map((item) => ({
      name: item.productNameSnapshot ?? item.serviceNameSnapshot ?? "Item",
      quantity: item.quantity,
      sellerStoreName: item.seller?.store?.name ?? item.seller?.user?.name ?? "Seller",
      subtotal: item.subtotalInclGst ?? item.subtotal,
    }))

    for (const admin of admins) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title: `New Order Placed - #${order.orderNumber}`,
        body: `Order #${order.orderNumber} placed by ${order.customer.name ?? "Customer"}. Total: ${formatCurrency(order.totalAmount)}.`,
        smsBody: `Admin Alert: New order #${order.orderNumber} placed by ${order.customer.name ?? "Customer"}. Total: ${formatCurrency(order.totalAmount)}.`,
        channelId: "order_alerts",
        data: {
          type: "ADMIN_NEW_ORDER",
          orderId: order.id,
          orderNumber: order.orderNumber,
        },
        customEmailDispatch: () =>
          sendAdminNewOrderEmail({
            to: admin.email,
            toPhone: admin.phone,
            phoneCountryCode: admin.phoneCountryCode,
            orderNumber: order.orderNumber,
            customerName: order.customer.name ?? "Customer",
            items: adminItems,
            totalAmount: order.totalAmount,
            commissionAmount: order.commission || 0,
          }),
      })
    }
  } catch (err) {
    console.error("[Notify] notifyProductServiceOrderConfirmed error:", err)
  }
}

/**
 * HIGH PRIORITY: Food Order confirmed (COD checkout or online payment confirmation).
 */
export async function notifyFoodOrderConfirmed(foodOrderId: string): Promise<void> {
  try {
    const foodOrder = await prisma.foodOrder.findUnique({
      where: { id: foodOrderId },
      include: {
        customer: {
          select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true },
        },
        restaurantSeller: {
          include: {
            user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } },
            businessInfo: { select: { businessName: true } },
          },
        },
        items: {
          include: { foodItem: { select: { name: true } } },
        },
      },
    })

    if (!foodOrder || !foodOrder.customer) return

    const deliveryAddress = [
      foodOrder.deliveryFullName,
      foodOrder.deliveryPhone,
      foodOrder.deliveryAddressLine1,
      foodOrder.deliveryAddressLine2,
      [foodOrder.deliveryCity, foodOrder.deliveryState, foodOrder.deliveryPostalCode].filter(Boolean).join(" "),
      foodOrder.deliveryCountry,
    ]
      .filter(Boolean)
      .join(", ")

    const emailItems = foodOrder.items.map((item) => ({
      name: item.foodItem.name,
      quantity: item.quantity,
      price: item.price,
      subtotal: item.subtotal,
    }))

    // 1. Customer (Email + SMS + FCM Push)
    await dispatchUserNotification({
      priority: "HIGH",
      userId: foodOrder.customer.id,
      email: foodOrder.customer.email,
      phone: foodOrder.customer.phone,
      phoneCountryCode: foodOrder.customer.phoneCountryCode,
      title: `Food Order Placed - #${foodOrder.orderNumber}`,
      body: `Your food order #${foodOrder.orderNumber} (${formatCurrency(foodOrder.totalAmount)}) has been sent to the kitchen.`,
      smsBody: `Hi ${foodOrder.customer.name || "Customer"}, your Meeem food order #${foodOrder.orderNumber} is placed! Total: ${formatCurrency(foodOrder.totalAmount)}. Track your order in the app.`,
      channelId: "order_alerts",
      data: {
        type: "FOOD_ORDER_CONFIRMED",
        screen: "food_order_detail",
        foodOrderId: foodOrder.id,
        orderNumber: foodOrder.orderNumber,
      },
      customEmailDispatch: () =>
        sendFoodOrderConfirmationEmail({
          to: foodOrder.customer.email,
          toPhone: foodOrder.customer.phone,
          phoneCountryCode: foodOrder.customer.phoneCountryCode,
          name: foodOrder.customer.name ?? "Customer",
          orderNumber: foodOrder.orderNumber,
          items: emailItems,
          totalAmount: foodOrder.totalAmount,
          deliveryAddress,
          paymentMethod: foodOrder.paymentMethod ?? "COD",
        }),
    })

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: foodOrder.customer.id,
      actorName: foodOrder.customer.name,
      actorEmail: foodOrder.customer.email,
      actorPhone: foodOrder.customer.phone,
      partnerSector: "RESTAURANT",
      partnerId: foodOrder.restaurantSellerId,
      partnerDisplayName: foodOrder.restaurantSeller?.businessInfo?.businessName || foodOrder.restaurantSeller?.user?.name || "Restaurant",
      category: ActivityCategory.ORDER,
      action: "FOOD_ORDER_PLACED",
      status: ActivityStatus.SUCCESS,
      entityType: "FOOD_ORDER",
      entityId: foodOrder.id,
      entityRef: foodOrder.orderNumber,
      summary: `Customer ${foodOrder.customer.name || "Customer"} placed Food Order #${foodOrder.orderNumber} (${formatCurrency(foodOrder.totalAmount)})`,
      details: {
        orderNumber: foodOrder.orderNumber,
        totalAmount: foodOrder.totalAmount,
        itemCount: foodOrder.items.length,
        paymentMethod: foodOrder.paymentMethod || "COD",
      },
    })

    // 2. Restaurant Seller (Email + SMS + FCM Push)
    const restUser = foodOrder.restaurantSeller?.user
    const restaurantName =
      foodOrder.restaurantSeller?.businessInfo?.businessName ?? restUser?.name ?? "Restaurant"

    if (restUser) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: restUser.id,
        email: restUser.email,
        phone: restUser.phone,
        phoneCountryCode: restUser.phoneCountryCode,
        title: `New Food Order - #${foodOrder.orderNumber}`,
        body: `Incoming food order #${foodOrder.orderNumber} from ${foodOrder.customer.name || "Customer"} (${formatCurrency(foodOrder.totalAmount)}).`,
        smsBody: `Hi ${restaurantName}, you have a new food order #${foodOrder.orderNumber} on Meeem from ${foodOrder.customer.name || "Customer"}. Please check your restaurant portal.`,
        channelId: "order_alerts",
        data: {
          type: "RESTAURANT_NEW_ORDER",
          screen: "restaurant_order_detail",
          foodOrderId: foodOrder.id,
          orderNumber: foodOrder.orderNumber,
        },
        customEmailDispatch: () =>
          sendRestaurantNewOrderEmail({
            to: restUser.email,
            toPhone: restUser.phone,
            phoneCountryCode: restUser.phoneCountryCode,
            restaurantName,
            orderNumber: foodOrder.orderNumber,
            items: emailItems.map((i) => ({ name: i.name, quantity: i.quantity })),
            customerName: foodOrder.customer.name ?? "Customer",
            deliveryAddress,
            deliveryPhone: foodOrder.deliveryPhone,
          }),
      })
    }

    // 3. Admins (Email + SMS)
    const admins = await getAdminRecipients()
    const adminItems = emailItems.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      sellerStoreName: restaurantName,
      subtotal: i.subtotal,
    }))

    for (const admin of admins) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title: `New Food Order - #${foodOrder.orderNumber}`,
        body: `Food order #${foodOrder.orderNumber} placed at ${restaurantName} by ${foodOrder.customer.name ?? "Customer"}.`,
        smsBody: `Admin Alert: New food order #${foodOrder.orderNumber} placed by ${foodOrder.customer.name ?? "Customer"}. Total: ${formatCurrency(foodOrder.totalAmount)}.`,
        channelId: "order_alerts",
        data: {
          type: "ADMIN_NEW_FOOD_ORDER",
          foodOrderId: foodOrder.id,
          orderNumber: foodOrder.orderNumber,
        },
        customEmailDispatch: () =>
          sendAdminNewOrderEmail({
            to: admin.email,
            toPhone: admin.phone,
            phoneCountryCode: admin.phoneCountryCode,
            orderNumber: foodOrder.orderNumber,
            customerName: foodOrder.customer.name ?? "Customer",
            items: adminItems,
            totalAmount: foodOrder.totalAmount,
            commissionAmount: foodOrder.commissionAmount || 0,
          }),
      })
    }
  } catch (err) {
    console.error("[Notify] notifyFoodOrderConfirmed error:", err)
  }
}

/**
 * HIGH PRIORITY: Hotel Booking confirmed (COD/Pay at Hotel or online payment confirmation).
 */
export async function notifyHotelBookingConfirmed(bookingId: string): Promise<void> {
  try {
    const booking = await prisma.hotelBooking.findUnique({
      where: { id: bookingId },
      include: {
        user: {
          select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true },
        },
        room: true,
        hotel: {
          include: {
            hotelSeller: {
              include: {
                user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } },
              },
            },
          },
        },
      },
    })

    if (!booking || !booking.user) return

    const checkInStr = booking.checkIn.toLocaleDateString()
    const checkOutStr = booking.checkOut.toLocaleDateString()
    const hotelName = booking.hotel.name
    const roomName = booking.room.name

    // 1. Customer (Email + SMS + FCM Push)
    await dispatchUserNotification({
      priority: "HIGH",
      userId: booking.user.id,
      email: booking.user.email,
      phone: booking.user.phone,
      phoneCountryCode: booking.user.phoneCountryCode,
      title: `Hotel Booking Confirmed - ${hotelName}`,
      body: `Your stay at ${hotelName} (${roomName}, ${checkInStr} to ${checkOutStr}) is confirmed.`,
      smsBody: `Hi ${booking.user.name || "Customer"}, your booking at ${hotelName} (${roomName}) is confirmed! Check-in: ${checkInStr}. Total: ${formatCurrency(booking.totalPrice)}.`,
      channelId: "order_alerts",
      data: {
        type: "HOTEL_BOOKING_CONFIRMED",
        screen: "hotel_booking_detail",
        bookingId: booking.id,
        hotelId: booking.hotelId,
      },
      customEmailDispatch: () =>
        sendHotelBookingConfirmationEmail({
          to: booking.user.email,
          toPhone: booking.user.phone,
          phoneCountryCode: booking.user.phoneCountryCode,
          name: booking.user.name ?? "Customer",
          hotelName,
          roomName,
          guestName: booking.guestName,
          guestPhone: booking.guestPhone,
          checkInDate: checkInStr,
          checkOutDate: checkOutStr,
          numberOfRooms: booking.numberOfRooms,
          totalPrice: booking.totalPrice,
        }),
    })

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: booking.user.id,
      actorName: booking.user.name,
      actorEmail: booking.user.email,
      actorPhone: booking.user.phone,
      partnerSector: "HOTEL",
      partnerId: booking.hotel.hotelSellerId,
      partnerDisplayName: hotelName,
      category: ActivityCategory.BOOKING,
      action: "HOTEL_BOOKING_CREATED",
      status: ActivityStatus.SUCCESS,
      entityType: "HOTEL_BOOKING",
      entityId: booking.id,
      entityRef: `${hotelName} (${roomName})`,
      summary: `Customer ${booking.user.name || booking.guestName} booked ${roomName} at ${hotelName} (${formatCurrency(booking.totalPrice)})`,
      details: {
        hotelId: booking.hotelId,
        roomId: booking.roomId,
        numberOfRooms: booking.numberOfRooms,
        totalPrice: booking.totalPrice,
        checkIn: checkInStr,
        checkOut: checkOutStr,
      },
    })

    // 2. Hotel Seller (Email + SMS + FCM Push)
    const hotelSellerUser = booking.hotel.hotelSeller?.user
    if (hotelSellerUser) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: hotelSellerUser.id,
        email: hotelSellerUser.email,
        phone: hotelSellerUser.phone,
        phoneCountryCode: hotelSellerUser.phoneCountryCode,
        title: `New Hotel Booking - ${hotelName}`,
        body: `New booking for ${roomName} (x${booking.numberOfRooms}) by ${booking.guestName} (${checkInStr} - ${checkOutStr}).`,
        smsBody: `Hi ${hotelSellerUser.name || "Hotel Partner"}, you have a new booking at ${hotelName} for guest ${booking.guestName} (${checkInStr} to ${checkOutStr}). Total: ${formatCurrency(booking.totalPrice)}.`,
        channelId: "order_alerts",
        data: {
          type: "HOTEL_NEW_BOOKING",
          screen: "hotel_booking_detail",
          bookingId: booking.id,
          hotelId: booking.hotelId,
        },
        customEmailDispatch: () =>
          sendHotelNewBookingEmail({
            to: hotelSellerUser.email,
            toPhone: hotelSellerUser.phone,
            phoneCountryCode: hotelSellerUser.phoneCountryCode,
            hotelSellerName: hotelSellerUser.name ?? "Hotel Partner",
            hotelName,
            roomName,
            guestName: booking.guestName,
            guestPhone: booking.guestPhone,
            checkInDate: checkInStr,
            checkOutDate: checkOutStr,
            numberOfRooms: booking.numberOfRooms,
            totalPrice: booking.totalPrice,
          }),
      })
    }

    // 3. Admins (Email + SMS)
    const admins = await getAdminRecipients()
    for (const admin of admins) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title: `New Hotel Booking - ${hotelName}`,
        body: `Booking ${booking.id} at ${hotelName} (${roomName}) by ${booking.user.name ?? "Customer"}.`,
        smsBody: `Admin Alert: New hotel booking at ${hotelName} by ${booking.user.name ?? "Customer"}. Total: ${formatCurrency(booking.totalPrice)}.`,
        channelId: "order_alerts",
        data: {
          type: "ADMIN_NEW_HOTEL_BOOKING",
          bookingId: booking.id,
        },
        customEmailDispatch: () =>
          sendAdminNewOrderEmail({
            to: admin.email,
            toPhone: admin.phone,
            phoneCountryCode: admin.phoneCountryCode,
            orderNumber: booking.id,
            customerName: booking.user.name ?? "Customer",
            items: [
              {
                name: `Booking - Room: ${roomName} at ${hotelName}`,
                quantity: booking.numberOfRooms,
                sellerStoreName: hotelName,
                subtotal: booking.totalPrice,
              },
            ],
            totalAmount: booking.totalPrice,
            commissionAmount: booking.commissionAmount || 0,
          }),
      })
    }
  } catch (err) {
    console.error("[Notify] notifyHotelBookingConfirmed error:", err)
  }
}

/**
 * HIGH PRIORITY: Online payment failed (AfriMoney / Float).
 */
export async function notifyPaymentFailed({
  userId,
  entityType,
  reference,
  entityId,
  amount,
}: {
  userId: string
  entityType: "ORDER" | "FOOD_ORDER" | "HOTEL_BOOKING" | "AD" | "SUBSCRIPTION"
  reference: string
  entityId: string
  amount?: number | null
}): Promise<void> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, role: true },
    })
    if (!user) return

    const label =
      entityType === "FOOD_ORDER"
        ? `food order #${reference}`
        : entityType === "HOTEL_BOOKING"
        ? `hotel booking (${reference})`
        : entityType === "AD"
        ? `ad campaign (${reference})`
        : entityType === "SUBSCRIPTION"
        ? `subscription (${reference})`
        : `order #${reference}`

    const amountText = amount != null ? ` (${formatCurrency(amount)})` : ""
    const title = `Payment Failed - ${reference}`
    const body = `Your payment${amountText} for ${label} could not be completed. Please retry or choose another payment method.`

    await dispatchUserNotification({
      priority: "HIGH",
      userId: user.id,
      email: user.email,
      phone: user.phone,
      phoneCountryCode: user.phoneCountryCode,
      title,
      body,
      smsBody: `Hi ${user.name || "there"}, ${body}`,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: user.name,
        body,
        accentColor: "#dc2626",
      }),
      channelId: "order_alerts",
      data: {
        type: "PAYMENT_FAILED",
        entityType,
        entityId,
        reference,
      },
    })

    const failCategory =
      entityType === "AD"
        ? ActivityCategory.ADS
        : entityType === "SUBSCRIPTION"
        ? ActivityCategory.SUBSCRIPTION
        : entityType === "HOTEL_BOOKING"
        ? ActivityCategory.BOOKING
        : ActivityCategory.ORDER

    scheduleActivityLog({
      actorGroup: resolveActorGroupFromRole(user.role),
      actorRole: user.role,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorPhone: user.phone,
      category: failCategory,
      action: "PAYMENT_FAILED",
      status: ActivityStatus.FAILED,
      entityType,
      entityId,
      entityRef: reference,
      summary: `Payment failed${amountText} for ${label}`,
      details: { entityType, reference, amount: amount ?? null },
    })
  } catch (err) {
    console.error("[Notify] notifyPaymentFailed error:", err)
  }
}

/**
 * Order Item Status Updated (by Product Seller, Service Seller, or Admin).
 * HIGH for DELIVERED / CANCELLED / REFUNDED / OUT_FOR_DELIVERY; MODERATE otherwise.
 */
export async function notifyOrderItemStatusUpdated({
  orderId,
  orderNumber,
  customer,
  items,
  status,
}: {
  orderId: string
  orderNumber: string
  customer: {
    id?: string | null
    email?: string | null
    name?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  }
  items: Array<{ productNameSnapshot?: string | null; serviceNameSnapshot?: string | null }>
  status: string
}): Promise<void> {
  try {
    if (!items || items.length === 0) return

    const upper = status.toUpperCase()
    const priority: NotificationPriority = ["DELIVERED", "CANCELLED", "REFUNDED", "OUT_FOR_DELIVERY"].includes(upper)
      ? "HIGH"
      : "MODERATE"

    const itemNames = items.map((i) => i.productNameSnapshot ?? i.serviceNameSnapshot ?? "Item")
    const summaryLabel =
      itemNames.length === 1
        ? itemNames[0]
        : `${itemNames[0]} (+${itemNames.length - 1} more item${itemNames.length - 1 === 1 ? "" : "s"})`
    const body =
      itemNames.length === 1
        ? `Your item "${itemNames[0]}" is now ${upper.replace(/_/g, " ")}.`
        : `${itemNames.length} items (${itemNames.join(", ")}) in your order #${orderNumber} are now ${upper.replace(/_/g, " ")}.`

    await dispatchUserNotification({
      priority,
      userId: customer.id,
      email: customer.email,
      phone: customer.phone,
      phoneCountryCode: customer.phoneCountryCode,
      title: `Order #${orderNumber} Update`,
      body,
      smsBody: `Hi ${customer.name || "Customer"}, update on your Meeem order #${orderNumber}: ${summaryLabel} is now ${upper}.`,
      channelId: "order_alerts",
      data: {
        type: "ORDER_STATUS_UPDATED",
        screen: "order_detail",
        orderId,
        orderNumber,
        status: upper,
      },
      customEmailDispatch: () =>
        sendOrderItemStatusUpdateEmail({
          to: customer.email,
          toPhone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          name: customer.name ?? "Customer",
          orderNumber,
          itemName: summaryLabel,
          status: upper,
        }),
    })

    const firstProductName = items.find((i) => i.productNameSnapshot)?.productNameSnapshot || null
    const firstServiceName = items.find((i) => i.serviceNameSnapshot)?.serviceNameSnapshot || null
    const sampleItem = await prisma.orderItem
      .findFirst({
        where: {
          orderId,
          sellerId: { not: null },
          ...(firstProductName
            ? { productNameSnapshot: firstProductName }
            : firstServiceName
            ? { serviceNameSnapshot: firstServiceName }
            : {}),
        },
        select: {
          sellerId: true,
          serviceId: true,
          seller: {
            select: {
              id: true,
              type: true,
              userId: true,
              store: { select: { name: true } },
              businessInfo: { select: { businessName: true } },
              user: { select: { name: true, email: true, phone: true } },
            },
          },
        },
      })
      .catch(() => null)

    const hasService = Boolean(
      sampleItem?.serviceId ||
        sampleItem?.seller?.type === "SERVICE" ||
        items.some((i) => Boolean(i.serviceNameSnapshot))
    )
    const partnerName =
      sampleItem?.seller?.store?.name ||
      sampleItem?.seller?.businessInfo?.businessName ||
      sampleItem?.seller?.user?.name ||
      null

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: hasService ? UserRole.SELLER_SERVICE : UserRole.SELLER_PRODUCT,
      actorUserId: sampleItem?.seller?.userId || null,
      actorName: sampleItem?.seller?.user?.name || partnerName,
      actorEmail: sampleItem?.seller?.user?.email || null,
      actorPhone: sampleItem?.seller?.user?.phone || null,
      partnerSector: hasService ? "SERVICE" : "PRODUCT",
      partnerId: sampleItem?.sellerId || null,
      partnerDisplayName: partnerName,
      category: ActivityCategory.ORDER,
      action: "ORDER_STATUS_UPDATED",
      status: upper === "CANCELLED" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      entityType: "ORDER",
      entityId: orderId,
      entityRef: orderNumber,
      summary: `${partnerName || "Seller"} updated ${summaryLabel} in Order #${orderNumber} to ${upper.replace(/_/g, " ")}`,
      details: { orderNumber, itemCount: items.length, newStatus: upper, summaryLabel },
    })
  } catch (err) {
    console.error("[Notify] notifyOrderItemStatusUpdated error:", err)
  }
}

/**
 * HIGH PRIORITY: Customer cancelled their own order -> notify Customer + affected Sellers.
 */
export async function notifyCustomerOrderCancelled(orderId: string): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: {
          select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true },
        },
        items: {
          include: {
            seller: {
              include: {
                user: { select: { id: true, email: true, name: true, phone: true, phoneCountryCode: true } },
                store: { select: { name: true } },
              },
            },
          },
        },
      },
    })
    if (!order || !order.customer) return

    // Notify Customer
    await dispatchUserNotification({
      priority: "HIGH",
      userId: order.customer.id,
      email: order.customer.email,
      phone: order.customer.phone,
      phoneCountryCode: order.customer.phoneCountryCode,
      title: `Order Cancelled - #${order.orderNumber}`,
      body: `Your order #${order.orderNumber} has been cancelled as requested.`,
      smsBody: `Hi ${order.customer.name || "Customer"}, your Meeem order #${order.orderNumber} has been cancelled.`,
      emailHtml: buildSimpleNotificationHtml({
        title: `Order Cancelled - #${order.orderNumber}`,
        recipientName: order.customer.name,
        body: `Your order #${order.orderNumber} has been cancelled successfully.`,
        accentColor: "#dc2626",
      }),
      channelId: "order_alerts",
      data: {
        type: "ORDER_CANCELLED",
        screen: "order_detail",
        orderId: order.id,
        orderNumber: order.orderNumber,
      },
    })

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: order.customer.id,
      actorName: order.customer.name,
      actorEmail: order.customer.email,
      actorPhone: order.customer.phone,
      category: ActivityCategory.ORDER,
      action: "ORDER_CANCELLED_BY_CUSTOMER",
      status: ActivityStatus.INFO,
      entityType: "ORDER",
      entityId: order.id,
      entityRef: order.orderNumber,
      summary: `Customer ${order.customer.name || "Customer"} cancelled Order #${order.orderNumber}`,
      details: { orderNumber: order.orderNumber, totalAmount: order.totalAmount },
    })

    // Notify each Seller
    const seenSellerUsers = new Set<string>()
    for (const item of order.items) {
      const sellerUser = item.seller?.user
      if (!sellerUser || seenSellerUsers.has(sellerUser.id)) continue
      seenSellerUsers.add(sellerUser.id)
      const sellerName = item.seller?.store?.name || sellerUser.name || "Seller"
      const body = `Customer ${order.customer.name || "Customer"} cancelled order #${order.orderNumber}.`

      await dispatchUserNotification({
        priority: "HIGH",
        userId: sellerUser.id,
        email: sellerUser.email,
        phone: sellerUser.phone,
        phoneCountryCode: sellerUser.phoneCountryCode,
        title: `Order Cancelled by Customer - #${order.orderNumber}`,
        body,
        smsBody: `Hi ${sellerName}, ${body} Do not prepare or dispatch this package.`,
        emailHtml: buildSimpleNotificationHtml({
          title: `Order Cancelled - #${order.orderNumber}`,
          recipientName: sellerName,
          body,
          accentColor: "#dc2626",
        }),
        channelId: "order_alerts",
        data: {
          type: "SELLER_ORDER_CANCELLED",
          screen: "seller_order_detail",
          orderId: order.id,
          orderNumber: order.orderNumber,
        },
      })
    }
  } catch (err) {
    console.error("[Notify] notifyCustomerOrderCancelled error:", err)
  }
}

/**
 * Food Order Status Updated by Restaurant Seller.
 * HIGH for DELIVERED / CANCELLED / OUT_FOR_DELIVERY; MODERATE otherwise.
 */
export async function notifyFoodOrderStatusUpdated({
  foodOrderId,
  orderNumber,
  customer,
  status,
}: {
  foodOrderId: string
  orderNumber: string
  customer: {
    id?: string | null
    email?: string | null
    name?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  }
  status: string
}): Promise<void> {
  try {
    const upper = status.toUpperCase()
    const priority: NotificationPriority = ["DELIVERED", "CANCELLED", "OUT_FOR_DELIVERY"].includes(upper)
      ? "HIGH"
      : "MODERATE"

    await dispatchUserNotification({
      priority,
      userId: customer.id,
      email: customer.email,
      phone: customer.phone,
      phoneCountryCode: customer.phoneCountryCode,
      title: `Food Order #${orderNumber} Update`,
      body: `Your food order #${orderNumber} is now ${upper.replace(/_/g, " ")}.`,
      smsBody: `Hi ${customer.name || "Customer"}, your Meeem food order #${orderNumber} status is now: ${upper}.`,
      channelId: "order_alerts",
      data: {
        type: "FOOD_ORDER_STATUS_UPDATED",
        screen: "food_order_detail",
        foodOrderId,
        orderNumber,
        status: upper,
      },
      customEmailDispatch: () =>
        sendFoodOrderStatusUpdateEmail({
          to: customer.email,
          toPhone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          name: customer.name ?? "Customer",
          orderNumber,
          status: upper,
        }),
    })

    const foodOrderCtx = await prisma.foodOrder
      .findUnique({
        where: { id: foodOrderId },
        select: {
          restaurantSellerId: true,
          restaurantSeller: {
            select: {
              id: true,
              userId: true,
              businessInfo: { select: { businessName: true } },
              user: { select: { name: true, email: true, phone: true } },
            },
          },
        },
      })
      .catch(() => null)

    const restName =
      foodOrderCtx?.restaurantSeller?.businessInfo?.businessName ||
      foodOrderCtx?.restaurantSeller?.user?.name ||
      null

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_RESTAURANT,
      actorUserId: foodOrderCtx?.restaurantSeller?.userId || null,
      actorName: foodOrderCtx?.restaurantSeller?.user?.name || restName,
      actorEmail: foodOrderCtx?.restaurantSeller?.user?.email || null,
      actorPhone: foodOrderCtx?.restaurantSeller?.user?.phone || null,
      partnerSector: "RESTAURANT",
      partnerId: foodOrderCtx?.restaurantSellerId || null,
      partnerDisplayName: restName,
      category: ActivityCategory.ORDER,
      action: "FOOD_ORDER_STATUS_UPDATED",
      status: upper === "CANCELLED" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      entityType: "FOOD_ORDER",
      entityId: foodOrderId,
      entityRef: orderNumber,
      summary: `${restName || "Restaurant Seller"} updated Food Order #${orderNumber} to ${upper.replace(/_/g, " ")}`,
      details: { orderNumber, newStatus: upper },
    })
  } catch (err) {
    console.error("[Notify] notifyFoodOrderStatusUpdated error:", err)
  }
}

/**
 * Hotel Booking Status Update (e.g. Cancelled by Customer).
 */
export async function notifyHotelBookingCancelled({
  bookingId,
  hotelName,
  customer,
  hotelSellerUser,
  isRefunded = false,
}: {
  bookingId: string
  hotelName: string
  customer: {
    id?: string | null
    email?: string | null
    name?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  }
  hotelSellerUser?: {
    id?: string | null
    email?: string | null
    name?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  } | null
  isRefunded?: boolean
}): Promise<void> {
  try {
    const customerBody = isRefunded
      ? `Your hotel booking at ${hotelName} has been cancelled and refunded to your wallet.`
      : `Your hotel booking at ${hotelName} has been cancelled.`

    await dispatchUserNotification({
      priority: "HIGH",
      userId: customer.id,
      email: customer.email,
      phone: customer.phone,
      phoneCountryCode: customer.phoneCountryCode,
      title: `Booking Cancelled - ${hotelName}`,
      body: customerBody,
      smsBody: `Hi ${customer.name || "Customer"}, your booking status at ${hotelName} has been updated to: CANCELLED.${isRefunded ? " Refund credited to wallet." : ""}`,
      channelId: "order_alerts",
      data: {
        type: "HOTEL_BOOKING_STATUS_UPDATED",
        screen: "hotel_booking_detail",
        bookingId,
        status: "CANCELLED",
      },
      customEmailDispatch: () =>
        sendHotelBookingStatusUpdateEmail({
          to: customer.email,
          toPhone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          name: customer.name ?? "Customer",
          hotelName,
          status: "CANCELLED",
        }),
    })

    if (hotelSellerUser) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: hotelSellerUser.id,
        email: hotelSellerUser.email,
        phone: hotelSellerUser.phone,
        phoneCountryCode: hotelSellerUser.phoneCountryCode,
        title: `Booking Cancelled by Guest - ${hotelName}`,
        body: `Booking ${bookingId} at ${hotelName} was cancelled by the customer.`,
        smsBody: `Hi ${hotelSellerUser.name || "Hotel Partner"}, booking ${bookingId} at ${hotelName} has been CANCELLED by customer.`,
        channelId: "order_alerts",
        data: {
          type: "HOTEL_BOOKING_CANCELLED",
          screen: "hotel_booking_detail",
          bookingId,
          status: "CANCELLED",
        },
        customEmailDispatch: () =>
          sendHotelBookingStatusUpdateEmail({
            to: hotelSellerUser.email,
            toPhone: hotelSellerUser.phone,
            phoneCountryCode: hotelSellerUser.phoneCountryCode,
            name: hotelSellerUser.name ?? "Hotel Partner",
            hotelName,
            status: `CANCELLED BY CUSTOMER (Booking ID: ${bookingId})`,
          }),
      })
    }

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: customer.id || null,
      actorName: customer.name || null,
      actorEmail: customer.email || null,
      actorPhone: customer.phone || null,
      partnerSector: "HOTEL",
      partnerDisplayName: hotelName,
      category: ActivityCategory.BOOKING,
      action: "HOTEL_BOOKING_CANCELLED",
      status: ActivityStatus.INFO,
      entityType: "HOTEL_BOOKING",
      entityId: bookingId,
      entityRef: hotelName,
      summary: `Customer ${customer.name || "Customer"} cancelled booking at ${hotelName}${isRefunded ? " (refunded to wallet)" : ""}`,
      details: { bookingId, hotelName, isRefunded },
    })
  } catch (err) {
    console.error("[Notify] notifyHotelBookingCancelled error:", err)
  }
}

/**
 * HIGH PRIORITY: Return / Exchange request created by Customer -> notify Seller (+ confirm to Customer).
 */
export async function notifyReturnRequestSubmitted({
  returnRequestId,
  orderId,
  orderItemId,
  resolutionType,
  reason,
}: {
  returnRequestId: string
  orderId: string
  orderItemId: string
  resolutionType: "REFUND" | "EXCHANGE"
  reason: string
}): Promise<void> {
  try {
    const item = await prisma.orderItem.findUnique({
      where: { id: orderItemId },
      include: {
        order: {
          include: {
            customer: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
          },
        },
        seller: {
          include: {
            user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
            store: { select: { name: true } },
          },
        },
      },
    })

    if (!item) return
    const orderNumber = item.order.orderNumber
    const itemName = item.productNameSnapshot || "Product"
    const typeLabel = resolutionType === "EXCHANGE" ? "Exchange" : "Return"

    // 1. Notify Seller (Email + SMS + FCM Push)
    if (item.seller?.user) {
      const sellerName = item.seller.store?.name || item.seller.user.name || "Seller"
      const title = `New ${typeLabel} Request - Order #${orderNumber}`
      const body = `Customer ${item.order.customer?.name || "Customer"} requested a ${typeLabel.toLowerCase()} for "${itemName}" in Order #${orderNumber}. Reason: ${reason}`

      await dispatchUserNotification({
        priority: "HIGH",
        userId: item.seller.user.id,
        email: item.seller.user.email,
        phone: item.seller.user.phone,
        phoneCountryCode: item.seller.user.phoneCountryCode,
        title,
        body,
        smsBody: `Meeem ${typeLabel} Alert: Order #${orderNumber} ("${itemName}"). Please review in Seller Dashboard.`,
        emailHtml: buildSimpleNotificationHtml({
          title,
          recipientName: sellerName,
          body,
          accentColor: "#d97706",
        }),
        channelId: "order_alerts",
        data: {
          type: "RETURN_REQUEST_CREATED",
          screen: "seller_order_detail",
          returnRequestId,
          orderId,
          orderItemId,
          orderNumber,
          resolutionType,
        },
      })
    }

    // 2. Confirmation Push/Email to Customer (MODERATE)
    if (item.order.customer) {
      const title = `${typeLabel} Request Submitted - #${orderNumber}`
      const body = `Your ${typeLabel.toLowerCase()} request for "${itemName}" in Order #${orderNumber} has been received and sent to the seller.`

      await dispatchUserNotification({
        priority: "MODERATE",
        userId: item.order.customer.id,
        email: item.order.customer.email,
        phone: item.order.customer.phone,
        phoneCountryCode: item.order.customer.phoneCountryCode,
        title,
        body,
        emailHtml: buildSimpleNotificationHtml({
          title,
          recipientName: item.order.customer.name,
          body,
        }),
        channelId: "order_alerts",
        data: {
          type: "RETURN_REQUEST_SUBMITTED",
          screen: "order_detail",
          returnRequestId,
          orderId,
          orderItemId,
          orderNumber,
        },
      })
    }

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: item.order.customer?.id || null,
      actorName: item.order.customer?.name || null,
      actorEmail: item.order.customer?.email || null,
      actorPhone: item.order.customer?.phone || null,
      partnerSector: "PRODUCT",
      partnerId: item.sellerId || null,
      partnerDisplayName: item.seller?.store?.name || null,
      category: ActivityCategory.RETURN_EXCHANGE,
      action: resolutionType === "EXCHANGE" ? "EXCHANGE_REQUESTED" : "RETURN_REQUESTED",
      status: ActivityStatus.INFO,
      entityType: "RETURN_REQUEST",
      entityId: returnRequestId,
      entityRef: orderNumber,
      summary: `Customer requested ${typeLabel} for "${itemName}" in Order #${orderNumber}`,
      details: { orderId, orderItemId, resolutionType, reason },
    })
  } catch (err) {
    console.error("[Notify] notifyReturnRequestSubmitted error:", err)
  }
}

/**
 * HIGH PRIORITY: Return / Exchange action taken by Seller or Admin -> notify Customer.
 */
export async function notifyReturnRequestUpdated({
  returnRequestId,
  orderId,
  orderItemId,
  action,
  resolutionType,
}: {
  returnRequestId: string
  orderId: string
  orderItemId: string
  action:
    | "ACCEPT"
    | "REJECT"
    | "PICKUP_COMPLETED"
    | "REFUND_COMPLETED"
    | "EXCHANGE_TOP_UP_RECEIVED"
  resolutionType: string
}): Promise<void> {
  try {
    const item = await prisma.orderItem.findUnique({
      where: { id: orderItemId },
      include: {
        order: {
          include: {
            customer: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
          },
        },
        seller: {
          select: {
            userId: true,
            store: { select: { name: true } },
            businessInfo: { select: { businessName: true } },
            user: { select: { name: true, email: true, phone: true } },
          },
        },
      },
    })
    if (!item?.order?.customer) return

    const customer = item.order.customer
    const orderNumber = item.order.orderNumber
    const itemName = item.productNameSnapshot || "Item"
    const isExchange = resolutionType === "EXCHANGE"
    const label = isExchange ? "Exchange" : "Return"

    let title = `${label} Update - Order #${orderNumber}`
    let body = `Your ${label.toLowerCase()} request for "${itemName}" has been updated.`
    let accentColor = "#2563eb"

    if (action === "ACCEPT") {
      title = `${label} Request Accepted - #${orderNumber}`
      body = isExchange
        ? `Your exchange request for "${itemName}" in Order #${orderNumber} has been accepted. Replacement processing has started.`
        : `Your return request for "${itemName}" in Order #${orderNumber} has been accepted. Pickup is being scheduled.`
      accentColor = "#059669"
    } else if (action === "REJECT") {
      title = `${label} Request Rejected - #${orderNumber}`
      body = `Your ${label.toLowerCase()} request for "${itemName}" in Order #${orderNumber} was rejected by the seller.`
      accentColor = "#dc2626"
    } else if (action === "PICKUP_COMPLETED") {
      title = isExchange
        ? `Return Pickup Completed - #${orderNumber}`
        : `Pickup Completed & Refund Credited - #${orderNumber}`
      body = isExchange
        ? `Pickup for "${itemName}" in Order #${orderNumber} is complete.`
        : `Pickup for "${itemName}" in Order #${orderNumber} is complete and your refund has been credited to your Meeem wallet.`
      accentColor = "#059669"
    } else if (action === "REFUND_COMPLETED") {
      title = `Return Finalized & Refunded - #${orderNumber}`
      body = `Your return and refund for "${itemName}" in Order #${orderNumber} is complete.`
      accentColor = "#059669"
    } else if (action === "EXCHANGE_TOP_UP_RECEIVED") {
      title = `Exchange Price Top-Up Received - #${orderNumber}`
      body = `Your exchange price difference payment for "${itemName}" in Order #${orderNumber} has been recorded.`
      accentColor = "#059669"
    }

    await dispatchUserNotification({
      priority: "HIGH",
      userId: customer.id,
      email: customer.email,
      phone: customer.phone,
      phoneCountryCode: customer.phoneCountryCode,
      title,
      body,
      smsBody: `Meeem: ${title}. ${body}`,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: customer.name,
        body,
        accentColor,
      }),
      channelId: "order_alerts",
      data: {
        type: "RETURN_REQUEST_UPDATED",
        screen: "order_detail",
        returnRequestId,
        orderId,
        orderItemId,
        orderNumber,
        action,
      },
    })

    const sellerDisplay =
      item.seller?.store?.name ||
      item.seller?.businessInfo?.businessName ||
      item.seller?.user?.name ||
      null

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_PRODUCT,
      actorUserId: item.seller?.userId || null,
      actorName: item.seller?.user?.name || sellerDisplay,
      actorEmail: item.seller?.user?.email || null,
      actorPhone: item.seller?.user?.phone || null,
      partnerSector: "PRODUCT",
      partnerId: item.sellerId || null,
      partnerDisplayName: sellerDisplay,
      category: ActivityCategory.RETURN_EXCHANGE,
      action: `RETURN_${action}`,
      status: action === "REJECT" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      entityType: "RETURN_REQUEST",
      entityId: returnRequestId,
      entityRef: orderNumber,
      summary: `${label} request for "${itemName}" (#${orderNumber}) marked as ${action.replace(/_/g, " ")}`,
      details: { orderId, orderItemId, resolutionType, action },
    })
  } catch (err) {
    console.error("[Notify] notifyReturnRequestUpdated error:", err)
  }
}

/**
 * Delivery milestones from Rider / Self-Delivery -> Customer & Seller.
 */
export async function notifyDeliveryMilestone({
  milestone,
  orderId,
  orderNumber,
  riderName,
  reason,
  customer,
  sellerUser,
}: {
  milestone:
    | "RIDER_ACCEPTED"
    | "AT_PICKUP"
    | "PICKED_UP"
    | "OUT_FOR_DELIVERY"
    | "DELIVERED"
    | "CANCELLED_BY_RIDER"
    | "SELF_DELIVERY_ENABLED"
  orderId: string
  orderNumber: string
  riderName?: string | null
  reason?: string | null
  customer?: {
    id?: string | null
    name?: string | null
    email?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  } | null
  sellerUser?: {
    id?: string | null
    name?: string | null
    email?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
  } | null
}): Promise<void> {
  try {
    const rName = riderName || "A delivery rider"

    if (milestone === "RIDER_ACCEPTED") {
      if (sellerUser) {
        const body = `Rider ${rName} has accepted delivery for Order #${orderNumber} and is heading to your store.`
        await dispatchUserNotification({
          priority: "MODERATE",
          userId: sellerUser.id,
          email: sellerUser.email,
          phone: sellerUser.phone,
          phoneCountryCode: sellerUser.phoneCountryCode,
          title: `Rider Assigned for Order #${orderNumber}`,
          body,
          smsBody: `Meeem Alert: ${body}`,
          channelId: "order_alerts",
          data: { type: "RIDER_ACCEPTED", screen: "seller_order_detail", orderId, orderNumber },
        })
      }
      if (customer) {
        const body = `${rName} has been assigned to pick up and deliver your Order #${orderNumber}.`
        await dispatchUserNotification({
          priority: "MODERATE",
          userId: customer.id,
          email: customer.email,
          phone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          title: `Rider Assigned - Order #${orderNumber}`,
          body,
          channelId: "order_alerts",
          data: { type: "RIDER_ACCEPTED", screen: "order_detail", orderId, orderNumber },
        })
      }
      return
    }

    if (milestone === "AT_PICKUP" && sellerUser) {
      const body = `Rider ${rName} has arrived at your store to pick up Order #${orderNumber}.`
      await dispatchUserNotification({
        priority: "MODERATE",
        userId: sellerUser.id,
        email: sellerUser.email,
        phone: sellerUser.phone,
        phoneCountryCode: sellerUser.phoneCountryCode,
        title: `Rider Arrived at Store - #${orderNumber}`,
        body,
        channelId: "order_alerts",
        data: { type: "RIDER_AT_PICKUP", screen: "seller_order_detail", orderId, orderNumber },
      })
      return
    }

    if (milestone === "PICKED_UP") {
      if (customer) {
        const body = `Your Order #${orderNumber} has been picked up by ${rName}.`
        await dispatchUserNotification({
          priority: "MODERATE",
          userId: customer.id,
          email: customer.email,
          phone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          title: `Order Picked Up - #${orderNumber}`,
          body,
          channelId: "order_alerts",
          data: { type: "ORDER_PICKED_UP", screen: "order_detail", orderId, orderNumber },
        })
      }
      if (sellerUser) {
        const body = `Rider ${rName} has picked up Order #${orderNumber} from your store.`
        await dispatchUserNotification({
          priority: "MODERATE",
          userId: sellerUser.id,
          email: sellerUser.email,
          phone: sellerUser.phone,
          phoneCountryCode: sellerUser.phoneCountryCode,
          title: `Package Picked Up - #${orderNumber}`,
          body,
          channelId: "order_alerts",
          data: { type: "ORDER_PICKED_UP", screen: "seller_order_detail", orderId, orderNumber },
        })
      }
      return
    }

    if (milestone === "OUT_FOR_DELIVERY" && customer) {
      const body = `Your Order #${orderNumber} is out for delivery with ${rName}. Track live in the app!`
      await dispatchUserNotification({
        priority: "HIGH",
        userId: customer.id,
        email: customer.email,
        phone: customer.phone,
        phoneCountryCode: customer.phoneCountryCode,
        title: `Out for Delivery - #${orderNumber}`,
        body,
        smsBody: `Meeem: Your Order #${orderNumber} is out for delivery with ${rName}.`,
        channelId: "order_alerts",
        data: { type: "OUT_FOR_DELIVERY", screen: "order_detail", orderId, orderNumber },
      })
      return
    }

    if (milestone === "DELIVERED") {
      if (customer) {
        const body = `Your items from Order #${orderNumber} have been delivered successfully. Thank you for shopping with us!`
        await dispatchUserNotification({
          priority: "HIGH",
          userId: customer.id,
          email: customer.email,
          phone: customer.phone,
          phoneCountryCode: customer.phoneCountryCode,
          title: `Order #${orderNumber} Delivered`,
          body,
          smsBody: `Meeem: ${body}`,
          channelId: "order_alerts",
          data: { type: "ORDER_DELIVERED", screen: "order_detail", orderId, orderNumber },
        })
      }
      if (sellerUser) {
        const body = `Your package for Order #${orderNumber} has been successfully delivered by rider ${rName}.`
        await dispatchUserNotification({
          priority: "HIGH",
          userId: sellerUser.id,
          email: sellerUser.email,
          phone: sellerUser.phone,
          phoneCountryCode: sellerUser.phoneCountryCode,
          title: `Order #${orderNumber} Package Delivered`,
          body,
          smsBody: `Meeem: Package for Order #${orderNumber} has been delivered by rider ${rName}.`,
          channelId: "order_alerts",
          data: { type: "SELLER_ORDER_DELIVERED", screen: "seller_order_detail", orderId, orderNumber },
        })
      }
      return
    }

    if (milestone === "CANCELLED_BY_RIDER" && sellerUser) {
      const why = reason || "Emergency cancellation"
      const body = `The assigned rider cancelled delivery for your package in Order #${orderNumber} (Reason: ${why}). The system is automatically re-assigning the next available rider.`
      await dispatchUserNotification({
        priority: "HIGH",
        userId: sellerUser.id,
        email: sellerUser.email,
        phone: sellerUser.phone,
        phoneCountryCode: sellerUser.phoneCountryCode,
        title: `Rider Cancelled Delivery - #${orderNumber}`,
        body,
        smsBody: `Meeem Alert: Rider cancelled delivery for Order #${orderNumber} (${why}). Automatically re-assigning next rider.`,
        channelId: "order_alerts",
        data: { type: "RIDER_CANCELLED", screen: "seller_order_detail", orderId, orderNumber },
      })
      return
    }

    if (milestone === "SELF_DELIVERY_ENABLED" && customer) {
      const body = `The seller is delivering your Order #${orderNumber} directly via their in-house delivery team.`
      await dispatchUserNotification({
        priority: "MODERATE",
        userId: customer.id,
        email: customer.email,
        phone: customer.phone,
        phoneCountryCode: customer.phoneCountryCode,
        title: `In-House Seller Delivery - #${orderNumber}`,
        body,
        channelId: "order_alerts",
        data: { type: "SELF_DELIVERY_ENABLED", screen: "order_detail", orderId, orderNumber },
      })
    }
  } catch (err) {
    console.error("[Notify] notifyDeliveryMilestone error:", err)
  }
}

/**
 * HIGH PRIORITY: Seller Account Lifecycle Status Changes (Approve, Reject, Correction, Suspend, Unsuspend).
 */
export async function notifySellerAccountStatus({
  userId,
  name,
  email,
  phone,
  phoneCountryCode,
  action,
  feedback,
}: {
  userId: string
  name: string
  email?: string | null
  phone?: string | null
  phoneCountryCode?: string | null
  action: "APPROVE" | "REJECT" | "CORRECTION" | "SUSPEND" | "UNSUSPEND"
  feedback?: string | null
}): Promise<void> {
  try {
    const cleanName = name || "Seller"
    const feedbackSuffix = feedback?.trim() ? ` Reason/Note: ${feedback.trim()}` : ""

    const partnerOwner = await prisma.user
      .findUnique({
        where: { id: userId },
        select: {
          seller: {
            select: {
              id: true,
              type: true,
              store: { select: { name: true } },
              businessInfo: { select: { businessName: true } },
            },
          },
          hotelSeller: {
            select: { id: true, businessInfo: { select: { businessName: true } } },
          },
          restaurantSeller: {
            select: { id: true, businessInfo: { select: { businessName: true } } },
          },
        },
      })
      .catch(() => null)

    const resolvedPartnerId =
      partnerOwner?.seller?.id ||
      partnerOwner?.hotelSeller?.id ||
      partnerOwner?.restaurantSeller?.id ||
      null
    const resolvedPartnerSector = partnerOwner?.seller
      ? partnerOwner.seller.type === "SERVICE"
        ? "SERVICE"
        : "PRODUCT"
      : partnerOwner?.hotelSeller
      ? "HOTEL"
      : partnerOwner?.restaurantSeller
      ? "RESTAURANT"
      : null
    const resolvedPartnerDisplay =
      partnerOwner?.seller?.store?.name ||
      partnerOwner?.seller?.businessInfo?.businessName ||
      partnerOwner?.hotelSeller?.businessInfo?.businessName ||
      partnerOwner?.restaurantSeller?.businessInfo?.businessName ||
      cleanName

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      channel: ActivityChannel.ADMIN_PANEL,
      partnerSector: resolvedPartnerSector,
      partnerId: resolvedPartnerId,
      partnerDisplayName: resolvedPartnerDisplay,
      category: ActivityCategory.ONBOARDING,
      action: `SELLER_${action}`,
      status: action === "REJECT" || action === "SUSPEND" ? ActivityStatus.INFO : ActivityStatus.SUCCESS,
      entityType: "SELLER",
      entityId: resolvedPartnerId || userId,
      entityRef: resolvedPartnerDisplay,
      summary: `Admin marked partner ${resolvedPartnerDisplay} as ${action}${feedback?.trim() ? ` (${feedback.trim()})` : ""}`,
      details: { targetUserId: userId, targetName: cleanName, action, feedback: feedback || null },
    })

    if (action === "APPROVE") {
      await dispatchUserNotification({
        priority: "HIGH",
        userId,
        email,
        phone,
        phoneCountryCode,
        title: "Seller Account Approved!",
        body: "Great news! Your Meeem seller account has been approved. You can now log in and start selling.",
        smsBody: `Hi ${cleanName}, great news! Your Meeem seller account has been approved. You can now log in and start selling.`,
        channelId: "general_alerts",
        data: { type: "SELLER_APPROVED", screen: "seller_dashboard" },
        customEmailDispatch: () =>
          sendSellerApprovalEmail({
            to: email,
            toPhone: phone,
            phoneCountryCode,
            name: cleanName,
          }),
      })
      return
    }

    if (action === "SUSPEND" || action === "UNSUSPEND") {
      const isSuspended = action === "SUSPEND"
      const body = isSuspended
        ? `Your Meeem seller account has been suspended by administration.${feedbackSuffix}`
        : "Your Meeem seller account has been reactivated. You can now log in and resume selling."
      await dispatchUserNotification({
        priority: "HIGH",
        userId,
        email,
        phone,
        phoneCountryCode,
        title: isSuspended ? "Seller Account Suspended" : "Seller Account Reactivated",
        body,
        smsBody: `Hi ${cleanName}, ${body}`,
        channelId: "general_alerts",
        data: {
          type: isSuspended ? "SELLER_SUSPENDED" : "SELLER_UNSUSPENDED",
          screen: "seller_dashboard",
        },
        customEmailDispatch: () =>
          sendSellerSuspensionEmail({
            to: email,
            toPhone: phone,
            phoneCountryCode,
            name: cleanName,
            isSuspended,
          }),
      })
      return
    }

    if (action === "REJECT") {
      const title = "Seller Application Rejected"
      const body = `Your Meeem seller onboarding application was rejected.${feedbackSuffix}`
      await dispatchUserNotification({
        priority: "HIGH",
        userId,
        email,
        phone,
        phoneCountryCode,
        title,
        body,
        smsBody: `Hi ${cleanName}, ${body}`,
        emailHtml: buildSimpleNotificationHtml({
          title,
          recipientName: cleanName,
          body,
          accentColor: "#dc2626",
        }),
        channelId: "general_alerts",
        data: { type: "SELLER_REJECTED", screen: "seller_onboarding" },
      })
      return
    }

    if (action === "CORRECTION") {
      const title = "Action Required: Onboarding Correction Needed"
      const body = `Your Meeem seller onboarding requires updates before approval.${feedbackSuffix}`
      await dispatchUserNotification({
        priority: "HIGH",
        userId,
        email,
        phone,
        phoneCountryCode,
        title,
        body,
        smsBody: `Hi ${cleanName}, ${body}`,
        emailHtml: buildSimpleNotificationHtml({
          title,
          recipientName: cleanName,
          body,
          accentColor: "#d97706",
        }),
        channelId: "general_alerts",
        data: { type: "SELLER_CORRECTION_NEEDED", screen: "seller_onboarding" },
      })
    }
  } catch (err) {
    console.error("[Notify] notifySellerAccountStatus error:", err)
  }
}

/**
 * HIGH PRIORITY: Seller/Rider requested a payout -> notify Admins.
 */
export async function notifyPayoutRequested({
  sellerSector,
  sellerId,
  amount,
  payoutMethod,
}: {
  sellerSector: string
  sellerId: string
  amount: number
  payoutMethod: string
}): Promise<void> {
  try {
    const sellerInfo = await resolveSellerUserBySector(sellerSector, sellerId)
    const admins = await getAdminRecipients()
    const sellerLabel = sellerInfo?.name || `${sellerSector} (${sellerId})`
    const title = `New Payout Request - ${formatCurrency(amount)}`
    const body = `${sellerLabel} (${sellerSector}) requested a payout of ${formatCurrency(amount)} via ${payoutMethod}.`

    for (const admin of admins) {
      await dispatchUserNotification({
        priority: "HIGH",
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title,
        body,
        smsBody: `Admin Payout Alert: ${body}`,
        emailHtml: buildSimpleNotificationHtml({ title, recipientName: "Admin", body }),
        channelId: "general_alerts",
        data: { type: "ADMIN_PAYOUT_REQUESTED", sellerSector, sellerId },
      })
    }

    const payoutRole =
      sellerSector === "RIDER"
        ? UserRole.RIDER
        : sellerSector === "HOTEL"
        ? UserRole.SELLER_HOTEL
        : sellerSector === "RESTAURANT"
        ? UserRole.SELLER_RESTAURANT
        : sellerSector === "SERVICE"
        ? UserRole.SELLER_SERVICE
        : UserRole.SELLER_PRODUCT

    scheduleActivityLog({
      actorGroup: sellerSector === "RIDER" ? ActivityActorGroup.RIDER : ActivityActorGroup.PARTNER,
      actorRole: payoutRole,
      actorUserId: sellerInfo?.userId || null,
      actorName: sellerInfo?.name || null,
      actorEmail: sellerInfo?.email || null,
      actorPhone: sellerInfo?.phone || null,
      partnerSector: sellerSector,
      partnerId: sellerId,
      partnerDisplayName: sellerLabel,
      category: ActivityCategory.PAYOUT,
      action: "PAYOUT_REQUESTED",
      status: ActivityStatus.INFO,
      entityType: "PAYOUT_REQUEST",
      entityId: sellerId,
      entityRef: sellerLabel,
      summary: `${sellerLabel} (${sellerSector}) requested payout of ${formatCurrency(amount)} via ${payoutMethod}`,
      details: { sellerSector, sellerId, amount, payoutMethod },
    })
  } catch (err) {
    console.error("[Notify] notifyPayoutRequested error:", err)
  }
}

/**
 * HIGH PRIORITY: Admin disbursed a payout -> notify Seller / Rider.
 */
export async function notifyPayoutDisbursed({
  sellerSector,
  sellerId,
  amount,
  payoutMethod,
  payoutReference,
}: {
  sellerSector: string
  sellerId: string
  amount: number
  payoutMethod: string
  payoutReference: string
}): Promise<void> {
  try {
    const recipient = await resolveSellerUserBySector(sellerSector, sellerId)
    if (!recipient) return

    const title = `Payout Disbursed - ${formatCurrency(amount)}`
    const body = `Your payout of ${formatCurrency(amount)} via ${payoutMethod} has been sent! Reference ID: ${payoutReference}.`

    await dispatchUserNotification({
      priority: "HIGH",
      userId: recipient.userId,
      email: recipient.email,
      phone: recipient.phone,
      phoneCountryCode: recipient.phoneCountryCode,
      title,
      body,
      smsBody: `Hi ${recipient.name || "Partner"}, ${body}`,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: recipient.name,
        body,
        accentColor: "#059669",
      }),
      channelId: "general_alerts",
      data: {
        type: "PAYOUT_DISBURSED",
        screen: "seller_balance",
        sellerSector,
        payoutReference,
        amount: String(amount),
      },
    })

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      channel: ActivityChannel.ADMIN_PANEL,
      partnerSector: sellerSector,
      partnerId: sellerId,
      partnerDisplayName: recipient.name || `${sellerSector} (${sellerId})`,
      category: ActivityCategory.PAYOUT,
      action: "PAYOUT_DISBURSED",
      status: ActivityStatus.SUCCESS,
      entityType: "PAYOUT_REQUEST",
      entityId: sellerId,
      entityRef: payoutReference,
      summary: `Admin disbursed ${formatCurrency(amount)} to ${recipient.name || sellerId} (${sellerSector}) via ${payoutMethod}`,
      details: { sellerSector, sellerId, amount, payoutMethod, payoutReference },
    })
  } catch (err) {
    console.error("[Notify] notifyPayoutDisbursed error:", err)
  }
}

/**
 * Seller/Customer Ad lifecycle notifications (Payment, Approve, Reject).
 */
export async function notifySellerAdEvent({
  adId,
  event,
  reason,
}: {
  adId: string
  event: "PAYMENT_COMPLETED" | "PAYMENT_FAILED" | "APPROVED" | "REJECTED"
  reason?: string | null
}): Promise<void> {
  try {
    const ad = await prisma.sellerAd.findUnique({
      where: { id: adId },
      include: {
        customer: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
        seller: {
          include: {
            user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
            store: { select: { name: true } },
            businessInfo: { select: { businessName: true } },
          },
        },
        hotelSeller: {
          include: {
            user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
            businessInfo: { select: { businessName: true } },
          },
        },
        restaurantSeller: {
          include: {
            user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
            businessInfo: { select: { businessName: true } },
          },
        },
      },
    })
    if (!ad) return

    const owner =
      ad.customer || ad.seller?.user || ad.hotelSeller?.user || ad.restaurantSeller?.user
    if (!owner) return

    let title = `Ad Update - ${ad.title}`
    let body = `Your ad campaign "${ad.title}" has been updated.`
    let priority: NotificationPriority = "MODERATE"
    let accentColor = "#2563eb"

    if (event === "PAYMENT_COMPLETED") {
      title = `Ad Payment Confirmed - ${ad.title}`
      body = `Payment for your ad campaign "${ad.title}" is confirmed and is now pending admin approval.`
      accentColor = "#059669"
    } else if (event === "PAYMENT_FAILED") {
      priority = "HIGH"
      title = `Ad Payment Failed - ${ad.title}`
      body = `Payment for your ad campaign "${ad.title}" failed. Please retry payment.`
      accentColor = "#dc2626"
    } else if (event === "APPROVED") {
      title = `Ad Approved & Live - ${ad.title}`
      body = `Great news! Your ad campaign "${ad.title}" has been approved and is now active.`
      accentColor = "#059669"
    } else if (event === "REJECTED") {
      title = `Ad Campaign Rejected - ${ad.title}`
      body = `Your ad campaign "${ad.title}" was rejected.${reason?.trim() ? ` Reason: ${reason.trim()}` : ""}`
      accentColor = "#dc2626"
    }

    await dispatchUserNotification({
      priority,
      userId: owner.id,
      email: owner.email,
      phone: owner.phone,
      phoneCountryCode: owner.phoneCountryCode,
      title,
      body,
      smsBody: `Meeem Ads: ${body}`,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: owner.name,
        body,
        accentColor,
      }),
      channelId: "general_alerts",
      data: {
        type: `AD_${event}`,
        screen: "ad_management",
        adId: ad.id,
      },
    })

    const isAdminDecision = event === "APPROVED" || event === "REJECTED"
    const resolvedAdSector = ad.hotelSellerId
      ? "HOTEL"
      : ad.restaurantSellerId
      ? "RESTAURANT"
      : ad.sellerId
      ? ad.seller?.type === "SERVICE"
        ? "SERVICE"
        : "PRODUCT"
      : null
    const resolvedAdPartnerDisplay = ad.hotelSeller
      ? ad.hotelSeller.businessInfo?.businessName || owner.name
      : ad.restaurantSeller
      ? ad.restaurantSeller.businessInfo?.businessName || owner.name
      : ad.seller
      ? ad.seller.store?.name || ad.seller.businessInfo?.businessName || owner.name
      : null
    const resolvedAdActorRole = isAdminDecision
      ? UserRole.ADMIN
      : ad.customerUserId
      ? UserRole.CUSTOMER
      : resolvedAdSector === "HOTEL"
      ? UserRole.SELLER_HOTEL
      : resolvedAdSector === "RESTAURANT"
      ? UserRole.SELLER_RESTAURANT
      : resolvedAdSector === "SERVICE"
      ? UserRole.SELLER_SERVICE
      : UserRole.SELLER_PRODUCT

    scheduleActivityLog({
      actorGroup: isAdminDecision
        ? ActivityActorGroup.ADMIN
        : ad.customerUserId
        ? ActivityActorGroup.CUSTOMER
        : ActivityActorGroup.PARTNER,
      actorRole: resolvedAdActorRole,
      actorUserId: isAdminDecision ? null : owner.id,
      actorName: isAdminDecision ? null : owner.name,
      actorEmail: isAdminDecision ? null : owner.email,
      actorPhone: isAdminDecision ? null : owner.phone,
      partnerSector: resolvedAdSector,
      partnerId: ad.sellerId || ad.hotelSellerId || ad.restaurantSellerId || null,
      partnerDisplayName: resolvedAdPartnerDisplay,
      channel: isAdminDecision ? ActivityChannel.ADMIN_PANEL : ActivityChannel.WEB,
      category: ActivityCategory.ADS,
      action: `AD_${event}`,
      status: event === "PAYMENT_FAILED" ? ActivityStatus.FAILED : ActivityStatus.SUCCESS,
      entityType: "SELLER_AD",
      entityId: ad.id,
      entityRef: ad.title,
      summary: `Ad "${ad.title}" ${event.replace(/_/g, " ").toLowerCase()}`,
      details: { adId: ad.id, title: ad.title, event, reason: reason || null },
    })
  } catch (err) {
    console.error("[Notify] notifySellerAdEvent error:", err)
  }
}

/**
 * MODERATE PRIORITY: Subscription pack activated or queued.
 */
export async function notifySubscriptionActivated({
  sellerType,
  sellerId,
  planName,
  status,
  periodEnd,
  paymentMethod,
}: {
  sellerType: PlanType
  sellerId: string
  planName: string
  status: "ACTIVE" | "QUEUED"
  periodEnd: Date
  paymentMethod: string
}): Promise<void> {
  try {
    let sector =
      sellerType === PlanType.HOTEL
        ? "HOTEL"
        : sellerType === PlanType.RESTAURANT
        ? "RESTAURANT"
        : "PRODUCT"

    if (sellerType === PlanType.PRODUCT_SERVICE) {
      const s = await prisma.seller
        .findUnique({ where: { id: sellerId }, select: { type: true } })
        .catch(() => null)
      if (s?.type === "SERVICE") {
        sector = "SERVICE"
      }
    }

    const recipient = await resolveSellerUserBySector(sector, sellerId)
    if (!recipient) return

    const endFormatted = periodEnd.toLocaleDateString()
    const title =
      status === "QUEUED"
        ? `Subscription Pack Queued - ${planName}`
        : `Subscription Activated - ${planName}`
    const body =
      status === "QUEUED"
        ? `Your ${planName} subscription (${paymentMethod}) is queued and will run until ${endFormatted}.`
        : `Your ${planName} subscription (${paymentMethod}) is now ACTIVE until ${endFormatted}.`

    await dispatchUserNotification({
      priority: "MODERATE",
      userId: recipient.userId,
      email: recipient.email,
      phone: recipient.phone,
      phoneCountryCode: recipient.phoneCountryCode,
      title,
      body,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: recipient.name,
        body,
        accentColor: "#059669",
      }),
      channelId: "general_alerts",
      data: {
        type: status === "QUEUED" ? "SUBSCRIPTION_QUEUED" : "SUBSCRIPTION_ACTIVATED",
        screen: "seller_subscription",
        planName,
        status,
      },
    })

    const subActorRole =
      sector === "HOTEL"
        ? UserRole.SELLER_HOTEL
        : sector === "RESTAURANT"
        ? UserRole.SELLER_RESTAURANT
        : sector === "SERVICE"
        ? UserRole.SELLER_SERVICE
        : UserRole.SELLER_PRODUCT

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: subActorRole,
      actorUserId: recipient.userId,
      actorName: recipient.name,
      actorEmail: recipient.email,
      actorPhone: recipient.phone,
      partnerSector: sector,
      partnerId: sellerId,
      partnerDisplayName: recipient.name,
      category: ActivityCategory.SUBSCRIPTION,
      action: status === "QUEUED" ? "SUBSCRIPTION_QUEUED" : "SUBSCRIPTION_ACTIVATED",
      status: ActivityStatus.SUCCESS,
      entityType: "SUBSCRIPTION",
      entityId: sellerId,
      entityRef: planName,
      summary: `${recipient.name || sector} subscription "${planName}" ${status} (${paymentMethod})`,
      details: { sellerType, sellerId, planName, status, paymentMethod },
    })
  } catch (err) {
    console.error("[Notify] notifySubscriptionActivated error:", err)
  }
}

/**
 * HIGH PRIORITY: Seller subscription payment failed or timed out -> notify Seller.
 */
export async function notifySubscriptionPaymentFailed(purchaseId: string): Promise<void> {
  try {
    const purchase = await prisma.subscriptionPurchase.findUnique({
      where: { id: purchaseId },
      include: {
        plan: { select: { name: true, displayName: true } },
        seller: { select: { userId: true } },
        hotelSeller: { select: { userId: true } },
        restaurantSeller: { select: { userId: true } },
      },
    })
    if (!purchase) return

    const userId =
      purchase.seller?.userId ||
      purchase.hotelSeller?.userId ||
      purchase.restaurantSeller?.userId ||
      null
    if (!userId) return

    await notifyPaymentFailed({
      userId,
      entityType: "SUBSCRIPTION",
      reference: purchase.plan?.displayName || purchase.plan?.name || purchase.id,
      entityId: purchase.id,
      amount: purchase.paidPrice,
    })
  } catch (err) {
    console.error("[Notify] notifySubscriptionPaymentFailed error:", err)
  }
}

/**
 * MODERATE PRIORITY: Admin replied to a support ticket -> Email (for PUBLIC) + FCM Push (for IN_APP / registered users).
 */
export async function notifySupportTicketAdminReply({
  ticket,
  replyMessage,
  isClosed,
}: {
  ticket: {
    id: string
    ticketId: string
    source: string
    userId?: string | null
    name?: string | null
    email?: string | null
    mobile?: string | null
    subject?: string | null
  }
  replyMessage: string
  isClosed: boolean
}): Promise<{ emailSent: boolean }> {
  let emailSent = false
  const preview = replyMessage.length > 120 ? `${replyMessage.slice(0, 117)}...` : replyMessage
  const title = `Support Reply [${ticket.ticketId}]`
  const body = isClosed
    ? `Support team replied & closed [${ticket.ticketId}]: ${preview}`
    : `Support team replied on [${ticket.ticketId}]: ${preview}`

  try {
    let targetUserId = ticket.userId || null
    if (!targetUserId && ticket.email) {
      const matchedUser = await prisma.user
        .findUnique({
          where: { email: ticket.email.toLowerCase().trim() },
          select: { id: true },
        })
        .catch(() => null)
      targetUserId = matchedUser?.id || null
    }

    // 1. Mobile FCM Push for registered users (both IN_APP and user-linked tickets)
    if (targetUserId) {
      await sendPushNotificationToUser(targetUserId, {
        title,
        body,
        channelId: "general_alerts",
        data: {
          type: "SUPPORT_REPLY",
          screen: "support_chat",
          ticketDbId: ticket.id,
          ticketId: ticket.ticketId,
          isClosed: String(isClosed),
        },
      }).catch((err) => {
        console.warn("[Notify] Support reply FCM error:", err?.message || err)
      })
    }

    // 2. Email/SMS for PUBLIC tickets (or fallback if IN_APP ticket has no linked userId)
    if (ticket.email && ticket.source !== "IN_APP") {
      const emailRes = await sendSupportTicketReplyEmail({
        to: ticket.email,
        recipientName: ticket.name || "Customer",
        ticketId: ticket.ticketId,
        subject: ticket.subject,
        replyMessage: replyMessage.trim(),
        isClosed,
      })
      emailSent = Boolean(emailRes?.success)
    } else if (ticket.source === "IN_APP" && ticket.email && !targetUserId) {
      const emailRes = await sendSupportTicketReplyEmail({
        to: ticket.email,
        recipientName: ticket.name || "Customer",
        ticketId: ticket.ticketId,
        subject: ticket.subject,
        replyMessage: replyMessage.trim(),
        isClosed,
      })
      emailSent = Boolean(emailRes?.success)
    }
  } catch (err) {
    console.warn("[Notify] notifySupportTicketAdminReply error:", err)
  }

  scheduleActivityLog({
    actorGroup: ActivityActorGroup.ADMIN,
    actorRole: UserRole.ADMIN,
    channel: ActivityChannel.ADMIN_PANEL,
    category: ActivityCategory.SUPPORT,
    action: isClosed ? "SUPPORT_TICKET_CLOSED" : "SUPPORT_TICKET_REPLIED",
    status: ActivityStatus.SUCCESS,
    entityType: "SUPPORT_TICKET",
    entityId: ticket.id,
    entityRef: ticket.ticketId,
    summary: `Admin ${isClosed ? "replied & resolved" : "replied to"} support ticket [${ticket.ticketId}]`,
    details: { ticketId: ticket.ticketId, isClosed, targetUserId: ticket.userId || null },
  })

  return { emailSent }
}

async function getPaymentAdminRecipients() {
  const admins = await prisma.user.findMany({
    where: { role: UserRole.ADMIN },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      phoneCountryCode: true,
      isBackofficeUser: true,
      backofficeRole: { select: { permissions: true } },
    },
  })

  return admins.filter((u) => {
    if (!u.isBackofficeUser) return true
    const perms = Array.isArray(u.backofficeRole?.permissions)
      ? (u.backofficeRole!.permissions as string[])
      : []
    return (PAYMENT_REQUEST_REVIEW_MODULES as readonly string[]).some((key) =>
      perms.includes(key)
    )
  })
}

function buildAdminPaymentRequestHtml({
  partnerName,
  partnerLabel,
  requesterEmail,
  requesterPhone,
  currentPaymentSummary,
  reason,
  dashboardUrl,
  detailUrl,
}: {
  partnerName: string
  partnerLabel: string
  requesterEmail?: string | null
  requesterPhone?: string | null
  currentPaymentSummary: string
  reason: string
  dashboardUrl: string
  detailUrl: string
}) {
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto; padding: 20px;">
      <div style="background-color: #f8fafc; padding: 28px; border-radius: 12px; border: 1px solid #e2e8f0;">
        <h2 style="color: #1d4ed8; margin: 0 0 12px 0; font-size: 20px;">Official Request: Payment / Bank Details Change</h2>
        <p style="color: #334155; font-size: 14px; line-height: 1.6; margin: 0 0 16px 0;">
          Hi Admin,<br/>
          An approved partner has submitted an official request to unlock and update their payment/bank details.
        </p>
        <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; margin-bottom: 18px; font-size: 14px; color: #334155;">
          <p style="margin: 4px 0;"><strong>Partner:</strong> ${escapeHtml(partnerName)} (${escapeHtml(partnerLabel)})</p>
          ${requesterEmail ? `<p style="margin: 4px 0;"><strong>Registered Email:</strong> ${escapeHtml(requesterEmail)}</p>` : ""}
          ${requesterPhone ? `<p style="margin: 4px 0;"><strong>Phone:</strong> ${escapeHtml(requesterPhone)}</p>` : ""}
          <p style="margin: 4px 0;"><strong>Current Payment Info:</strong> ${escapeHtml(currentPaymentSummary)}</p>
          <p style="margin: 10px 0 4px 0;"><strong>Reason for Change:</strong></p>
          <p style="margin: 0; padding: 10px; background: #f1f5f9; border-radius: 6px; color: #0f172a;">${escapeHtml(reason).replace(/\n/g, "<br/>")}</p>
        </div>
        <div style="margin: 20px 0;">
          <a href="${escapeHtml(dashboardUrl)}" style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 11px 20px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px; margin-right: 10px;">
            Review &amp; Approve / Reject
          </a>
          <a href="${escapeHtml(detailUrl)}" style="display: inline-block; background-color: #ffffff; color: #1e293b; border: 1px solid #cbd5e1; padding: 10px 16px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px;">
            View Partner Profile
          </a>
        </div>
        <p style="color: #94a3b8; font-size: 12px; margin: 18px 0 0 0; border-top: 1px solid #e2e8f0; padding-top: 12px;">
          MEEEM Administration — Payment Security Lock
        </p>
      </div>
    </div>
  `
}

/**
 * HIGH PRIORITY: Partner requested permission to change bank / payment agent details ->
 * Notify Admin via Email + SMS + Web In-App Notification (and send to official support email if external).
 */
export async function notifyPaymentChangeRequested(requestId: string): Promise<void> {
  try {
    const reqRecord = await prisma.paymentChangeRequest.findUnique({
      where: { id: requestId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
      },
    })
    if (!reqRecord) return

    const partnerCtx = await resolvePartnerContextById(reqRecord.partnerType, reqRecord.partnerId)
    const partnerName = reqRecord.partnerName || partnerCtx?.partnerName || reqRecord.user.name || "Partner"
    const partnerLabel = PARTNER_TYPE_LABELS[reqRecord.partnerType]
    const currentPaymentSummary = formatPaymentSnapshotSummary(
      (reqRecord.previousSnapshot as any) || partnerCtx?.currentSnapshot
    )
    const baseUrl = getAppBaseUrl().replace(/\/+$/, "")
    const dashboardLink = "/admin/payment-requests"
    const detailLink = getPartnerAdminDetailHref(reqRecord.partnerType, reqRecord.partnerId)

    const title = `Payment Change Request: ${partnerName}`
    const body = `${partnerName} (${partnerLabel}) requested permission to change payment details (${currentPaymentSummary}). Reason: ${reqRecord.reason}`
    const smsBody = `MEEEM Admin Alert: ${partnerName} (${partnerLabel}) requested to change bank/payment agent details. Review at ${baseUrl}${dashboardLink}`
    const emailHtml = buildAdminPaymentRequestHtml({
      partnerName,
      partnerLabel,
      requesterEmail: reqRecord.requesterEmail || reqRecord.user.email,
      requesterPhone: reqRecord.requesterPhone || reqRecord.user.phone,
      currentPaymentSummary,
      reason: reqRecord.reason,
      dashboardUrl: `${baseUrl}${dashboardLink}`,
      detailUrl: `${baseUrl}${detailLink}`,
    })

    const admins = await getPaymentAdminRecipients()
    const notifiedEmails = new Set<string>()

    for (const admin of admins) {
      if (admin.email) notifiedEmails.add(admin.email.trim().toLowerCase())
      await dispatchUserNotification({
        priority: "HIGH",
        skipPush: true, // Admin is web-only
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title,
        body,
        smsBody,
        emailSubject: `[Action Required] ${title}`,
        emailHtml,
        inApp: {
          type: "PAYMENT_CHANGE_REQUESTED",
          link: dashboardLink,
          metadata: {
            requestId: reqRecord.id,
            partnerType: reqRecord.partnerType,
            partnerId: reqRecord.partnerId,
            partnerName,
          },
        },
      })
    }

    // Also send official email to configured support/finance email if not already an admin account
    const officialEmail = getOfficialSupportEmail().trim()
    if (officialEmail && !notifiedEmails.has(officialEmail.toLowerCase())) {
      await sendEmail({
        to: officialEmail,
        subject: `[Action Required] ${title}`,
        html: emailHtml,
        text: body,
      }).catch((err) => {
        console.warn("[Notify] Official email dispatch failed:", err?.message || err)
      })
    }

    const reqRole =
      reqRecord.partnerType === "RIDER"
        ? UserRole.RIDER
        : reqRecord.partnerType === "SELLER_HOTEL"
        ? UserRole.SELLER_HOTEL
        : reqRecord.partnerType === "SELLER_RESTAURANT"
        ? UserRole.SELLER_RESTAURANT
        : reqRecord.partnerType === "SELLER_SERVICE"
        ? UserRole.SELLER_SERVICE
        : UserRole.SELLER_PRODUCT

    scheduleActivityLog({
      actorGroup: reqRecord.partnerType === "RIDER" ? ActivityActorGroup.RIDER : ActivityActorGroup.PARTNER,
      actorRole: reqRole,
      actorUserId: reqRecord.userId,
      actorName: reqRecord.user.name,
      actorEmail: reqRecord.user.email,
      actorPhone: reqRecord.user.phone,
      partnerSector: reqRecord.partnerType.replace("SELLER_", ""),
      partnerId: reqRecord.partnerId,
      partnerDisplayName: partnerName,
      category: ActivityCategory.ACCOUNT,
      action: "PAYMENT_CHANGE_REQUESTED",
      status: ActivityStatus.INFO,
      entityType: "PAYMENT_CHANGE_REQUEST",
      entityId: reqRecord.id,
      entityRef: partnerName,
      summary: `${partnerName} (${partnerLabel}) requested payment/bank unlock`,
      details: { reason: reqRecord.reason, partnerType: reqRecord.partnerType },
    })
  } catch (err) {
    console.error("[Notify] notifyPaymentChangeRequested error:", err)
  }
}

/**
 * HIGH PRIORITY: Admin approved or rejected a payment change request ->
 * Notify Partner via Email + SMS + In-App Notification + Mobile FCM Push.
 */
export async function notifyPaymentChangeDecision(requestId: string): Promise<void> {
  try {
    const reqRecord = await prisma.paymentChangeRequest.findUnique({
      where: { id: requestId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
      },
    })
    if (!reqRecord || !reqRecord.user) return

    const partnerLabel = PARTNER_TYPE_LABELS[reqRecord.partnerType]
    const settingsLink = getPartnerSettingsHref(reqRecord.partnerType)
    const baseUrl = getAppBaseUrl().replace(/\/+$/, "")
    const isApproved = reqRecord.status === "APPROVED"

    const expiresText = reqRecord.unlockExpiresAt
      ? new Date(reqRecord.unlockExpiresAt).toLocaleString()
      : "48 hours"

    const title = isApproved
      ? "Payment Info Change Approved"
      : "Payment Info Change Request Rejected"

    const body = isApproved
      ? `Your request to update your payment / agent number has been approved by Admin. You can now update your payment details once from Settings (expires ${expiresText}). It will automatically lock again after saving.${reqRecord.adminNote ? ` Note: ${reqRecord.adminNote}` : ""}`
      : `Your request to update payment / agent details was declined by Admin.${reqRecord.adminNote ? ` Reason: ${reqRecord.adminNote}` : " Please contact support for assistance."}`

    const smsBody = isApproved
      ? `MEEEM: Your payment details change request is APPROVED. Update once in Settings before ${expiresText}: ${baseUrl}${settingsLink}`
      : `MEEEM: Your payment details change request was declined.${reqRecord.adminNote ? ` Reason: ${reqRecord.adminNote}` : ""}`

    await dispatchUserNotification({
      priority: "HIGH",
      userId: reqRecord.user.id,
      email: reqRecord.user.email,
      phone: reqRecord.user.phone,
      phoneCountryCode: reqRecord.user.phoneCountryCode,
      title,
      body,
      smsBody,
      emailSubject: title,
      emailHtml: buildSimpleNotificationHtml({
        title,
        recipientName: reqRecord.partnerName || reqRecord.user.name || partnerLabel,
        body: `${body}\n\nOpen Settings: ${baseUrl}${settingsLink}`,
        accentColor: isApproved ? "#059669" : "#dc2626",
      }),
      channelId: "general_alerts",
      data: {
        type: isApproved ? "PAYMENT_CHANGE_APPROVED" : "PAYMENT_CHANGE_REJECTED",
        screen: "settings_payment",
        requestId: reqRecord.id,
        partnerType: reqRecord.partnerType,
      },
      inApp: {
        type: isApproved ? "PAYMENT_CHANGE_APPROVED" : "PAYMENT_CHANGE_REJECTED",
        link: settingsLink,
        metadata: {
          requestId: reqRecord.id,
          partnerType: reqRecord.partnerType,
          status: reqRecord.status,
          unlockExpiresAt: reqRecord.unlockExpiresAt?.toISOString() || null,
        },
      },
    })

    scheduleActivityLog({
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      channel: ActivityChannel.ADMIN_PANEL,
      partnerSector: reqRecord.partnerType.replace("SELLER_", ""),
      partnerId: reqRecord.partnerId,
      partnerDisplayName: reqRecord.partnerName || reqRecord.user.name,
      category: ActivityCategory.ADMIN_GOVERNANCE,
      action: isApproved ? "PAYMENT_CHANGE_APPROVED" : "PAYMENT_CHANGE_REJECTED",
      status: isApproved ? ActivityStatus.SUCCESS : ActivityStatus.INFO,
      entityType: "PAYMENT_CHANGE_REQUEST",
      entityId: reqRecord.id,
      entityRef: reqRecord.partnerName || partnerLabel,
      summary: `Admin ${isApproved ? "approved" : "rejected"} payment unlock for ${reqRecord.partnerName || reqRecord.user.name}`,
      details: { partnerType: reqRecord.partnerType, adminNote: reqRecord.adminNote || null },
    })
  } catch (err) {
    console.error("[Notify] notifyPaymentChangeDecision error:", err)
  }
}

/**
 * HIGH PRIORITY: Partner saved updated payment info ->
 * Notify Partner & Admins of completion & automatic re-lock.
 */
export async function notifyPaymentDetailsUpdated(requestId: string): Promise<void> {
  try {
    const reqRecord = await prisma.paymentChangeRequest.findUnique({
      where: { id: requestId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true } },
      },
    })
    if (!reqRecord || !reqRecord.user) return

    const partnerLabel = PARTNER_TYPE_LABELS[reqRecord.partnerType]
    const partnerName = reqRecord.partnerName || reqRecord.user.name || partnerLabel
    const oldSummary = formatPaymentSnapshotSummary(reqRecord.previousSnapshot as any)
    const newSummary = formatPaymentSnapshotSummary(reqRecord.newSnapshot as any)
    const settingsLink = getPartnerSettingsHref(reqRecord.partnerType)

    // 1. Confirm to Partner
    await dispatchUserNotification({
      priority: "HIGH",
      userId: reqRecord.user.id,
      email: reqRecord.user.email,
      phone: reqRecord.user.phone,
      phoneCountryCode: reqRecord.user.phoneCountryCode,
      title: "Payment Details Updated & Re-Locked",
      body: `Your payment details have been updated (${newSummary}) and are now securely locked again.`,
      smsBody: `MEEEM: Your payment details are updated (${newSummary}) and re-locked for security.`,
      emailHtml: buildSimpleNotificationHtml({
        title: "Payment Details Updated & Re-Locked",
        recipientName: partnerName,
        body: `Your payment details were successfully updated.\n\nPrevious: ${oldSummary}\nNew: ${newSummary}\n\nFor payout security, your payment details are now locked again.`,
        accentColor: "#059669",
      }),
      channelId: "general_alerts",
      data: {
        type: "PAYMENT_DETAILS_UPDATED",
        screen: "settings_payment",
        requestId: reqRecord.id,
        partnerType: reqRecord.partnerType,
      },
      inApp: {
        type: "PAYMENT_DETAILS_UPDATED",
        link: settingsLink,
        metadata: { requestId: reqRecord.id },
      },
    })

    // 2. Audit confirmation to Admins (Email + Web In-App)
    const admins = await getPaymentAdminRecipients()
    for (const admin of admins) {
      await dispatchUserNotification({
        priority: "MODERATE",
        skipPush: true,
        userId: admin.id,
        email: admin.email,
        phone: admin.phone,
        phoneCountryCode: admin.phoneCountryCode,
        title: `Payment Info Updated: ${partnerName}`,
        body: `${partnerName} (${partnerLabel}) completed their approved payment update.\nPrevious: ${oldSummary}\nNew: ${newSummary}`,
        inApp: {
          type: "PAYMENT_DETAILS_UPDATED",
          link: "/admin/payment-requests",
          metadata: {
            requestId: reqRecord.id,
            partnerType: reqRecord.partnerType,
            partnerId: reqRecord.partnerId,
          },
        },
      })
    }
    const updRole =
      reqRecord.partnerType === "RIDER"
        ? UserRole.RIDER
        : reqRecord.partnerType === "SELLER_HOTEL"
        ? UserRole.SELLER_HOTEL
        : reqRecord.partnerType === "SELLER_RESTAURANT"
        ? UserRole.SELLER_RESTAURANT
        : reqRecord.partnerType === "SELLER_SERVICE"
        ? UserRole.SELLER_SERVICE
        : UserRole.SELLER_PRODUCT

    scheduleActivityLog({
      actorGroup: reqRecord.partnerType === "RIDER" ? ActivityActorGroup.RIDER : ActivityActorGroup.PARTNER,
      actorRole: updRole,
      actorUserId: reqRecord.user.id,
      actorName: reqRecord.user.name,
      actorEmail: reqRecord.user.email,
      actorPhone: reqRecord.user.phone,
      partnerSector: reqRecord.partnerType.replace("SELLER_", ""),
      partnerId: reqRecord.partnerId,
      partnerDisplayName: partnerName,
      category: ActivityCategory.ACCOUNT,
      action: "PAYMENT_DETAILS_UPDATED",
      status: ActivityStatus.SUCCESS,
      entityType: "PAYMENT_CHANGE_REQUEST",
      entityId: reqRecord.id,
      entityRef: partnerName,
      summary: `${partnerName} (${partnerLabel}) updated payment/bank details (${newSummary})`,
      details: { partnerType: reqRecord.partnerType, previous: oldSummary, current: newSummary },
    })
  } catch (err) {
    console.error("[Notify] notifyPaymentDetailsUpdated error:", err)
  }
}
