import { randomInt } from "crypto"
import { sendEmail } from "./email"
import { sendPushNotificationToUser } from "./firebase-messaging"
import { sendSmsViaTwilio, normalizePhoneNumber, formatFullPhoneNumber } from "./twilio-sms"

/**
 * Generates or uses an existing 6-digit Delivery OTP and sends it to the customer via Email, SMS, and Mobile FCM Push.
 */
export async function sendDeliveryOtp({
  toEmail,
  toPhone,
  phoneCountryCode,
  userId,
  orderId,
  orderNumber,
  customerName,
  otp: providedOtp,
  sellerStoreName,
}: {
  toEmail?: string | null
  toPhone: string | null
  phoneCountryCode?: string | null
  userId?: string | null
  orderId?: string | null
  orderNumber: string
  customerName: string | null
  otp?: string | null
  sellerStoreName?: string | null
}) {
  const otp = providedOtp?.trim() || randomInt(100000, 999999).toString()
  const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours

  const storeInfo = sellerStoreName ? ` from ${sellerStoreName}` : ""
  const subject = `Your package${storeInfo} for Order #${orderNumber} is out for delivery`
  const message = `Your package${storeInfo} for Order #${orderNumber} is out for delivery. Share OTP ${otp} with the delivery partner to receive your package.`

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
        <h2 style="color: #333; margin-bottom: 20px;">Out for Delivery</h2>
        <p style="color: #666; line-height: 1.6;">
          ${customerName ? `Hi ${customerName},` : "Hi there,"}
        </p>
        <p style="color: #666; line-height: 1.6;">
          Your package${storeInfo} for order <strong>#${orderNumber}</strong> is out for delivery!
        </p>
        <p style="color: #666; line-height: 1.6;">
          Please share the following 6-digit OTP with the delivery partner to receive your package:
        </p>
        <p style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #28a745; margin: 24px 0; text-align: center;">
          ${otp}
        </p>
        <p style="color: #999; font-size: 12px;">
          This code is required for successful delivery. Do not share it until the delivery partner is at your doorstep.
        </p>
      </div>
    </div>
  `

  const emailPromise = toEmail && toEmail.trim()
    ? sendEmail({ to: toEmail, subject, html, text: message })
    : Promise.resolve({ success: false, error: new Error("No recipient email provided.") })
  
  let smsPromise: Promise<unknown> = Promise.resolve()
  if (toPhone && toPhone.trim()) {
    const normalized =
      formatFullPhoneNumber(toPhone, phoneCountryCode) || normalizePhoneNumber(toPhone)
    if (normalized) {
      smsPromise = sendSmsViaTwilio({ to: normalized, body: message }).catch(err => {
        console.error("Failed to send delivery OTP SMS:", err)
      })
    }
  }

  const pushPromise: Promise<unknown> = userId
    ? sendPushNotificationToUser(userId, {
        title: `Out for Delivery - #${orderNumber}`,
        body: `Your package${storeInfo} for Order #${orderNumber} is out for delivery. Delivery OTP: ${otp}`,
        channelId: "order_alerts",
        data: {
          type: "OUT_FOR_DELIVERY",
          screen: "order_detail",
          orderId: orderId || "",
          orderNumber,
          otp,
        },
      }).catch((err) => {
        console.error("Failed to send delivery OTP FCM push:", err)
      })
    : Promise.resolve()

  await Promise.allSettled([emailPromise, smsPromise, pushPromise])

  return { otp, expiry }
}
