import sgMail from "@sendgrid/mail"
import { formatCurrency } from "@/lib/utils"
import {
  sendNotificationSms,
  sendAccountVerificationSms,
  sendPasswordResetSms,
} from "./twilio-sms"

export async function sendEmail({
  to,
  subject,
  html,
  text,
}: {
  to?: string | null
  subject: string
  html?: string
  text?: string
}) {
  if (!to || !to.trim()) {
    return { success: false, error: new Error("No recipient email address provided.") }
  }

  const apiKey =
    process.env.SENDGRID_API_KEY?.trim() ||
    process.env.AMPLIFY_SENDGRID_API_KEY?.trim()
  const from =
    process.env.SENDGRID_FROM_EMAIL?.trim() ||
    process.env.AMPLIFY_SENDGRID_FROM_EMAIL?.trim() ||
    process.env.FROM_EMAIL?.trim() ||
    process.env.EMAIL_FROM?.trim() ||
    "noreply@meeemsl.com"

  if (!apiKey) {
    console.warn("SendGrid not configured: SENDGRID_API_KEY (or AMPLIFY_SENDGRID_API_KEY) missing or empty")
    return { success: false, error: new Error("Email service is not configured on the server.") }
  }
  sgMail.setApiKey(apiKey)
  try {
    const content = html
      ? [{ type: "text/html" as const, value: html }]
      : text && text.length > 0
        ? [{ type: "text/plain" as const, value: text }]
        : [{ type: "text/plain" as const, value: " " }]
    const msg = {
      to,
      from,
      subject,
      content,
      trackingSettings: {
        clickTracking: {
          enable: false,
          enableText: false,
        },
      },
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await sgMail.send(msg as any)
    return { success: true, data: result[0] }
  } catch (err: unknown) {
    const error = err as { response?: { body?: { errors?: Array<{ message: string }> }; statusCode?: number } }
    const body = error.response?.body
    const status = error.response?.statusCode
    console.error("Email send failed:", status ?? err, body ?? err)
    let errMsg = "SendGrid failed to send email."
    if (body && body.errors && body.errors.length > 0) {
      errMsg = `SendGrid error (${status}): ${body.errors.map((e: any) => e.message).join(", ")}`
    } else if (err instanceof Error) {
      errMsg = err.message
    } else {
      errMsg = String(err)
    }
    return { success: false, error: new Error(errMsg) }
  }
}

export async function sendVerificationEmail({
  to,
  verificationLink,
  name,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  verificationLink: string
  name?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Verify Your Email Address"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
          <h2 style="color: #333; margin-bottom: 20px;">Email Verification Required</h2>
          <p style="color: #666; line-height: 1.6;">
            ${name ? `Hi ${name},` : "Hi there,"}
          </p>
          <p style="color: #666; line-height: 1.6;">
            Please verify your email address by clicking the button below:
          </p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${verificationLink}" 
               style="background-color: #007bff; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">
              Verify Email Address
            </a>
          </div>
          <p style="color: #666; line-height: 1.6; font-size: 14px;">
            Or copy and paste this link into your browser:
          </p>
          <p style="color: #007bff; word-break: break-all; font-size: 12px;">
            ${verificationLink}
          </p>
          <p style="color: #999; font-size: 12px; margin-top: 30px;">
            This link will expire in 24 hours.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendAccountVerificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      verificationLink,
      name,
    })
    return { success }
  }

  return { success: false, error: new Error("No recipient email or phone provided.") }
}

export async function sendVerificationOtpEmail({
  to,
  otp,
  name,
  verificationLink,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  otp: string
  name?: string | null
  verificationLink?: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Your verification code"
    const linkSection = verificationLink
      ? `
          <div style="text-align: center; margin: 24px 0 16px;">
            <a href="${verificationLink}" 
               style="background-color: #007bff; color: white; padding: 12px 28px; text-decoration: none; border-radius: 6px; display: inline-block; font-weight: bold; font-size: 15px;">
              Verify Email Address
            </a>
          </div>
          <p style="color: #666; font-size: 13px; margin-bottom: 8px;">Or copy and paste this link:</p>
          <p style="color: #007bff; word-break: break-all; font-size: 12px; margin-bottom: 20px;">
            ${verificationLink}
          </p>
        `
      : ""

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
          <h2 style="color: #333; margin-bottom: 20px;">Email Verification</h2>
          <p style="color: #666; line-height: 1.6;">
            ${name ? `Hi ${name},` : "Hi there,"}
          </p>
          <p style="color: #666; line-height: 1.6;">
            Your 6-digit verification code is:
          </p>
          <p style="font-size: 28px; font-weight: bold; letter-spacing: 8px; color: #007bff; margin: 24px 0;">
            ${otp}
          </p>
          ${linkSection}
          <p style="color: #999; font-size: 12px;">
            This code will expire in 10 minutes. Do not share it with anyone.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendAccountVerificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      otp,
      name,
      verificationLink,
    })
    return { success }
  }

  return { success: false, error: new Error("No recipient email or phone provided.") }
}

export async function sendPasswordResetOtpEmail({
  to,
  otp,
  name,
  resetLink,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  otp: string
  name?: string | null
  resetLink?: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Your password reset code"
    const linkSection = resetLink
      ? `
          <div style="text-align: center; margin: 24px 0 16px;">
            <a href="${resetLink}" 
               style="background-color: #007bff; color: white; padding: 12px 28px; text-decoration: none; border-radius: 6px; display: inline-block; font-weight: bold; font-size: 15px;">
              Reset Password
            </a>
          </div>
          <p style="color: #666; font-size: 13px; margin-bottom: 8px;">Or copy and paste this link:</p>
          <p style="color: #007bff; word-break: break-all; font-size: 12px; margin-bottom: 20px;">
            ${resetLink}
          </p>
        `
      : ""

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
          <h2 style="color: #333; margin-bottom: 20px;">Reset your password</h2>
          <p style="color: #666; line-height: 1.6;">
            ${name ? `Hi ${name},` : "Hi there,"}
          </p>
          <p style="color: #666; line-height: 1.6;">
            Use this 6-digit code to reset your password:
          </p>
          <p style="font-size: 28px; font-weight: bold; letter-spacing: 8px; color: #007bff; margin: 24px 0;">
            ${otp}
          </p>
          ${linkSection}
          <p style="color: #999; font-size: 12px;">
            This code will expire in 10 minutes. Do not share it with anyone.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    await sendPasswordResetSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      otp,
      name,
      resetLink,
    })
    return { success: true }
  }

  return { success: false, error: new Error("No recipient email or phone provided.") }
}

export async function sendLoginOtpEmail({
  to,
  otp,
  name,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  otp: string
  name?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Your login OTP code"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
          <h2 style="color: #333; margin-bottom: 20px;">Login verification code</h2>
          <p style="color: #666; line-height: 1.6;">
            ${name ? `Hi ${name},` : "Hi there,"}
          </p>
          <p style="color: #666; line-height: 1.6;">
            Use this 6-digit OTP to login:
          </p>
          <p style="font-size: 28px; font-weight: bold; letter-spacing: 8px; color: #007bff; margin: 24px 0;">
            ${otp}
          </p>
          <p style="color: #999; font-size: 12px;">
            This code will expire in 10 minutes. Do not share it with anyone.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name || "there"}, your Meeem login OTP code is: ${otp}. Valid for 10 minutes.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No recipient email or phone provided.") }
}

export async function sendLogin2faEmail({
  to,
  otp,
  name,
}: {
  to?: string | null
  otp: string
  name?: string | null
}) {
  if (!to || !to.trim()) {
    return { success: false, error: new Error("No recipient email provided.") }
  }

  const subject = "Your MEEEM Login Verification Code (2FA)"
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 24px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0;">
      <div style="text-align: center; margin-bottom: 24px;">
        <h2 style="color: #0f172a; margin: 0; font-size: 22px; font-weight: 700;">MEEEM Account Verification</h2>
        <p style="color: #64748b; font-size: 14px; margin-top: 6px;">Two-factor authentication code</p>
      </div>
      <div style="background-color: #f8fafc; padding: 24px; border-radius: 8px; border: 1px solid #f1f5f9;">
        <p style="color: #334155; font-size: 15px; margin: 0 0 12px 0;">
          ${name ? `Hello ${name},` : "Hello,"}
        </p>
        <p style="color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
          A login attempt was made for your MEEEM account. Please use the following 6-digit verification code to complete your login:
        </p>
        <div style="text-align: center; margin: 24px 0;">
          <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #2563eb; background-color: #eff6ff; padding: 12px 24px; border-radius: 8px; display: inline-block; border: 1px dashed #93c5fd;">
            ${otp}
          </span>
        </div>
        <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin: 16px 0 0 0;">
          This code is valid for <strong>10 minutes</strong>. If you did not attempt to sign in, please secure your account or contact support immediately.
        </p>
      </div>
      <div style="margin-top: 24px; text-align: center; font-size: 12px; color: #94a3b8;">
        <p style="margin: 0;">MEEEM E-Commerce Limited &bull; Sierra Leone</p>
      </div>
    </div>
  `
  return sendEmail({ to, subject, html })
}

// ── CUSTOMER ORDER CONFIRMATION EMAIL ────────────────────────────────────────
export async function sendOrderConfirmationEmail({
  to,
  name,
  orderNumber,
  items,
  subtotal,
  tax,
  shipping,
  totalAmount,
  shippingAddress,
  paymentMethod,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  orderNumber: string
  items: Array<{ name: string; quantity: number; price: number; subtotal: number }>
  subtotal: number
  tax: number
  shipping: number
  totalAmount: number
  shippingAddress: string
  paymentMethod: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Order Confirmation - #${orderNumber}`
    const itemsHtml = items
      .map(
        (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.name} (x${item.quantity})</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.price)}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.subtotal)}</td>
        </tr>
      `
      )
      .join("")

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #333; margin-bottom: 5px;">Thank you for your order!</h2>
          <p style="color: #666; font-size: 14px; margin-top: 0; margin-bottom: 20px;">Order #${orderNumber}</p>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">We have received your order and are processing it. Below are your order details:</p>
          
          <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
            <thead>
              <tr style="background-color: #e9ecef;">
                <th style="padding: 10px; text-align: left; font-size: 14px;">Item</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Price</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="text-align: right; margin-top: 15px; color: #555;">
            <p style="margin: 5px 0;">Subtotal: <strong>${formatCurrency(subtotal)}</strong></p>
            <p style="margin: 5px 0;">GST/Tax: <strong>${formatCurrency(tax)}</strong></p>
            <p style="margin: 5px 0;">Shipping: <strong>${formatCurrency(shipping)}</strong></p>
            <h3 style="margin: 10px 0; color: #007bff;">Total: ${formatCurrency(totalAmount)}</h3>
          </div>

          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #dee2e6;">
            <p style="color: #555; margin-bottom: 5px;"><strong>Shipping Address:</strong></p>
            <p style="color: #666; font-size: 14px; margin-top: 0; line-height: 1.5;">${shippingAddress}</p>
            <p style="color: #555; margin-top: 15px; margin-bottom: 5px;"><strong>Payment Method:</strong></p>
            <p style="color: #666; font-size: 14px; margin-top: 0;">${paymentMethod}</p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your Meeem order #${orderNumber} is confirmed! Total: ${formatCurrency(totalAmount)}. Thank you for shopping with us!`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for order confirmation.") }
}

// ── SELLER NEW ORDER ITEM NOTIFICATION ────────────────────────────────────────
export async function sendSellerNewOrderEmail({
  to,
  sellerName,
  orderNumber,
  items,
  customerName,
  shippingAddress,
  shippingPhone,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  sellerName: string
  orderNumber: string
  items: Array<{ name: string; quantity: number; subtotal: number }>
  customerName: string
  shippingAddress: string
  shippingPhone: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `New Order Received - #${orderNumber}`
    const itemsHtml = items
      .map(
        (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.name} (x${item.quantity})</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.subtotal)}</td>
        </tr>
      `
      )
      .join("")

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 5px;">New Order Notification</h2>
          <p style="color: #666; font-size: 14px; margin-top: 0; margin-bottom: 20px;">Order #${orderNumber}</p>
          <p style="color: #666; line-height: 1.6;">Hi ${sellerName},</p>
          <p style="color: #666; line-height: 1.6;">You have received a new order. Please prepare and dispatch the following items:</p>
          
          <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
            <thead>
              <tr style="background-color: #e9ecef;">
                <th style="padding: 10px; text-align: left; font-size: 14px;">Item</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Subtotal</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #dee2e6;">
            <p style="color: #555; margin-bottom: 5px;"><strong>Customer Delivery Details:</strong></p>
            <p style="color: #666; font-size: 14px; margin: 0; line-height: 1.5;">Name: ${customerName}</p>
            <p style="color: #666; font-size: 14px; margin: 5px 0; line-height: 1.5;">Address: ${shippingAddress}</p>
            <p style="color: #666; font-size: 14px; margin: 0; line-height: 1.5;">Phone: ${shippingPhone}</p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${sellerName}, you have received a new order #${orderNumber} on Meeem from ${customerName}. Please check your seller dashboard.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for seller new order.") }
}

// ── ADMIN NEW ORDER NOTIFICATION ───────────────────────────────────────────
export async function sendAdminNewOrderEmail({
  to,
  toPhone,
  phoneCountryCode,
  orderNumber,
  customerName,
  items,
  totalAmount,
  commissionAmount,
}: {
  to?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
  orderNumber: string
  customerName: string
  items: Array<{ name: string; quantity: number; sellerStoreName: string; subtotal: number }>
  totalAmount: number
  commissionAmount: number
}) {
  if (to && to.trim()) {
    const subject = `New Order Placed - #${orderNumber}`
    const itemsHtml = items
      .map(
        (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.name} (x${item.quantity})</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.sellerStoreName}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.subtotal)}</td>
        </tr>
      `
      )
      .join("")

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 20px;">New Order Placed</h2>
          <p style="color: #666; line-height: 1.6;">A new order <strong>#${orderNumber}</strong> has been placed by <strong>${customerName}</strong>.</p>
          
          <table style="width: 100%; border-collapse: collapse; margin-top: 20px;">
            <thead>
              <tr style="background-color: #eee;">
                <th style="padding: 10px; text-align: left;">Item</th>
                <th style="padding: 10px; text-align: left;">Seller</th>
                <th style="padding: 10px; text-align: right;">Subtotal</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="text-align: right; margin-top: 15px; color: #555;">
            <p style="margin: 5px 0;">Total Amount: <strong>${formatCurrency(totalAmount)}</strong></p>
            <p style="margin: 5px 0; color: #28a745;">Commission Earned: <strong>${formatCurrency(commissionAmount)}</strong></p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone && toPhone.trim()) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Admin Alert: New order #${orderNumber} placed by ${customerName}. Total: ${totalAmount}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for admin new order.") }
}

// ── CUSTOMER ORDER ITEM STATUS UPDATE EMAIL ──────────────────────────────────
export async function sendOrderItemStatusUpdateEmail({
  to,
  name,
  orderNumber,
  itemName,
  status,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  orderNumber: string
  itemName: string
  status: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Update on Order #${orderNumber}`
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 20px;">Item Status Update</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            The status of your item <strong>${itemName}</strong> in order <strong>#${orderNumber}</strong> has been updated to:
          </p>
          <p style="font-size: 20px; font-weight: bold; color: #007bff; margin: 20px 0; text-transform: uppercase;">
            ${status}
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, update on your Meeem order #${orderNumber}: item "${itemName}" is now ${status}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for order item status update.") }
}

// ── FOOD ORDER CONFIRMATION EMAIL ───────────────────────────────────────────
export async function sendFoodOrderConfirmationEmail({
  to,
  name,
  orderNumber,
  items,
  totalAmount,
  deliveryAddress,
  paymentMethod,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  orderNumber: string
  items: Array<{ name: string; quantity: number; price: number; subtotal: number }>
  totalAmount: number
  deliveryAddress: string
  paymentMethod: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Food Order Confirmation - #${orderNumber}`
    const itemsHtml = items
      .map(
        (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.name} (x${item.quantity})</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.price)}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${formatCurrency(item.subtotal)}</td>
        </tr>
      `
      )
      .join("")

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #333; margin-bottom: 5px;">Food Order Placed!</h2>
          <p style="color: #666; font-size: 14px; margin-top: 0; margin-bottom: 20px;">Order #${orderNumber}</p>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">Your order is being sent to the kitchen. Here is a summary of your food items:</p>
          
          <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
            <thead>
              <tr style="background-color: #e9ecef;">
                <th style="padding: 10px; text-align: left; font-size: 14px;">Food Item</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Price</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="text-align: right; margin-top: 15px; color: #555;">
            <h3 style="margin: 10px 0; color: #007bff;">Total paid: ${formatCurrency(totalAmount)}</h3>
          </div>

          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #dee2e6;">
            <p style="color: #555; margin-bottom: 5px;"><strong>Delivery Address:</strong></p>
            <p style="color: #666; font-size: 14px; margin-top: 0; line-height: 1.5;">${deliveryAddress}</p>
            <p style="color: #555; margin-top: 15px; margin-bottom: 5px;"><strong>Payment Method:</strong></p>
            <p style="color: #666; font-size: 14px; margin-top: 0;">${paymentMethod}</p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your Meeem food order #${orderNumber} is placed! Total: ${formatCurrency(totalAmount)}. Track your order in the app.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for food order confirmation.") }
}

// ── RESTAURANT SELLER NEW FOOD ORDER NOTIFICATION ─────────────────────────────────
export async function sendRestaurantNewOrderEmail({
  to,
  restaurantName,
  orderNumber,
  items,
  customerName,
  deliveryAddress,
  deliveryPhone,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  restaurantName: string
  orderNumber: string
  items: Array<{ name: string; quantity: number }>
  customerName: string
  deliveryAddress: string
  deliveryPhone: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `New Food Order - #${orderNumber}`
    const itemsHtml = items
      .map(
        (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${item.name}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">x${item.quantity}</td>
        </tr>
      `
      )
      .join("")

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 5px;">Incoming Food Order</h2>
          <p style="color: #666; font-size: 14px; margin-top: 0; margin-bottom: 20px;">Order #${orderNumber}</p>
          <p style="color: #666; line-height: 1.6;">Hi ${restaurantName},</p>
          <p style="color: #666; line-height: 1.6;">You have a new food order from <strong>${customerName}</strong>. Please check the items below:</p>
          
          <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
            <thead>
              <tr style="background-color: #e9ecef;">
                <th style="padding: 10px; text-align: left; font-size: 14px;">Food Item</th>
                <th style="padding: 10px; text-align: right; font-size: 14px;">Qty</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #dee2e6;">
            <p style="color: #555; margin-bottom: 5px;"><strong>Delivery Details:</strong></p>
            <p style="color: #666; font-size: 14px; margin: 0; line-height: 1.5;">Address: ${deliveryAddress}</p>
            <p style="color: #666; font-size: 14px; margin: 5px 0; line-height: 1.5;">Phone: ${deliveryPhone}</p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${restaurantName}, you have a new food order #${orderNumber} on Meeem from ${customerName}. Please check your restaurant portal.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for restaurant new order.") }
}

// ── CUSTOMER FOOD ORDER STATUS UPDATE EMAIL ──────────────────────────────────
export async function sendFoodOrderStatusUpdateEmail({
  to,
  name,
  orderNumber,
  status,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  orderNumber: string
  status: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Update on Food Order #${orderNumber}`
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 20px;">Food Order Update</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            The status of your food order <strong>#${orderNumber}</strong> has been updated to:
          </p>
          <p style="font-size: 20px; font-weight: bold; color: #007bff; margin: 20px 0; text-transform: uppercase;">
            ${status}
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your Meeem food order #${orderNumber} status is now: ${status}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for food order status update.") }
}

// ── HOTEL BOOKING CONFIRMATION EMAIL ─────────────────────────────────────────
export async function sendHotelBookingConfirmationEmail({
  to,
  name,
  hotelName,
  roomName,
  guestName,
  guestPhone,
  checkInDate,
  checkOutDate,
  numberOfRooms,
  totalPrice,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  hotelName: string
  roomName: string
  guestName: string
  guestPhone: string
  checkInDate: string
  checkOutDate: string
  numberOfRooms: number
  totalPrice: number
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Hotel Booking Confirmation - ${hotelName}`
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 5px;">Hotel Booking Confirmed!</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">Your booking at <strong>${hotelName}</strong> is verified. Here are the booking details:</p>
          
          <div style="background-color: #ffffff; padding: 20px; border-radius: 5px; margin: 20px 0; border: 1px solid #e9ecef;">
            <p style="margin: 5px 0; color: #555;"><strong>Hotel:</strong> ${hotelName}</p>
            <p style="margin: 5px 0; color: #555;"><strong>Room:</strong> ${roomName} (x${numberOfRooms})</p>
            <p style="margin: 5px 0; color: #555;"><strong>Check-in:</strong> ${checkInDate}</p>
            <p style="margin: 5px 0; color: #555;"><strong>Check-out:</strong> ${checkOutDate}</p>
            <p style="margin: 5px 0; color: #555;"><strong>Guest:</strong> ${guestName} (${guestPhone})</p>
            <h3 style="margin: 15px 0 0 0; color: #007bff;">Total Price: ${formatCurrency(totalPrice)}</h3>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your booking at ${hotelName} (${roomName}) is confirmed! Check-in: ${checkInDate}. Total: ${formatCurrency(totalPrice)}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for hotel booking confirmation.") }
}

// ── HOTEL SELLER NEW BOOKING NOTIFICATION ──────────────────────────────────────
export async function sendHotelNewBookingEmail({
  to,
  hotelSellerName,
  hotelName,
  roomName,
  guestName,
  guestPhone,
  checkInDate,
  checkOutDate,
  numberOfRooms,
  totalPrice,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  hotelSellerName: string
  hotelName: string
  roomName: string
  guestName: string
  guestPhone: string
  checkInDate: string
  checkOutDate: string
  numberOfRooms: number
  totalPrice: number
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `New Hotel Booking Received - ${hotelName}`
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #007bff; margin-bottom: 5px;">New Booking Notification</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${hotelSellerName},</p>
          <p style="color: #666; line-height: 1.6;">You have received a new booking at <strong>${hotelName}</strong>:</p>
          
          <div style="background-color: #ffffff; padding: 20px; border-radius: 5px; margin: 20px 0; border: 1px solid #e9ecef;">
            <p style="margin: 5px 0; color: #555;"><strong>Room:</strong> ${roomName} (x${numberOfRooms})</p>
            <p style="margin: 5px 0; color: #555;"><strong>Check-in:</strong> ${checkInDate}</p>
            <p style="margin: 5px 0; color: #555;"><strong>Check-out:</strong> ${checkOutDate}</p>
            <p style="margin: 5px 0; color: #555;"><strong>Guest:</strong> ${guestName} (${guestPhone})</p>
            <h3 style="margin: 15px 0 0 0; color: #007bff;">Total Revenue: ${formatCurrency(totalPrice)}</h3>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${hotelSellerName}, you have a new booking at ${hotelName} for guest ${guestName} (${checkInDate} to ${checkOutDate}). Total: ${formatCurrency(totalPrice)}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for hotel new booking alert.") }
}

// ── CUSTOMER HOTEL BOOKING STATUS UPDATE EMAIL ──────────────────────────────
export async function sendHotelBookingStatusUpdateEmail({
  to,
  name,
  hotelName,
  status,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  hotelName: string
  status: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = `Booking Update - ${hotelName}`
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #333; margin-bottom: 20px; color: #007bff;">Booking Status Update</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            Your booking status at <strong>${hotelName}</strong> has been updated to:
          </p>
          <p style="font-size: 20px; font-weight: bold; color: #007bff; margin: 20px 0; text-transform: uppercase;">
            ${status}
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your booking status at ${hotelName} has been updated to: ${status}.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for hotel booking status update.") }
}

// ── SELLER LIFECYCLE & REGISTRATION EMAILS ───────────────────────────────────
export async function sendSellerWelcomeEmail({
  to,
  name,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Welcome to Our Platform - Verification Pending"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #333; margin-bottom: 20px; color: #007bff;">Registration Received</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            Thank you for registering as a seller on our platform. Your profile is currently under review by our administration team.
          </p>
          <p style="color: #666; line-height: 1.6;">
            We will notify you by email as soon as your account status is updated.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, thank you for registering as a seller on Meeem! Your profile is under review by administration. We will notify you once approved.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for seller welcome.") }
}

export async function sendAdminNewSellerAlertEmail({
  to,
  toPhone,
  phoneCountryCode,
  sellerName,
  sellerEmail,
  sellerPhone,
  sellerRole,
}: {
  to?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
  sellerName: string
  sellerEmail?: string | null
  sellerPhone?: string | null
  sellerRole: string
}) {
  if (to && to.trim()) {
    const subject = "New Seller Onboarding Action Required"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #e9ecef;">
          <h2 style="color: #333; margin-bottom: 20px; color: #28a745;">New Seller Registered</h2>
          <p style="color: #666; line-height: 1.6;">Hi Admin,</p>
          <p style="color: #666; line-height: 1.6;">
            A new seller has completed registration and is pending approval:
          </p>
          <div style="background-color: #ffffff; padding: 15px; border-radius: 5px; border: 1px solid #eee; margin: 15px 0;">
            <p style="margin: 5px 0; color: #555;"><strong>Name:</strong> ${sellerName}</p>
            ${sellerEmail ? `<p style="margin: 5px 0; color: #555;"><strong>Email:</strong> ${sellerEmail}</p>` : ""}
            ${sellerPhone ? `<p style="margin: 5px 0; color: #555;"><strong>Phone:</strong> ${sellerPhone}</p>` : ""}
            <p style="margin: 5px 0; color: #555;"><strong>Role:</strong> ${sellerRole}</p>
          </div>
          <p style="color: #666; line-height: 1.6;">Please log in to the admin dashboard to review their credentials.</p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone && toPhone.trim()) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Admin Alert: New seller ${sellerName} (${sellerRole}) has registered and is pending approval.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for admin new seller alert.") }
}

export async function sendSellerApprovalEmail({
  to,
  name,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Your Seller Account Has Been Approved!"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid #28a745;">
          <h2 style="color: #28a745; margin-bottom: 20px;">Account Approved</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            Great news! Your seller profile has been approved by the admin. You can now log in, list your products/services, and start selling.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, great news! Your Meeem seller account has been approved. You can now log in and start selling.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for seller approval.") }
}

export async function sendSellerSuspensionEmail({
  to,
  name,
  isSuspended,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  isSuspended: boolean
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = isSuspended ? "Your Seller Account Has Been Suspended" : "Your Seller Account Has Been Reactivated"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid ${isSuspended ? "#dc3545" : "#28a745"};">
          <h2 style="color: ${isSuspended ? "#dc3545" : "#28a745"}; margin-bottom: 20px;">Account Status Update</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            Your seller account has been <strong>${isSuspended ? "SUSPENDED" : "REACTIVATED"}</strong> by the administration team.
          </p>
          ${!isSuspended ? `<p style="color: #666; line-height: 1.6;">You can now log in and resume selling on the platform.</p>` : `<p style="color: #666; line-height: 1.6;">Please contact support if you believe this is a mistake.</p>`}
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const statusText = isSuspended ? "suspended. Please contact support if you have questions." : "reactivated. You can now log in and resume selling."
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your Meeem seller account has been ${statusText}`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for seller suspension update.") }
}

export async function sendRiderSuspensionEmail({
  to,
  name,
  isSuspended,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name: string
  isSuspended: boolean
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = isSuspended
      ? "Your Delivery Rider Account Has Been Suspended"
      : "Your Delivery Rider Account Has Been Reactivated"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px; border: 1px solid ${isSuspended ? "#dc3545" : "#28a745"};">
          <h2 style="color: ${isSuspended ? "#dc3545" : "#28a745"}; margin-bottom: 20px;">Rider Account Status Update</h2>
          <p style="color: #666; line-height: 1.6;">Hi ${name},</p>
          <p style="color: #666; line-height: 1.6;">
            Your delivery rider account has been <strong>${isSuspended ? "SUSPENDED" : "REACTIVATED"}</strong> by the administration team.
          </p>
          ${!isSuspended ? `<p style="color: #666; line-height: 1.6;">You can now log in and resume accepting delivery requests on the platform.</p>` : `<p style="color: #666; line-height: 1.6;">Please contact support if you believe this is an error or have questions.</p>`}
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const statusText = isSuspended ? "suspended. Please contact support if you have questions." : "reactivated. You can now log in and resume accepting deliveries."
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name}, your Meeem delivery rider account has been ${statusText}`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for rider suspension update.") }
}

export async function sendSupportTicketReplyEmail({
  to,
  recipientName,
  ticketId,
  subject,
  replyMessage,
  isClosed,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  recipientName: string
  ticketId: string
  subject?: string | null
  replyMessage: string
  isClosed?: boolean
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const emailSubject = `[${ticketId}] Reply to Your Support Request: ${subject || "Support Inquiry"}`
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px; color: #1e293b; background-color: #f8fafc;">
        <div style="background-color: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <div style="border-bottom: 1px solid #e2e8f0; padding-bottom: 20px; margin-bottom: 24px;">
            <h2 style="margin: 0 0 6px 0; font-size: 20px; font-weight: 700; color: #0f172a;">MEEEM Support Desk</h2>
            <p style="margin: 0; font-size: 13px; color: #64748b; font-family: monospace;">Ticket ID: <strong>${ticketId}</strong></p>
          </div>

          <p style="font-size: 15px; line-height: 1.6; margin-top: 0;">Dear <strong>${recipientName}</strong>,</p>
          <p style="font-size: 15px; line-height: 1.6; color: #334155;">Our customer and vendor support team has reviewed your inquiry and replied:</p>

          <div style="background-color: #f1f5f9; border-left: 4px solid #4f46e5; border-radius: 8px; padding: 18px 20px; margin: 20px 0; font-size: 14px; line-height: 1.7; color: #0f172a; white-space: pre-wrap;">
  ${replyMessage}
          </div>

          ${isClosed ? `
          <div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 12px 16px; margin: 20px 0; font-size: 13px; color: #065f46;">
            <strong>Ticket Status:</strong> This support ticket has been marked as <strong>Resolved / Closed</strong>. If you still have questions, you may reply to this email or submit a new inquiry at our support portal.
          </div>` : ''}

          <div style="border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 28px; font-size: 13px; color: #64748b; line-height: 1.5;">
            <p style="margin: 0 0 4px 0;"><strong>MEEEM E-commerce Ltd.</strong></p>
            <p style="margin: 0;">Support Email: <a href="mailto:support@meeemsl.com" style="color: #4f46e5; text-decoration: none;">support@meeemsl.com</a> | Website: <a href="https://meeemsl.com" style="color: #4f46e5; text-decoration: none;">meeemsl.com</a></p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject: emailSubject, html })
  }

  if (toPhone) {
    const preview = replyMessage.length > 100 ? `${replyMessage.slice(0, 97)}...` : replyMessage
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${recipientName}, Meeem Support replied to ticket [${ticketId}]: ${preview}`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for support ticket reply.") }
}

export async function sendRiderWelcomeEmail({
  to,
  name,
  temporaryPassword,
  loginUrl,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  name?: string | null
  temporaryPassword: string
  loginUrl: string
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Welcome to MEEEM Delivery Network - Your Rider Account Details"
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1e293b; background-color: #f8fafc;">
        <div style="background-color: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <div style="text-align: center; margin-bottom: 24px;">
            <div style="display: inline-block; background-color: #eff6ff; border-radius: 50%; padding: 12px; margin-bottom: 12px;">
              <span style="font-size: 28px;">🚴</span>
            </div>
            <h2 style="color: #0f172a; margin: 0 0 8px 0; font-size: 22px; font-weight: 700;">Welcome to MEEEM Delivery!</h2>
            <p style="color: #64748b; margin: 0; font-size: 14px;">Your rider account has been created by the administrator.</p>
          </div>

          <p style="font-size: 15px; line-height: 1.6; margin-top: 0;">Hi <strong>${name || "Rider"}</strong>,</p>
          <p style="font-size: 15px; line-height: 1.6; color: #334155;">
            You can now log in to the <strong>MEEEM Rider Portal</strong> using your credentials below:
          </p>

          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin: 24px 0;">
            <div style="margin-bottom: 12px;">
              <span style="font-size: 13px; color: #64748b; display: block; margin-bottom: 4px;">Login Email</span>
              <strong style="font-size: 16px; color: #0f172a; font-family: monospace;">${to}</strong>
            </div>
            <div>
              <span style="font-size: 13px; color: #64748b; display: block; margin-bottom: 4px;">Auto-generated Password</span>
              <code style="display: inline-block; background-color: #e0e7ff; color: #3730a3; padding: 6px 14px; border-radius: 6px; font-size: 17px; font-weight: 700; letter-spacing: 1px;">${temporaryPassword}</code>
            </div>
          </div>

          <div style="background-color: #fef3c7; border: 1px solid #fde68a; border-radius: 8px; padding: 12px 16px; margin: 20px 0; font-size: 13px; color: #92400e;">
            ⚠️ <strong>First Login Notice:</strong> When you log in for the first time, you will be prompted to change your password, upload your profile photo & documents, and select your preferred delivery zones.
          </div>

          <div style="text-align: center; margin: 32px 0;">
            <a href="${loginUrl}" 
               style="background-color: #2563eb; color: #ffffff; padding: 14px 36px; text-decoration: none; border-radius: 10px; display: inline-block; font-weight: 700; font-size: 15px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
              Access Rider Portal
            </a>
          </div>

          <p style="color: #64748b; line-height: 1.5; font-size: 13px; text-align: center;">
            Or open this link in your browser:<br/>
            <a href="${loginUrl}" style="color: #2563eb; word-break: break-all; font-size: 12px;">${loginUrl}</a>
          </p>

          <div style="border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 28px; font-size: 12px; color: #94a3b8; text-align: center;">
            <p style="margin: 0 0 4px 0;"><strong>MEEEM Marketplace & Logistics</strong></p>
            <p style="margin: 0;">Support: <a href="mailto:support@meeemsl.com" style="color: #2563eb; text-decoration: none;">support@meeemsl.com</a></p>
          </div>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${name || "Rider"}, welcome to Meeem Delivery! Your password is: ${temporaryPassword}. Please log in via the Meeem Rider app.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for rider welcome.") }
}

export async function sendRiderVerificationEmail({
  to,
  verificationLink,
  name,
  otp,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  verificationLink: string
  name?: string | null
  otp?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const subject = "Verify Your Email - MEEEM Rider Portal"
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f8f9fa; padding: 30px; border-radius: 10px;">
          <h2 style="color: #333; margin-bottom: 20px;">Welcome to MEEEM Delivery Network</h2>
          <p style="color: #666; line-height: 1.6;">
            ${name ? `Hi ${name},` : "Hi there,"}
          </p>
          <p style="color: #666; line-height: 1.6;">
            Thank you for registering as a delivery rider. Please verify your email address by entering the 6-digit code below or clicking the verification button:
          </p>
          ${
            otp
              ? `
          <div style="background-color: #eff6ff; border: 1px dashed #3b82f6; border-radius: 8px; padding: 15px; margin: 20px 0; text-align: center;">
            <p style="margin: 0 0 5px 0; font-size: 13px; color: #1e40af; font-weight: 600;">YOUR 6-DIGIT VERIFICATION CODE</p>
            <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #1d4ed8; font-family: monospace;">${otp}</div>
          </div>
          `
              : ""
          }
          <div style="text-align: center; margin: 25px 0;">
            <a href="${verificationLink}" 
               style="background-color: #2563eb; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">
              Verify Email & Login
            </a>
          </div>
          <p style="color: #666; line-height: 1.6; font-size: 14px;">
            Or copy and paste this link into your browser:
          </p>
          <p style="color: #2563eb; word-break: break-all; font-size: 12px;">
            ${verificationLink}
          </p>
          <p style="color: #999; font-size: 12px; margin-top: 30px;">
            This code and link will expire in 10 minutes.
          </p>
        </div>
      </div>
    `
    return sendEmail({ to, subject, html })
  }

  if (toPhone) {
    const success = await sendAccountVerificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      otp: otp || undefined,
      verificationLink,
      name,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for rider verification.") }
}

// ── SELLER ONBOARDING & PENDING DOCUMENTS REMINDER EMAIL ──────────────────────
export async function sendSellerOnboardingReminderEmail({
  to,
  sellerName,
  businessName,
  sellerType,
  onboardingUrl,
  missingDocuments = [],
  missingSteps = [],
  currentStep = 2,
  totalSteps = 6,
  freeMonths = 2,
  toPhone,
  phoneCountryCode,
}: {
  to?: string | null
  sellerName?: string | null
  businessName?: string | null
  sellerType?: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | string
  onboardingUrl: string
  missingDocuments?: string[]
  missingSteps?: string[]
  currentStep?: number
  totalSteps?: number
  freeMonths?: number
  toPhone?: string | null
  phoneCountryCode?: string | null
}) {
  if (to && to.trim()) {
    const displayName = sellerName?.trim() || businessName?.trim() || "Valued Partner"
    const typeLabel =
      sellerType === "HOTEL"
        ? "Hotel & Hospitality Partner"
        : sellerType === "RESTAURANT"
        ? "Restaurant & Food Partner"
        : sellerType === "SERVICE"
        ? "Service Provider"
        : "Product Seller"

    const subject = `Action Required: Complete Your Seller Onboarding on MEEEM`

    // Build missing documents list HTML
    const missingDocsHtml =
      missingDocuments.length > 0
        ? missingDocuments
            .map(
              (doc) => `
          <li style="margin-bottom: 8px; color: #b45309; font-size: 14px; line-height: 1.5;">
            <strong style="color: #92400e;">• ${doc}</strong>
          </li>`
            )
            .join("")
        : `
          <li style="margin-bottom: 8px; color: #b45309; font-size: 14px; line-height: 1.5;">
            <strong style="color: #92400e;">• Business verification documents pending review</strong>
          </li>`

    // Build missing steps HTML if available
    const missingStepsHtml =
      missingSteps.length > 0
        ? `
        <div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed #fde68a;">
          <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 600; color: #78350f;">Pending Setup Steps:</p>
          <ul style="margin: 0; padding-left: 18px; color: #92400e; font-size: 13px;">
            ${missingSteps.map((s) => `<li style="margin-bottom: 4px;">${s}</li>`).join("")}
          </ul>
        </div>`
        : ""

    const html = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${subject}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 0; background-color: #f1f5f9; color: #1e293b;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f1f5f9; padding: 24px 12px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.03);">
                
                <!-- HEADER -->
                <tr>
                  <td style="background: linear-gradient(135deg, #1e1b4b 0%, #312e81 50%, #4338ca 100%); padding: 32px 28px; text-align: center;">
                    <div style="display: inline-block; background-color: rgba(255, 255, 255, 0.15); border-radius: 24px; padding: 6px 16px; margin-bottom: 14px; border: 1px solid rgba(255, 255, 255, 0.25);">
                      <span style="color: #fef08a; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase;">
                        Action Required • Document Verification
                      </span>
                    </div>
                    <h1 style="color: #ffffff; margin: 0 0 8px 0; font-size: 24px; font-weight: 800; line-height: 1.3;">
                      Complete Your Onboarding
                    </h1>
                    <p style="color: #c7d2fe; margin: 0; font-size: 15px; font-weight: 500;">
                      MEEEM Multi-Vendor Marketplace (${typeLabel})
                    </p>
                  </td>
                </tr>

                <!-- BODY CONTENT -->
                <tr>
                  <td style="padding: 32px 28px;">
                    
                    <p style="font-size: 16px; line-height: 1.6; margin: 0 0 16px 0; color: #0f172a;">
                      Dear <strong>${displayName}</strong>,
                    </p>
                    
                    <p style="font-size: 15px; line-height: 1.65; color: #334155; margin: 0 0 20px 0;">
                      We noticed that your seller profile setup on <strong>MEEEM</strong> is currently incomplete and some mandatory verification documents are still pending review.
                    </p>

                    <!-- PENDING DOCUMENTS & CHECKLIST BOX -->
                    <div style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 12px; padding: 20px; margin: 24px 0;">
                      <div style="display: flex; align-items: center; margin-bottom: 12px;">
                        <span style="font-size: 18px; margin-right: 8px;">⚠️</span>
                        <h4 style="margin: 0; color: #92400e; font-size: 15px; font-weight: 700;">
                          Pending Documents & Requirements
                        </h4>
                      </div>
                      <p style="margin: 0 0 12px 0; font-size: 13px; color: #78350f;">
                        To get approved by our compliance team, please upload or complete the following items:
                      </p>
                      <ul style="margin: 0; padding-left: 18px;">
                        ${missingDocsHtml}
                      </ul>
                      ${missingStepsHtml}
                    </div>

                    <!-- BENEFITS LIST -->
                    <div style="margin: 28px 0 24px 0;">
                      <h4 style="margin: 0 0 14px 0; font-size: 15px; font-weight: 700; color: #0f172a;">
                        Why finish your onboarding on MEEEM?
                      </h4>
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                        <tr>
                          <td style="padding: 6px 0; vertical-align: top; width: 24px; color: #4338ca; font-weight: bold;">✓</td>
                          <td style="padding: 6px 0; font-size: 14px; color: #334155; line-height: 1.5;">
                            <strong>Fast Customer Reach:</strong> Instantly showcase your offerings to thousands of ready-to-buy shoppers nationwide.
                          </td>
                        </tr>
                        <tr>
                          <td style="padding: 6px 0; vertical-align: top; width: 24px; color: #4338ca; font-weight: bold;">✓</td>
                          <td style="padding: 6px 0; font-size: 14px; color: #334155; line-height: 1.5;">
                            <strong>Direct Payouts:</strong> Automated, transparent disbursements directly to your Bank or Mobile Money wallet.
                          </td>
                        </tr>
                        <tr>
                          <td style="padding: 6px 0; vertical-align: top; width: 24px; color: #4338ca; font-weight: bold;">✓</td>
                          <td style="padding: 6px 0; font-size: 14px; color: #334155; line-height: 1.5;">
                            <strong>Dedicated Partner Support:</strong> Comprehensive assistance from our merchant success team.
                          </td>
                        </tr>
                      </table>
                    </div>

                    <!-- CTA BUTTON -->
                    <div style="text-align: center; margin: 32px 0 28px 0;">
                      <a href="${onboardingUrl}" 
                         style="background: linear-gradient(135deg, #4338ca 0%, #3730a3 100%); color: #ffffff; padding: 15px 36px; text-decoration: none; border-radius: 10px; display: inline-block; font-weight: 700; font-size: 16px; letter-spacing: 0.3px; box-shadow: 0 4px 14px rgba(67, 56, 202, 0.35);">
                        Complete Your Onboarding Now →
                      </a>
                    </div>

                    <p style="font-size: 13px; color: #64748b; text-align: center; margin: 0 0 24px 0; line-height: 1.5;">
                      Or paste this URL in your browser:<br/>
                      <a href="${onboardingUrl}" style="color: #4338ca; word-break: break-all; font-size: 12px;">${onboardingUrl}</a>
                    </p>

                    <!-- SUPPORT BOX -->
                    <div style="border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 24px; font-size: 13px; color: #64748b; line-height: 1.6;">
                      <p style="margin: 0 0 6px 0;">
                        <strong>Need help uploading your documents?</strong>
                      </p>
                      <p style="margin: 0;">
                        Our vendor support team is here to assist you every step of the way. Simply reply to this email or contact us at <a href="mailto:support@meeemsl.com" style="color: #4338ca; text-decoration: none; font-weight: 600;">support@meeemsl.com</a>.
                      </p>
                    </div>

                  </td>
                </tr>

                <!-- FOOTER -->
                <tr>
                  <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 24px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
                    <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">MEEEM E-commerce & Multi-Vendor Marketplace</p>
                    <p style="margin: 0 0 8px 0;">Empowering local businesses and merchants nationwide</p>
                    <p style="margin: 0;">
                      <a href="https://meeemsl.com" style="color: #64748b; text-decoration: none;">meeemsl.com</a> • <a href="mailto:support@meeemsl.com" style="color: #64748b; text-decoration: none;">support@meeemsl.com</a>
                    </p>
                  </td>
                </tr>

              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `

    const text = `
Hi ${displayName},

We noticed that your seller onboarding on MEEEM (${typeLabel}) is still incomplete. Please complete your registration and upload the required verification documents to activate your store.

Pending Documents & Requirements to upload:
${missingDocuments.length > 0 ? missingDocuments.map((d) => `- ${d}`).join("\n") : "- Business verification documents pending review"}
${missingSteps.length > 0 ? `\nPending Steps:\n${missingSteps.map((s) => `- ${s}`).join("\n")}` : ""}

Complete your onboarding now:
${onboardingUrl}

If you need any help, contact our support team at support@meeemsl.com.

Best regards,
MEEEM Merchant Compliance & Operations Team
https://meeemsl.com
    `.trim()

    return sendEmail({ to, subject, html, text })
  }

  if (toPhone) {
    const displayName = sellerName?.trim() || businessName?.trim() || "Partner"
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: `Hi ${displayName}, please complete your Meeem seller onboarding to activate your store. Log in to Meeem Seller to finish setup.`,
    })
    return { success }
  }

  return { success: false, error: new Error("No contact channel for seller onboarding reminder.") }
}

// ── ADMIN CUSTOM DIRECT EMAIL TO SELLER ──────────────────────────────────────
export async function sendAdminCustomSellerEmail({
  to,
  sellerName,
  businessName,
  subject,
  message,
  adminName,
  toPhone,
  phoneCountryCode,
  channel,
}: {
  to?: string | null
  sellerName?: string | null
  businessName?: string | null
  subject: string
  message: string
  adminName?: string | null
  toPhone?: string | null
  phoneCountryCode?: string | null
  channel?: "email" | "sms" | null
}) {
  const displayName = sellerName?.trim() || businessName?.trim() || "Partner"
  const senderLabel = adminName ? `${adminName} from MEEEM Administration` : "MEEEM Administration Team"

  // If channel is explicitly "email" or if not specified and email exists
  if (channel !== "sms" && to && to.trim()) {
    // Convert line breaks in plain text message into safe HTML paragraphs
    const safeMessageHtml = message
      .split(/\n\s*\n/)
      .map((para) => {
        const escaped = para
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/\n/g, "<br />")
        return `<p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.65; color: #334155;">${escaped}</p>`
      })
      .join("")

    const html = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${subject}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 0; background-color: #f8fafc; color: #1e293b;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; padding: 28px 12px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
                
                <!-- BRAND HEADER -->
                <tr>
                  <td style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 28px 24px; text-align: left;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                      <tr>
                        <td>
                          <h1 style="margin: 0; color: #ffffff; font-size: 20px; font-weight: 800; letter-spacing: -0.5px;">
                            MEEEM <span style="font-weight: 400; color: #94a3b8; font-size: 14px;">Marketplace</span>
                          </h1>
                        </td>
                        <td align="right">
                          <span style="display: inline-block; background-color: rgba(255, 255, 255, 0.12); color: #e2e8f0; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; padding: 4px 10px; border-radius: 12px;">
                            Official Notice
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- SUBJECT BANNER -->
                <tr>
                  <td style="padding: 24px 28px 12px 28px; border-bottom: 1px solid #f1f5f9;">
                    <h2 style="margin: 0; font-size: 18px; font-weight: 700; color: #0f172a; line-height: 1.4;">
                      ${subject}
                    </h2>
                    <p style="margin: 6px 0 0 0; font-size: 12px; color: #64748b;">
                      Sent by: <strong>${senderLabel}</strong>
                    </p>
                  </td>
                </tr>

                <!-- MESSAGE BODY -->
                <tr>
                  <td style="padding: 24px 28px;">
                    <p style="margin: 0 0 16px 0; font-size: 15px; font-weight: 600; color: #0f172a;">
                      Dear ${displayName},
                    </p>

                    <div style="background-color: #f8fafc; border-left: 4px solid #3b82f6; padding: 18px 20px; border-radius: 0 12px 12px 0; margin-bottom: 24px;">
                      ${safeMessageHtml}
                    </div>

                    <p style="margin: 0 0 6px 0; font-size: 14px; color: #64748b;">
                      If you have questions or need clarification regarding this communication, please respond to this email or reach out to our dedicated vendor support team.
                    </p>
                  </td>
                </tr>

                <!-- FOOTER -->
                <tr>
                  <td style="background-color: #f8fafc; padding: 20px 28px; border-top: 1px solid #e2e8f0; text-align: center; font-size: 12px; color: #64748b;">
                    <p style="margin: 0 0 4px 0; font-weight: 600; color: #475569;">
                      MEEEM E-Commerce Limited
                    </p>
                    <p style="margin: 0 0 8px 0;">
                      Connecting buyers and sellers across Sierra Leone
                    </p>
                    <p style="margin: 0;">
                      <a href="https://meeemsl.com" style="color: #3b82f6; text-decoration: none;">meeemsl.com</a> • 
                      <a href="mailto:support@meeemsl.com" style="color: #3b82f6; text-decoration: none;">support@meeemsl.com</a>
                    </p>
                  </td>
                </tr>

              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `

    const text = `
Dear ${displayName},

${subject}
From: ${senderLabel}

--------------------------------------------------
${message}
--------------------------------------------------

If you have questions or need clarification regarding this communication, please contact support at support@meeemsl.com.

Best regards,
${senderLabel}
MEEEM E-Commerce Limited
https://meeemsl.com
    `.trim()

    return sendEmail({ to, subject, html, text })
  }

  // Fallback to SMS if toPhone is available
  if (toPhone) {
    const cleanSubject = subject?.trim() || ""
    // Avoid repeating "MEEEM Notice" if subject already contains it
    const headline = cleanSubject && !cleanSubject.toLowerCase().includes("meeem notice")
      ? `${cleanSubject} - `
      : ""
    const prefix = `Hi ${displayName}, MEEEM Notice: ${headline}`
    const rawBody = `${prefix}${message.trim()}`
    // Twilio max SMS size across multi-part concatenated segments is 1,600 characters
    const smsBody = rawBody.length > 1600 ? `${rawBody.slice(0, 1597)}...` : rawBody
    const success = await sendNotificationSms({
      to: toPhone,
      countryCode: phoneCountryCode,
      body: smsBody,
    })
    return { 
      success, 
      error: success ? undefined : new Error("Failed to deliver SMS notification via SMS service. Please verify the partner's phone number.") 
    }
  }

  return { success: false, error: new Error("No contact channel for admin custom seller message.") }
}

/**
 * Dispatches Backoffice Staff login credentials upon user creation.
 */
export async function sendBackofficeStaffCredentialsEmail({
  to,
  name,
  email,
  password,
  loginUrl,
  roleName,
}: {
  to: string
  name: string
  email: string
  password: string
  loginUrl: string
  roleName: string
}) {
  const subject = "Welcome to Meeem Backoffice - Your Staff Account Credentials"

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f7fb; margin: 0; padding: 30px 15px; color: #1e293b; }
          .container { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 20px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
          .header { background: linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%); padding: 36px 30px; text-align: center; color: white; }
          .header h1 { margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.5px; }
          .header p { margin: 8px 0 0; opacity: 0.9; font-size: 14px; }
          .content { padding: 36px 30px; }
          .welcome-text { font-size: 16px; line-height: 1.6; margin-bottom: 24px; color: #334155; }
          .credentials-box { background: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 14px; padding: 22px; margin: 24px 0; }
          .cred-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
          .cred-row:last-child { margin-bottom: 0; }
          .cred-label { font-size: 12px; font-weight: 700; text-transform: uppercase; color: #64748b; letter-spacing: 0.5px; }
          .cred-value { font-size: 15px; font-weight: 800; color: #0f172a; font-family: 'Courier New', Courier, monospace; background: #e2e8f0; padding: 4px 10px; border-radius: 6px; }
          .btn-container { text-align: center; margin: 32px 0 20px; }
          .btn { display: inline-block; background: #2563eb; color: #ffffff !important; text-decoration: none; padding: 14px 34px; border-radius: 12px; font-weight: 700; font-size: 15px; box-shadow: 0 4px 14px rgba(37,99,235,0.35); }
          .security-note { font-size: 12px; color: #64748b; line-height: 1.5; border-top: 1px solid #e2e8f0; padding-top: 18px; margin-top: 24px; text-align: center; }
          .footer { background: #f1f5f9; padding: 20px 30px; text-align: center; font-size: 12px; color: #94a3b8; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>Meeem Backoffice</h1>
            <p>Staff Portal Access Granted</p>
          </div>
          <div class="content">
            <p class="welcome-text">
              Hello <strong>${name}</strong>,<br><br>
              An administrative staff account has been provisioned for you on the <strong>Meeem Multi-Vendor Platform</strong> under the role of <strong>${roleName}</strong>.
            </p>

            <div class="credentials-box">
              <div class="cred-row">
                <span class="cred-label">Login URL:</span>
                <span class="cred-value" style="font-family: inherit; font-size: 13px;">${loginUrl}</span>
              </div>
              <div class="cred-row">
                <span class="cred-label">Email Address:</span>
                <span class="cred-value">${email}</span>
              </div>
              <div class="cred-row">
                <span class="cred-label">Temporary Password:</span>
                <span class="cred-value" style="color: #2563eb;">${password}</span>
              </div>
            </div>

            <div class="btn-container">
              <a href="${loginUrl}" class="btn" target="_blank">Sign in to Backoffice</a>
            </div>

            <div class="security-note">
              🔒 <strong>Security Advice:</strong> This is an auto-generated temporary credential. Please log in and update your password immediately from your account profile.
            </div>
          </div>
          <div class="footer">
            &copy; ${new Date().getFullYear()} Meeem Platform Inc. Confidential Administrative System.
          </div>
        </div>
      </body>
    </html>
  `

  const text = `
Welcome to Meeem Backoffice!

Hello ${name},
An administrative staff account has been provisioned for you under the role of "${roleName}".

Your Login Credentials:
- Login Portal: ${loginUrl}
- Email: ${email}
- Password: ${password}

Please sign in and change your password.
  `.trim()

  return sendEmail({
    to,
    subject,
    html,
    text,
  })
}

// ── 7-DAY AUTOMATED SELLER DRIP & ENGAGEMENT EMAIL ──────────────────────────
export async function sendSellerDripEmail({
  to,
  sellerName,
  businessName,
  sellerType,
  dayNumber,
  subject,
  preheader,
  headline,
  body,
  bulletPoints = [],
  ctaText,
  ctaUrl,
  baseUrl,
}: {
  to?: string | null
  sellerName?: string | null
  businessName?: string | null
  sellerType: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" | string
  dayNumber: number
  subject: string
  preheader?: string | null
  headline: string
  body: string
  bulletPoints?: string[]
  ctaText: string
  ctaUrl: string
  baseUrl?: string
}) {
  if (!to || !to.trim()) {
    return { success: false, error: new Error("No recipient email address provided.") }
  }

  const normalizedType = (sellerType || "PRODUCT").toUpperCase()
  const displayName = sellerName?.trim() || businessName?.trim() || "Valued Merchant"
  const effectiveBaseUrl = (baseUrl || process.env.NEXT_PUBLIC_LIVE_SITE_URL || "https://meeemsl.com").replace(/\/+$/, "")
  const fullCtaUrl = ctaUrl.startsWith("http") ? ctaUrl : `${effectiveBaseUrl}${ctaUrl.startsWith("/") ? "" : "/"}${ctaUrl}`

  // Palette by seller type
  let headerGradient = "linear-gradient(135deg, #1e1b4b 0%, #312e81 50%, #4338ca 100%)"
  let accentColor = "#4338ca"
  let badgeBg = "rgba(255, 255, 255, 0.18)"
  let badgeText = "#fef08a"
  let typeLabel = "Product Merchant"

  if (normalizedType === "SERVICE") {
    headerGradient = "linear-gradient(135deg, #064e3b 0%, #047857 50%, #059669 100%)"
    accentColor = "#059669"
    badgeBg = "rgba(255, 255, 255, 0.2)"
    badgeText = "#a7f3d0"
    typeLabel = "Service Professional"
  } else if (normalizedType === "HOTEL") {
    headerGradient = "linear-gradient(135deg, #78350f 0%, #b45309 50%, #d97706 100%)"
    accentColor = "#d97706"
    badgeBg = "rgba(255, 255, 255, 0.2)"
    badgeText = "#fef3c7"
    typeLabel = "Hospitality Partner"
  } else if (normalizedType === "RESTAURANT") {
    headerGradient = "linear-gradient(135deg, #881337 0%, #be123c 50%, #e11d48 100%)"
    accentColor = "#e11d48"
    badgeBg = "rgba(255, 255, 255, 0.2)"
    badgeText = "#ffe4e6"
    typeLabel = "Restaurant Partner"
  }

  const bulletsHtml =
    bulletPoints.length > 0
      ? `
      <div style="margin: 22px 0; background-color: #f8fafc; border-radius: 12px; padding: 18px 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 10px 0; font-size: 13px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.5px;">Key Highlights for You:</p>
        <ul style="margin: 0; padding: 0; list-style: none;">
          ${bulletPoints
            .map(
              (bp) => `
            <li style="margin-bottom: 10px; display: flex; align-items: flex-start; font-size: 14px; color: #1e293b; line-height: 1.5;">
              <span style="display: inline-block; width: 20px; height: 20px; min-width: 20px; background-color: ${accentColor}; color: #ffffff; border-radius: 50%; text-align: center; line-height: 20px; font-size: 12px; font-weight: bold; margin-right: 10px;">✓</span>
              <span>${bp}</span>
            </li>`
            )
            .join("")}
        </ul>
      </div>`
      : ""

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${subject}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 0; background-color: #f1f5f9; color: #1e293b;">
      ${preheader ? `<div style="display: none; max-height: 0px; overflow: hidden;">${preheader}</div>` : ""}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f1f5f9; padding: 24px 12px;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" style="max-width: 620px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
              
              <!-- HEADER -->
              <tr>
                <td style="background: ${headerGradient}; padding: 34px 28px; text-align: center;">
                  <div style="display: inline-block; background-color: ${badgeBg}; border-radius: 20px; padding: 5px 14px; margin-bottom: 12px; border: 1px solid rgba(255, 255, 255, 0.3);">
                    <span style="color: ${badgeText}; font-size: 12px; font-weight: 800; letter-spacing: 0.6px; text-transform: uppercase;">
                      DAY ${dayNumber} OF 7 • ${typeLabel.toUpperCase()}
                    </span>
                  </div>
                  <h1 style="color: #ffffff; margin: 0; font-size: 23px; font-weight: 800; line-height: 1.35;">
                    ${headline}
                  </h1>
                </td>
              </tr>

              <!-- BODY -->
              <tr>
                <td style="padding: 32px 30px;">
                  <p style="font-size: 16px; font-weight: 600; color: #0f172a; margin: 0 0 14px 0;">
                    Hello ${displayName},
                  </p>
                  
                  <div style="font-size: 15px; color: #334155; line-height: 1.65; margin: 0 0 18px 0;">
                    ${body.replace(/\n\n/g, "</p><p style='margin: 0 0 14px 0;'>").replace(/\n/g, "<br/>")}
                  </div>

                  ${bulletsHtml}

                  <!-- CTA BUTTON -->
                  <div style="text-align: center; margin: 32px 0 24px 0;">
                    <a href="${fullCtaUrl}" 
                       style="background: ${headerGradient}; color: #ffffff; padding: 15px 36px; text-decoration: none; border-radius: 10px; display: inline-block; font-weight: 700; font-size: 15px; letter-spacing: 0.3px; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15);">
                      ${ctaText}
                    </a>
                  </div>

                  <p style="font-size: 12px; color: #94a3b8; text-align: center; margin: 0; line-height: 1.5;">
                    Or visit directly: <a href="${fullCtaUrl}" style="color: ${accentColor}; word-break: break-all;">${fullCtaUrl}</a>
                  </p>

                  <!-- SUPPORT BOX -->
                  <div style="border-top: 1px solid #f1f5f9; padding-top: 20px; margin-top: 28px; font-size: 13px; color: #64748b; line-height: 1.6;">
                    <p style="margin: 0;">
                      Have questions or need assistance? Our merchant team is always here to help. Reach us at <a href="mailto:support@meeemsl.com" style="color: ${accentColor}; font-weight: 600; text-decoration: none;">support@meeemsl.com</a>.
                    </p>
                  </div>

                </td>
              </tr>

              <!-- FOOTER -->
              <tr>
                <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
                  <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">MEEEM Multi-Vendor Marketplace</p>
                  <p style="margin: 0;">
                    <a href="https://meeemsl.com" style="color: #64748b; text-decoration: none;">meeemsl.com</a> • Freetown, Sierra Leone
                  </p>
                </td>
              </tr>

            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  const text = `
DAY ${dayNumber} OF 7 • ${typeLabel}
${headline}

Hello ${displayName},

${body}

${bulletPoints.length > 0 ? "\nHighlights:\n" + bulletPoints.map((b) => `• ${b}`).join("\n") + "\n" : ""}
Take Action Now: ${fullCtaUrl}

Need assistance? Contact support@meeemsl.com.
MEEEM Marketplace
  `.trim()

  return sendEmail({
    to,
    subject,
    html,
    text,
  })
}

// ── ADMIN CUSTOM DIRECT / BOOST EMAIL TO CUSTOMER ────────────────────────────
export async function sendAdminCustomCustomerEmail({
  to,
  customerName,
  subject,
  message,
  campaignLabel,
  ctaText,
  ctaUrl,
  adminName,
}: {
  to?: string | null
  customerName?: string | null
  subject: string
  message: string
  campaignLabel?: string | null
  ctaText?: string | null
  ctaUrl?: string | null
  adminName?: string | null
}) {
  if (!to || !to.trim()) {
    return { success: false, error: new Error("Customer email address is missing.") }
  }

  const displayName = customerName?.trim() || "Valued Customer"
  const badgeText = campaignLabel?.trim() || "Customer Message"
  const senderLabel = adminName ? `${adminName} — MEEEM Team` : "MEEEM Marketplace Team"

  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")

  const safeSubject = escapeHtml(subject.trim())
  const safeMessageHtml = message
    .split(/\n\s*\n/)
    .map((para) => {
      const escaped = escapeHtml(para).replace(/\n/g, "<br />")
      return `<p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.65; color: #334155;">${escaped}</p>`
    })
    .join("")

  const safeCtaUrl =
    ctaUrl && /^https?:\/\//i.test(ctaUrl.trim()) ? ctaUrl.trim() : ""
  const safeCtaText = ctaText?.trim() || "Visit MEEEM"
  const ctaBlock = safeCtaUrl
    ? `
      <div style="margin: 20px 0 8px 0;">
        <a href="${escapeHtml(safeCtaUrl)}" style="display: inline-block; background-color: #2563eb; color: #ffffff; font-weight: 700; font-size: 14px; text-decoration: none; padding: 12px 22px; border-radius: 10px;">
          ${escapeHtml(safeCtaText)}
        </a>
      </div>
    `
    : ""

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${safeSubject}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 0; background-color: #f8fafc; color: #1e293b;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; padding: 28px 12px;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
              <tr>
                <td style="background: linear-gradient(135deg, #0f172a 0%, #1d4ed8 100%); padding: 24px 28px; text-align: left;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                    <tr>
                      <td>
                        <h1 style="margin: 0; color: #ffffff; font-size: 20px; font-weight: 800;">
                          MEEEM <span style="font-weight: 400; color: #bfdbfe; font-size: 13px;">Marketplace</span>
                        </h1>
                      </td>
                      <td align="right">
                        <span style="display: inline-block; background-color: rgba(255,255,255,0.16); color: #ffffff; font-size: 11px; font-weight: 700; text-transform: uppercase; padding: 4px 10px; border-radius: 12px;">
                          ${escapeHtml(badgeText)}
                        </span>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td style="padding: 24px 28px 10px 28px; border-bottom: 1px solid #f1f5f9;">
                  <h2 style="margin: 0; font-size: 18px; font-weight: 700; color: #0f172a; line-height: 1.4;">
                    ${safeSubject}
                  </h2>
                </td>
              </tr>
              <tr>
                <td style="padding: 22px 28px;">
                  <p style="margin: 0 0 14px 0; font-size: 15px; font-weight: 600; color: #0f172a;">
                    Hello ${escapeHtml(displayName)},
                  </p>
                  <div style="background-color: #f8fafc; border-left: 4px solid #2563eb; padding: 16px 18px; border-radius: 0 12px 12px 0; margin-bottom: 16px;">
                    ${safeMessageHtml}
                  </div>
                  ${ctaBlock}
                  <p style="margin: 18px 0 0 0; font-size: 13px; color: #64748b;">
                    Sent by ${escapeHtml(senderLabel)}. Need help? Contact support@meeemsl.com.
                  </p>
                </td>
              </tr>
              <tr>
                <td style="background-color: #f8fafc; padding: 18px 28px; border-top: 1px solid #e2e8f0; text-align: center; font-size: 12px; color: #64748b;">
                  <p style="margin: 0 0 4px 0; font-weight: 600; color: #475569;">MEEEM Marketplace</p>
                  <p style="margin: 0;">
                    <a href="https://meeemsl.com" style="color: #2563eb; text-decoration: none;">meeemsl.com</a> • Freetown, Sierra Leone
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  const text = `Hello ${displayName},\n\n${subject}\n\n${message}\n${safeCtaUrl ? `\n${safeCtaText}: ${safeCtaUrl}\n` : ""}\n---\n${senderLabel}\nhttps://meeemsl.com`

  return sendEmail({ to: to.trim(), subject, html, text })
}






