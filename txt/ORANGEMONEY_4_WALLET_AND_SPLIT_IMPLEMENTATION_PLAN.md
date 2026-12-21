# MEEEM Orange Money SL 4-Wallet, WebPay & Split Ledger Implementation Plan

**Scope:** Orange Money Sierra Leone (`ORANGE_MONEY`) — WebPay Checkout (Customer & Seller Revenue) + Cellcube P2P Transfers (`x-flag=0` C2C Sweeps, `/getkyc`, `/checkTransactionStatus`) + Unified 4-Bucket Split Ledger + Dedicated Admin Panel  
**Target Sectors:** Products & Services (`Order` / `OrderItem`), Hotels (`HotelBooking`), Food (`FoodOrder`), Delivery Riders (`RiderDeliveryAssignment`), Seller Subscriptions (`SubscriptionPurchase`), and Seller/Customer Ads (`SellerAd`)  
**Strict Isolation Rule:** **DO NOT disturb or modify AfriMoney's working production flow** (`src/lib/afrimoney.ts`, `src/app/api/afrimoney/*`, existing `AFRIMONEY` buttons/routes/C2C/CashIn). Orange Money must mirror AfriMoney's exact 4-wallet architecture and UX patterns as a **separate, independent gateway (`ORANGE_MONEY`)** with dedicated UI buttons, API routes, webhook, diagnostic test route, and Admin panel (`Orange Wallet Transfers`).  
**Current Status:** 📋 **Architecture & Preprod Specs Locked (18 Dec 2026) — Ready for WebPay Portal Credentials + Testbed PIN/VPN Setup**

---

## 1. Confirmed Facts & Constraints from Orange SL (As of 18 Dec 2026)

Orange Money SL uses **two completely separate API systems** (never mix their credentials or endpoints):

### System A: Orange Money WebPay API (`om-webpay-dev` — Collection / Pay-In)
- **Purpose:** Customer checkouts (`MAIN`: Orders, Food, Hotels) and Seller/Customer revenue (`GENERAL`: Subscriptions, Ads).
- **Documentation:** Hosted inside the Orange Developer Portal (`https://developer.orange.com/signin?r=/apis/om-webpay-dev/overview`) under the **"Getting Started"** left menu after creating an Application.
- **Sandbox Test Credentials (Received 10 Dec 2026):**
  - Channel / Merchant (`DistribLevel1`): Login `MerchantWP01211`, MSISDN `7701901211`, Agent Code `102831`, PIN `7132` (used to obtain the one-time, **irretrievable** `merchant_key` when creating the Developer Portal app and connecting to the WebPay Simulator).
  - Test Subscriber: Login `WPSubs01211`, MSISDN `7701101211`, PIN `8689` (balance `1,000,000`).
- **Currency Rule (Confirmed by Moses Fornah):**
  - Sandbox: **`OUV`**
  - Production: **`SLE`**
- **Connectivity:** Public HTTPS (`api.orange.com`) — **no VPN required** for WebPay.

### System B: Cellcube Webservice API v2.0 (`txt/orangemoney/OSL_WebservicesAPIs_P2Ponly_v2.0.pdf` — Outbound P2P / C2C, Status & KYC)
- **Purpose:** Channel-to-Channel sweeps (`x-flag=0`: `MAIN -> PRIVATE` / `DELIVERY`), transaction status checks (`/checkTransactionStatus`), and KYC lookup (`/getkyc`).
- **Endpoints & Rules (Confirmed in PDF + Moses/David Replies):**
  - **Base URLs (Private IP over IPSec VPN only):**
    - Testbed: `http://172.25.164.34:9909`
    - Production: `http://172.25.164.34:7707`
  - **Authentication:** No security token in this version — relies on **IPSec VPN + IP Whitelisting** (`txt/orangemoney/Orange VPN template form.xlsx`) + 4-digit `x-partnerpin`.
  - **MSISDN Format:** **8 digits** (no `232` prefix, e.g. `76830817`, `78606638`).
  - **Transfer API:** `POST /home?x-pmsisdn=...&x-msisdn=...&x-flag=...&x-amount=...&x-ptxn=...&x-partnerpin=...`
    - `x-flag`: `0` = Channel-to-Channel (`C2C` / `B2B`), `1` = Customer/Subscriber (`B2C`).
    - `x-amount`: **Floated values are supported** (confirmed by Moses, overriding the PDF's `NO FLOAT` note).
    - `x-ptxn`: Unique transaction reference originating from our system per request (17 chars recommended: `SIM` + 14 unique chars in PDF).
    - **Rate Limit / Concurrency Lock (CRITICAL):**
      1. PDF Section 4.2: Only **1 API request per MSISDN** can run at a time (concurrent requests are rejected).
      2. Moses confirmation: Minimum **1 minute (60 seconds)** interval between transactions to the **same MSISDN**.
  - **Status Enquiry:** `GET /checkTransactionStatus?x-ptxn=<unique_ref>` (XML response with `TransactionID` & `StatusCode` `200`/`500`).
  - **KYC Inquiry:** `GET /getkyc?x-msisdn=<8_digit_msisdn>` (XML `<fname>`, `<lname>`).
- **Commercial Scope & B2C Limitation (CRITICAL):**
  - Moses confirmed: **Only Channel-to-Channel (`C2C` / `B2B`, `x-flag=0`) is covered in the current agreement**; B2C payouts to personal customer wallets (`x-flag=1`) are **not** included unless the commercial agreement is revised.
  - Therefore, Seller/Rider payouts from Orange Money orders continue to use our **Hybrid Admin Payout (`ORANGE_MONEY` manual / `BANK_MANUAL`)** tracking in `SellerPayoutRequest` + `PlatformSplitLedger`, while keeping a feature flag (`ORANGEMONEY_B2C_ENABLED=false`) ready if Orange SL later enables `x-flag=1`.
- **Preprod vs. Production Account Mapping (Confirmed 18 Dec 2026):**
  - **Preprod / Testbed:** Orange SL provided 1 shared test pair for all 4 cases: Channel `76830817` and Subscriber `78606638` *(still awaiting 4-digit `x-partnerpin` for `76830817`, `x-flag` test confirmation, and IPSec VPN setup)*.
  - **Production:** Orange SL confirmed they will provision **4 dedicated accounts** (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`) when moving to Production.

---

## 2. Env-Driven 4-Wallet Architecture (Preprod = Same Number, Production = 4 Dedicated Numbers)

Just like [`src/lib/afrimoney.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/afrimoney.ts), `src/lib/orangemoney.ts` will resolve credentials by `OrangeMoneyWalletRole` (`"MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY"`). **In Preprod, all 4 roles resolve to the same Sandbox/Testbed values via `.env`; in Production, only `.env` / AWS Amplify variables change — zero code edits required.**

| Bucket | Role | Preprod `.env` Value | Production `.env` Value (From Account Manager) |
| :--- | :--- | :--- | :--- |
| **`MAIN`** | Orders, Food, Hotel WebPay + C2C out | `76830817` + Sandbox `merchant_key` | Dedicated `MAIN` MSISDN, PIN & `merchant_key` |
| **`PRIVATE`** | Commission receive-only via C2C (`x-flag=0`) | `76830817` (C2C test uses `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN=78606638`) | Dedicated `PRIVATE` MSISDN |
| **`GENERAL`** | Seller Subscriptions & Ads WebPay | `76830817` + Sandbox `merchant_key` | Dedicated `GENERAL` MSISDN, PIN & `merchant_key` |
| **`DELIVERY`** | Product & Food delivery fee pool via C2C (`x-flag=0`) | `76830817` (C2C test uses `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN=78606638`) | Dedicated `DELIVERY` MSISDN, PIN |

### Proposed Environment Variables (`env.template` & `amplify.yml`)
- **Mode & WebPay Shared OAuth:**
  - `ORANGEMONEY_ENV` (`"sandbox"` | `"production"`)
  - `ORANGEMONEY_WEBPAY_BASE_URL` (optional override; defaults from `ORANGEMONEY_ENV`)
  - `ORANGEMONEY_CURRENCY` (`"OUV"` in sandbox, `"SLE"` in production)
  - `ORANGEMONEY_CLIENT_ID`, `ORANGEMONEY_CLIENT_SECRET` (plus optional per-bucket `ORANGEMONEY_<ROLE>_CLIENT_ID` / `CLIENT_SECRET`)
  - `ORANGEMONEY_MERCHANT_KEY` (shared fallback) + `ORANGEMONEY_MAIN_MERCHANT_KEY`, `ORANGEMONEY_GENERAL_MERCHANT_KEY`
  - `ORANGEMONEY_MAIN_MERCHANT_CODE`, `ORANGEMONEY_GENERAL_MERCHANT_CODE` (optional fallback `ORANGEMONEY_MERCHANT_CODE`)
  - `ORANGEMONEY_CALLBACK_SECRET` (optional query/header guard if supported, alongside `notif_token` verification)
- **Cellcube P2P VPN Bridge (Same pattern as `AFRIMONEY_BRIDGE_*`):**
  - `ORANGEMONEY_BRIDGE_URL` (e.g. `https://afrimoney.meeemsl.com/orangemoney` — proxied via EC2 Nginx to `172.25.164.34:9909` Testbed or `172.25.164.34:7707` Prod)
  - `ORANGEMONEY_BRIDGE_KEY` (`X-Bridge-Key` header for EC2 bridge)
  - `ORANGEMONEY_DEFAULT_MSISDN` (`"76830817"` in Preprod) + `ORANGEMONEY_DEFAULT_PIN`
  - `ORANGEMONEY_MAIN_MSISDN`, `ORANGEMONEY_MAIN_PIN`
  - `ORANGEMONEY_PRIVATE_MSISDN`, `ORANGEMONEY_PRIVATE_PIN`
  - `ORANGEMONEY_GENERAL_MSISDN`, `ORANGEMONEY_GENERAL_PIN`
  - `ORANGEMONEY_DELIVERY_MSISDN`, `ORANGEMONEY_DELIVERY_PIN`
  - `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN` (`"78606638"` in Preprod; unset in Production)
  - `ORANGEMONEY_P2P_TEST_FLAG` (`"1"` or `"0"` for Preprod receiver; Production always uses `"0"` for C2C sweeps)
  - `ORANGEMONEY_B2C_ENABLED` (`"false"` by default until Orange SL approves commercial B2C `x-flag=1`)

---

## 3. End-to-End Integration Architecture & File-by-File Plan

### Phase 1: Database Schema, Split Ledger & Payment Logger
1. **[`prisma/schema.prisma`](file:///f:/react/meeem/multi-vendor-seller/prisma/schema.prisma):**
   - Extend `enum PaymentGateway` with `ORANGE_MONEY`.
   - Add Orange Money tracking columns on `Order`, `FoodOrder`, `HotelBooking`, `SellerAd`, `SubscriptionPurchase`, and `PaymentLog`:
     - `omOrderId String?` (unique external ref e.g. `OM_ORD_<id>_<ts>`)
     - `omPayToken String?` (WebPay `pay_token` used for `transactionstatus` verification)
     - `omNotifToken String?` (WebPay `notif_token` used to authenticate `notif_url` webhooks)
     - `omPaymentUrl String?` (hosted WebPay redirect URL for resume/retry)
     - `omTxnId String?` (Orange `txnid` / Cellcube `PP...` / `CI...`)
     - `omMsisdn String?` (optional customer/channel MSISDN)
     - `omMerchantWallet String?` (bucket wallet / merchant key label recorded at initiation)
     - Add indexes on `omOrderId`, `omPayToken`, `omTxnId` where appropriate.
2. **[`src/lib/platform-split-ledger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/platform-split-ledger.ts):**
   - Update `normalizeSplitGateway`: map `"ORANGE_MONEY"` / `"ORANGEMONEY"` / `"OM"` $\rightarrow$ `PaymentGateway.ORANGE_MONEY`.
   - Update `resolveWalletAccountNumberForSplit`: for `PaymentGateway.ORANGE_MONEY`, return `getOrangeMoneyBucketMsisdn(bucket)`.
   - Update `resolveDefaultSettlementState`: when `gateway === PaymentGateway.ORANGE_MONEY` and bucket is `PRIVATE` or `DELIVERY`, set `READY_FOR_SWEEP` (matching `AFRIMONEY`), `GENERAL` $\rightarrow$ `DIRECT_REVENUE`, `MAIN` $\rightarrow$ `ALLOCATED`. *(Wait: if in Preprod all 4 wallets share the same MSISDN, `READY_FOR_SWEEP` still works cleanly or can be swept manually / via P2P test receiver `78606638`.)*
   - Update `resolveAllowedGatewaysForPayoutChannel`: map `"ORANGE_MONEY_P2P"` / `"ORANGE_MONEY"` appropriately so `ORANGE_MONEY` payouts reconcile cleanly against `ORANGE_MONEY` splits (while keeping manual cross-gateway hybrid payout compatibility per `D5`).
3. **[`src/lib/payment-logger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/payment-logger.ts):**
   - Update `normalizePaymentGateway` to recognize `"ORANGE_MONEY"` / `"ORANGEMONEY"`.
   - Extend `SENSITIVE_KEY_PATTERN` to redact `partnerpin`, `x-partnerpin`, `notif_token`, `notiftoken`, `merchant_key`, `merchantkey`, `pay_token`.
4. **[`src/lib/afrimoney-reconcile.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/afrimoney-reconcile.ts):**
   - Extend `PaymentGatewayMethod` to `"AFRIMONEY" | "FLOAT" | "ORANGE_MONEY"` without altering existing `AFRIMONEY` or `FLOAT` branches.
   - Add `ORANGE_MONEY` branches in `reconcileOrderPayment`, `reconcileFoodOrderPayment`, `reconcileHotelBookingPayment` (and new `verifyOrangeMoney...` helpers or dedicated `src/lib/orangemoney-reconcile.ts` calling WebPay `transactionstatus` API + `reconcile*Payment`).

---

### Phase 2: Core Orange Money Library, WebPay Webhook & Diagnostics
1. **New [`src/lib/orangemoney.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/orangemoney.ts):**
   - **Config Resolver:** `getOrangeMoneyConfig(walletRoleOrMsisdn: OrangeMoneyWalletRole | string = "MAIN")` + `getOrangeMoneyBucketMsisdn(role)` + `resolveOrangeMoneyWalletRole(val)`.
   - **WebPay Client (Public HTTPS):**
     - `getOrangeMoneyAccessToken(config)` (OAuth2 `client_credentials` token cache with expiry buffer).
     - `createOrangeMoneyWebPayment({ orderId, amount, currency, returnUrl, cancelUrl, notifUrl, reference }, config)` $\rightarrow$ returns `{ payToken, notifToken, paymentUrl }`.
     - `queryOrangeMoneyTransactionStatus({ orderId, amount, payToken }, config)` $\rightarrow$ normalizes `"SUCCESS"` / `"INITIATED"` / `"PENDING"` / `"FAILED"` / `"EXPIRED"` to `COMPLETED | PENDING | FAILED`.
   - **Cellcube P2P Client (via EC2 Nginx VPN Bridge):**
     - `buildOrangeMoneyPtxn()` $\rightarrow$ generates unique 17-char reference (`SIM` + 14 alphanumeric chars, or `MM` prefix per Orange confirmation).
     - **60-Second Same-MSISDN Cooldown & Lock:** Before calling `POST /home`, acquire a PostgreSQL advisory lock (`pg_advisory_xact_lock`) keyed on `ORANGE_CELLCUBE:<senderMsisdn>` and `<receiverMsisdn>`, and check the latest Cellcube `PaymentLog` timestamp (`createdAt`) to enforce the mandatory **60-second gap** per MSISDN (returning a clear retry-after message instead of letting Orange reject the request).
     - `initiateOrangeMoneyP2PTransfer({ amount, toWalletRole, toMsisdnOverride, flag, externalReferenceId }, config)` $\rightarrow$ calls `POST /home` with 8-digit MSISDNs, floated `x-amount`, `x-ptxn`, `x-partnerpin`, parses XML (`StatusCode`, `TransactionID`, `Message`), handles timeout ambiguity (`isAmbiguous: true`).
     - `queryOrangeMoneyCellcubeStatus(ptxn, config)` $\rightarrow$ calls `GET /checkTransactionStatus?x-ptxn=...` and parses XML.
     - `queryOrangeMoneyKyc(msisdn, config)` $\rightarrow$ calls `GET /getkyc?x-msisdn=...` (8-digit validation) and returns `{ fname, lname }`.
2. **New Webhook [`src/app/api/webhooks/orangemoney/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/webhooks/orangemoney/route.ts):**
   - Mirrors [`src/app/api/webhooks/flot/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/webhooks/flot/route.ts) & [`src/app/api/afrimoney/callback/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/afrimoney/callback/route.ts):
     - Persists every inbound notification safely in `PaymentLog` (never logging `notif_token`, secrets, or raw credentials).
     - Matches entity (`Order`, `FoodOrder`, `HotelBooking`, `SellerAd`, `SubscriptionPurchase`) by `omPayToken` / `omOrderId` / `omNotifToken` / prefix (`OM_ORD_`, `OM_FOOD_`, `OM_HTL_`, `OM_AD_`, `OM_SUB_`).
     - Verifies `notif_token` timing-safely against the stored `omNotifToken` **AND** calls `queryOrangeMoneyTransactionStatus` (`MAIN` for Orders/Food/Hotels, `GENERAL` for Ads/Subscriptions) before crediting or recording splits.
     - Idempotently triggers `reconcileOrderPayment` / `reconcileFoodOrderPayment` / `reconcileHotelBookingPayment` / `recordSellerAdSplitTx` / `activateOrQueuePurchase`.
3. **New Return / Cancel Redirect Handler (Web & Mobile Deep-Link Friendly):**
   - Dedicated return/redirect landing or query handling on `/checkout`, `/order-success`, `/foods/checkout`, `/hotels/rooms/[id]`, Ads & Subscription dialogs (and mobile WebView callback URLs) so returning from Orange WebPay triggers immediate `verify-payment` check.
4. **New Diagnostic Endpoint [`src/app/api/orangemoney/test/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/orangemoney/test/route.ts):**
   - Mirrors [`src/app/api/afrimoney/test/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/afrimoney/test/route.ts) (Admin session or `x-test-secret` / `CRON_SECRET`):
     - `?wallet=MAIN|PRIVATE|GENERAL|DELIVERY` — checks config readiness (masked keys, WebPay OAuth token test, Cellcube bridge health).
     - `?action=webpay_test&amount=1` — creates a 1 OUV/SLE Sandbox WebPay link and returns `payment_url`.
     - `?action=kyc&msisdn=78606638` — calls Cellcube `/getkyc`.
     - `?action=p2p_status&ref=<x-ptxn>` — calls Cellcube `/checkTransactionStatus`.

---

### Phase 3: Separate `Pay with Orange Money` Buttons & APIs Everywhere (Web + Mobile)

**Rule:** Never alter existing `AFRIMONEY` or `FLOAT` buttons/endpoints. Add `ORANGE_MONEY` cleanly alongside them using the exact same patterns.

#### 3.1 Customer Checkouts (Route to `MAIN` Bucket)
1. **Product & Service Checkout:**
   - Web UI: [`src/app/checkout/checkout-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/checkout/checkout-client.tsx) + [`src/app/order-success/order-success-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/order-success/order-success-client.tsx) — add separate **"Orange Money"** payment method button (opens WebPay `paymentUrl` + polling/status check UI like Float, without touching AfriMoney's Push USSD phone flow).
   - Web APIs:
     - [`src/app/api/customer/checkout/place-order/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/checkout/place-order/route.ts) (`paymentMethod === "ORANGE_MONEY"` -> returns `omPaymentUrl`, `omOrderId`)
     - [`src/app/api/customer/orders/[id]/verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/orders/[id]/verify-payment/route.ts) & [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/orders/[id]/cancel-pending/route.ts)
   - Mobile APIs:
     - [`src/app/mobileapi/customer/checkout/place-order/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/checkout/place-order/route.ts)
     - [`src/app/mobileapi/customer/orders/[id]/verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/orders/[id]/verify-payment/route.ts) & [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/orders/[id]/cancel-pending/route.ts)
2. **Restaurant Food Checkout:**
   - Web UI: [`src/app/foods/checkout/page.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/foods/checkout/page.tsx) (separate Orange Money button)
   - Web & Mobile APIs:
     - [`src/app/api/customer/foods/orders/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/foods/orders/route.ts), [`verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/foods/orders/%5Bid%5D/verify-payment/route.ts), [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/foods/orders/%5Bid%5D/cancel-pending/route.ts)
     - [`src/app/mobileapi/customer/foods/orders/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/foods/orders/route.ts), [`verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/foods/orders/%5Bid%5D/verify-payment/route.ts), [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/foods/orders/%5Bid%5D/cancel-pending/route.ts)
3. **Hotel Room Booking:**
   - Web UI: [`src/app/hotels/rooms/[id]/page.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/hotels/rooms/%5Bid%5D/page.tsx) (separate Orange Money button)
   - Web & Mobile APIs:
     - [`src/app/api/hotels/rooms/[id]/book/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/hotels/rooms/%5Bid%5D/book/route.ts), [`verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/hotel-bookings/%5Bid%5D/verify-payment/route.ts), [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/hotel-bookings/%5Bid%5D/cancel-pending/route.ts)
     - [`src/app/mobileapi/customer/hotels/rooms/[id]/book/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/hotels/rooms/%5Bid%5D/book/route.ts), [`verify-payment/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/hotel-bookings/%5Bid%5D/verify-payment/route.ts), [`cancel-pending/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/hotel-bookings/%5Bid%5D/cancel-pending/route.ts)

#### 3.2 Seller & Customer Ads (Route to `GENERAL` Bucket)
- Core Service: [`src/lib/ad-payment.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/ad-payment.ts) (`initiateOrangeMoneyAdPayment`, `reconcileOrangeMoneyAdPayment`) + [`src/app/mobileapi/_helpers/ad-orangemoney.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/_helpers/ad-afrimoney.ts) (mirroring `ad-afrimoney.ts` / `ad-float.ts`).
- Web UI: [`src/components/ads/new-ad-form.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/ads/new-ad-form.tsx) & [`src/components/ads/pay-now-button.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/ads/pay-now-button.tsx) — add dedicated **"Pay with Orange Money"** button & tab (`orangemoney`) alongside AfriMoney and Float.
- Web & Mobile Routes (mirroring `pay-afrimoney` & `pay-float`):
  - `src/app/api/seller/ads/[id]/pay-orangemoney/route.ts` (+ `verify-payment/route.ts` updated)
  - `src/app/mobileapi/customer/ads/[id]/pay-orangemoney/route.ts`
  - `src/app/mobileapi/seller/ads/[id]/pay-orangemoney/route.ts`
  - `src/app/mobileapi/product-seller/ads/[id]/pay-orangemoney/route.ts`
  - `src/app/mobileapi/service-seller/ads/[id]/pay-orangemoney/route.ts`
  - `src/app/mobileapi/hotel-seller/admanagement/[id]/pay-orangemoney/route.ts`
  - `src/app/mobileapi/restaurant-seller/admanagement/[id]/pay-orangemoney/route.ts`
  - Plus `verify-payment` endpoints for each ad scope.

#### 3.3 Seller Subscriptions (Route to `GENERAL` Bucket)
- Core Service: [`src/lib/subscriptions.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/subscriptions.ts) (`initiateOrangeMoneySubscriptionPayment`, `verifyOrangeMoneySubscriptionPurchase`) — activates/queues via `activateOrQueuePurchase` + records `GENERAL` split.
- Web UI: [`src/components/subscription/subscription-payment-dialog.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/subscription/subscription-payment-dialog.tsx) & [`src/components/subscription/seller-subscription-banner.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/subscription/seller-subscription-banner.tsx) + seller subscription pages — add dedicated **"Orange Money"** tab/button alongside `AfriMoney` and `Float`.
- Web & Mobile Routes (mirroring `pay-afrimoney` & `pay-float` across all 4 seller types):
  - `src/app/api/seller/subscription/pay-orangemoney/route.ts`
  - `src/app/api/product-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/api/service-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/api/hotel-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/api/restaurant-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/mobileapi/seller/subscription/pay-orangemoney/route.ts`
  - `src/app/mobileapi/product-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/mobileapi/service-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/mobileapi/hotel-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/mobileapi/restaurant-seller/subscription/pay-orangemoney/route.ts`
  - `src/app/api/mobile/seller/subscription/checkout/route.ts` + all corresponding `verify-payment` routes updated to support `ORANGE_MONEY`.

---

### Phase 4: Dedicated Admin Panel ("Orange Wallet Transfers"), Sweeps & Payouts

1. **Dedicated Admin Page & Sidebar Link (Mirroring `Afri Wallet Transfers`):**
   - Add sidebar item in [`src/app/admin/layout-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/admin/layout-client.tsx#L204-L206):
     - **`Orange Wallet Transfers`** $\rightarrow$ `/admin/payouts/orange-wallet-transfers` (gated by `moduleKey="payouts"`).
   - New page [`src/app/admin/(dashboard)/payouts/orange-wallet-transfers/page.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/admin/%28dashboard%29/payouts/wallet-transfers/page.tsx) rendering a dedicated **`AdminOrangeWalletTransfersView`** (`src/components/admin/admin-orange-wallet-transfers-view.tsx`) — displaying Orange Money's 4-bucket overview (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`), Cellcube P2P (`x-flag=0`) sweep controls, small-amount Preprod/Production P2P test card (`76830817 -> 78606638` in Preprod, `MAIN -> PRIVATE/DELIVERY` in Prod), 60-second MSISDN cooldown indicator, and `ORANGE_MONEY` payout/split logs.
2. **Gateway-Aware Splits & Sweep APIs:**
   - [`src/components/admin/admin-platform-splits-panel.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/admin/admin-platform-splits-panel.tsx): Expand `lockedGateway` / `defaultGateway` type to include `"ORANGE_MONEY"`, add `"ORANGE_MONEY"` in gateway filter pills/dropdown, and branch live wallet/sweep controls cleanly by gateway (`AFRIMONEY` stays untouched; `ORANGE_MONEY` calls Orange Money P2P sweep/test actions and respects the 60s cooldown).
   - [`src/app/api/admin/payouts/splits/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/splits/route.ts): Support `gateway=ORANGE_MONEY`, return Orange bucket wallet numbers (`getOrangeMoneyBucketMsisdn`), and show clear ledger balance status (noting Cellcube v2.0 has no live balance API).
   - [`src/app/api/admin/payouts/sweep/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/sweep/route.ts): Support `gateway: "AFRIMONEY" | "ORANGE_MONEY"` (default `"AFRIMONEY"` for backward compatibility with existing Cron/UI; Daily Cron can run AfriMoney sweep and, when Orange Production multi-wallet + VPN are active, run Orange Money `C2C` sweep sequentially respecting the 60s interval).
3. **Hybrid Payout Disbursement & KYC Verification:**
   - [`src/app/api/admin/payouts/disburse/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/disburse/route.ts) & [`src/components/admin/admin-disburse-modal.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/admin/admin-disburse-modal.tsx):
     - Keep `"Orange Money"` (`ORANGE_MONEY` manual channel) fully working as today per Orange's current `C2C`-only scope.
     - Add optional **`GET ?action=verify_orange_kyc&msisdn=...`** (`/getkyc`) helper so Admin can verify the recipient's Orange Money first/last name before sending manual or P2P transfer.
     - Add feature-flagged `ORANGE_MONEY_P2P` execution mode (enabled **only** when `ORANGEMONEY_B2C_ENABLED === "true"` or recipient is verified Channel wallet `x-flag=0`).
4. **Payment Logs & Invoices:**
   - [`src/app/admin/(dashboard)/payment-logs/payment-logs-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/admin/%28dashboard%29/payment-logs/payment-logs-client.tsx) & [`src/components/admin/payments/payment-logs-timeline.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/admin/payments/payment-logs-timeline.tsx): Add `ORANGE_MONEY` filter & orange badge styling.
   - [`src/lib/order-invoice.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/order-invoice.ts), [`src/lib/invoice-pdf.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/invoice-pdf.ts), [`src/lib/payment-details-helper.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/payment-details-helper.ts): Display `"Orange Money"` cleanly on invoices & order details.

---

### Phase 5: DevOps VPN Bridge, Amplify Env Config & Preprod -> Production Cutover
1. **DevOps EC2 Nginx + IPSec VPN (For Cellcube P2P Only):**
   - Submit completed `txt/orangemoney/Orange VPN template form.xlsx` to Orange SL.
   - Establish IPSec tunnel between EC2 and Orange SL (`172.25.164.34`).
   - Add `/orangemoney/` proxy block in EC2 Nginx (protected by `X-Bridge-Key`, forwarding to `http://172.25.164.34:9909` for Testbed, then switched to `http://172.25.164.34:7707` for Production).
2. **AWS Amplify & Local `.env`:**
   - Update `env.template` and `amplify.yml` to export `ORANGEMONEY_*` variables.
   - In Preprod: set all 4 MSISDNs to `76830817`, `ORANGEMONEY_CURRENCY="OUV"`, `ORANGEMONEY_ENV="sandbox"`, `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN="78606638"`.
   - In Production: replace only `.env` / Amplify variables with the 4 dedicated Production Channel MSISDNs/PINs, Production WebPay `client_id`/`client_secret`/`merchant_key`s, `ORANGEMONEY_CURRENCY="SLE"`, `ORANGEMONEY_ENV="production"`, and clear `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN`.
3. **End-to-End Verification Checklist:**
   - WebPay Sandbox (`OUV`) checkout (`Order`, `FoodOrder`, `HotelBooking` -> `MAIN`) + Ads & Subscriptions (`GENERAL`) using `WPSubs01211` (`7701101211` / PIN `8689`), verifying webhook (`/api/webhooks/orangemoney`), status verification, and `PlatformSplitLedger` rows.
   - Cellcube Testbed (`:9909`) `/getkyc`, `POST /home` (`76830817 -> 78606638`), `/checkTransactionStatus`, and 60-second same-MSISDN cooldown enforcement.
   - Production `1 SLE` live test across `MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY` after Account Manager issues the 4 dedicated accounts.

---

## 4. Required Inputs Before Starting Phase 2 Coding
- **For WebPay Coding & Sandbox Testing (Can start immediately once provided):**
  1. `client_id`, `client_secret`, and one-time `merchant_key` from Orange Developer Portal (`om-webpay-dev`).
  2. API endpoint URLs, request/response JSON, and `notif_url` details from the Developer Portal **"Getting Started"** menu.
- **For Cellcube P2P Testbed Testing:**
  1. 4-digit `x-partnerpin` for Testbed Channel `76830817` (and confirmation of `x-flag=1` vs `0` for `78606638`).
  2. IPSec VPN tunnel completion (`172.25.164.34:9909` reachable from EC2 bridge).
- **Note:** Phase 1 (`prisma/schema.prisma`, `platform-split-ledger.ts`, `payment-logger.ts`, `afrimoney-reconcile.ts` extensions) has zero external blockers and can be started anytime.

---

## 5. বাংলায় সম্পূর্ণ সারসংক্ষেপ (Bengali Summary)

### মূল নীতি ও কড়াকড়ি
1. **AfriMoney-তে কোনো হাত দেওয়া হবে না:** আমাদের বর্তমান AfriMoney কোড, বাটন, কলব্যাক, পোলিং, `C2C` ও `CashIn` যেমন আছে ঠিক তেমনই থাকবে। Orange Money সম্পূর্ণ আলাদা গেটওয়ে (`ORANGE_MONEY`) হিসেবে কাজ করবে।
2. **সব জায়গায় আলাদা Orange Money বাটন:** Web এবং Mobile অ্যাপের চেকআউট (Product/Service, Food, Hotel), Seller/Customer Ads, এবং ৪ সেক্টরের Seller Subscriptions—সব জায়গায় `Pay with AfriMoney` ও `Pay with Float`-এর পাশে আলাদা **`Pay with Orange Money`** বাটন থাকবে।
3. **Admin Panel-এ আলাদা ডেডিকেটেড পেজ:** বাম দিকের মেনুতে `Afri Wallet Transfers`-এর মতোই আলাদা **`Orange Wallet Transfers`** পেজ (`/admin/payouts/orange-wallet-transfers`) থাকবে—যেখানে Orange Money-র ৪ বাকেট (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`), P2P সুইপ, টেস্ট ট্রান্সফার, এবং লগ আলাদা দেখা যাবে।
4. **১০০% `.env`-ড্রিভেন ৪-ওয়ালেট আর্কিটেকচার:**
   - এখন Preprod/Testbed-এ ৪টি ওয়ালেটের env ভ্যারিয়েবলেই (`ORANGEMONEY_MAIN_*`, `PRIVATE_*`, `GENERAL_*`, `DELIVERY_*`) একই টেস্ট নম্বর (`76830817`, টেস্ট রিসিভার `78606638`) ও Sandbox `merchant_key` (`OUV`) থাকবে।
   - পরে Production-এ যাওয়ার সময় Orange SL যে ৪টি ডেডিকেটেড ওয়ালেট দেবে, কোডে কোনো পরিবর্তন না করেই শুধু `.env` / AWS Amplify ভ্যালু বদলে (`SLE`, `:7707`, ৪টি আলাদা MSISDN/PIN/key) লাইভ করা যাবে।
5. **B2C ও ১-মিনিট Cooldown সতর্কতা:**
   - বর্তমান চুক্তিতে B2C (পার্সোনাল ওয়ালেট, `x-flag=1`) অনুমোদিত না থাকায় Seller/Rider পেআউট আপাতত আমাদের Hybrid Admin Payout (`ORANGE_MONEY` manual / `BANK_MANUAL`) দিয়ে চলবে (`ORANGEMONEY_B2C_ENABLED=false` ফ্ল্যাগসহ), আর Cellcube P2P কল করার আগে কোডে **৬০-সেকেন্ড per-MSISDN lock ও cooldown** থাকবে।


---

## 6. Cross-Check Review — Gaps Added (18 Dec 2026)

> **Preservation Note:** All original sections above (Sections 1–5) are preserved 100% unchanged. Below are the **13 concrete gaps** discovered by cross-checking the plan line-by-line against the live codebase (`prisma/schema.prisma`, `src/lib/*`, `src/app/api/*`, `src/app/mobileapi/*`, `src/components/*`, and `amplify.yml`). Each gap is tagged **`[CODE]`**, **`[SECURITY]`**, **`[ORANGE]`**, or **`[DEVOPS]`** and must be included during implementation.

### 6.1 Summary Verification Matrix

| Area Checked in Codebase | Status in Initial Plan | Cross-Check Finding |
| :--- | :--- | :--- |
| Seller, Hotel, Restaurant & Rider `isPrepaid` wallet credit logic | ❌ Missing (`G1`) | Hardcoded to `paymentMethod === "AFRIMONEY" \|\| paymentMethod === "FLOAT"` across 6 files — **would skip crediting Seller `netBalance` on Orange Money orders if not updated** |
| AfriMoney `CashIn/1.0` wallet drain protection (`disburse/route.ts`) | ❌ Missing (`G2`) | `computeUnsettledFloatSplitLiabilityTx` checks **only** `PaymentGateway.FLOAT` — **would allow AfriMoney CashIn to drain AfriMoney wallets for Orange Money-funded balances** |
| Active Subscription cache tables (`Subscription`, `HotelSubscription`, `RestaurantSubscription`) | ❌ Missing (`G3`) | Initial plan only listed `SubscriptionPurchase`; legacy/active cache tables & `verifySubscriptionPurchaseStatus` also store gateway refs |
| Ad Creation `POST` endpoints (10 Web + Mobile routes) | ❌ Missing (`G4`) | Initial plan listed `pay-orangemoney` retry routes, but all 10 Ad-Creation `POST` endpoints coerce non-`FLOAT` `paymentMethod` to `"AFRIMONEY"` |
| Standalone Service Booking (`service-book-client.tsx` / `place-service-order`) | ⚠ Unclarified (`G5`) | Hardcodes `paymentMethod: "COD"` (same as AfriMoney Gap G8); cart checkout `place-order` handles prepaid services |
| Preprod self-transfer (`76830817 -> 76830817`) & Cron safety | ❌ Missing (`G6`) | Needs strict `ORANGEMONEY_ENV !== "production"` guard on `78606638` test receiver + `fromMsisdn !== toMsisdn` assertion in Production |
| Serverless 60-second MSISDN cooldown across Amplify SSR instances | ⚠ Incomplete (`G7`) | Holding `pg_advisory_xact_lock` open during HTTP VPN calls or sleeping 60s would break Neon pools / Amplify 30s SSR timeout; needs short DB reservation + `65s` timestamp check |
| Sandbox `OUV` vs Production `SLE` ledger currency consistency | ❌ Missing (`G8`) | Needs `ORANGEMONEY_CURRENCY` sent to WebPay while keeping Neon DB order/split amounts 1:1 and tagging `PaymentLog.currency` |
| Partner `agentNumber` field for `x-flag=0` Channel payouts | ❌ Missing (`G9`) | `SellerBankDetails` / `HotelSellerBankDetails` / `RestaurantSellerBankDetails` / `Rider` already store `agentNumber` for `"Orange Money"` |
| Order/Ad/Sub Detail Views, Pending Resume UI & Excel Exports | ❌ Missing (`G10`) | Customer/Seller/Admin detail views & `admin-module-export.ts` hardcode `FLOAT` vs `AFRIMONEY` ternary labels |
| 15-Min `SubscriptionPurchase` Reuse & Late Webhook Recovery | ❌ Missing (`G11`) | Switching gateways within 15 mins reuses the same `PENDING_PAYMENT` row; late webhooks after timeout/cancel need `LATE_RECOVERY` |
| `amplify.yml` Shell Interpolation (`$`, `"`) & Mobile Handoff Doc | ⚠ Incomplete (`G12`) | `echo "VAR=$VAR" >> .env` corrupts secrets containing `$` or `"`; Mobile team also needs API/WebView deep-link spec |
| Cellcube `x-partnerpin` in Query String Log Leak | ❌ Missing (`G13`) | `POST /home?...&x-partnerpin=xxxx` puts PIN in URL query string — must mask in Node logs/`PaymentLog` AND disable `$args` logging in EC2 Nginx |

---

### 6.2 Detailed Gaps & Required Fixes

#### G1. `[CODE]` `[CRITICAL]` Hardcoded `isPrepaid` Checks in Financial Ledgers & Rider Revenue Routes
- **Evidence Found in Codebase:**
  1. [`src/lib/seller-order-line-settlement.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/seller-order-line-settlement.ts#L75): `const isPrepaid = item.order?.paymentMethod === "AFRIMONEY" || item.order?.paymentMethod === "FLOAT"`
  2. [`src/lib/hotel-ledger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/hotel-ledger.ts#L63): `const isPrepaid = booking.paymentMethod === "AFRIMONEY" || booking.paymentMethod === "FLOAT"` (plus cancellation debit check in `debitHotelSellerForCancellation`)
  3. [`src/lib/restaurant-ledger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/restaurant-ledger.ts#L52): `const isPrepaid = order.paymentMethod === "AFRIMONEY" || order.paymentMethod === "FLOAT"`
  4. [`src/lib/rider-delivery-stats.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/rider-delivery-stats.ts#L381-L383): `isPrepaidPayment` checks only `"AFRIMONEY" | "FLOAT" | "STRIPE"`
  5. [`src/app/api/riderapp/revenue/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/riderapp/revenue/route.ts#L196) (lines 196 & 274)
  6. [`src/app/mobileapi/rider/revenue/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/rider/revenue/route.ts#L182) (lines 182 & 260)
- **Impact if Missed:** Fulfilled `ORANGE_MONEY` orders/bookings/food deliveries would be treated as `COD_COLLECTED_BY_SELLER` / `COD_COLLECTED_BY_RIDER` and **Seller `netBalance` would NOT be incremented**!
- **Required Fix:** Introduce a shared `isPrepaidGatewayMethod(method)` helper recognizing `"AFRIMONEY"`, `"FLOAT"`, `"FLOT"`, `"ORANGE_MONEY"`, `"ORANGEMONEY"`, and `"STRIPE"`, and wire it into all 6 files (without changing AfriMoney/Float behavior).

#### G2. `[CODE]` `[CRITICAL]` Cross-Gateway Wallet Drain Protection in `disburse/route.ts`
- **Evidence Found in Codebase:**
  - [`src/app/api/admin/payouts/disburse/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/disburse/route.ts#L787-L804) prevents draining AfriMoney physical wallets (`123000258` / `123000261`) by subtracting `computeUnsettledFloatSplitLiabilityTx` from `wallet.netBalance`.
  - However, [`computeUnsettledFloatSplitLiabilityTx`](file:///f:/react/meeem/multi-vendor-seller/src/lib/platform-split-ledger.ts#L886-L927) filters strictly by `gateway: PaymentGateway.FLOAT`.
- **Impact if Missed:** An `ORANGE_MONEY`-funded seller/rider balance would not be excluded from `maxAfriMoneyCashIn`, allowing Admin AfriMoney `CashIn/1.0` to accidentally pay out Orange Money liabilities using AfriMoney wallet funds!
- **Required Fix:**
  - Add `computeUnsettledExternalGatewayLiabilityTx(tx, { sellerSector, sellerId, excludeGateway: PaymentGateway.AFRIMONEY })` (summing unsettled `FLOAT` + `ORANGE_MONEY` split rows, including `READY_FOR_SWEEP` / `SWEPT` / `ALLOCATED` as applicable) and enforce it in `disburse/route.ts`.
  - Update `resolveAllowedGatewaysForPayoutChannel` in [`src/lib/platform-split-ledger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/platform-split-ledger.ts#L871-L884):
    - `"AFRIMONEY_CASHIN"` / `"AFRIMONEY_MANUAL"` $\rightarrow$ `[PaymentGateway.AFRIMONEY]`
    - `"FLOAT_MANUAL"` $\rightarrow$ `[PaymentGateway.FLOAT]`
    - `"ORANGE_MONEY_P2P"` $\rightarrow$ `[PaymentGateway.ORANGE_MONEY]`
    - `"ORANGE_MONEY"` / `"BANK_MANUAL"` (manual hybrid channels) $\rightarrow$ `[PaymentGateway.ORANGE_MONEY, PaymentGateway.FLOAT, PaymentGateway.AFRIMONEY]` (preferring matching gateway rows first in FIFO order so `ORANGE_MONEY` manual payout settles `ORANGE_MONEY` ledger rows before touching others).

#### G3. `[CODE]` Active Subscription Cache Models (`Subscription`, `HotelSubscription`, `RestaurantSubscription`) & Status Verification
- **Evidence Found in Codebase:**
  - [`prisma/schema.prisma`](file:///f:/react/meeem/multi-vendor-seller/prisma/schema.prisma) stores gateway columns not only on `SubscriptionPurchase` (line 1142), but also on `HotelSubscription` (lines 706–711), `RestaurantSubscription` (lines 877–882), and `Subscription` (lines 1098–1103).
  - [`src/app/api/webhooks/flot/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/webhooks/flot/route.ts#L278-L350) checks those 3 tables as a fallback, and [`src/lib/subscriptions.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/subscriptions.ts#L1790-L1825) (`verifySubscriptionPurchaseStatus`) branches explicitly on `purchase.paymentMethod === "FLOAT"` vs `"AFRIMONEY"`.
- **Required Fix:** Add `omOrderId`, `omPayToken`, `omTxnId`, `omPaymentUrl` (+ `@@index([omOrderId])`) to `Subscription`, `HotelSubscription`, and `RestaurantSubscription`, update `activateOrQueuePurchase` to persist them, and add the `purchase.paymentMethod === "ORANGE_MONEY"` verification branch inside `verifySubscriptionPurchaseStatus`.

#### G4. `[CODE]` All 10 Ad-Creation `POST` Endpoints Default Non-Float `paymentMethod` to `"AFRIMONEY"`
- **Evidence Found in Codebase:**
  - When a Seller or Customer creates a new Ad (`POST`), both Web ([`src/app/api/product-seller/admanagement/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/product-seller/admanagement/route.ts#L288-L406)) and Mobile ([`src/app/mobileapi/product-seller/ads/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/product-seller/ads/route.ts#L239-L266)) check `if (requestedMethod === "FLOAT") ... else paymentMethod = "AFRIMONEY"`.
- **Required Fix:** Update all **10 Ad-Creation routes** so `paymentMethod === "ORANGE_MONEY"` immediately generates an Orange WebPay `paymentUrl` (`GENERAL` bucket) and returns `omPaymentUrl` / `omOrderId` (without falling back to `AFRIMONEY`):
  - Web: `src/app/api/customer/admanagement/route.ts`, `src/app/api/product-seller/admanagement/route.ts`, `src/app/api/service-seller/admanagement/route.ts`, `src/app/api/hotel-seller/admanagement/route.ts`, `src/app/api/restaurant-seller/admanagement/route.ts`.
  - Mobile: `src/app/api/mobile/seller/admanagement/create/route.ts`, `src/app/mobileapi/product-seller/ads/route.ts`, `src/app/mobileapi/service-seller/ads/route.ts`, `src/app/mobileapi/hotel-seller/admanagement/route.ts`, `src/app/mobileapi/restaurant-seller/admanagement/route.ts`.

#### G5. `[CODE]` Standalone Direct Service Booking (`service-book-client.tsx` & `place-service-order`)
- **Evidence Found in Codebase:**
  - [`src/app/service-book/service-book-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/service-book/service-book-client.tsx) posts to [`src/app/api/customer/checkout/place-service-order/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/customer/checkout/place-service-order/route.ts#L155) (and Mobile [`src/app/mobileapi/customer/checkout/place-service-order/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/mobileapi/customer/checkout/place-service-order/route.ts)), which currently hardcodes `paymentMethod: "COD"` (matching AfriMoney Plan Gap G8), whereas Services checked out via Cart (`place-order`) use online gateways.
- **Required Fix / Alignment:** Keep `place-service-order` untouched so existing AfriMoney/COD behavior isn't altered, while ensuring Services purchased through `place-order` support `ORANGE_MONEY` identically to `AFRIMONEY` and `FLOAT` (or if client wants online gateways on `/service-book`, add `AFRIMONEY`, `FLOAT`, and `ORANGE_MONEY` together in a separate coordinated task).

#### G6. `[CODE]` Preprod Self-Transfer Guard (`76830817 -> 76830817`) & Cron Safety
- **Risk Found:** In Preprod, all 4 buckets share `76830817`. Calling Cellcube `POST /home` with `x-pmsisdn=76830817` and `x-msisdn=76830817` would attempt a self-transfer; conversely, leaving `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN=78606638` active in Production would divert real sweeps to a test number!
- **Required Fix:**
  1. `ORANGEMONEY_P2P_TEST_RECEIVER_MSISDN` is honored **only** when `ORANGEMONEY_ENV === "sandbox"` (completely ignored when `ORANGEMONEY_ENV === "production"`).
  2. In `production`, block any Cellcube P2P call where `x-pmsisdn === x-msisdn` before making the network request.
  3. Automated Daily Sweep Cron (`GET /api/admin/payouts/sweep`) must **skip** `ORANGE_MONEY` live Cellcube sweeps whenever `ORANGEMONEY_ENV !== "production"` or `fromWallet === toWallet` (leaving AfriMoney's daily Cron 100% unaffected).

#### G7. `[CODE]` Serverless-Safe 60-Second Same-MSISDN Lock & Amplify 30s SSR Timeout
- **Risk Found:**
  1. Holding a PostgreSQL transaction (`pg_advisory_xact_lock`) open while waiting for a VPN HTTP call to `172.25.164.34` risks exhausting Neon's connection pool.
  2. Sweeping `MAIN -> PRIVATE` and `MAIN -> DELIVERY` back-to-back uses the **same sender MSISDN (`MAIN`)**, so running both in one request would either violate Orange's 60-second same-MSISDN rule or exceed AWS Amplify's ~30s SSR timeout if sleeping 60s!
- **Required Fix:**
  1. Use a **fast (<50ms) atomic DB pre-check transaction** (`pg_advisory_xact_lock(hashtext('OM_CELLCUBE'))`) that checks `PlatformWalletSweepBatch` + `PaymentLog` for any `PENDING` or recent (`< 65 seconds`) Cellcube call touching either `x-pmsisdn` or `x-msisdn`, inserts the `PENDING` batch/log row, and **commits immediately** before executing the HTTP `fetch`.
  2. For `ORANGE_MONEY` sweeps, execute **at most 1 Cellcube transfer per HTTP invocation** (e.g. `PRIVATE` first; UI/Cron shows `"Next bucket ready in 60s"` or Cron triggers `PRIVATE` and `DELIVERY` on staggered schedules / separate calls) — never `sleep(60000)` inside an Amplify route.

#### G8. `[CODE]` Sandbox (`OUV`) vs Production (`SLE`) Currency Handling
- **Risk Found:** Orange WebPay Sandbox mandates `OUV`, while all prices and `PlatformSplitLedger` rows in Neon DB represent `SLE`.
- **Required Fix:** Pass `currency: config.currency` (`"OUV"` in sandbox, `"SLE"` in production) to Orange WebPay `webpayment` and `transactionstatus` endpoints, store `config.currency` in `PaymentLog.currency`, and keep 1:1 numeric amount matching against `Order.totalAmount` / `FoodOrder.totalAmount` / `HotelBooking.totalPrice` / `SellerAd.payableAmount` / `SubscriptionPurchase.paidPrice`.

#### G9. `[CODE]` Existing `agentNumber` Field on Seller/Rider Payment Profiles
- **Evidence Found in Codebase:** [`src/lib/payment-details-helper.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/payment-details-helper.ts#L14) and [`src/lib/payment-lock.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/payment-lock.ts#L87) already persist `mobileNumber` **and** `agentNumber` when a Seller or Rider chooses `"Orange Money"`.
- **Required Fix:** Surface both `mobileNumber` and `agentNumber` in `AdminDisburseModal` when `payoutMethod === "Orange Money"`, and remember Cellcube `POST /home` (`x-flag=0`) requires the **8-digit Channel MSISDN** (`x-msisdn`), **not** the 6-digit Agent Code (`102831`).

#### G10. `[CODE]` Order/Booking/Ad/Subscription Detail Screens, Customer Resume Payment & Excel Exports
- **Evidence Found in Codebase:**
  - Customer dashboards ([`food-orders/page.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/customer/%28dashboard%29/food-orders/page.tsx#L434), [`hotel-bookings/page.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/customer/%28dashboard%29/hotel-bookings/page.tsx#L428), [`orders/[id]/order-detail-client.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/app/customer/%28dashboard%29/orders/%5Bid%5D/order-detail-client.tsx)), Seller order detail pages, Admin order/booking/ad/subscription tables, and [`src/lib/admin-module-export.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/admin-module-export.ts#L186-L222) use `paymentMethod === "FLOAT" ? ... : paymentMethod === "AFRIMONEY" ? ...` ternaries.
- **Required Fix:**
  1. Add `"ORANGE_MONEY"` label (`"🍊 Orange Money"` / `"Orange Money (Prepaid)"`) and `omOrderId` / `omTxnId` display across Customer, Seller, and Admin detail views, [`order-invoice.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/order/order-invoice.tsx), and [`admin-module-export.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/admin-module-export.ts).
  2. On Customer pending orders/bookings (`paymentStatus === "PENDING"` and `paymentMethod === "ORANGE_MONEY"` with `omPaymentUrl`), render **"Complete Orange Money Payment"** + **"Verify Payment"** + **"Cancel"** controls (matching Float's resume UX).
  3. Verify [`src/app/api/admin/payouts/backfill-splits/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/backfill-splits/route.ts) handles historical/future `ORANGE_MONEY` records seamlessly once `normalizeSplitGateway` is updated.

#### G11. `[CODE]` 15-Minute `SubscriptionPurchase` Reuse & Late-Webhook Recovery
- **Evidence Found in Codebase:**
  - [`src/lib/subscriptions.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/subscriptions.ts#L2161-L2180) reuses any `PENDING_PAYMENT` `SubscriptionPurchase` created within the last 15 minutes, and [`src/lib/subscription-lifecycle.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/subscription-lifecycle.ts#L75-L85) marks >15m `PENDING_PAYMENT` rows `FAILED`.
- **Required Fix:**
  1. When `initiateOrangeMoneySubscriptionPayment` reuses a recent `PENDING_PAYMENT` row, explicitly update `paymentMethod: "ORANGE_MONEY"`, `accountBucket: "GENERAL"`, `omOrderId`, `omPayToken`, `omNotifToken`, `omPaymentUrl`.
  2. If a verified Orange WebPay `SUCCESS` webhook or `verify-payment` arrives *after* the 15m timeout (`FAILED`) or after customer `cancel-pending` (`CANCELLED`), allow idempotent late recovery (`reconcileOrderPayment` `wasCancelled` inventory/slot/coupon re-reservation + `activateOrQueuePurchase`) and log `PaymentLogEventType.LATE_RECOVERY`.

#### G12. `[CODE]` `[DEVOPS]` `amplify.yml` Secret Safety, Middleware Check & Mobile Handoff Guide
- **Evidence Found in Codebase:**
  - [`src/middleware.ts`](file:///f:/react/meeem/multi-vendor-seller/src/middleware.ts#L390-L409) `matcher` only intercepts `/api/protected/:path*` (plus UI routes), so `/api/webhooks/orangemoney` and `/api/orangemoney/test` will **not** be blocked by NextAuth middleware (verified ✅).
  - [`amplify.yml`](file:///f:/react/meeem/multi-vendor-seller/amplify.yml#L9-L106) writes `.env` using `echo "VAR=$VAR" >> .env`. If Orange's `client_secret` or `merchant_key` contains `$`, `"`, or backticks, shell interpolation can corrupt it.
- **Required Fix:**
  1. Add all `ORANGEMONEY_*` exports to `amplify.yml` (using safe `node -e` `JSON.stringify` or `ORANGEMONEY_CLIENT_SECRET_BASE64` fallback if special characters exist, identical to line 56's `FLOT_PRIVATE_KEY` pattern).
  2. Create `txt/ORANGEMONEY_4_WALLET_DEVOPS_ENV_CONFIG.txt` (DevOps EC2 VPN + Nginx + Amplify guide) and panel-wise Mobile developer specs: `txt/MOBILE_CUSTOMER_ORANGE_MONEY_PAYMENT_API_DOC.txt` & `txt/MOBILE_SELLER_ORANGE_MONEY_PAYMENT_API_DOC.txt` (`ORANGE_MONEY` WebView `omPaymentUrl`, `return_url`/`cancel_url` detection, and `verify-payment` polling).

#### G13. `[SECURITY]` `[DEVOPS]` Cellcube `x-partnerpin` Query-String Redaction (Node + EC2 Nginx)
- **Risk Found:** Cellcube v2.0 `POST /home?...&x-partnerpin=xxxx` transmits the 4-digit wallet PIN in the **URL query string**. Default Nginx `access_log` and HTTP client error messages log full URLs including query strings!
- **Required Fix:**
  1. In `src/lib/orangemoney.ts`, build a `redactCellcubeUrl(url)` helper that replaces `x-partnerpin=[^&]+` with `x-partnerpin=****` before any `console`, `Error`, or `PaymentLog` write.
  2. In the DevOps EC2 Nginx `/orangemoney/` proxy block, configure `access_log off;` (or log `$uri` without `$args` / `$request`) so `x-partnerpin` is never written to disk on EC2.

---

### 6.3 বাংলায় ক্রস-চেক গ্যাপস সারসংক্ষেপ (Bengali Summary of Newly Added Gaps)

কোডবেজের সাথে লাইন-বাই-লাইন ক্রস-চেক করে ওপরের মূল প্ল্যানের কোনো কিছু না মুছে **১৩টি গুরুত্বপূর্ণ টেকনিক্যাল গ্যাপ (`G1`–`G13`)** যোগ করা হয়েছে:
1. **`G1` (সবচেয়ে জরুরি — Seller/Rider ব্যালেন্স ক্রেডিট):** `seller-order-line-settlement.ts`, `hotel-ledger.ts`, `restaurant-ledger.ts`, এবং `rider-delivery-stats.ts` / রাইডার রেভিনিউ রুটে `isPrepaid` শুধুমাত্র `"AFRIMONEY" || "FLOAT"` চেক করছিল। এখানে `"ORANGE_MONEY"` যোগ না করলে ডেলিভারির পর সেলারদের `netBalance`-এ টাকা জমা হতো না (`COD` ধরে নিত)!
2. **`G2` (সবচেয়ে জরুরি — AfriMoney ওয়ালেট সুরক্ষা):** `disburse/route.ts`-এ আগে শুধু `FLOAT`-এর বকেয়া বাদ দিয়ে `maxAfriMoneyCashIn` হিসাব হতো। এখন `ORANGE_MONEY`-র বকেয়াও বাদ দেওয়া হবে, যাতে ভুলবশত Orange Money অর্ডারের পেআউট AfriMoney ওয়ালেট (`123000258`/`123000261`) থেকে কেটে না যায়।
3. **`G3` (Active Subscription Cache টেবিল):** শুধু `SubscriptionPurchase` নয়, `Subscription`, `HotelSubscription`, ও `RestaurantSubscription` টেবিল এবং `verifySubscriptionPurchaseStatus`-এও `ORANGE_MONEY` ফিল্ড/ব্রাঞ্চ যোগ হবে।
4. **`G4` (১০টি Ad Creation API):** নতুন অ্যাড তৈরির ১০টি Web ও Mobile `POST` রুটে আগে `FLOAT` না হলেই ডিফল্ট `"AFRIMONEY"` সেট হয়ে যেত—সবগুলোতে `"ORANGE_MONEY"` ব্রাঞ্চ যুক্ত করা হবে।
5. **`G5` (Standalone Service Booking):** `/service-book` (`place-service-order`) আগে থেকেই `COD` হার্ডকোডেড (AfriMoney-তেও তাই); কার্ট চেকআউট (`place-order`)-এর সার্ভিস অর্ডারে `ORANGE_MONEY` কাজ করবে।
6. **`G6` (Preprod Self-Transfer ও Cron সুরক্ষা):** `78606638` টেস্ট রিসিভার শুধু `sandbox`-এই কাজ করবে; `production`-এ `fromWallet === toWallet` হলে ব্লক করবে এবং `sandbox`-এ ডেইলি Cron অটো-সুইপ স্কিপ করবে।
7. **`G7` (Serverless ৬০-সেকেন্ড লক ও Amplify ৩০-সেকেন্ড টাইমআউট):** VPN HTTP কলের সময় DB ট্রানজাকশন খুলে না রেখে `<50ms` অ্যাটমিক DB রিজার্ভেশন + `65s` টাইমস্ট্যাম্প চেক থাকবে, এবং প্রতি কলে সর্বোচ্চ ১টি বাকেট (`PRIVATE` বা `DELIVERY`) সুইপ হবে যাতে ৬০ সেকেন্ড `sleep` করে Amplify টাইমআউট না হয়।
8. **`G8` (`OUV` বনাম `SLE` কারেন্সি):** Sandbox-এ WebPay-তে `OUV` ও Production-এ `SLE` যাবে, আর লেজারে `1:1` অ্যামাউন্ট ও `PaymentLog.currency` সেভ থাকবে।
9. **`G9` (`agentNumber` সাপোর্ট):** সেলার/রাইডার প্রোফাইলে ইতিমধ্যেই থাকা `agentNumber` ও `mobileNumber` অ্যাডমিন ডিসবার্স মডালে দেখানো হবে।
10. **`G10` (অর্ডার ডিটেইলস, Resume Payment ও Excel Export):** কাস্টমার/সেলার/অ্যাডমিন ডিটেইল পেজ, পেন্ডিং অর্ডারে `"Complete Orange Money Payment"` বাটন, ইনভয়েস ও Excel এক্সপোর্টে (`admin-module-export.ts`) `"ORANGE_MONEY"` দেখানো হবে।
11. **`G11` (১৫-মিনিট Subscription Reuse ও Late Webhook):** ১৫ মিনিটের মধ্যে গেটওয়ে বদলালে `SubscriptionPurchase` আপডেট এবং টাইমআউট/ক্যান্সেলের পরে আসা সাকসেস ওয়েবহুকের `LATE_RECOVERY` হ্যান্ডল করা হবে।
12. **`G12` (`amplify.yml` স্পেশাল ক্যারেক্টার সুরক্ষা ও Mobile/DevOps ডক):** `client_secret`/`merchant_key`-এ `$` বা `"` থাকলে যেন `amplify.yml`-এ নষ্ট না হয় তার ব্যবস্থা + Mobile ও DevOps গাইড তৈরি।
13. **`G13` (`x-partnerpin` Query URL সিকিউরিটি):** Cellcube URL-এ থাকা `x-partnerpin` যেন কখনোই Node লগ, `PaymentLog`, বা EC2 Nginx `access.log`-এ সেভ না হয় (`access_log off;` + URL redaction)।


---

## 7. Verified Orange Money WebPay API Specification (From Portal "Getting Started", 18 Dec 2026)

> **Preservation Note:** Added from the official `Orange Money WebPay Dev 1.0` Getting Started documentation without altering Sections 1–6.

### 7.1 Exact Endpoints & Payloads
1. **OAuth2 Access Token:**
   - `POST https://api.orange.com/oauth/v3/token`
   - Headers: `Authorization: Basic <base64(client_id:client_secret)>`, `Content-Type: application/x-www-form-urlencoded`, `Accept: application/json`
   - Body: `grant_type=client_credentials`
   - Response: `{ token_type: "Bearer", access_token, expires_in: "3600" }` (cache for ~55 mins; refresh on expiry/401).

2. **Initialize WebPayment (`POST`):**
   - Sandbox URL: `https://api.orange.com/orange-money-webpay/dev/v1/webpayment`
   - Production URL: Configurable via `ORANGEMONEY_WEBPAY_BASE_URL` (e.g. `https://api.orange.com/orange-money-webpay/sl/v1` — confirmed when SL Production offer is subscribed).
   - Headers: `Authorization: Bearer <access_token>`, `Content-Type: application/json`, `Accept: application/json`
   - Request Body:
     ```json
     {
       "merchant_key": "<wallet_merchant_key>",
       "currency": "OUV",
       "order_id": "<UNIQUE_MAX_30_CHARS>",
       "amount": 1200,
       "return_url": "https://www.meeemsl.com/...",
       "cancel_url": "https://www.meeemsl.com/...",
       "notif_url": "https://www.meeemsl.com/api/webhooks/orangemoney",
       "lang": "en",
       "reference": "MEEEM SL"
     }
     ```
   - Response (`201` / `200`): `{ status: 201, message: "OK", pay_token, payment_url, notif_token }`
   - **Token Expiry:** Default validity is **10 minutes**.

3. **Transaction Notification (`notif_url` Webhook `POST`):**
   - Sent by Orange only on terminal states (`SUCCESS` or `FAILED`):
     ```json
     {
       "status": "SUCCESS",
       "notif_token": "<matches_stored_omNotifToken>",
       "txnid": "MP150709.1341.A00073"
     }
     ```
   - **Verification Rule:** Validate `notif_token` timing-safely against DB `omNotifToken` AND double-check via `POST /transactionstatus`.

4. **Transaction Status Enquiry (`POST`):**
   - Sandbox URL: `https://api.orange.com/orange-money-webpay/dev/v1/transactionstatus`
   - Request Body (all 3 fields must match simultaneously):
     ```json
     {
       "order_id": "<exact_omOrderId>",
       "amount": 1200,
       "pay_token": "<exact_omPayToken>"
     }
     ```
   - Response (`201` / `200`): `{ status: "INITIATED" | "PENDING" | "EXPIRED" | "SUCCESS" | "FAILED", order_id, txnid }`

5. **Sandbox Simulator Login (`https://mpayment.orange-money.com/mpayment-otp/login`):**
   - Login: `7701901211` (Merchant Account Number) / Password: `MerchantWP01211` (channel user ID).
   - Generate OTP using subscriber `7701101211` + PIN `8689`, then enter `7701101211` + OTP on `payment_url` and click `Confirmer`.

### 7.2 Additional Code Gap Found from Getting Started Spec (`G14`)
- **`G14` `[CODE]` `[CRITICAL]` Strict Orange WebPay Field Length & Error Code Rules:**
  - `order_id`: **Strictly max 30 chars** and globally unique (`HTTP 403 / code 1204`: `Order Already exists` — only 1 token per `order_id`). Our generator MUST format `omOrderId` $\le 30$ chars (e.g. `OMO` + compact 18-char ID + 6-char timestamp/rand = 27 chars) — **never** use raw `OM_ORD_<25-char-cuid>` which exceeds 30 chars!
  - `reference`: **Strictly max 30 chars** (e.g. `"MEEEM SL"`).
  - `return_url`, `cancel_url`, `notif_url`: **Strictly max 120 chars** each. Always assert length $\le 120$ before calling `/webpayment` (e.g. `https://www.meeemsl.com/api/webhooks/orangemoney` = 48 chars).
  - `transactionstatus` `NOT FOUND` guard: Always persist the exact `omAmountSent` (same numeric amount sent to `/webpayment`) alongside `omOrderId` and `omPayToken`, because `/transactionstatus` requires all 3 to match simultaneously.
  - Known `403` error codes to surface clearly in `PaymentLog`: `50` (ACL/country), `1201` (forbidden transaction), `1202` (invalid `merchant_key`), `1203` (unauthorized currency `OUV` vs country currency), `1204` (`order_id` already exists).

### 7.3 Exact Swagger Contract Details (`txt/orangemoney/webPayment DEV-Swagger.json`)
- **Base Path:** `https://api.orange.com/orange-money-webpay/dev/v1` (Swagger `2.0`, `info.version: 1.0.0`).
- **OAuth2 Note:** Swagger lists `tokenUrl: https://api.orange.com/oauth/v2/token` while Getting Started uses `https://api.orange.com/oauth/v3/token` — default to `v3` and support override via `ORANGEMONEY_TOKEN_URL` (tested via `/api/orangemoney/test`).
- **Body Formatting:** *"The body of the request should contain only the data without additional characters or newline"* $\rightarrow$ always send compact `JSON.stringify(body)` (no pretty-print).
- **Exact Schema Constraints (`TransactionInitInfo` & `GetTransactionStatusInfo`):**
  - `merchant_key`: `[a-z0-9]{8}` (matches Sandbox key `cf1e07db`).
  - `currency`: `[A-Z]{3}` (`"OUV"` in Sandbox, `"SLE"` in Production).
  - `order_id` & `reference`: pattern `[a-zA-Z0-9\-_\. ]+`, `minLength: 1`, `maxLength: 30`.
  - `amount`: `number` (`float`, dot `.` decimal separator, `minimum: 0.01`).
  - `return_url`, `cancel_url`, `notif_url`: `minLength: 1`, `maxLength: 120`.
  - `lang`: `"en" | "fr"` (Swagger default `"fr"`; always pass `"en"` explicitly).
  - `pay_token`: `[a-z0-9]{64}` (64 chars); `notif_token`: `[a-z0-9]{32}` (32 chars).
  - `TransactionStatusInfo.status` enum: `["NOT FOUND", "INITIATED", "PENDING", "EXPIRED", "SUCCESS", "FAILED"]`.
  - Full error code map (`400` codes `21–26`, `401` codes `40–41`, `403` codes `50, 1201–1204`, `404` `60`, `405` `61`, `406` `62`, `413` `66`, `415` `68`, `500` `1`) to log cleanly in `PaymentLog.gatewayStatusCode`.


---

## 8. Pass-2 Final Cross-Check (Post-Swagger & Getting Started Audit — `G15` to `G20`, 18 Dec 2026)

> **Preservation Note:** All Sections 1–7 above remain 100% untouched. This final pass cross-checked the newly provided `"Getting Started"` doc and `txt/orangemoney/webPayment DEV-Swagger.json` against `place-order`, `checkout-client.tsx`, `afrimoney-reconcile.ts`, `middleware.ts`, `admin/payment-logs`, and `admin/subscriptions`, uncovering **6 final edge-case gaps (`G15`–`G20`)**. With `G1`–`G20` documented, **no known architectural or codebase gaps remain.**

#### G15. `[CODE]` `[CRITICAL]` Webhook Body Has NO `order_id` — Must Index & Match by `omNotifToken` (+ Dynamic `notif_url` Context)
- **Evidence (Getting Started Section 3.3):** Orange's `POST` to `notif_url` sends **only**:
  ```json
  { "status": "SUCCESS", "notif_token": "dd497bda3b250e536186fc0663f32f40", "txnid": "MP150709.1341.A00073" }
  ```
  Notice **`order_id` is NOT included in the webhook JSON body**!
- **Required Fix:**
  1. Add `@@index([omNotifToken])` on `Order`, `FoodOrder`, `HotelBooking`, `SellerAd`, and `SubscriptionPurchase` so `/api/webhooks/orangemoney` locates the exact record in $O(1)$ via `omNotifToken === body.notif_token`.
  2. Since Getting Started Section 3.1.2 confirms dynamic URL query parameters are supported on `notif_url` (up to 120 chars), also pass compact context `?t=ord|food|htl|ad|sub&id=<entityId>` on `notif_url` (e.g. `https://www.meeemsl.com/api/webhooks/orangemoney?t=ord&id=<25c>` = 88 chars $\le 120$), **still enforcing** strict timing-safe `notif_token === record.omNotifToken` **plus** server-to-server `POST /transactionstatus` verification before crediting!
  3. Never return `omNotifToken` to frontend/mobile clients (`omNotifToken` is server-only).

#### G16. `[CODE]` Public Middleware-Safe `return_url` & `cancel_url` Landing Pages (Web + Mobile WebView Safe, $\le 120$ Chars)
- **Evidence (`src/middleware.ts` lines 390–409):** NextAuth middleware intercepts `/customer/:path*` and `/*-seller/:path*` and redirects unauthenticated browser requests to `/login`. A Mobile App In-App WebView (which authenticates APIs via Bearer JWT, not browser cookies) redirected by Orange to `/customer/...` or `/product-seller/...` would get trapped on a Web login screen!
- **Required Fix:**
  - Create lightweight public routes `/payment/orangemoney/return?t=ord|food|htl|ad|sub&id=<id>` and `/payment/orangemoney/cancel?t=...&id=<id>` (outside middleware's protected prefixes; total URL length $\approx 82$ chars, well under Swagger's `120`-char `maxLength`).
  - On **Mobile WebView**: app detects `/payment/orangemoney/return` or `/payment/orangemoney/cancel` URL navigation cleanly and calls `verify-payment`.
  - On **Web Browser**: page triggers status check and either routes/notifies the user back to `/order-success` / dashboard or closes the popup tab while the parent tab's poller completes checkout.

#### G17. `[CODE]` Cart Preservation, `checkout-client.tsx` Premature Redirect Guard & `model Payment` Table Sync
- **Evidence (`place-order/route.ts` lines 761–779, `checkout-client.tsx` lines 452–513, `afrimoney-reconcile.ts` lines 152–200):**
  1. `place-order/route.ts` writes a row in `model Payment` (`prisma.payment.create`) and preserves `CartItem` rows for prepaid methods until payment completes.
  2. `checkout-client.tsx` falls through to `clearCart(); router.push("/order-success?...")` at line 511 unless caught by an explicit gateway waiting branch.
  3. `reconcileOrderPayment` writes `OrderItemStatusHistory` and updates `prisma.payment` using a `method === "FLOAT"` vs AfriMoney ternary.
- **Required Fix:**
  1. In Web & Mobile `place-order`, store `gatewayReferenceId: omOrderId` in `prisma.payment.create` and keep `CartItem` untouched until `reconcileOrderPayment` confirms `COMPLETED`.
  2. In `checkout-client.tsx`, add the dedicated `paymentMethod === "ORANGE_MONEY"` waiting/polling state before line 511 (opening `omPaymentUrl` in a new tab like Float, without clearing cart until `verify-payment` returns `COMPLETED`).
  3. In `reconcileOrderPayment`, record `"Orange Money payment verified: <txnid || omOrderId>"` in `OrderItemStatusHistory` and `Payment.gatewayReferenceId`.

#### G18. `[CODE]` 10-Minute `pay_token` Expiry, `403 / 1204` (`Order Already exists`) Retry & Multi-Attempt Safety
- **Evidence (Getting Started Sections 4 & 7):** `pay_token` expires after **10 minutes** (`EXPIRED`), and reusing an `order_id` throws `HTTP 403 / code 1204`.
- **Required Fix:** When a user clicks **"Pay Again / Resume Orange Money"** on a `PENDING` entity:
  1. First call `POST /transactionstatus` for existing `(omOrderId, amount, omPayToken)`. If `"SUCCESS"`, complete immediately. If `"INITIATED"` or `"PENDING"` and `< 9 minutes` old, reuse existing `omPaymentUrl`.
  2. Only if `"EXPIRED"`, `"FAILED"`, `"NOT FOUND"`, or `>= 9 minutes` old, generate a new unique `omOrderId` ($\le 30$ chars with attempt counter/suffix) and update `omOrderId`, `omPayToken`, `omNotifToken`, `omPaymentUrl` (logging previous attempt refs in `PaymentLog` so even a delayed notification from an older tab can still be traced and verified via `/transactionstatus`).

#### G19. `[CODE]` Throttled Real-Time `POST /transactionstatus` in `verify-payment` (Localhost & Missed-Webhook Resilient)
- **Evidence (Getting Started Section 4):** Unlike AfriMoney (where `FTXNENQ` fails before callback), Orange's `POST /transactionstatus` works immediately after `/webpayment` (`201`) using `(order_id, amount, pay_token)` — meaning status verification works even on `localhost` or if `notif_url` delivery is delayed.
- **Required Fix:** In `verify-payment` routes for `ORANGE_MONEY`, query DB first; if still `PENDING` and last live `/transactionstatus` poll was `>= 8 seconds` ago (or `?recheck=true`), call `POST /transactionstatus` and reconcile on `"SUCCESS"` or terminal `"FAILED"` / `"EXPIRED"`.

#### G20. `[CODE]` Admin Payment Logs Filter Aliases & Admin Subscriptions Enrichment
- **Evidence (`src/app/api/admin/payment-logs/route.ts` lines 14–28 & 271; `src/app/api/admin/subscriptions/route.ts` lines 350–364):**
  - `GATEWAY_FILTER_ALIASES` maps `FLOT`, `AFRI_MONEY`, etc., and CSV export headers list Float/Afri columns; `admin/subscriptions/route.ts` enriches `afriTxnId` & `flotOrderId` from `matchedPurchase`.
- **Required Fix:** Add `ORANGEMONEY` / `ORANGE` / `OM` $\rightarrow$ `"ORANGE_MONEY"` in `GATEWAY_FILTER_ALIASES`, include `omOrderId` / `omTxnId` in Payment Logs CSV export, and enrich `omOrderId`, `omTxnId`, `omPaymentUrl` in `src/app/api/admin/subscriptions/route.ts`.

---

### 8.1 বাংলায় ফাইনাল ক্রস-চেক সারসংক্ষেপ (`G15`–`G20`)
নতুন পাওয়া `"Getting Started"` এবং `webPayment DEV-Swagger.json` দিয়ে দ্বিতীয় দফা ক্রস-চেকে আরও **৬টি সূক্ষ্ম ও অত্যন্ত গুরুত্বপূর্ণ পয়েন্ট (`G15`–`G20`)** প্ল্যানে যোগ করা হয়েছে:
1. **`G15` (Webhook-এ `order_id` থাকে না!):** Orange-এর `notif_url` ওয়েবহুকে শুধু `{ status, notif_token, txnid }` আসে—কোনো `order_id` থাকে না! তাই সব টেবিলে `omNotifToken` ইনডেক্স থাকবে (`notif_token` কখনই ফ্রন্টএন্ডে পাঠানো হবে না) + ডায়নামিক `?t=...&id=...` ও `/transactionstatus` ভেরিফিকেশন থাকবে।
2. **`G16` (Mobile WebView ও Web Return URL):** `middleware.ts`-এর লগইন রিডাইরেক্ট এড়াতে পাবলিক `/payment/orangemoney/return` ও `/payment/orangemoney/cancel` ($\le 120$ অক্ষর) ল্যান্ডিং রুট থাকবে, যা Web ও Mobile WebView দুই জায়গাতেই নির্বিঘ্নে কাজ করবে।
3. **`G17` (Cart সুরক্ষা ও `Payment` টেবিল):** পেমেন্ট কমপ্লিট না হওয়া পর্যন্ত কাস্টমারের কার্ট ক্লিয়ার হবে না এবং `Payment` ও `OrderItemStatusHistory` টেবিলে Orange Money রেফারেন্স আপডেট হবে।
4. **`G18` (১০-মিনিট টোকেন মেয়াদ ও Retry):** ৯ মিনিটের মধ্যে হলে আগের `omPaymentUrl` রিইউজ হবে, আর `EXPIRED`/`FAILED` হলে নতুন ইউনিক `omOrderId` ($\le 30$ অক্ষর) তৈরি হবে যাতে `403 / 1204` এরর না আসে।
5. **`G19` (Real-Time `/transactionstatus` পোলিং):** ৮ সেকেন্ড থ্রটলিংসহ সরাসরি `/transactionstatus` চেক থাকবে, ফলে লোকালহোস্টে বা ওয়েবহুক মিস হলেও পেমেন্ট সাথে সাথে ভেরিফাই হবে।
6. **`G20` (Admin Payment Logs ও Subscriptions API):** অ্যাডমিন লগ ফিল্টার, CSV এক্সপোর্ট ও সাবস্ক্রিপশন লিস্টে `omOrderId` / `omTxnId` যুক্ত থাকবে।


---

## 9. Sync Check Update (21 Dec 2026 — Matching Latest `Afri Wallet Transfers` Upgrade: `G21`)

> **Preservation Note:** Appended after checking latest workspace updates (`src/lib/afrimoney-wallet-statement.ts` + `splits/route.ts` + `admin-platform-splits-panel.tsx`) without removing anything above.

#### G21. `[CODE]` Dedicated Orange Money 4-Wallet Statement & Reconciliation Engine (`src/lib/orangemoney-wallet-statement.ts`)
- **Evidence Found (21 Dec 2026 Workspace Sync):** `Afri Wallet Transfers` now includes a full **4-Wallet Statement & Reconciliation** engine in [`src/lib/afrimoney-wallet-statement.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/afrimoney-wallet-statement.ts) wired into [`src/app/api/admin/payouts/splits/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/splits/route.ts) and [`src/components/admin/admin-platform-splits-panel.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/admin/admin-platform-splits-panel.tsx).
- **Required Fix (Keep AfriMoney Untouched):**
  - Build a dedicated, independent `src/lib/orangemoney-wallet-statement.ts` returning the exact same `WalletStatementResponse` shape for `ORANGE_MONEY` inflows (`Order`, `FoodOrder`, `HotelBooking`, `SellerAd`, `SubscriptionPurchase`), internal Cellcube `P2P` sweeps (`C2C_SWEEP` / `C2C_TEST`), and `ORANGE_MONEY` / `ORANGE_MONEY_P2P` payout outflows.
  - Wire `splits/route.ts` to call `orangemoney-wallet-statement.ts` when `gateway=ORANGE_MONEY` (keeping `afrimoney-wallet-statement.ts` 100% untouched for `AFRIMONEY`), so the dedicated **`Orange Wallet Transfers`** page (`/admin/payouts/orange-wallet-transfers`) has complete feature parity with **`Afri Wallet Transfers`**.
