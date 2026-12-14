# MEEEM 4-Account Payment Split & Multi-Wallet Implementation Plan

**Scope:** AfriMoney (4 Dedicated Merchant Wallets), Float (Single Merchant Account + Logical 4-Bucket Split), and Cash on Delivery (COD + Logical 4-Bucket Split)  
**Target Sectors:** Products & Services (`Order` / `OrderItem`), Hotels (`HotelBooking`), Food (`FoodOrder`), Delivery Riders (`RiderDeliveryAssignment`), Seller Subscriptions (`SubscriptionPurchase`), and Ads (`SellerAd`)  
**Execution Order:** Phase 2 (AfriMoney Production & API Confirmations — *in progress*) $\rightarrow$ Phase 1 (Code & DB) $\rightarrow$ Phase 3 (DevOps Bridge Cutover & Small-Amount Live Verification)  
**Current Status:** ✅ **Phase 1A & Phase 1B (~100%) Code & Schema Implemented (12 Dec 2026) — Ready for Phase 3 Live Cutover & Cron Setup**
- ✅ **Phase 1A & Phase 1B Completed in Codebase:**
  - Multi-wallet AfriMoney config (`MAIN` `123000258`, `PRIVATE` `123000259`, `GENERAL` `123000260`, `DELIVERY` `123000261`) with single Production OAuth Consumer Key/Secret, static `PROVIDER: 101`, `PAYID: 12`, `CURRENCY: 101`, `bearerCode: USSD`, `/c2cnew/1.0`, `/CashIn/1.0`, and placeholder-safe env cleanup ([`src/lib/afrimoney.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/afrimoney.ts)).
  - Prisma schema models/enums/columns added (`PlatformAccountBucket`, `PlatformSplitLedger`, `PlatformWalletSweepBatch`, `afriMerchantWallet`, `accountBucket`, `payoutChannel`, `sourceBucket`, `sourceWallet`).
  - Web & Mobile checkout/booking routes routed to `MAIN`; Seller Ads & Subscriptions routed to `GENERAL`; Float checkout/revenue stamped logically with matching buckets.
  - Public HTTPS Callback hardened (`https://www.meeemsl.com/api/afrimoney/callback`, timing-safe `X-Callback-Secret` / `AFRIMONEY_CALLBACK_HEADER_NAME` / `Authorization: Bearer` / optional `X-Bridge-Callback`, no `X-Bridge-Key` requirement on callbacks, no secret/URL logging, Status API verification with 1.2s retry, `transaction_id` idempotency, Format B fallback) and background polling slowed from `3s` to `10s` (`maxAttempts: 30`) while gating blind `FTXNENQ` spam ([`src/app/api/afrimoney/callback/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/afrimoney/callback/route.ts), [`src/lib/afrimoney-reconcile.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/afrimoney-reconcile.ts), [`src/components/payments/afrimoney-polling.ts`](file:///f:/react/meeem/multi-vendor-seller/src/components/payments/afrimoney-polling.ts)).
  - Unified 4-Bucket Split Ledger Engine ([`src/lib/platform-split-ledger.ts`](file:///f:/react/meeem/multi-vendor-seller/src/lib/platform-split-ledger.ts)) hooked into Product/Service delivery, Restaurant delivery (`D2`), Hotel booking & cancellation, Seller Ads, Subscriptions & Apple IAP, and Returns/Exchanges (`D1` coupon absorption, `D3` `COD_TEST_ONLY`).
  - **Phase 1B Live `C2C_API` & `CashIn/1.0` + `USERINFOREQ` + `RBEREQ` Implemented:**
    - Live `POST /c2cnew/1.0` (`MAIN -> PRIVATE` & `DELIVERY`) wired into [`src/app/api/admin/payouts/sweep/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/sweep/route.ts) with `PENDING` batch reservation + `Status Enquiry` recovery on timeouts (`isAmbiguous`) and Admin UI toggle (`Live C2C API Transfer` vs `Manual Reference`).
    - Live `POST /CashIn/1.0` + `USERINFOREQ` subscriber verification (`GET ?action=verify_subscriber`) wired into [`src/app/api/admin/payouts/disburse/route.ts`](file:///f:/react/meeem/multi-vendor-seller/src/app/api/admin/payouts/disburse/route.ts) and [`src/components/admin/admin-disburse-modal.tsx`](file:///f:/react/meeem/multi-vendor-seller/src/components/admin/admin-disburse-modal.tsx) with atomic `CASHIN_PENDING` balance reservation (prevents double-payouts) alongside full manual `Bank Transfer`, `Orange Money`, `FLOAT_MANUAL`, and `AFRIMONEY_MANUAL` support (`D5`).
    - `amplify.yml` & `env.template` updated with all 4-wallet, callback, and Phase 1B variables; `/api/afrimoney/test` supports `?wallet=`, `?action=balance`, and `?action=user_info`.
- ⏳ **Phase 3 Cutover Inputs Pending:**
  - Receiving `AFRIMONEY_MAIN_PIN` (`123000258` MPIN) and `AFRIMONEY_DELIVERY_PIN` (`123000261` MPIN) from AfriMoney (plus confirming whether `123000259` / `123000261` use `mobileNumber` or `userCode` in `c2cnew/1.0`, and sharing the static `AFRIMONEY_CALLBACK_SECRET` with AfriMoney).
  - DevOps switching EC2 Nginx bridge upstream & `Host` header from `10.28.99.163:8280` to Production `10.28.99.131:8280`.
  - Setting Production env vars in AWS Amplify, running `npx prisma db push` + `/api/admin/payouts/backfill-splits` on Neon, enabling the **Daily Sweep Cron (`GET https://www.meeemsl.com/api/admin/payouts/sweep`)**, and completing the 1 SLE live test.

---

## 1. Executive Overview & Account Architecture

Customers pay **once** at checkout (one PIN prompt for AfriMoney, one Flot checkout link, or one cash collection for COD). Internally, the platform divides money across **4 logical financial buckets** consistently across all payment methods:

| Bucket | AfriMoney Wallet | Purpose | Inflow Trigger | Outflow / Settlement |
| :--- | :--- | :--- | :--- | :--- |
| **`MAIN`** *(Split / Seller Acc)* | **`123000258`** (`MEEM MAIN`) | Receives 100% of customer checkout payments (Products, Services, Hotels, Food). Holds seller net shares in escrow until fulfillment. | Checkout (`ORD`, `FOOD`, `HTL`) via Push USSD | Disbursed to Sellers via Cash In / Bank Payout (`SellerPayoutRequest`); Commission & Product Delivery Fee shares swept/allocated out |
| **`PRIVATE`** *(Commission Acc)* | **`123000259`** (`MEEM PRIVATE`) | Holds platform commission % earned on every fulfilled order/booking (per-seller admin override `commissionRate` or panel base rate fallback). | Calculated at order/settlement; swept from `123000258` on fulfillment | Retained as Platform Commission revenue |
| **`GENERAL`** *(Subscriptions & Ads)* | **`123000260`** (`MEEM GENERAL`) | Direct 100% platform revenue from Seller Subscriptions and Seller Ads. No escrow, no commission split, no rider involvement. | Direct Push USSD checkout (`SUBP`, `SUBH`, `SUBR`, `AD`) | Immediate Platform Revenue |
| **`DELIVERY`** *(Product Delivery Acc)* | **`123000261`** (`MEEM DELIVERY`) | Holds Product delivery fees (`shippingAmount`) collected from customers for platform-rider deliveries (excludes seller self-delivery). | Allocated from `123000258` when Product Rider completes delivery | Disbursed directly to Riders via Cash In / Payout (`sellerSector = "RIDER"`) |

### How Payment Gateways Differ Physically vs. Logically
1. **AfriMoney (`AFRIMONEY`):** Has **4 physical merchant wallets** (`123000258`–`123000261`).
   - Orders/Services/Hotels/Food charge into **`123000258` (`MEEM MAIN`)**.
   - Subscriptions & Ads charge directly into **`123000260` (`MEEM GENERAL`)**.
   - Upon fulfillment, `PRIVATE` (`123000259`) commission and `DELIVERY` (`123000261`) product rider fees are swept/allocated from `MAIN`, and Sellers/Riders are paid via `CashIn/1.0` or bank payout.
2. **Float (`FLOAT`):** Has **1 physical merchant account** (`FLOT_MERCHANT_ID` — per `txt/float/FLOT_TECHNICAL_INTEGRATION_RESPONSE.txt`, Flot API does not support automatic multi-account splitting).
   - Physically, 100% of Orders, Hotels, Food, Ads, and Subscriptions settle into that single Flot account.
   - **Logically in DB**, every Float payment runs through the **exact same 4-Bucket Split Engine** (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`) so Admin/Finance sees exactly how much inside the Float balance belongs to Sellers vs. Commission vs. Subscriptions/Ads vs. Product Riders.
3. **Cash on Delivery (`COD`):** No gateway wallet holds the funds upfront; cash is collected at delivery/stay by the Partner or Platform Rider.
   - **Logically in DB**, every COD transaction runs the **same 4-Bucket Split Calculation**, plus tags who holds the cash (`COD_COLLECTED_BY_RIDER` vs. `COD_COLLECTED_BY_SELLER`) and tracks seller/commission/rider reconciliation cleanly.

---

## 2. Current State vs. What Is Missing

### Already Implemented in Codebase & DB
- **Commission Resolution Priority** (`GlobalSetting` base panel rates `productBaseCommission`, `serviceBaseCommission`, `hotelBaseCommission`, `restaurantBaseCommission` + seller overrides `Seller.commissionRate`, `HotelSeller.commissionRate`, `RestaurantSeller.commissionRate`):
  - Verified in `src/app/api/customer/checkout/place-order/route.ts`, `src/lib/hotel-ledger.ts`, and `src/lib/restaurant-ledger.ts`.
- **Seller & Rider Wallets + Balance Ledgers:**
  - `Seller.netBalance` + `SellerBalanceTransaction` (`src/lib/seller-order-line-settlement.ts`)
  - `HotelSeller.netBalance` + `HotelBalanceTransaction` (`src/lib/hotel-ledger.ts`)
  - `RestaurantSeller.netBalance` + `RestaurantBalanceTransaction` (`src/lib/restaurant-ledger.ts`)
  - `Rider.netBalance` + `RiderDeliveryAssignment` + `RiderBalanceTransaction` (`src/lib/delivery-dispatch.ts`)
  - Unified payout requests (`SellerPayoutRequest`) and Admin disbursement (`src/app/api/admin/payouts/disburse/route.ts`).
- **Existing Documentation in `txt/`:**
  - `txt/SYSTEM_PAYMENT_FLOW_AND_GATEWAY_INTEGRATION_DOC.txt`
  - `txt/BANK_AND_PAYMENT_GATEWAY_REQUIREMENTS_DOC.txt`
  - `txt/float/FLOT_TECHNICAL_INTEGRATION_RESPONSE.txt`
  - `txt/SELLERS_PAYMENT_LEDGER_AND_PAYOUT_IMPLEMENTATION_GUIDE.txt`
  - `txt/RIDER_PAYMENT_LEDGER_AND_PAYOUT_IMPLEMENTATION_GUIDE.txt`

### Gaps Currently Missing (To Be Built in Phase 1)
1. **Single-Wallet AfriMoney Limitation (`src/lib/afrimoney.ts`):**
   - `getAfriMoneyConfig()` currently supports only one wallet (`AFRIMONEY_MERCHANT_MSISDN`). Subscriptions and Ads still charge the same MSISDN as Customer Orders instead of routing to `123000260` (`MEEM GENERAL`).
2. **Missing AfriMoney Sweep (`C2C`), Payout (`CashIn`) & Enquiry APIs:**
   - `src/lib/afrimoney.ts` currently only calls `push-ussd/merchant-payment/v1.0` and `UserInfoJ/1.0` (`FTXNENQ` / `TRANSREQ`).
   - It does **not** implement **`C2C` (Channel-to-Channel)** (needed on `123000258` for internal sweeps to `123000259` & `123000261`), `POST /CashIn/1.0` (needed on **both** `123000258` for Seller payouts and `123000261` for Rider payouts), `USERINFOREQ` (subscriber validation before Cash In), or `RBEREQ` (live merchant wallet balance check).
3. **No DB-Level 4-Bucket Platform Ledger or Receiving Account Mapping:**
   - `prisma/schema.prisma` has no table/fields mapping `MAIN` / `PRIVATE` / `GENERAL` / `DELIVERY` accounts (`123000258`–`123000261`, Flot single merchant account, COD).
   - `model Commission` in `prisma/schema.prisma` is unused (`0` writes anywhere in `src/`).
   - `PaymentLog` does not record `accountBucket` or which `merchantMsisdn` handled an AfriMoney call.
   - No unified 4-bucket breakdown view exists in Admin (`src/app/admin/(dashboard)/payouts/...`) for `AFRIMONEY`, `FLOAT`, and `COD`.
4. **Pending AfriMoney Callback & Polling Fixes (Requested by DevOps):**
   - Frontend pollers (`src/app/checkout/checkout-client.tsx`, etc.) still poll `verify-payment` every 3s for 5 minutes (100+ polls), and `src/lib/afrimoney-reconcile.ts` unconditionally invokes `queryAfriMoneyPaymentStatus` (`FTXNENQ`) on every poll even before a real Mobiquity ID exists (causing repeated `888803: Invalid Ftxn Id` calls).
   - `src/app/api/afrimoney/callback/route.ts` already logs JSON callbacks via `logPaymentEvent`, **but** does not yet read the `?wallet=` query param preserved by the EC2 VPN bridge (`?wallet=123000258` vs `?wallet=123000260`), does not strip `?wallet=`/`?secret=` from empty-body query fallback in `extractCallbackBody`, does not log early-400 non-JSON payloads, and lacks wallet-scoped Format B (`MMTransactionID` + `SenderMSISDN` + `Amount`, without `ftxn_id`) fallback matching.

---

## 3. Step-by-Step Execution Plan

### Phase 1: Codebase & Database Updates *(Execute First)*

#### 1.1 Database Schema Extensions (`prisma/schema.prisma`)
1. Add `PlatformAccountBucket` enum:
   - `MAIN`
   - `PRIVATE`
   - `GENERAL`
   - `DELIVERY`
2. Add `PlatformSplitLedger` model (and activate/link `Commission` if kept, or unify into `PlatformSplitLedger`):
   - Fields: `id`, `bucket` (`PlatformAccountBucket`), `gateway` (`PaymentGateway`: `AFRIMONEY` | `FLOAT` | `COD` | etc.), `sourceType` (`ORDER_ITEM` | `HOTEL_BOOKING` | `FOOD_ORDER` | `SELLER_AD` | `SUBSCRIPTION_PURCHASE`), foreign links (`orderId`, `orderItemId`, `hotelBookingId`, `foodOrderId`, `sellerAdId`, `subscriptionPurchaseId`), `sellerId`/`hotelSellerId`/`restaurantSellerId`/`riderId`, `grossAmount`, `splitAmount`, `commissionRateSnapshot`, `walletAccountNumber` (e.g. `"123000258"`..`"123000261"` / `"FLOAT_SINGLE"` / `"CASH"`), `settlementState` (`PENDING_ESCROW` | `ALLOCATED` | `READY_FOR_SWEEP` | `SWEPT` | `DISBURSED` | `COD_CASH_HELD`), `transferRef` (Cash In `CI...` / bank txn ID), `sweptAt`, `disbursedAt`, `note`, `createdAt`, `updatedAt`.
   - Idempotency constraint (e.g., unique key on `[sourceType, entityId, bucket]`) so retries/duplicate webhooks can never double-count splits.
3. Extend `PaymentLog`:
   - Add `accountBucket PlatformAccountBucket?` and `merchantWallet String?` to track which wallet (`123000258` vs `123000260`, or Float/COD bucket) processed each payment event.
   - Ensure every incoming callback payload on `/api/afrimoney/callback` is persisted as a `PaymentLog` / `AfriMoneyCallbackEvent` row even when unmatched.
4. Add optional `PlatformWalletSetting` or JSON/fields in `GlobalSetting` to store display labels, wallet numbers (`123000258`–`123000261`), and Float/COD bucket rules for Admin UI visibility.

#### 1.2 AfriMoney Multi-Wallet Client & API Expansion (`src/lib/afrimoney.ts`)
1. **Multi-Wallet Config Resolver:**
   - Refactor `getAfriMoneyConfig(walletRole: "MAIN" | "PRIVATE" | "GENERAL" | "DELIVERY" = "MAIN")` to resolve per-wallet credentials with safe defaults:
     - `MAIN`: `AFRIMONEY_MAIN_MSISDN` (fallback `AFRIMONEY_MERCHANT_MSISDN`) + `AFRIMONEY_MAIN_API_KEY` / `AFRIMONEY_MAIN_PIN` (+ optional per-wallet Consumer Key/Secret if AfriMoney provisions separate OAuth apps)
     - `PRIVATE`: `AFRIMONEY_PRIVATE_MSISDN` (`123000259`) — **API key & PIN are strictly optional** per DevOps Correction #5, because `123000259` only receives `C2C` transfers and needs no credentials of its own unless AfriMoney requires them.
     - `GENERAL`: `AFRIMONEY_GENERAL_MSISDN` (`123000260`) + key/PIN
     - `DELIVERY`: `AFRIMONEY_DELIVERY_MSISDN` (`123000261`) + key/PIN
   - Update `initiateAfriMoneyPushUssd(params, config)` callers to explicitly pass the wallet role (`MAIN` vs `GENERAL`).
2. **Add Missing Mobiquity / Production Endpoints:**
   - `initiateAfriMoneyC2CTransfer(params, config)` $\rightarrow$ **`C2C` (Channel-to-Channel)** endpoint (exact Production path & JSON body to be confirmed by AfriMoney) for sweeping `123000258` (`MAIN`) $\rightarrow$ `123000259` (`PRIVATE` Commission) and `123000261` (`DELIVERY`).
   - `initiateAfriMoneyCashIn(params, config)` $\rightarrow$ `POST /CashIn/1.0` (`serviceCode: "CASHIN"`, `bearerCode: "WEBSERVICE"`, `currency: "101"`, unique `externalReferenceId`, `transactor` with wallet MSISDN + `mpin`, `receiver` MSISDN + `productId: "12"`). **⚠ Cross-check note:** these exact field names/endpoint path are NOT present in any `.txt` doc in the repo (only in `txt/afrimoney/Afrimoney Integration Document.pdf`). Re-verify the `CashIn`, `C2C`, `USERINFOREQ` and `RBEREQ` payloads against AfriMoney's Production specification before coding (see Gap G1 in Section 4). Per AfriMoney & DevOps, `CashIn` must be enabled on **both** `123000258` (Seller payouts) and `123000261` (Rider payouts) for Merchant $\rightarrow$ Personal Subscriber payouts only.
   - `queryAfriMoneyUserInfo(msisdn, userRole, config)` $\rightarrow$ `POST /UserInfoJ/1.0` (`TYPE: "USERINFOREQ"`, `LEVEL: "HIGH"`, `INPUTTYPE: "MSISDN"`) to verify Seller/Rider AfriMoney numbers are active before sending Cash In.
   - `queryAfriMoneyMerchantBalance(walletRole)` $\rightarrow$ `POST /UserInfoJ/1.0` (`TYPE: "RBEREQ"`) so Admin can inspect live balances for credentialed wallets (`123000258`, `123000260`, `123000261`, and `123000259` **only if** AfriMoney issues credentials for it; otherwise `123000259` displays ledger-swept balance without error).
3. **Callback & Polling Reliability Fixes (Updated per Latest DevOps Architecture):**
   - Stop calling `queryAfriMoneyPaymentStatus` (`FTXNENQ`) on every 3-second silent poll when only `afriFtxnId` (`ORD...`) exists and no AfriMoney `MP...` ID has arrived. Make silent background polling read DB state (updated by callback) and execute `TRANSREQ`/`FTXNENQ` only as a backup when triggered via `?recheck=true` or when a real AfriMoney ID is stored; slow silent client polling cadence appropriately.
   - Update `src/app/api/afrimoney/callback/route.ts`:
     - **Validation (NO `X-Bridge-Key` & NO `?secret=` from AfriMoney):** Since AfriMoney rejects query parameters on callback URLs and sends to plain `http://172.31.22.33:8080/`, verify the Nginx-injected **`X-Bridge-Callback`** header (`AFRIMONEY_BRIDGE_CALLBACK_SECRET`, paired with Nginx's 4-IP tunnel allow-list) and **do not** require `?secret=` or `X-Bridge-Key`.
     - **Treat Callback as Notification + Verify via Status API:** When a callback arrives claiming success, confirm the transaction via AfriMoney's status API (`TRANSREQ` using callback `transaction_id` / `FTXNENQ`) using the matching wallet config before crediting/splitting (if `UserInfoJ` is temporarily unreachable, log and defer to `?recheck=true` / retry rather than rejecting `200`).
     - **Idempotent Keyed on `transaction_id`:** Enforce strict idempotency on AfriMoney `transaction_id` (`MP...`) as well as `orderId`/`entityId` so repeated callbacks never double-credit or double-split.
     - **Identify Wallet from Payload (with Optional `?wallet=` Fallback):** Because AfriMoney rejects `?wallet=123000258` in whitelisted URLs, identify `MAIN` (`123000258`) vs `GENERAL` (`123000260`) from payload reference prefixes (`ORD/FOOD/HTL` = `MAIN`, `AD/SUBP/SUBH/SUBR` = `GENERAL`) and `MMTransactionID` DB matching across entities (keeping optional `?wallet=` check first if DevOps ever rewrites per-port/header). Log invalid early-400 bodies safely.
     - **Never Log Secret or Full URL:** Never log `secret`, `X-Bridge-Callback`, or the full `request.url` in `console.log` or `PaymentLog`. Accept `"SUCCESSFUL"`/`"OK"` variants in `parseAfriMoneyStatusString`.

#### 1.3 Route Collection Calls to the Correct Wallet
- **Use `MAIN` (`123000258`):**
  - `src/app/api/customer/checkout/place-order/route.ts` & `src/app/mobileapi/customer/checkout/place-order/route.ts`
  - `src/app/api/customer/foods/orders/route.ts` & `src/app/mobileapi/customer/foods/orders/route.ts`
  - `src/app/api/hotels/rooms/[id]/book/route.ts` & `src/app/mobileapi/customer/hotels/rooms/[id]/book/route.ts`
- **Use `GENERAL` (`123000260`):**
  - `src/lib/ad-payment.ts` (Web & Mobile Seller Ads)
  - `src/lib/subscriptions.ts` (Web & Mobile Subscriptions across Product/Service, Hotel, Restaurant)

#### 1.4 Unified 4-Bucket Split Engine (`src/lib/platform-split-ledger.ts`)
Create a central idempotent split service invoked on fulfillment/confirmation across **ALL gateways (`AFRIMONEY`, `FLOAT`, `COD`)**:
- **Product / Service Line Delivered (`src/lib/seller-order-line-settlement.ts` & `src/lib/delivery-dispatch.ts`):**
  - `MAIN` = Seller net credit (`lineIncl - commissionAmount` + shipping if `isSelfDelivery`)
  - `PRIVATE` = `commissionAmount` (with `commissionRateSnapshot`)
  - `DELIVERY` = `shippingAmount` (for Product orders fulfilled by Platform Rider — NOT self-delivery and NOT Services)
- **Hotel Booking Confirmed (`src/lib/hotel-ledger.ts`):**
  - `MAIN` = `sellerNetPayout`
  - `PRIVATE` = `commissionAmount`
  - *(Note: On cancellation via `debitHotelSellerForCancellation`, also create matching reversal/cancelled split ledger adjustments.)*
- **Food Order Delivered (`src/lib/restaurant-ledger.ts`):**
  - `MAIN` = `sellerNetPayout`
  - `PRIVATE` = `commissionAmount`
- **Seller Subscriptions & Ads Paid (`src/lib/subscriptions.ts`, `src/lib/ad-payment.ts`, webhooks/callbacks):**
  - `GENERAL` = `paidPrice` / `payableAmount` (100% direct revenue)
- **Gateway Handling Consistency:**
  - `AFRIMONEY`: assigns `walletAccountNumber` to `123000258` / `123000259` / `123000260` / `123000261`.
  - `FLOAT`: assigns `walletAccountNumber` to `FLOAT_SINGLE` (physical single Flot merchant account) with identical `bucket` split rows (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`) so reporting & reconciliation match AfriMoney identically.
  - `COD`: calculates the exact same `MAIN`, `PRIVATE`, `DELIVERY` splits and tags `settlementState = "COD_CASH_HELD"` (for partner-collected cash) or `ALLOCATED` / `YET_TO_PAY` (for rider-collected product COD owed to platform/seller).

#### 1.5 Admin 4-Account Dashboard, Sweep & Cash-In Payout Integration
- Upgrade Admin Payouts / Finance (`src/app/admin/(dashboard)/payouts/...`, `src/app/api/admin/payouts/...`):
  - **4-Bucket Overview Cards** (`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`) filterable by Gateway (`ALL` | `AFRIMONEY` | `FLOAT` | `COD`) and Date Range.
  - **AfriMoney Live Wallet Panel:** Query real-time AfriMoney balances (`RBEREQ`) for `123000258`, `123000260`, `123000261` (and `123000259` only if credentials exist; otherwise show C2C ledger total), plus `USERINFOREQ` validation on recipient Seller/Rider mobile numbers.
  - **Disbursement & Sweep Actions:**
    - In `src/app/api/admin/payouts/disburse/route.ts`, add optional AfriMoney `CashIn/1.0` automated payout execution (using `123000261` for `RIDER` and `123000258` for `SELLER` payouts, auto-recording the returned `CI...` reference in `payoutReference` & `PlatformSplitLedger`) alongside manual Bank/Orange Money/Float/COD disbursement entry.
    - Admin action to sweep/reconcile allocated `PRIVATE` (Commission) and `DELIVERY` balances from `MAIN` (automatically via AfriMoney transfer if permitted by AfriMoney in Phase 2, or tracked via manual transfer reference for Float/manual AfriMoney transfers).

---

### Phase 2: AfriMoney Team Response & Configuration *(Sent / Awaiting Reply — Plan ON HOLD Until Answered)*

The updated message below incorporates **DevOps's 5 corrections** (VPN tunnel callbacks with `?wallet=` query tags, Production host/port confirmation, Cash In on both `123000258` & `123000261`, `123000259` C2C-only setup, secure credential delivery + key rotation, and a small-amount initial test):

```text
Thank you, that makes the flow clear:
- 123000258 (MEEM MAIN) & 123000260 (MEEM GENERAL): Merchant Payment (Push USSD) + User Info
- 123000258 -> 123000259 (Commission) & 123000261 (Delivery): C2C (Channel-to-Channel) API
- 123000258 -> Sellers & 123000261 -> Riders personal AfriMoney wallets: Cash In API

To finalize configuration and start testing, please assist with the following:

1. Permissions & API Docs Needed:
- Please enable C2C on 123000258 (MEEM MAIN) and share the C2C API documentation (endpoint path, headers, and sample request/response JSON).
- Please ensure Cash In is enabled on BOTH 123000258 (for Seller payouts) AND 123000261 (for Rider payouts), and share the exact Cash In request/response payload + confirm if balance enquiry (RBEREQ) is enabled under User Info.
- Note on 123000259 (MEEM PRIVATE): Since this wallet only receives internal C2C transfers from 123000258, it does not need callbacks or separate Push USSD / API credentials unless required on your side.

2. Production Environment & Bridge Cutover:
- Your earlier message mentioned production access (and production ports on 8280), while our bridge is currently pointed to UAT. Please confirm the exact Production base URL/IPs and port (8280) so our DevOps team can switch the VPN bridge over to Production immediately.

3. VPN Callback URLs to Whitelist:
- All traffic between our servers runs inside the IPSec VPN tunnel (10.28.x.x -> our tunnel listener). Please whitelist these exact VPN callback URLs:
  • For 123000258 (MEEM MAIN): http://172.31.22.33:8080/?wallet=123000258&secret=<callback_secret>
  • For 123000260 (MEEM GENERAL): http://172.31.22.33:8080/?wallet=123000260&secret=<callback_secret>
  (Note: Use plain HTTP on 172.31.22.33:8080 inside the tunnel, with query parameters in this exact order. If your system does not support query parameters on callback URLs, please whitelist http://172.31.22.33:8080/ for both and let us know.)

4. Secure Credential Handoff (No Email/Chat Secrets):
- Please do NOT send API keys, MPINs, or OAuth consumer secrets in plain email or chat. Kindly share them via a password manager / encrypted link or a quick call, and please rotate any keys/secrets previously shared in chats.

5. Initial Small-Amount Production Test:
- Once the production endpoints, credentials, and VPN callbacks are configured, we would like to schedule a first live production test with a very small amount (e.g., NLe 1) to verify checkout, callback delivery, C2C split, and Cash In end-to-end.
```

---

### Phase 3: DevOps Setup, Daily Sweep Cron & Live Verification *(Cutover Ready)*

1. **AWS EC2 Nginx Bridge Updates (DevOps):**
   - Outbound proxying: `/afrimoney/` already strips prefix and forwards **all paths** (`/token`, `/push-ussd/...`, `/UserInfoJ/1.0`, `POST /CashIn/1.0`, and `POST /c2cnew/1.0`).
   - Switch upstream & `Host` header from UAT `10.28.99.163:8280` to Production **`10.28.99.131:8280`** (per Wael's confirmation: *"host Ip change and will be .131. Same Ports too"*), after taking a config backup + running `nginx -t` and reloading Nginx.
   - Inbound callback: AfriMoney confirmed callbacks are sent over the **public internet** with a static secret header directly to **`https://www.meeemsl.com/api/afrimoney/callback`** (no EC2 port `8080` change needed unless AfriMoney explicitly requires an IP).
2. **AWS Amplify Environment Variables & Secret Hygiene:**
   - Ensure `amplify.yml` writes all `AFRIMONEY_*` variables into `.env` (already updated).
   - Set in Amplify Console:
     - `AFRIMONEY_BRIDGE_URL=https://afrimoney.meeemsl.com/afrimoney`
     - `AFRIMONEY_BRIDGE_KEY=<EC2 .bridge-key>`
     - `AFRIMONEY_CONSUMER_KEY` & `AFRIMONEY_CONSUMER_SECRET`
     - `AFRIMONEY_MAIN_MSISDN=123000258`, `AFRIMONEY_MAIN_API_KEY`, `AFRIMONEY_MAIN_PIN` *(needed for `C2C`, `CashIn`, `RBEREQ`)*
     - `AFRIMONEY_GENERAL_MSISDN=123000260`, `AFRIMONEY_GENERAL_API_KEY` *(optional `AFRIMONEY_GENERAL_PIN` for `RBEREQ`)*
     - `AFRIMONEY_DELIVERY_MSISDN=123000261`, `AFRIMONEY_DELIVERY_PIN` *(needed for Rider `CashIn`, `RBEREQ`)*
     - `AFRIMONEY_PRIVATE_MSISDN=123000259` *(optional `AFRIMONEY_PRIVATE_USER_CODE` / `AFRIMONEY_DELIVERY_USER_CODE` if `c2cnew/1.0` expects `userCode`)*
     - `AFRIMONEY_CURRENCY=101`, `AFRIMONEY_PROVIDER=101`, `AFRIMONEY_PAYID=12`, `AFRIMONEY_BEARER_CODE=USSD`, `AFRIMONEY_C2C_PATH=/c2cnew/1.0`, `AFRIMONEY_CASHIN_PATH=/CashIn/1.0`
     - `AFRIMONEY_CALLBACK_SECRET=<shared static secret matching AfriMoney>` (plus optional `AFRIMONEY_CALLBACK_HEADER_NAME` if custom header), `AFRIMONEY_CALLBACK_VERIFY_STATUS=true`, `AFRIMONEY_CALLBACK_STRICT_VERIFY=true`, `AFRIMONEY_REQUIRE_CALLBACK_KEY=false`
     - `CRON_SECRET=<existing or strong random secret>`
   - Security note: Because Production OAuth / wallet keys were pasted in WhatsApp during onboarding, request rotation before/after initial testing if policy requires.
3. **Database Migration & Historical Backfill:**
   - Run `npx prisma db push` (or `prisma migrate deploy`) against live Neon DB and deploy the codebase to Amplify.
   - Once logged in as Admin, run **Backfill History** from Admin Payouts $\rightarrow$ `4-Wallet Splits & Sweeps` (`POST /api/admin/payouts/backfill-splits`) once to populate historical fulfilled splits idempotently.
4. **Daily Sweep Cron Job Setup (`D4` — EC2 Crontab or AWS EventBridge):**
   - **Endpoint:** `GET https://www.meeemsl.com/api/admin/payouts/sweep`
   - **Required Header:** `Authorization: Bearer <CRON_SECRET>`
   - **Recommended Schedule:** Once daily (e.g., `0 2 * * *` UTC = 2:00 AM GMT/SL time, so all delivered orders from the day batch cleanly into `PRIVATE` and `DELIVERY`).
   - **EC2 Crontab example (on DevOps EC2 instance):**
     ```bash
     0 2 * * * curl -fsS -H "Authorization: Bearer <CRON_SECRET>" https://www.meeemsl.com/api/admin/payouts/sweep >> /var/log/meeem-daily-sweep.log 2>&1
     ```
   - **AWS EventBridge Scheduler alternative:** Target `HTTPS` API Destination `GET https://www.meeemsl.com/api/admin/payouts/sweep` with `Authorization: Bearer <CRON_SECRET>` on `cron(0 2 * * ? *)`.
5. **End-to-End Verification Checklist (Starting with 1 SLE Production Test):**
   - **Bridge & Auth Check:** `GET https://www.meeemsl.com/api/afrimoney/test?wallet=MAIN` (as Admin) $\rightarrow$ verifies `10.28.99.131:8280`, OAuth token, `c2cReady`, `cashInReady`, `hasCallbackSecret`, and `?wallet=MAIN&action=balance` (`RBEREQ`) / `?action=user_info&msisdn=<test_phone>` (`USERINFOREQ`).
   - **AfriMoney Product Order (1 SLE):** Pays into `123000258` $\rightarrow$ Callback hits `https://www.meeemsl.com/api/afrimoney/callback` with static secret header & marks order `COMPLETED` $\rightarrow$ Rider delivers with OTP $\rightarrow$ Split Ledger records `MAIN` (Seller Net), `PRIVATE` (Commission %), `DELIVERY` (Rider Fee) $\rightarrow$ Test `Sweep Now` (`Live C2C API Transfer`: `123000258 -> 123000259 & 123000261`, verify `PP...` receipt) + `CashIn/1.0` payouts (`123000261 -> Rider` & `123000258 -> Seller`, verify `CI...` receipt).
   - **AfriMoney Hotel / Food / Service Order:** Pays into `123000258` $\rightarrow$ Fulfillment splits into `MAIN` (Seller Net) + `PRIVATE` (Commission %) + Food `deliveryFee > 0` $\rightarrow$ `DELIVERY`.
   - **AfriMoney Subscription / Ad (1 SLE):** Charges directly into `123000260` (`MEEM GENERAL`) $\rightarrow$ Callback verifies via `GENERAL` wallet & Split Ledger records 100% under `GENERAL`.
   - **Float Payment (Order + Sub/Ad):** Charges single Flot merchant account $\rightarrow$ Split Ledger identically divides `MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY` in Admin Finance UI.
   - **COD Order (Test-Only):** Records `MAIN`, `PRIVATE`, `DELIVERY` splits with `COD_TEST_ONLY`.


---

## 4. Cross-Check Review — Gaps Added (9 Dec 2026)

> The original plan above (Sections 1–3) is kept as-is. This section lists the gaps found while cross-checking the plan against the codebase. Each gap is marked **[CODE]** (fix in Phase 1), **[DECISION]** (client/business must decide before coding), or **[AFRI]** / **[DEVOPS]** (add to Phase 2 / Phase 3).

### 4.1 Verification Results of Plan Claims

| Plan claim | Result | Evidence |
| :--- | :--- | :--- |
| Only one AfriMoney wallet supported | ✅ Correct | `src/lib/afrimoney.ts` `getAfriMoneyConfig()` reads only `AFRIMONEY_MERCHANT_MSISDN` (default `123000306`) |
| CashIn / USERINFOREQ / RBEREQ not implemented | ✅ Correct | No match for `CashIn`, `USERINFOREQ`, `RBEREQ` anywhere in `src/lib/` |
| `Commission` model unused | ✅ Correct | No `prisma.commission` / `tx.commission` calls in `src/` |
| Subscriptions & Ads use the same wallet as Orders | ✅ Correct | `src/lib/subscriptions.ts` and `src/lib/ad-payment.ts` call `initiateAfriMoneyPushUssd(...)` without a wallet-specific config |
| Commission priority = seller override → panel base → `baseCommission` → 10 | ✅ Correct | `place-order/route.ts` `resolveCommissionRates`, `hotel-ledger.ts`, `restaurant-ledger.ts` |
| CashIn payload field names | ⚠ Unverified | Not in any repo `.txt`; only in the AfriMoney PDF — see G1 |

### 4.2 Gaps Found

#### G1. [AFRI] [CODE] C2C, CashIn, UserInfo & Balance payloads/access must be finalized before coding
- **Confirmed by AfriMoney (9 Dec 2026):**
  - No checkout auto-split API; full customer payment goes to `123000258` (`MEEM MAIN`).
  - `CashIn` transfers Merchant $\rightarrow$ Personal Subscriber Wallet only (Sellers & Riders payouts).
  - Merchant $\rightarrow$ Merchant splits (`123000258` → `123000259` / `123000261`) use **`C2C` (Channel-to-Channel)** API (currently **not** documented in `txt/afrimoney/` and **not** yet granted in the initial permission list).
- **Still needed from AfriMoney (aligned with all 5 DevOps corrections):**
  1. Grant **`C2C` (Channel-to-Channel)** access on `123000258` and share the `C2C` API endpoint URL + request/response JSON documentation & EC2 Nginx path to forward.
  2. Enable **`Cash In` on BOTH `123000258` (Seller payouts) and `123000261` (Rider payouts)**, share the exact Production `CashIn` endpoint path + JSON payload, and confirm whether wallet balance enquiry (`RBEREQ`) is enabled under `User Info`. (`123000259` `MEEM PRIVATE` is C2C receive-only — no callbacks or credentials needed unless AfriMoney requires them.)
  3. Confirm the **Production base URL/IPs and port (`8280`)** so DevOps can switch the EC2 VPN bridge from UAT to Production.
  4. Whitelist VPN tunnel callback URLs **`http://172.31.22.33:8080/?wallet=123000258`** and **`http://172.31.22.33:8080/?wallet=123000260`** (plain HTTP inside IPSec tunnel; fallback `http://172.31.22.33:8080/` if query params are disallowed).
  5. Share credentials for `123000258`, `123000260`, `123000261` via **secure password manager link or call (never email/chat)**, **rotate** any secrets previously pasted in chat, and confirm readiness for a **very small initial Production test** (e.g. NLe 1).

#### G2. [DECISION LOCKED ✅] Platform coupon discount absorption
- **Client Decision (`D1`, 10 Dec 2026): YES — Charge coupon discount cost to the `PRIVATE` (Commission) bucket.**
- Rule: Customer pays `gross − coupon` into `MAIN`, seller net + delivery are untouched on **gross**, and a negative `COUPON_ABSORBED` adjustment row is written under `PRIVATE` (same for 100% coupon orders and subscription/ad coupons in `GENERAL` / `PRIVATE` discount tracking).

#### G3. [DECISION LOCKED ✅] COD kept as Test-Only (No Production COD Deduction Flow Needed)
- **Client Decision (`D3`, 10 Dec 2026):** **COD will NOT be enabled on the live Website or Mobile App — COD exists ONLY for testing, so keep existing COD logic as-is.**
- Plan Adjustment: Do **not** alter `seller.netBalance` or build complex COD commission-receivable deduction flows on `HotelBooking`, `FoodOrder`, or `Order` COD paths. Only optionally tag existing COD test orders in `PlatformSplitLedger` (`COD` reporting) without changing live balances or existing test flows.

#### G4. [DECISION LOCKED ✅] Rider COD kept as Test-Only (Unchanged)
- Per Client Decision (`D3`), since COD is test-only and not used in production, keep `delivery-dispatch.ts` COD cash behavior untouched (`COD_COLLECTED_BY_RIDER` logged as today; no rider cash-remittance blocking UI required).

#### G5. [CODE] Refunds, returns, cancellations and exchanges need split reversals
- Plan only mentioned hotel cancellation reversal. Also required:
  - Product return refund (`src/lib/return-refund-wallet.ts`, `ReturnRequest`, seller debit `SellerBalanceTransaction`) → reverse MAIN + PRIVATE (+ DELIVERY if applicable).
  - Exchange top-up payments (`ReturnRequest.exchangeTopUpAmount`) and refund-difference wallet credits → new split rows.
  - Late-success recovery after cancel (`reconcileOrderPayment` wasCancelled path in `src/lib/afrimoney-reconcile.ts`) → must not double-create splits (use the idempotency key).
  - Customer refund source: AfriMoney refunds come from MAIN (or GENERAL for sub/ad); Flot refunds are manual (per Flot response).

#### G6. [DECISION LOCKED ✅] Food order delivery fee bucket
- **Client Decision (`D2`, 10 Dec 2026):** **If a `FoodOrder` has a delivery fee (`deliveryFee > 0`), allocate that `deliveryFee` to the `DELIVERY` bucket (`123000261` / `MEEM DELIVERY`); otherwise route all restaurant net earnings to `MAIN` (`123000258`).**

#### G7. [CODE] Payment status enquiry & callback routing must use the correct wallet (`?wallet=` query tag + prefix)
- Not only Push USSD — every **verify / enquiry / reconcile** call must use the same wallet config used for the payment:
  - `src/lib/afrimoney-reconcile.ts` (`queryAfriMoneyOutcome`) → MAIN
  - `src/lib/ad-payment.ts` (line ~210) and `src/lib/subscriptions.ts` (line ~1662) → GENERAL
  - `src/app/api/afrimoney/test/route.ts` diagnostics → add `?wallet=MAIN|PRIVATE|GENERAL|DELIVERY`
  - `src/app/mobileapi/_helpers/ad-afrimoney.ts` → GENERAL
  - **Callback validation, payload wallet identification & Status API verification (`src/app/api/afrimoney/callback/route.ts`):**
    - Do **NOT** require `X-Bridge-Key` or URL `?secret=` from AfriMoney (AfriMoney confirmed query parameters are NOT accepted on callback URLs). Verify the Nginx-injected **`X-Bridge-Callback`** header (`AFRIMONEY_BRIDGE_CALLBACK_SECRET`) alongside Nginx's 4-IP tunnel allow-list.
    - Treat the callback as a **notification only**: verify transaction status via AfriMoney's status API (`TRANSREQ` using callback `transaction_id` / `FTXNENQ`) before crediting/splitting, and enforce strict idempotency keyed on `transaction_id`.
    - Read optional `?wallet=` if present, then identify `MAIN` (`123000258`) vs `GENERAL` (`123000260`) strictly from payload prefixes (`ORD/FOOD/HTL` vs `AD/SUBP/SUBH/SUBR`) / `MMTransactionID` DB lookup across entities. Record `merchantWallet` & `accountBucket` in `PaymentLog`, persist invalid/non-JSON early-400 bodies safely, ignore reserved routing params (`wallet`, `secret`) inside `extractCallbackBody()`, and **never log `secret`, `X-Bridge-Callback`, or the full URL**.

#### G8. [CODE] Other payment sources not covered by the split engine
- **Apple IAP subscriptions** (`src/lib/ApplePay/unified-seller-subscription.ts`, `paymentMethod: "APPLE_IAP"`) → GENERAL bucket, gateway `APPLE_IAP` (money settles in Apple account).
- **Customer ads** (`SellerAd.customerUserId`) → GENERAL bucket too.
- **Free trial / Go-live free / Admin grant / 100% coupon** (`SubscriptionPurchase.paymentMethod`) → zero-amount, skip split or write a 0-value audit row.
- **Service orders via `place-service-order`**: `src/app/api/customer/checkout/place-service-order/route.ts` hard-codes `paymentMethod: "COD"` (line 155) → COD split rules (G3) apply.

#### G9. [CODE] Historical data, in-flight payments & migration
- Backfill `PlatformSplitLedger` for already delivered/confirmed orders, bookings, food orders, paid subs/ads (one-time admin script/endpoint, idempotent).
- In-flight PENDING AfriMoney payments created against the old wallet (`123000306`) must still verify with the **old** config — store `merchantWallet` on each payment record (Order / FoodOrder / HotelBooking / SellerAd / SubscriptionPurchase) at creation time and use it for enquiry.

#### G10. [CODE] Security & money-movement safety for CashIn & C2C
- Remove hard-coded UAT secrets from `src/lib/afrimoney.ts` defaults (consumer key/secret, API key, PIN `"1234"`) before production; MPINs/keys only from env/secret manager, and rotate any keys previously shared in chats (per DevOps Correction #4).
- Both **CashIn** and **C2C** must be idempotent: unique `externalReferenceId` per payout/sweep, persist request **before** calling AfriMoney, never auto-retry a timed-out CashIn or C2C transfer without a status enquiry first (prevents double payout/double sweep).
- Admin RBAC: only finance/super-admin roles can trigger CashIn/C2C sweeps (`src/lib/rbac.ts`, `src/lib/permissions.ts`), with maker-checker (request + approve) for amounts above a threshold.
- Log every CashIn and C2C transfer in `PaymentLog` (`eventType: DISBURSED`, `gateway: AFRIMONEY`, `merchantWallet`).

#### G11. [CODE] Rounding & reconciliation rule
- Money fields mix `Float` (Order, OrderItem, HotelBooking, FoodOrder) and `Decimal` (netBalance, balance transactions). Rule: compute splits in Decimal / 2dp, and put any rounding remainder into PRIVATE so `MAIN + PRIVATE + DELIVERY = amount paid (+ coupon adjustment)` exactly.
- Add a daily reconciliation check: sum of ledger by bucket vs AfriMoney wallet balances (if balance API allowed) / Float statement.

#### G12. [DECISION LOCKED ✅] C2C Sweep timing
- **Client Decision (`D4`, 10 Dec 2026): Use best-practice approach $\rightarrow$ Daily Batch + On-Demand Admin "Sweep Now" button.**
- Reasoning: Running `C2C` on every individual order creates excessive micro-transactions and makes reconciliation noisy. Accumulating `READY_FOR_SWEEP` split rows as orders deliver and executing one clean daily batch sweep (plus an Admin "Sweep Now" button for immediate settlement, strictly idempotent via unique `externalReferenceId`) is the safest, cleanest production architecture.

#### G15. [NEW REQUIREMENT LOCKED ✅] Hybrid Payout Tracking (AfriMoney `CashIn` + Non-AfriMoney Bank / Orange Money)
- **Client Decision (`D5`, 10 Dec 2026):** Keep the **Request $\rightarrow$ Admin Approval/Disbursement** flow (`SellerPayoutRequest`).
- **If Seller/Rider payout method is AfriMoney:** Admin clicks Disburse $\rightarrow$ triggers AfriMoney `CashIn/1.0` (`123000258 -> Seller` or `123000261 -> Rider`) and auto-saves the `CI...` reference in `payoutReference`, `SellerPayoutRequest`, and `PlatformSplitLedger`.
- **If Seller/Rider does NOT have AfriMoney payout (e.g., `Bank Transfer`, `BBAN`, `Orange Money`):** System must **still allow full payout disbursement and full DB tracking** manually by Admin — Admin transfers via Bank/Orange Money, enters the `payoutReference`, method & account snapshot in Admin Panel, and the system marks `PAID_OUT`, decrements `netBalance`, records ledger `DEBIT` (`SellerBalanceTransaction` / `RiderBalanceTransaction`), and updates `PlatformSplitLedger` (`payoutChannel: "BANK_MANUAL" | "ORANGE_MONEY" | ...`, `transferRef`, `disbursedAt`).

#### G13. [CODE] [DEVOPS] Config, env template & mobile docs
- `env.template` has **no AFRIMONEY variables at all** (only Flot) → add all 4-wallet variables (`AFRIMONEY_MAIN_MSISDN`, `AFRIMONEY_MAIN_API_KEY`, `AFRIMONEY_MAIN_PIN`, same for `GENERAL` and `DELIVERY`, plus `AFRIMONEY_PRIVATE_MSISDN=123000259` with optional key/PIN, `AFRIMONEY_CALLBACK_SECRET`, `AFRIMONEY_BRIDGE_CALLBACK_SECRET`, and bridge/token vars — do **not** enable `AFRIMONEY_REQUIRE_CALLBACK_KEY` for inbound callbacks).
- Polling change (G7 / Phase 1.2) changes `pollingIntervalMs` / `pollingTimeoutSeconds` returned to mobile in `place-order` responses → update `txt/MOBILE_AFRIMONEY_5MIN_AND_RECHECK_UPDATE_GUIDE.txt` and notify mobile dev.
- Update `txt/SYSTEM_PAYMENT_FLOW_AND_GATEWAY_INTEGRATION_DOC.txt` (it describes 3 accounts) to the final 4-wallet model after Phase 1.

#### G14. [DEVOPS] VPN Callback URL, Bridge Path Rewrite & Production Cutover
- **Inbound VPN Callback (Confirmed 10 Dec 2026 — Plain URL Only):** AfriMoney does NOT support query parameters on callback URLs, so both `123000258` (`MAIN`) and `123000260` (`GENERAL`) whitelist **`http://172.31.22.33:8080/`** inside the strongSwan IPSec tunnel from their 4 `10.28.x.x` IPs. Bridge Nginx rewrites to `/api/afrimoney/callback` and **must inject the fixed `X-Bridge-Callback: <value>` header** so the app validates bridge authenticity without query secrets.
- **Outbound Proxy & Production Bridge Switch:** EC2 bridge `/afrimoney/` already proxies all paths (`CashIn/1.0` & `C2C` need no allow-list edit), and AfriMoney confirmed **1 single OAuth Consumer Key & Secret** covers all 4 wallets. Once AfriMoney's email arrives with Production base URL/host + secure credentials (via call or password manager / one-time link), DevOps backs up Nginx config, switches upstream + `Host` header to Production (`port 8280`), runs `nginx -t` and reloads. Initial test uses a very small production amount.

### 4.3 Client Decisions (`D1–D5`) — Confirmed 10 Dec 2026

| # | Question | Final Locked Decision |
| :--- | :--- | :--- |
| D1 | Who bears platform coupon discounts? (`G2`) | **YES — Charge to `PRIVATE` (Commission) bucket** |
| D2 | Food delivery fee goes to which bucket? (`G6`) | **If `FoodOrder.deliveryFee > 0`, route delivery amount to `DELIVERY` (`123000261`), else `MAIN`** |
| D3 | COD commission & rider cash collection? (`G3`, `G4`) | **COD is test-only (not enabled on live Web/Mobile) — keep COD as-is** |
| D4 | C2C Sweep frequency `MAIN → PRIVATE / DELIVERY`? (`G12`) | **Best approach: Daily Batch + Admin "Sweep Now" button** |
| D5 | Payout flow & non-AfriMoney beneficiaries? (`G10`, `G15`) | **Keep Request → Admin Panel Disbursement; run `CashIn` for AfriMoney payouts AND keep full manual disbursement + tracking for Bank/non-AfriMoney beneficiaries** |

### 4.4 Updated Phase 1 Order (with Locked Decisions)
1. Schema: `PlatformAccountBucket` enum + `PlatformSplitLedger` (incl. non-AfriMoney payout channel/reference tracking) + `merchantWallet` on payment records & `PaymentLog` (`G7`, `G9`, `G15`).
2. AfriMoney multi-wallet config (single OAuth Consumer Key/Secret + per-wallet `MSISDN`/`API_KEY`/`MPIN`) + correct wallet on push **and** enquiry + `X-Bridge-Callback` auth & payload wallet detection + polling fix (`G7`, `G14`).
3. Split engine across `AFRIMONEY` & `FLOAT` (plus unchanged test-only `COD` audit compatibility), incl. `PRIVATE` coupon absorption (`D1`), Food delivery fee $\rightarrow$ `DELIVERY` when `> 0` (`D2`), refunds/returns/exchange reversals, Apple IAP/customer ads/free plans (`G2`, `G5`, `G6`, `G8`, `G11`).
4. Admin 4-bucket dashboard + sweep management (`Daily Batch` + `Sweep Now` button, `D4`) + hybrid payout disbursement (`AfriMoney CashIn` + full `Bank/Manual` payout tracking for non-AfriMoney beneficiaries, `D5`, `G15`).
5. `C2C` + `CashIn` + `UserInfo` / `Balance` clients **after** Wael's email confirms Production endpoints/payloads (`G1`, `G10`), followed by a very small initial Production test with DevOps.
6. Backfill script + `env.template` + docs update (`G9`, `G13`).


---

## 5. বাংলায় সম্পূর্ণ এন্ড-টু-এন্ড প্ল্যান (Bengali End-to-End Full Guide)

> **লক্ষ্য:** AfriMoney-র ৪টি ডেডিকেটেড ওয়ালেট (`123000258`–`123000261`), Float-এর সিঙ্গেল অ্যাকাউন্ট (লজিক্যাল ৪-বাকেট স্প্লিটসহ), এবং টেস্টের জন্য থাকা COD — সবকিছুর জন্য একদম শুরু থেকে শেষ পর্যন্ত পরিষ্কার রোডম্যাপ।

---

### ৫.১ আপনার চূড়ান্ত ৫টি প্রশ্ন ও সিদ্ধান্ত (Confirmed 10 Dec 2026)

| # | আপনার প্রশ্ন | চূড়ান্ত সিদ্ধান্ত ও সিস্টেমে যেভাবে কাজ করবে |
| :--- | :--- | :--- |
| **১ (D1)** | **কাস্টমার কুপন ডিসকাউন্টের খরচ কি কমিশনের ভাগ (`PRIVATE`) থেকে বাদ যাবে?** | **হ্যাঁ।** কাস্টমার ডিসকাউন্ট বাদ দিয়ে যা পে করবে সেটাই `MAIN`-এ ঢুকবে, সেলার ও রাইডার পুরো গ্রস অ্যামাউন্ট অনুযায়ী নিজের প্রাপ্য পাবে, আর কুপনের ছাড়টুকু `PRIVATE` (কমিশন) বাকেট থেকে নেগেটিভ এন্ট্রি (`COUPON_ABSORBED`) হিসেবে সমন্বয় করা হবে। |
| **২ (D2)** | **ফুড অর্ডারের ডেলিভারি ফি কোন ভাগে যাবে?** | **ফুড অর্ডারে `deliveryFee > 0` থাকলে সেই ডেলিভারি ফি যাবে `DELIVERY` (`123000261`) অ্যাকাউন্টে; ডেলিভারি ফি না থাকলে বা খাবারের মূল অ্যামাউন্ট (কমিশন বাদে) যাবে `MAIN` (`123000258`)-এ।** |
| **৩ (D3)** | **COD-তে সেলার ক্যাশ নিলে কমিশন কি সেলারের ব্যালেন্স/পরের পেআউট থেকে কাটা হবে?** | **COD লাইভ ওয়েবসাইট ও মোবাইল অ্যাপে থাকবে না — COD শুধু টেস্টের জন্য রাখা। তাই COD এখন যেভাবে আছে সেভাবেই থাকবে** (কোনো জটিল COD কমিশন ডিডাকশন বা রাইডার ক্যাশ-রিমিট্যান্স ব্লক যোগ করা হবে না)। |
| **৪ (D4)** | **`MAIN` (`123000258`) থেকে `PRIVATE` ও `DELIVERY`-তে `C2C` ট্রান্সফার কি দিনে একবার হবে, নাকি প্রতি অর্ডারে?** | **সবচেয়ে সেরা পদ্ধতি: দৈনিক ব্যাচ (Daily Batch) + অ্যাডমিন প্যানেলে "Sweep Now" বাটন।** প্রতি অর্ডারে বারবার ছোট `C2C` কল না করে অর্ডার কমপ্লিট হওয়ার সাথে সাথে লেজারে `READY_FOR_SWEEP` জমা হবে, এবং দিনে একবার অটোমেটিক ব্যাচে (অথবা অ্যাডমিনের "Sweep Now" বাটনে) একসাথে `123000258 -> 123000259` ও `123000261`-এ ট্রান্সফার হবে (প্রতিটি ট্রান্সফারের ইউনিক রেফারেন্স আইডি সেভ থাকবে যাতে ডাবল ট্রান্সফার না হয়)। |
| **৫ (D5)** | **সেলার/রাইডার পেআউট (`CashIn`) কি রিকোয়েস্ট করলে অ্যাডমিন প্যানেল থেকে অনুমোদন দিয়ে দেবেন? আর কারো AfriMoney অ্যাকাউন্ট না থাকলে কী হবে?** | **হ্যাঁ, বর্তমান রিকোয়েস্ট $\rightarrow$ অ্যাডমিন অনুমোদন ফ্লো-ই থাকবে।**<br>• **সেলার/রাইডারের AfriMoney পেআউট থাকলে:** অ্যাডমিন প্যানেল থেকে `Disburse` করলে আমাদের সিস্টেম `CashIn` API দিয়ে সরাসরি ওদের ব্যক্তিগত AfriMoney ওয়ালেটে টাকা পাঠাবে (`123000258 -> Seller`, `123000261 -> Rider`) ও রেফারেন্স অটো-সেভ করবে।<br>• **যদি কারো AfriMoney পেআউট না থাকে (যেমন Bank Transfer / BBAN / Orange Money):** অ্যাডমিন আগের মতোই ম্যানুয়ালি ব্যাংকে/Orange Money-তে টাকা পাঠিয়ে প্যানেলে রেফারেন্স, মাধ্যম ও অ্যাকাউন্টের তথ্য লিখে `Disburse` করবেন — সিস্টেম আগের মতোই ব্যালেন্স কেটে, `PAID_OUT` মার্ক করে এবং নতুন `PlatformSplitLedger`-এ পুরো হিস্ট্রি ট্র্যাক করে রাখবে। |

---

### ৫.২ সম্পূর্ণ এন্ড-টু-এন্ড সিস্টেম যেভাবে কাজ করবে

#### ক) কাস্টমার অর্ডার ফ্লো (Products, Services, Hotels, Food) — AfriMoney (`123000258 MAIN`)
1. **চেকআউট ও একবার পেমেন্ট:**
   * কাস্টমার প্রোডাক্ট/সার্ভিস (`ORD`), ফুড (`FOOD`), বা হোটেল বুকিং (`HTL`) চেকআউট করলে ব্যাকএন্ড **একই কমন `Consumer Key & Secret`** দিয়ে `Bearer Token` নেয়, এবং `X-API-KEY` হেডারে **`123000258` (`MEEM MAIN`)** বসিয়ে কাস্টমারের ফোনে **একবার** `Push USSD` পাঠায়।
   * কাস্টমার PIN দিলে **১০০% টাকা `123000258` (`MEEM MAIN`)**-এ জমা হয়।
2. **VPN কলব্যাক ও স্ট্যাটাস ভেরিফিকেশন:**
   * AfriMoney-র প্রাইভেট সার্ভার টানেলের ভেতর দিয়ে প্লেন **`http://172.31.22.33:8080/`** হিট করে (কোনো query parameter ছাড়াই)।
   * DevOps-এর EC2 Nginx ব্রিজ ৪টি অনুমোদিত IP যাচাই করে **`X-Bridge-Callback`** হেডার বসিয়ে রিকোয়েস্ট পাঠায় `/api/afrimoney/callback`-এ।
   * আমাদের কোড `X-Bridge-Callback` যাচাই করে, payload-এর প্রিফিক্স (`ORD`/`FOOD`/`HTL`) থেকে `MAIN` ওয়ালেট চিনে নেয়, তারপর **AfriMoney-র Status API (`TRANSREQ` / `FTXNENQ`) কল করে আসলেই পেমেন্ট সাকসেস কি না নিশ্চিত করে** এবং `transaction_id` অনুযায়ী আইডেম্পোটেন্টভাবে অর্ডারটি `COMPLETED` + `ESCROW_HELD` মার্ক করে (কখনো secret বা পুরো URL লগ করা হয় না)।
   * ফ্রন্টএন্ড/মোবাইল অ্যাপ প্রতি ৩ সেকেন্ডে `FTXNENQ` না পিটিয়ে মূলত DB-ই চেক করে (`?recheck=true` ব্যাকআপ হিসেবে থাকে)।
3. **ডেলিভারি / বুকিং কনফার্মেশন ও ৪-বাকেট ডাটাবেস স্প্লিট:**
   * প্রোডাক্ট রাইডার OTP দিলে / হোটেল বুকিং কনফার্ম হলে / ফুড ডেলিভারি হলে ব্যাকএন্ডের **Unified Split Engine** `PlatformSplitLedger`-এ হিসাব ভাগ করে:
     * **`MAIN` (`123000258`):** সেলার নেট প্রাপ্য (`দাম - কমিশন %` ; পণ্যে সেলফ-ডেলিভারি হলে শিপিংসহ) $\rightarrow$ `Seller.netBalance` ক্রেডিট হয়।
     * **`PRIVATE` (`123000259`):** অ্যাডমিন সেট করা সেলারের নিজস্ব কমিশন %, না থাকলে প্যানেল-ওয়াইজ বেস কমিশন % (কুপন থাকলে কুপন খরচ এখান থেকে বিয়োগ হয়)।
     * **`DELIVERY` (`123000261`):** প্রোডাক্ট অর্ডারে প্ল্যাটফর্ম রাইডার ডেলিভারি করলে `shippingAmount` (`Rider.netBalance` ক্রেডিট), এবং ফুড অর্ডারে `deliveryFee > 0` হলে সেই ডেলিভারি ফি অংশ।
4. **আসল টাকা ওয়ালেট-টু-ওয়ালেট সরানো (`C2C` Sweep):**
   * দৈনিক ব্যাচ জব অথবা অ্যাডমিন প্যানেলের **"Sweep Now"** বাটনের মাধ্যমে **`C2C` (Channel-to-Channel) API** কল করে:
     * `123000258` (`MAIN`) $\rightarrow$ `123000259` (`PRIVATE`): জমে থাকা কমিশনের টাকা।
     * `123000258` (`MAIN`) $\rightarrow$ `123000261` (`DELIVERY`): জমে থাকা প্রোডাক্ট/ফুড ডেলিভারি ফি।
5. **সেলার ও রাইডার পেআউট (AfriMoney `CashIn` + Bank/Manual Hybrid):**
   * সেলার বা রাইডার অ্যাপ/ড্যাশবোর্ড থেকে `Payout Request` পাঠালে তা অ্যাডমিন প্যানেলে আসে।
   * **AfriMoney ওয়ালেট থাকলে:** অ্যাডমিন অনুমোদন করে `Disburse` দিলে **`CashIn` API** কল হয় — সেলারের টাকা যায় `123000258` (`MAIN`) থেকে এবং রাইডারের টাকা যায় `123000261` (`DELIVERY`) থেকে; ট্রানজাকশন আইডি `CI...` অটোমেটিক সেভ হয়।
   * **AfriMoney না থাকলে (Bank Transfer / Orange Money):** অ্যাডমিন ব্যাংক/পোর্টাল থেকে টাকা পাঠিয়ে প্যানেলে রেফারেন্স নম্বর ও মেথড দিয়ে `Disburse` করলে সিস্টেম ব্যালেন্স কেটে `PAID_OUT` মার্ক করে ও সম্পূর্ণ রেকর্ড ট্র্যাক রাখে।

#### খ) সেলার সাবস্ক্রিপশন ও অ্যাড ফ্লো — AfriMoney (`123000260 GENERAL`)
1. সেলার সাবস্ক্রিপশন (`SUBP`/`SUBH`/`SUBR`) বা অ্যাড (`AD`) পেমেন্ট করলে কোড **একই `Consumer Key & Secret`** দিয়ে টোকেন নেয়, কিন্তু `X-API-KEY` হেডারে বসায় **`123000260` (`MEEM GENERAL`)**।
2. ১০০% টাকা সরাসরি `123000260`-তে ঢোকে — এখানে কোনো কমিশন ভাগ বা `C2C` সুইপ হয় না।
3. `http://172.31.22.33:8080/` কলব্যাক এলে প্রিফিক্স (`AD`/`SUB...`) দেখে কোড `GENERAL` ওয়ালেট শনাক্ত করে, Status API দিয়ে কনফার্ম করে সাবস্ক্রিপশন/অ্যাড অ্যাক্টিভ করে এবং `PlatformSplitLedger`-এ `GENERAL` বাকেটে ১০০% আয় হিসেবে লিখে রাখে।

#### গ) Float (`FLOAT`) এবং `COD` ফ্লো (একই স্প্লিট হিসাব)
* **Float (`1` অ্যাকাউন্ট):** সব কাস্টমার পেমেন্ট এবং সেলার সাবস্ক্রিপশন/অ্যাড ফিজিক্যালি **একই `FLOT_MERCHANT_ID` অ্যাকাউন্টে** ঢুকবে (কারণ Float-এ আলাদা অ্যাকাউন্ট নেই)। কিন্তু DB-তে আমাদের একই Split Engine প্রতিটি ট্রানজাকশনকে **`MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY`** — এই ৪ বাকেটে ভাগ করে দেখাবে, যাতে অ্যাডমিন Float-এর ভেতর কার কত ভাগ তা হুবহু আফ্রিমানির মতো দেখতে ও মেলাতে পারেন এবং ব্যাংক/ম্যানুয়াল পেআউট ট্র্যাক করতে পারেন।
* **COD:** লাইভ ওয়েব/মোবাইলে থাকবে না, কেবল টেস্টের জন্য বর্তমানের মতোই অপরিবর্তিত থাকবে।

---

### ৫.৩ ধাপে ধাপে পুরো কাজের ক্রম (এখন থেকে লাইভ পর্যন্ত)

1. **বর্তমান অপেক্ষমাণ তথ্য (Phase 2 — Wael ও DevOps-এর থেকে):**
   * Wael-এর ইমেইল: **`C2C`** ও **`CashIn`** API ডক/JSON পেলোড, **`RBEREQ`** (ব্যালেন্স চেক) কনফার্মেশন, এবং **Production Base URL / Host (`port 8280`)**।
   * সিকিউর কল বা এনক্রিপ্টেড লিংকে **Production Credentials** (`1`টি `Consumer Key/Secret` + `API Key` & `MPIN`)।
   * DevOps-এর Nginx-এ যোগ করা **`X-Bridge-Callback`** হেডার ভ্যালু।
2. **Phase 1 — আমাদের কোড ও ডাটাবেস কাজ:**
   * `prisma/schema.prisma`: `PlatformAccountBucket`, `PlatformSplitLedger` (নন-AfriMoney ব্যাংক পেআউট ট্র্যাকিংসহ), এবং পেমেন্ট রেকর্ড ও `PaymentLog`-এ `merchantWallet`/`accountBucket`।
   * `src/lib/afrimoney.ts`: ১টি `Consumer Key/Secret` + ৪-ওয়ালেট কনফিগ রিযলভার, হার্ডকোডেড UAT secret/PIN অপসারণ, `C2C`, `CashIn`, `USERINFOREQ`, `RBEREQ` যোগ করা।
   * `src/app/api/afrimoney/callback/route.ts` ও পোলিং ফিক্স: `X-Bridge-Callback` ভ্যালিডেশন, Payload প্রিফিক্স দিয়ে `MAIN` vs `GENERAL` চেনা, Status API কনফার্মেশন, `transaction_id` আইডেম্পোটেন্সি, secret/URL লগ না করা, এবং ৩ সেকেন্ডে অপ্রয়োজনীয় `FTXNENQ` বন্ধ।
   * **Unified 4-Bucket Split Engine (`AFRIMONEY` + `FLOAT`):** অর্ডার, ফুড (`deliveryFee > 0` $\rightarrow$ `DELIVERY`), হোটেল, সার্ভিস, সাবস্ক্রিপশন, অ্যাড, রিফান্ড/এক্সচেঞ্জ রিভার্সাল এবং `PRIVATE` কুপন অ্যাবজর্পশন।
   * **Admin 4-Account Dashboard & Payout UI:** ৪টি বাকেটের ড্যাশবোর্ড, `Daily Batch` + `Sweep Now` `C2C` সুইপ, এবং `Disburse` (AfriMoney `CashIn` API + Bank/Orange Money ম্যানুয়াল পেআউট ও সম্পূর্ণ ট্র্যাকিং)।
3. **Phase 3 — DevOps ব্রিজ কাটওভার ও লাইভ টেস্ট:**
   * DevOps EC2 Nginx-এ Production Host (`port 8280`), `Host` হেডার ও `X-Bridge-Callback` সেট করে reload করবেন + AWS Amplify-তে নতুন `.env` ভ্যারিয়েবল দেবেন।
   * `prisma migrate` চালিয়ে খুব ছোট অ্যামাউন্ট (যেমন **NLe 1**) দিয়ে লাইভ টেস্ট: প্রোডাক্ট অর্ডার (`MAIN`) $\rightarrow$ কলব্যাক $\rightarrow$ ডেলিভারি $\rightarrow$ `C2C` (`PRIVATE` ও `DELIVERY`) $\rightarrow$ `CashIn` (সেলার ও রাইডার), সাথে সাবস্ক্রিপশন (`GENERAL`), হোটেল, ফুড ও Float ভেরিফিকেশন।

   run npx prisma db push and generate also
