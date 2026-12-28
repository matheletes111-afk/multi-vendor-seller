export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export type AuthType =
  | "Public"
  | "Authenticated Session"
  | "Admin Session"
  | "Super Admin"
  | "Customer Session"
  | "Customer JWT"
  | "Customer Session or JWT"
  | "Seller Session"
  | "Seller JWT"
  | "Seller Session or JWT"
  | "Rider Session"
  | "Rider JWT"
  | "Cron / Internal Secret"
  | "Webhook Signature / Secret"

export interface ParamItem {
  name: string
  location: "path" | "query" | "header"
  required: boolean
  type: string
  description: string
}

export interface ApiEndpointDoc {
  id: string
  path: string
  methods: HttpMethod[]
  summary: string
  description: string
  auth: AuthType
  panel: string
  sourceFile: string
  params?: ParamItem[]
  requestBody?: string
  responseExample?: string
  errorResponses?: Array<{ code: number; meaning: string }>
  tags?: string[]
}

export interface ApiGroupDoc {
  id: string
  title: string
  subtitle: string
  badge?: string
  endpoints: ApiEndpointDoc[]
}

export interface PanelGuideDoc {
  id: string
  name: string
  role: string
  webBasePath: string
  webApiPrefix: string
  mobileApiPrefix: string
  whatItIs: string
  whoUsesIt: string
  mainPages: string[]
  keyFeatures: string[]
}

export interface WorkflowDoc {
  id: string
  title: string
  summary: string
  steps: Array<{
    step: string
    detail: string
    where: string
  }>
}

export interface FolderMapItem {
  path: string
  purpose: string
}

export interface ThirdPartyServiceDoc {
  id: string
  name: string
  category: "Payment" | "AI (Gemini)" | "Messaging & Push" | "Storage, Maps & Security" | "Real-Time"
  tagline: string
  usedFor: string[]
  howItWorksSimple: string
  keyFiles: string[]
  relatedEndpoints: string[]
  envVars: string[]
  fallbackOrNotes: string
}

export interface AuthConceptDoc {
  id: string
  title: string
  forWho: string
  howItWorks: string
  keyFiles: string[]
  details: string[]
}

export interface DbModelDoc {
  name: string
  purpose: string
  keyRelations: string
}

/**
 * Helper to create a clean endpoint doc with sensible defaults for common errors.
 */
export function ep(
  doc: Omit<ApiEndpointDoc, "id" | "errorResponses"> & {
    id?: string
    errorResponses?: Array<{ code: number; meaning: string }>
  }
): ApiEndpointDoc {
  const cleanId =
    doc.id ||
    `${doc.panel}-${doc.path}-${doc.methods.join("-")}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")

  return {
    ...doc,
    id: cleanId,
    errorResponses: doc.errorResponses ?? [
      { code: 400, meaning: "Bad input or missing required fields." },
      { code: 401, meaning: "Not logged in or invalid/expired token." },
      { code: 403, meaning: "Logged-in account does not have permission for this panel." },
      { code: 500, meaning: "Unexpected server or database error." },
    ],
  }
}

/**
 * Builds standard Auth + OTP + 2FA + Forgot-Password endpoints for any Seller or Rider panel
 * so every endpoint has accurate paths, HTTP methods, and plain-English descriptions.
 */
export function buildPanelAuthEndpoints(opts: {
  panel: string
  basePrefix: string // e.g. "/api/product-seller/auth" or "/mobileapi/product-seller/auth"
  sourcePrefix: string // e.g. "src/app/api/product-seller/auth"
  mode: "web" | "mobile"
  registerSlug?: "registration" | "register"
  hasSocial?: boolean
  has2fa?: boolean
  hasResendOtp?: boolean
  hasVerifyEmail?: boolean
  hasLegacySendVerifyOtp?: boolean
}): ApiEndpointDoc[] {
  const {
    panel,
    basePrefix,
    sourcePrefix,
    mode,
    registerSlug = mode === "mobile" ? "register" : "registration",
    hasSocial = mode === "mobile",
    has2fa = true,
    hasResendOtp = mode === "mobile",
    hasVerifyEmail = false,
    hasLegacySendVerifyOtp = mode === "web",
  } = opts

  const tokenNote =
    mode === "mobile"
      ? '{\n  "success": true,\n  "accessToken": "<jwt>",\n  "refreshToken": "<jwt>",\n  "expiresIn": 3600,\n  "user": { "id": "...", "role": "..." }\n}'
      : '{\n  "success": true,\n  "user": { "id": "...", "email": "...", "role": "..." }\n}'

  const list: ApiEndpointDoc[] = [
    ep({
      path: `${basePrefix}/login`,
      methods: ["POST"],
      summary: `Log in to ${panel} with email/phone and password`,
      description: `Checks the ${panel} email or phone number and password. ${
        mode === "mobile"
          ? "Returns JWT access and refresh tokens for the mobile app."
          : "Starts a web login session or triggers 2FA verification if enabled."
      }`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/login/route.ts`,
      requestBody: '{\n  "identifier": "user@example.com",\n  "password": "********"\n}',
      responseExample: tokenNote,
      tags: ["Auth"],
    }),
    ep({
      path: `${basePrefix}/${registerSlug}`,
      methods: ["POST"],
      summary: `Create a new ${panel} account`,
      description: `Registers a new ${panel} user, validates email/phone uniqueness and password rules, and sends an OTP or verification code.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/${registerSlug}/route.ts`,
      requestBody:
        '{\n  "name": "Full Name",\n  "email": "user@example.com",\n  "phone": "76000000",\n  "phoneCountryCode": "+232",\n  "password": "StrongPassword1!"\n}',
      responseExample: '{\n  "success": true,\n  "message": "Account created. Please verify your OTP."\n}',
      tags: ["Auth"],
    }),
    ep({
      path: `${basePrefix}/email-otp/send-otp`,
      methods: ["POST"],
      summary: `Send login OTP to ${panel} email`,
      description: `Generates a one-time code and emails it via SendGrid so the ${panel} can log in without a password.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/email-otp/send-otp/route.ts`,
      requestBody: '{\n  "email": "user@example.com"\n}',
      responseExample: '{\n  "success": true,\n  "message": "OTP sent to email."\n}',
      tags: ["Auth", "OTP"],
    }),
    ep({
      path: `${basePrefix}/email-otp/verify-otp`,
      methods: ["POST"],
      summary: `Verify email login OTP for ${panel}`,
      description: `Checks the 6-digit email OTP code and completes login for the ${panel}.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/email-otp/verify-otp/route.ts`,
      requestBody: '{\n  "email": "user@example.com",\n  "otp": "123456"\n}',
      responseExample: tokenNote,
      tags: ["Auth", "OTP"],
    }),
    ep({
      path: `${basePrefix}/phone-otp/send-otp`,
      methods: ["POST"],
      summary: `Send login OTP via SMS to ${panel} phone`,
      description: `Sends a one-time SMS login code to the ${panel} phone number using Twilio.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/phone-otp/send-otp/route.ts`,
      requestBody: '{\n  "phone": "76000000",\n  "phoneCountryCode": "+232"\n}',
      responseExample: '{\n  "success": true,\n  "message": "OTP sent to phone."\n}',
      tags: ["Auth", "OTP"],
    }),
    ep({
      path: `${basePrefix}/phone-otp/verify-otp`,
      methods: ["POST"],
      summary: `Verify phone SMS login OTP for ${panel}`,
      description: `Checks the SMS OTP code and logs in the ${panel}.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/phone-otp/verify-otp/route.ts`,
      requestBody: '{\n  "phone": "76000000",\n  "phoneCountryCode": "+232",\n  "otp": "123456"\n}',
      responseExample: tokenNote,
      tags: ["Auth", "OTP"],
    }),
    ep({
      path: `${basePrefix}/forgot-password/send-otp`,
      methods: ["POST"],
      summary: `Send password reset OTP for ${panel}`,
      description: `Sends a reset code to the ${panel}'s email or phone so they can change a forgotten password.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/forgot-password/send-otp/route.ts`,
      requestBody: '{\n  "identifier": "user@example.com"\n}',
      responseExample: '{\n  "success": true,\n  "message": "Reset OTP sent."\n}',
      tags: ["Auth", "Password Reset"],
    }),
    ep({
      path: `${basePrefix}/forgot-password/reset`,
      methods: ["POST"],
      summary: `Reset forgotten password for ${panel}`,
      description: `Verifies the reset OTP and saves a new encrypted password for the ${panel}.`,
      auth: "Public",
      panel,
      sourceFile: `${sourcePrefix}/forgot-password/reset/route.ts`,
      requestBody: '{\n  "identifier": "user@example.com",\n  "otp": "123456",\n  "newPassword": "NewPassword1!"\n}',
      responseExample: '{\n  "success": true,\n  "message": "Password reset successfully."\n}',
      tags: ["Auth", "Password Reset"],
    }),
  ]

  if (hasLegacySendVerifyOtp) {
    list.push(
      ep({
        path: `${basePrefix}/send-otp`,
        methods: ["POST"],
        summary: `Send registration verification OTP for ${panel}`,
        description: `Sends or resends the account verification OTP after ${panel} sign-up.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/send-otp/route.ts`,
        requestBody: '{\n  "email": "user@example.com"\n}',
        responseExample: '{\n  "success": true,\n  "message": "Verification OTP sent."\n}',
        tags: ["Auth", "OTP"],
      }),
      ep({
        path: `${basePrefix}/verify-otp`,
        methods: ["POST"],
        summary: `Verify registration OTP for ${panel}`,
        description: `Marks the ${panel} email/phone as verified after matching the signup OTP.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/verify-otp/route.ts`,
        requestBody: '{\n  "email": "user@example.com",\n  "otp": "123456"\n}',
        responseExample: '{\n  "success": true,\n  "verified": true\n}',
        tags: ["Auth", "OTP"],
      })
    )
  }

  if (hasResendOtp) {
    list.push(
      ep({
        path: `${basePrefix}/resend-otp`,
        methods: ["POST"],
        summary: `Resend verification OTP for ${panel}`,
        description: `Generates a fresh verification OTP and sends it again to the ${panel}.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/resend-otp/route.ts`,
        requestBody: '{\n  "email": "user@example.com"\n}',
        responseExample: '{\n  "success": true,\n  "message": "OTP resent."\n}',
        tags: ["Auth", "OTP"],
      }),
      ep({
        path: `${basePrefix}/verify-otp`,
        methods: ["POST"],
        summary: `Verify signup OTP for ${panel}`,
        description: `Confirms the signup OTP code for the ${panel} mobile account.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/verify-otp/route.ts`,
        requestBody: '{\n  "email": "user@example.com",\n  "otp": "123456"\n}',
        responseExample: tokenNote,
        tags: ["Auth", "OTP"],
      })
    )
  }

  if (has2fa) {
    list.push(
      ep({
        path: `${basePrefix}/verify-2fa`,
        methods: ["POST"],
        summary: `Verify 2-step login code for ${panel}`,
        description: `Completes two-factor authentication (2FA) during ${panel} login.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/verify-2fa/route.ts`,
        requestBody: '{\n  "token": "<2fa-challenge-token>",\n  "code": "123456"\n}',
        responseExample: tokenNote,
        tags: ["Auth", "2FA"],
      }),
      ep({
        path: `${basePrefix}/resend-2fa`,
        methods: ["POST"],
        summary: `Resend 2-step login code for ${panel}`,
        description: `Sends a new 2FA login code if the previous code expired.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/resend-2fa/route.ts`,
        requestBody: '{\n  "token": "<2fa-challenge-token>"\n}',
        responseExample: '{\n  "success": true,\n  "message": "2FA code resent."\n}',
        tags: ["Auth", "2FA"],
      })
    )
  }

  if (hasSocial) {
    list.push(
      ep({
        path: `${basePrefix}/social`,
        methods: ["POST"],
        summary: `Google / Apple / Facebook login for ${panel}`,
        description: `Verifies a social OAuth ID token from the mobile app and returns ${panel} JWT tokens.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/social/route.ts`,
        requestBody: '{\n  "provider": "google",\n  "idToken": "<provider-token>"\n}',
        responseExample: tokenNote,
        tags: ["Auth", "OAuth"],
      })
    )
  }

  if (hasVerifyEmail) {
    list.push(
      ep({
        path: `${basePrefix}/verify-email`,
        methods: ["GET", "POST"],
        summary: `Verify ${panel} email link or token`,
        description: `Confirms a ${panel}'s email address from the verification link.`,
        auth: "Public",
        panel,
        sourceFile: `${sourcePrefix}/verify-email/route.ts`,
        responseExample: '{\n  "success": true,\n  "message": "Email verified."\n}',
        tags: ["Auth"],
      })
    )
  }

  return list
}

/**
 * Builds Seller Subscription payment & verification endpoints (Stripe/AfriMoney/OrangeMoney/Float).
 */
export function buildSellerSubscriptionEndpoints(opts: {
  panel: string
  basePrefix: string
  sourcePrefix: string
  mode: "web" | "mobile"
  hasCheckout?: boolean
  hasPayFloat?: boolean
}): ApiEndpointDoc[] {
  const {
    panel,
    basePrefix,
    sourcePrefix,
    mode,
    hasCheckout = mode === "web",
    hasPayFloat = true,
  } = opts
  const auth: AuthType = mode === "mobile" ? "Seller JWT" : "Seller Session"

  const list: ApiEndpointDoc[] = [
    ep({
      path: `${basePrefix}`,
      methods: mode === "mobile" ? ["GET", "POST"] : ["GET"],
      summary: `View or manage ${panel} subscription plan`,
      description: `Gets the current subscription plan, status, expiry date, and available plans for this ${panel}.`,
      auth,
      panel,
      sourceFile: `${sourcePrefix}/route.ts`,
      responseExample:
        '{\n  "plan": "STANDARD",\n  "status": "ACTIVE",\n  "expiresAt": "2026-12-31T00:00:00.000Z"\n}',
      tags: ["Subscription"],
    }),
    ep({
      path: `${basePrefix}/pay-afrimoney`,
      methods: ["POST"],
      summary: `Pay ${panel} subscription via AfriMoney`,
      description: `Starts an AfriMoney wallet payment to buy or renew a ${panel} subscription plan.`,
      auth,
      panel,
      sourceFile: `${sourcePrefix}/pay-afrimoney/route.ts`,
      requestBody: '{\n  "planId": "plan_123",\n  "phoneNumber": "76000000",\n  "couponCode": "SAVE10"\n}',
      responseExample: '{\n  "success": true,\n  "reference": "SUB-AFR-123",\n  "status": "PENDING"\n}',
      tags: ["Subscription", "Payment", "AfriMoney"],
    }),
    ep({
      path: `${basePrefix}/pay-orangemoney`,
      methods: ["POST"],
      summary: `Pay ${panel} subscription via Orange Money`,
      description: `Starts an Orange Money payment session or mobile push for a ${panel} subscription.`,
      auth,
      panel,
      sourceFile: `${sourcePrefix}/pay-orangemoney/route.ts`,
      requestBody: '{\n  "planId": "plan_123",\n  "phoneNumber": "76000000"\n}',
      responseExample: '{\n  "success": true,\n  "paymentUrl": "https://...",\n  "reference": "OM-SUB-123"\n}',
      tags: ["Subscription", "Payment", "OrangeMoney"],
    }),
    ep({
      path: `${basePrefix}/verify-payment`,
      methods: ["GET"],
      summary: `Check ${panel} subscription payment status`,
      description: `Verifies with the payment gateway whether a pending subscription payment succeeded and activates the plan.`,
      auth,
      panel,
      sourceFile: `${sourcePrefix}/verify-payment/route.ts`,
      params: [
        {
          name: "reference",
          location: "query",
          required: true,
          type: "string",
          description: "Payment reference ID returned when starting checkout.",
        },
      ],
      responseExample: '{\n  "success": true,\n  "paid": true,\n  "status": "ACTIVE"\n}',
      tags: ["Subscription", "Payment"],
    }),
  ]

  if (hasCheckout) {
    list.push(
      ep({
        path: `${basePrefix}/checkout`,
        methods: ["POST"],
        summary: `Start Stripe checkout for ${panel} subscription`,
        description: `Creates a Stripe Checkout session so the ${panel} can pay for a plan by card.`,
        auth,
        panel,
        sourceFile: `${sourcePrefix}/checkout/route.ts`,
        requestBody: '{\n  "planId": "plan_123",\n  "couponCode": "SAVE10"\n}',
        responseExample: '{\n  "url": "https://checkout.stripe.com/..."\n}',
        tags: ["Subscription", "Payment", "Stripe"],
      })
    )
  }

  if (hasPayFloat) {
    list.push(
      ep({
        path: `${basePrefix}/pay-float`,
        methods: ["POST"],
        summary: `Pay ${panel} subscription via Float (Flot)`,
        description: `Starts a Float payment request for a ${panel} subscription plan.`,
        auth,
        panel,
        sourceFile: `${sourcePrefix}/pay-float/route.ts`,
        requestBody: '{\n  "planId": "plan_123",\n  "phoneNumber": "76000000"\n}',
        responseExample: '{\n  "success": true,\n  "flotRequestId": "..."\n}',
        tags: ["Subscription", "Payment", "Float"],
      })
    )
  }

  return list
}
