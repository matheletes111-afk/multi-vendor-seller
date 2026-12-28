import type { ThirdPartyServiceDoc } from "./types"

export const THIRD_PARTY_SERVICES: ThirdPartyServiceDoc[] = [
  {
    id: "stripe",
    name: "Stripe (Card Payments)",
    category: "Payment",
    tagline: "International debit/credit card checkout for subscriptions and orders.",
    usedFor: [
      "Seller subscription plan checkout on web",
      "Card checkout sessions & webhook payment confirmation",
    ],
    howItWorksSimple:
      "When a user picks card payment, our server asks Stripe to create a hosted Checkout page and returns its URL. After the user pays, Stripe sends a signed webhook to our server so we activate their subscription or order.",
    keyFiles: ["src/lib/stripe.ts", "src/app/api/webhooks/stripe/route.ts"],
    relatedEndpoints: [
      "POST /api/*/subscription/checkout",
      "POST /api/webhooks/stripe",
    ],
    envVars: ["STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET"],
    fallbackOrNotes:
      "Webhook verifies the `stripe-signature` header using STRIPE_WEBHOOK_SECRET and logs every attempt in PaymentLog.",
  },
  {
    id: "afrimoney",
    name: "AfriMoney (Sierra Leone Mobile Money — 4-Wallet Architecture)",
    category: "Payment",
    tagline: "Mobile money collection and seller/rider wallet payouts via EC2 bridge.",
    usedFor: [
      "Customer order, food order, and hotel booking payments",
      "Seller subscription and sponsored ad payments",
      "Admin wallet-to-wallet disbursements to sellers/riders",
    ],
    howItWorksSimple:
      "Our server gets an OAuth token via the AfriMoney bridge URL, requests a USSD/wallet charge on the user's phone, and waits for a callback (or polls status). It uses 4 separate wallets (Main, General, Delivery, Private) depending on who gets paid.",
    keyFiles: [
      "src/lib/afrimoney.ts",
      "src/lib/afrimoney-reconcile.ts",
      "src/lib/afrimoney-wallet-statement.ts",
      "src/app/api/afrimoney/callback/route.ts",
    ],
    relatedEndpoints: [
      "POST /api/*/pay-afrimoney",
      "POST /mobileapi/*/pay-afrimoney",
      "POST /api/afrimoney/callback",
      "GET /api/afrimoney/test",
    ],
    envVars: [
      "AFRIMONEY_BRIDGE_URL",
      "AFRIMONEY_BRIDGE_KEY",
      "AFRIMONEY_CONSUMER_KEY",
      "AFRIMONEY_CONSUMER_SECRET",
      "AFRIMONEY_CALLBACK_SECRET",
      "AFRIMONEY_MAIN_MSISDN",
      "AFRIMONEY_GENERAL_MSISDN",
      "AFRIMONEY_DELIVERY_MSISDN",
      "AFRIMONEY_PRIVATE_MSISDN",
    ],
    fallbackOrNotes:
      "Never trusts callbacks blindly: when AFRIMONEY_CALLBACK_VERIFY_STATUS=true, our server queries AfriMoney directly to double-check payment status before marking orders paid.",
  },
  {
    id: "orangemoney",
    name: "Orange Money (WebPay + Cellcube P2P VPN Bridge)",
    category: "Payment",
    tagline: "Sierra Leone mobile wallet payments (WebPay redirect & P2P transfers).",
    usedFor: [
      "Customer checkout, food orders, and hotel bookings",
      "Seller subscriptions and ad payments",
      "Admin Orange Money wallet transfers & payouts",
    ],
    howItWorksSimple:
      "For online checkout, our server gets an OAuth token and creates an Orange WebPay payment URL. When Orange notifies our webhook (sending notif_token), we match the record and double-verify via Orange's `/transactionstatus` API. P2P payouts run through the VPN bridge.",
    keyFiles: [
      "src/lib/orangemoney.ts",
      "src/lib/orangemoney-reconcile.ts",
      "src/lib/orangemoney-wallet-statement.ts",
      "src/app/api/webhooks/orangemoney/route.ts",
    ],
    relatedEndpoints: [
      "POST /api/*/pay-orangemoney",
      "POST /mobileapi/*/pay-orangemoney",
      "POST /api/webhooks/orangemoney",
      "GET /api/orangemoney/test",
    ],
    envVars: [
      "ORANGEMONEY_ENV",
      "ORANGEMONEY_WEBPAY_BASE_URL",
      "ORANGEMONEY_TOKEN_URL",
      "ORANGEMONEY_CLIENT_ID",
      "ORANGEMONEY_CLIENT_SECRET",
      "ORANGEMONEY_MERCHANT_KEY",
      "ORANGEMONEY_BRIDGE_URL",
      "ORANGEMONEY_BRIDGE_KEY",
      "ORANGEMONEY_CALLBACK_SECRET",
    ],
    fallbackOrNotes:
      "Uses 1 shared preprod wallet in sandbox and 4 dedicated wallets in production. Orange's webhook sends `notif_token` without orderId, so our code matches via indexed `omNotifToken`.",
  },
  {
    id: "flot",
    name: "Float / Flot Payment Gateway",
    category: "Payment",
    tagline: "RSA-signed mobile/digital payment gateway for orders, subscriptions, and ads.",
    usedFor: [
      "Customer product/service/food/hotel checkout",
      "Seller subscriptions and ad payments on web & mobile",
    ],
    howItWorksSimple:
      "Requests to Flot (`https://api.app.flotme.ai`) are signed using our RSA private key (`FLOT_PRIVATE_KEY`). When payment finishes, Flot sends a webhook to `/api/webhooks/flot` protected by HTTP Basic Auth.",
    keyFiles: ["src/lib/flot.ts", "src/app/api/webhooks/flot/route.ts", "src/app/api/flot/test/route.ts"],
    relatedEndpoints: [
      "POST /api/*/pay-float",
      "POST /mobileapi/*/pay-float",
      "POST /api/webhooks/flot",
      "GET /api/flot/test",
    ],
    envVars: [
      "FLOT_BASE_URL",
      "FLOT_MERCHANT_ID",
      "FLOT_PRIVATE_KEY",
      "FLOT_PRIVATE_KEY_PATH",
      "FLOT_WEBHOOK_USERNAME",
      "FLOT_WEBHOOK_PASSWORD",
    ],
    fallbackOrNotes:
      "Webhook is idempotent — duplicate webhook calls for the same transaction safely skip re-crediting.",
  },
  {
    id: "apple-iap",
    name: "Apple In-App Purchase (StoreKit 2 / App Store Server API)",
    category: "Payment",
    tagline: "Handles iOS seller subscription purchases and renewals inside the iPhone app.",
    usedFor: [
      "Listing available Apple IAP subscription products for iOS sellers",
      "Verifying signed receipts/transactions and restoring purchases",
      "Receiving Apple App Store Server Notifications V2 (renewals, refunds, revocations)",
    ],
    howItWorksSimple:
      "Apple requires digital subscriptions bought inside iOS apps to go through StoreKit. Our backend uses Apple's official server library + Root CA certificates to verify signed JWS transactions and keep SellerSubscription synced automatically.",
    keyFiles: [
      "src/lib/ApplePay/apple-iap.ts",
      "src/lib/ApplePay/apple-certs.ts",
      "src/lib/ApplePay/iap-handlers.ts",
      "src/lib/ApplePay/unified-seller-subscription.ts",
      "src/app/api/webhooks/apple-iap/route.ts",
    ],
    relatedEndpoints: [
      "GET /mobileapi/seller/iap/products",
      "POST /mobileapi/seller/iap/verify-purchase",
      "POST /mobileapi/seller/iap/restore",
      "POST /api/webhooks/apple-iap",
    ],
    envVars: [
      "APPLE_ENVIRONMENT",
      "APPLE_BUNDLE_ID",
      "APPLE_APP_ID",
      "APPLE_IAP_KEY_ID",
      "APPLE_IAP_ISSUER_ID",
      "APPLE_IAP_PRIVATE_KEY",
      "APPLE_IAP_PRIVATE_KEY_PATH",
    ],
    fallbackOrNotes:
      "Automatically switches between Sandbox and Production based on APPLE_ENVIRONMENT.",
  },
  {
    id: "gemini-dimensions",
    name: "Google Gemini AI — Product Size & Weight Estimator",
    category: "AI (Gemini)",
    tagline: "Automatically guesses product weight (kg) and box size (cm) from name or photo.",
    usedFor: [
      "Product Seller single product creation (web & mobile)",
      "Background bulk enrichment after CSV/Excel product import",
    ],
    howItWorksSimple:
      "Sellers often do not know exact box dimensions for shipping. When they click AI Estimate (or upload a bulk spreadsheet with blank dimensions), Gemini reads the product name/image and returns estimated weight, height, width, and depth in JSON.",
    keyFiles: [
      "src/lib/gemini-ai.ts",
      "src/lib/ai-dimensions.ts",
      "src/lib/bulk-ai-dimension-queue.ts",
    ],
    relatedEndpoints: [
      "POST /api/product-seller/ai-dimensions",
      "GET/POST /mobileapi/product-seller/ai-dimensions",
      "GET/POST /mobileapi/seller/ai-dimensions",
    ],
    envVars: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_AI_KEY", "GEMINI_MODELS"],
    fallbackOrNotes:
      "Tries a list of fast Gemini models (`gemini-3-flash-preview`, `gemini-flash-lite-latest`, etc.). If no API key is set or Gemini fails, `getSmartFallbackDimensions()` uses built-in keyword rules (fridge, TV, phone, laptop, etc.).",
  },
  {
    id: "gemini-region",
    name: "Google Gemini AI — Delivery Region Matcher",
    category: "AI (Gemini)",
    tagline: "Maps messy customer street/city addresses to official Sierra Leone delivery regions.",
    usedFor: [
      "Customer checkout shipping fee calculation",
      "Normalizing free-text addresses to platform Location Zones",
    ],
    howItWorksSimple:
      "Customers type addresses in many ways (e.g. 'Lumley beach road' or 'Bo town'). Gemini AI compares the typed address against our official region list so checkout charges the right regional delivery rate.",
    keyFiles: ["src/lib/ai-region-matcher.ts", "src/lib/shipping-calculator.ts", "src/lib/location-zones.ts"],
    relatedEndpoints: ["POST /api/customer/checkout/ai-match-region"],
    envVars: ["GEMINI_API_KEY", "GEMINI_MODELS"],
    fallbackOrNotes:
      "Caches AI matches in memory for 30 minutes (up to 500 addresses) and falls back to string matching + 'Other' default region if Gemini is unavailable.",
  },
  {
    id: "gemini-vehicle",
    name: "Google Gemini AI — Delivery Vehicle Matcher",
    category: "AI (Gemini)",
    tagline: "Picks whether an order needs a bike (2-wheeler), keke (3-wheeler), or van (4-wheeler).",
    usedFor: [
      "Rider dispatch filtering so heavy/bulky items are never sent to a motorbike rider",
    ],
    howItWorksSimple:
      "When an order needs delivery, our system checks total package weight and item names. Using Gemini AI + weight heuristics, it classifies the job as `2_WHEELER`, `3_WHEELER`, or `4_WHEELER` so only suitable riders are offered the delivery.",
    keyFiles: ["src/lib/ai-vehicle-matcher.ts", "src/lib/delivery-dispatch.ts"],
    relatedEndpoints: ["Internal dispatch engine (used during checkout & rider assignment)"],
    envVars: ["GEMINI_API_KEY", "GEMINI_MODELS"],
    fallbackOrNotes:
      "Caches results for 30 minutes and falls back to deterministic weight/item heuristics if Gemini times out.",
  },
  {
    id: "twilio",
    name: "Twilio SMS (OTPs & Alerts)",
    category: "Messaging & Push",
    tagline: "Sends SMS verification codes, password resets, and delivery alerts.",
    usedFor: [
      "Phone OTP login and phone verification across all 7 panels",
      "Password reset SMS codes & order/account SMS notifications",
      "Admin SMS balance, audit, and delivery log checks",
    ],
    howItWorksSimple:
      "Our helper normalizes local phone numbers (default country code +232 for Sierra Leone, stripping leading trunk zeros) and sends SMS through Twilio Messaging Service SID or a Twilio phone number.",
    keyFiles: ["src/lib/twilio-sms.ts", "src/lib/twilio-diagnostics.ts", "src/app/api/sms-status/route.ts"],
    relatedEndpoints: [
      "POST /api/*/auth/phone-otp/send-otp",
      "POST /api/send-sms",
      "GET /api/sms-status/balance",
    ],
    envVars: ["ACC_SID_TWILIO", "AUTH_TOKEN_TWILIO", "MSG_SERVICESID", "TWILIO_PHONE_NUMBER"],
    fallbackOrNotes:
      "Supports both `ACC_SID_TWILIO` and `TWILIO_ACCOUNT_SID` env names. Logs diagnostics under `/api/sms-status/*`.",
  },
  {
    id: "sendgrid",
    name: "SendGrid Email",
    category: "Messaging & Push",
    tagline: "Sends all transactional emails, OTPs, invoices, and seller drip campaigns.",
    usedFor: [
      "Email OTP login, account verification, and password resets",
      "Order confirmations, payout notifications, and support ticket replies",
      "7-day automated seller onboarding & daily drip email campaigns",
    ],
    howItWorksSimple:
      "Uses `@sendgrid/mail` to send styled HTML emails from `noreply@meeemsl.com` (or configured FROM email). Includes cron-driven templates managed in Admin.",
    keyFiles: ["src/lib/email.ts", "src/lib/seller-daily-drip.ts", "src/lib/seller-onboarding-reminder.ts"],
    relatedEndpoints: [
      "POST /api/*/auth/email-otp/send-otp",
      "GET/POST /api/cron/seller-daily-drip",
      "GET/POST /api/cron/seller-onboarding-reminder",
    ],
    envVars: ["SENDGRID_API_KEY", "AMPLIFY_SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL"],
    fallbackOrNotes:
      "Returns `{ success: false }` cleanly with a warning log if SendGrid API key is not configured.",
  },
  {
    id: "firebase-fcm",
    name: "Firebase Cloud Messaging (FCM Push Notifications)",
    category: "Messaging & Push",
    tagline: "Sends real-time push alerts to Customer, Seller, and Rider mobile phones.",
    usedFor: [
      "New order alerts for sellers and riders",
      "Order status updates for customers",
      "Subscription, ad approval, and support ticket alerts",
    ],
    howItWorksSimple:
      "Mobile apps register their device push token using `/device-token` endpoints. When an order or payout event happens, `firebase-admin` sends a push notification directly to the user's saved device tokens.",
    keyFiles: ["src/lib/firebase-admin.ts", "src/lib/firebase-messaging.ts", "src/lib/notifications.ts"],
    relatedEndpoints: [
      "POST /api/customer/device-token",
      "POST /mobileapi/rider/device-token",
      "POST /mobileapi/seller/device-token",
    ],
    envVars: ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "FIREBASE_PRIVATE_KEY_BASE64"],
    fallbackOrNotes:
      "Also saves in-app notifications in the database so users still see alerts in `/api/notifications` or `/mobileapi/v1/notifications` even if push fails.",
  },
  {
    id: "socket-io",
    name: "Socket.IO Real-Time Server",
    category: "Real-Time",
    tagline: "Standalone WebSocket server (port 3001) for live rider GPS tracking.",
    usedFor: [
      "Live rider location updates on Customer order tracking screen",
      "Admin Live Tracking map (/admin/riders/live-track)",
    ],
    howItWorksSimple:
      "Because serverless Next.js routes are stateless, we run `socket-server.js` separately. When the rider app posts GPS coordinates to `/api/riderapp/location` or `/mobileapi/rider/location`, Next.js pushes the coordinates to `socket-server.js` via `/internal/location`, which broadcasts them live to connected customers and admins.",
    keyFiles: ["socket-server.js", "src/lib/socket-client.ts", "src/lib/order-location.ts"],
    relatedEndpoints: [
      "POST /api/riderapp/location",
      "POST /mobileapi/rider/location",
      "GET /api/admin/riders/live-track",
    ],
    envVars: ["SOCKET_PORT", "NEXT_PUBLIC_SOCKET_URL", "NEXTJS_INTERNAL_URL", "INTERNAL_API_SECRET"],
    fallbackOrNotes:
      "Caches active rider-to-order mapping for 10 seconds to keep DB load low during fast GPS updates.",
  },
  {
    id: "aws-s3",
    name: "AWS S3 (Image & Document Storage)",
    category: "Storage, Maps & Security",
    tagline: "Stores product photos, food photos, hotel images, KYC docs, and review media.",
    usedFor: [
      "Uploading product, service, hotel, restaurant, banner, and review images",
      "Storing private seller/rider KYC documents (downloaded via admin signed endpoint)",
      "Bulk image ZIP/multi-file uploads",
    ],
    howItWorksSimple:
      "Files are uploaded via `@aws-sdk/client-s3` (or presigned URLs) into the configured S3 bucket. Public media can also be served cleanly via `/api/media/[...path]` and `toPublicMediaUrl()`.",
    keyFiles: ["src/lib/s3-client.ts", "src/lib/s3-presigned.ts", "src/lib/upload-public-file.ts"],
    relatedEndpoints: [
      "POST /api/admin/upload",
      "POST /api/product-seller/upload",
      "GET /api/admin/documents/download",
      "GET /api/media/[...path]",
    ],
    envVars: ["AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "S3_BUCKET", "S3_PUBLIC_BASE_URL"],
    fallbackOrNotes:
      "Supports both standard `AWS_*` and `AMPLIFY_AWS_*` variable names (for AWS Amplify hosting compatibility).",
  },
  {
    id: "maps-turnstile-oauth",
    name: "Google Maps, Cloudflare Turnstile & Social OAuth",
    category: "Storage, Maps & Security",
    tagline: "Map pickers/live tracking, bot protection on login/signup, and Google/Facebook sign-in.",
    usedFor: [
      "Google Maps: Address pin picker and live rider tracking map (API key fetched once via /api/utils/maps-key)",
      "Cloudflare Turnstile: Stops spam/bot signups and logs blocked attempts in Registration Logs",
      "Google & Facebook OAuth: One-click login on web (NextAuth) and mobile (/auth/social)",
    ],
    howItWorksSimple:
      "Turnstile checks the user's browser challenge token on `/api/*/auth/registration` before creating an account. Google Maps loads once per browser session using a cached key. Social OAuth verifies Google/Facebook tokens and links or creates the user account.",
    keyFiles: [
      "src/lib/google-maps-loader.ts",
      "src/lib/turnstile.ts",
      "src/lib/social-auth.ts",
      "src/lib/auth.ts",
    ],
    relatedEndpoints: [
      "GET /api/utils/maps-key",
      "POST /mobileapi/*/auth/social",
      "GET /api/auth/oauth-postprocess",
    ],
    envVars: [
      "GOOGLE_MAPS_API_KEY",
      "TURNSTILE_SECRET_KEY",
      "AUTH_GOOGLE_ID",
      "AUTH_GOOGLE_SECRET",
      "AUTH_FACEBOOK_ID",
      "AUTH_FACEBOOK_SECRET",
    ],
    fallbackOrNotes:
      "Turnstile fails closed in production if TURNSTILE_SECRET_KEY is missing, while allowing local dev testing if unset in non-production.",
  },
]
