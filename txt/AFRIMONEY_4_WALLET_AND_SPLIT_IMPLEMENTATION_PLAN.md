# MEEEM 4-Account Payment Split & Multi-Wallet Implementation Plan

**Scope:** AfriMoney (4 Dedicated Merchant Wallets), Float (Single Merchant Account + Logical 4-Bucket Split), and Cash on Delivery (COD + Logical 4-Bucket Split)  
**Target Sectors:** Products & Services (`Order` / `OrderItem`), Hotels (`HotelBooking`), Food (`FoodOrder`), Delivery Riders (`RiderDeliveryAssignment`), Seller Subscriptions (`SubscriptionPurchase`), and Ads (`SellerAd`)  
**Execution Order:** Phase 1 (Code & DB) $\rightarrow$ Phase 2 (AfriMoney Team Configuration) $\rightarrow$ Phase 3 (DevOps & Live Verification)  
**Current Status:** ⏸ **ON HOLD (as of 9 Dec 2026)** — Waiting for AfriMoney Team's response to the Phase 2 questions below (and Client Decisions `D1–D5` in Section 4.3) before starting Phase 1 implementation.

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
2. **Missing AfriMoney Payout & Enquiry APIs:**
   - `src/lib/afrimoney.ts` currently only calls `push-ussd/merchant-payment/v1.0` and `UserInfoJ/1.0` (`FTXNENQ` / `TRANSREQ`).
   - It does **not** implement `POST /CashIn/1.0` (needed for automated Seller/Rider disbursements & wallet sweeps), `USERINFOREQ` (subscriber validation before Cash In), or `RBEREQ` (live merchant wallet balance check) documented in `txt/afrimoney/Afrimoney Integration Document.pdf`.
3. **No DB-Level 4-Bucket Platform Ledger or Receiving Account Mapping:**
   - `prisma/schema.prisma` has no table/fields mapping `MAIN` / `PRIVATE` / `GENERAL` / `DELIVERY` accounts (`123000258`–`123000261`, Flot single merchant account, COD).
   - `model Commission` in `prisma/schema.prisma` is unused (`0` writes anywhere in `src/`).
   - `PaymentLog` does not record `accountBucket` or which `merchantMsisdn` handled an AfriMoney call.
   - No unified 4-bucket breakdown view exists in Admin (`src/app/admin/(dashboard)/payouts/...`) for `AFRIMONEY`, `FLOAT`, and `COD`.
4. **Pending AfriMoney Callback & Polling Fixes (Requested by DevOps):**
   - Frontend pollers (`src/app/checkout/checkout-client.tsx`, etc.) still poll `verify-payment` every 3s for 5 minutes (100+ polls), and `src/lib/afrimoney-reconcile.ts` unconditionally invokes `queryAfriMoneyPaymentStatus` (`FTXNENQ`) on every poll even before a real Mobiquity ID exists (causing repeated `888803: Invalid Ftxn Id` calls).
   - `src/app/api/afrimoney/callback/route.ts` only `console.log`s raw callback payloads instead of persisting every incoming payload in DB and supporting Format B (`MMTransactionID` + `SenderMSISDN` + `Amount`, without `ftxn_id`) fallback matching.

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
     - `PRIVATE`: `AFRIMONEY_PRIVATE_MSISDN` + key/PIN
     - `GENERAL`: `AFRIMONEY_GENERAL_MSISDN` + key/PIN
     - `DELIVERY`: `AFRIMONEY_DELIVERY_MSISDN` + key/PIN
   - Update `initiateAfriMoneyPushUssd(params, config)` callers to explicitly pass the wallet role (`MAIN` vs `GENERAL`).
2. **Add Missing Mobiquity v4.0 Endpoints:**
   - `initiateAfriMoneyCashIn(params, config)` $\rightarrow$ `POST /CashIn/1.0` (`serviceCode: "CASHIN"`, `bearerCode: "WEBSERVICE"`, `currency: "101"`, unique `externalReferenceId`, `transactor` with wallet MSISDN + `mpin`, `receiver` MSISDN + `productId: "12"`). **⚠ Cross-check note:** these exact field names/endpoint path are NOT present in any `.txt` doc in the repo (only in `txt/afrimoney/Afrimoney Integration Document.pdf`). Re-verify the CashIn, `USERINFOREQ` and `RBEREQ` payloads against that PDF and AfriMoney UAT before coding (see Gap G1 in Section 4). Supports both Rider payouts from `DELIVERY` (`123000261`), Seller payouts from `MAIN` (`123000258`), and internal sweeps (pending AfriMoney team confirmation in Phase 2).
   - `queryAfriMoneyUserInfo(msisdn, userRole, config)` $\rightarrow$ `POST /UserInfoJ/1.0` (`TYPE: "USERINFOREQ"`, `LEVEL: "HIGH"`, `INPUTTYPE: "MSISDN"`) to verify Seller/Rider AfriMoney numbers are active before sending Cash In.
   - `queryAfriMoneyMerchantBalance(walletRole)` $\rightarrow$ `POST /UserInfoJ/1.0` (`TYPE: "RBEREQ"`) so Admin can inspect live balances for all 4 merchant wallets (`123000258`–`123000261`).
3. **Callback & Polling Reliability Fixes (per DevOps):**
   - Stop calling `queryAfriMoneyPaymentStatus` (`FTXNENQ`) on every 3-second silent poll when only `afriFtxnId` (`ORD...`) exists and no AfriMoney `MP...` ID has arrived. Make silent background polling read DB state (updated by callback) and execute `TRANSREQ`/`FTXNENQ` only as a backup when triggered via `?recheck=true` or when a real AfriMoney ID is stored; slow silent client polling cadence appropriately.
   - Update `src/app/api/afrimoney/callback/route.ts` to persist raw callback JSON to DB (`PaymentLog`) immediately, accept `"SUCCESSFUL"`/`"OK"` variants in `parseAfriMoneyStatusString`, and add Format B (`MMTransactionID` + `SenderMSISDN` + `Amount`, no `ftxn_id`) recent-`PENDING` fallback matching across Orders, Food, Hotels, Ads, and Subscriptions.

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
  - **AfriMoney Live Wallet Panel:** Query real-time AfriMoney balances (`RBEREQ`) for `123000258`–`123000261`, plus `USERINFOREQ` validation on recipient Seller/Rider mobile numbers.
  - **Disbursement & Sweep Actions:**
    - In `src/app/api/admin/payouts/disburse/route.ts`, add optional AfriMoney `CashIn/1.0` automated payout execution (using `123000261` for `RIDER` and `123000258` for `SELLER` payouts, auto-recording the returned `CI...` reference in `payoutReference` & `PlatformSplitLedger`) alongside manual Bank/Orange Money/Float/COD disbursement entry.
    - Admin action to sweep/reconcile allocated `PRIVATE` (Commission) and `DELIVERY` balances from `MAIN` (automatically via AfriMoney transfer if permitted by AfriMoney in Phase 2, or tracked via manual transfer reference for Float/manual AfriMoney transfers).

---

### Phase 2: AfriMoney Team Response & Configuration *(Sent / Awaiting Reply — Plan ON HOLD Until Answered)*

The message below has been prepared to send to the AfriMoney team before starting Phase 1 coding. It explicitly covers all 4 wallets, services, callback webhook, **how `MAIN` splits to Commission (`PRIVATE`) & `DELIVERY`**, **how Sellers (`from 123000258`) and Delivery Boys (`from 123000261`) receive payouts into their personal AfriMoney accounts**, and Gap `G1` technical clarifications:

```text
Hi Team,

Thank you for provisioning the 4 merchant wallets. Here is the clear purpose of each wallet, the services required per wallet, and a few important questions regarding splitting and payouts:

1. Purpose & Required Services for Each Wallet:
- 123000260 — MEEM GENERAL (Subscriptions & Ads Account):
  • Purpose: Direct payments from sellers for Subscription plans and Advertisements go 100% into this wallet. No splitting is required here.
  • Services needed: Merchant Payment (Push USSD) + User Info (optional Cash In for refunds).

- 123000258 — MEEM MAIN (Customer Checkout & Split Account):
  • Purpose: Collects 100% of customer online checkout payments (Marketplace Products, Services, Hotels, Food) in a single Push USSD transaction. Once an order is delivered/completed, the amount needs to be split into Seller payout, Platform Commission (123000259), and Product Delivery Boy fee (123000261).
  • Services needed: Merchant Payment (Push USSD) + Cash In + User Info.

- 123000259 — MEEM PRIVATE (Commission Account):
  • Purpose: Receives our platform commission share from 123000258. It does NOT collect direct payments from customers at checkout.
  • Services needed: User Info (for balance/transaction enquiry) + Cash In (optional for operational withdrawals). Merchant Payment is not required.

- 123000261 — MEEM DELIVERY (Delivery Boys Account):
  • Purpose: Holds the delivery fee share for product orders (moved from 123000258) and disburses earnings to our Delivery Boys (Riders). It does NOT collect direct payments from customers at checkout.
  • Services needed: Cash In + User Info. Merchant Payment is not required.

2. Important Questions on Splitting & Payouts (Sellers and Riders):
Since a customer only approves one Push USSD prompt at checkout into 123000258 (MEEM MAIN), we need your confirmation on how the funds move afterward:
a) Splitting Commission (to 123000259) & Delivery Fee (to 123000261):
   - Does AfriMoney offer any automatic split-payment API during checkout, OR should we transfer those respective amounts after delivery from 123000258 -> 123000259 (Commission) and 123000258 -> 123000261 (Delivery Fee)?
   - Can the Cash In API (POST /CashIn/1.0) transfer funds between our own merchant wallets (123000258 -> 123000259 and 123000261), or is a separate wallet-to-wallet / channel-to-channel service or productId required? If not supported via API, how should merchant-to-merchant sweeps be done?

b) Paying Sellers & Delivery Boys (Riders) to Their Personal Accounts:
   - After an order is fulfilled, can we use the Cash In API from 123000258 (MEEM MAIN) to send payouts to our Sellers' personal AfriMoney subscriber accounts, and Cash In from 123000261 (MEEM DELIVERY) to send payouts to our Delivery Boys' (Riders') personal AfriMoney subscriber accounts?
   - Could you please share the exact UAT endpoint path + request payload/parameters for Cash In (and confirm whether wallet balance check / RBEREQ is enabled under User Info)?

3. Callback Webhook & Credentials:
- Webhook URL to whitelist: https://www.meeemsl.com/api/afrimoney/callback
- Method: POST (Content-Type: application/json)
- Note: Each transaction uses a distinct external reference prefix (ORD/FOOD/HTL vs SUBP/SUBH/SUBR/AD), so this single webhook works for both 123000258 (MEEM MAIN) and 123000260 (MEEM GENERAL) (and can also be mapped to 123000259 / 123000261 if every wallet requires a callback configured).
- Please also confirm whether 123000258–123000261 are UAT or Production wallets, share the API Key / MPIN / OAuth Consumer Key & Secret for each wallet, and confirm that callbacks can reach our public HTTPS webhook directly (or via VPN 172.31.22.33:8080).
```

---

### Phase 3: DevOps Setup & Live Verification *(Final Readiness)*

1. **AWS EC2 Nginx Bridge Updates:**
   - Verify the EC2 Nginx bridge allows and forwards **`POST /afrimoney/CashIn/1.0`** across the strongSwan IPSec VPN tunnel to AfriMoney (alongside `/token`, `/push-ussd/merchant-payment/v1.0`, and `/UserInfoJ/1.0`).
   - If AfriMoney's private servers cannot send callbacks directly to public HTTPS `https://www.meeemsl.com/api/afrimoney/callback`, configure the EC2 listener on `172.31.22.33:8080` to proxy/forward `/api/afrimoney/callback` to `https://www.meeemsl.com/api/afrimoney/callback`.
   - Confirm via AWS Amplify CloudWatch logs whether UAT callbacks arrive on `/api/afrimoney/callback`.
2. **AWS Amplify Environment Variables:**
   - Configure per-wallet variables (`AFRIMONEY_MAIN_MSISDN=123000258`, `AFRIMONEY_PRIVATE_MSISDN=123000259`, `AFRIMONEY_GENERAL_MSISDN=123000260`, `AFRIMONEY_DELIVERY_MSISDN=123000261`, plus corresponding `API_KEY`, `PIN`, and Consumer Key/Secret values).
3. **Database Migration & App Deployment:**
   - Run Prisma migration (`prisma migrate deploy` / `prisma db push`) against production/staging DB and deploy the Phase 1 codebase to AWS Amplify.
4. **End-to-End Verification Checklist:**
   - **AfriMoney Product Order:** Pays into `123000258` $\rightarrow$ Callback marks order `COMPLETED` without 100 `FTXNENQ` polls $\rightarrow$ Rider delivers with OTP $\rightarrow$ Split Ledger records `MAIN` (Seller Net), `PRIVATE` (Commission %), `DELIVERY` (Rider Fee) $\rightarrow$ Test `USERINFOREQ` + `CashIn/1.0` payout from `123000261` to Rider & `123000258` to Seller.
   - **AfriMoney Hotel / Food / Service Order:** Pays into `123000258` $\rightarrow$ Fulfillment splits into `MAIN` (Seller Net) + `PRIVATE` (Commission %).
   - **AfriMoney Subscription / Ad:** Charges directly into `123000260` $\rightarrow$ Split Ledger records 100% under `GENERAL`.
   - **Float Payment (Order + Sub/Ad):** Charges single Flot merchant account $\rightarrow$ Split Ledger identically divides `MAIN`, `PRIVATE`, `GENERAL`, `DELIVERY` in Admin Finance UI.
   - **COD Order (Platform Rider Product + Direct Seller):** Records `MAIN`, `PRIVATE`, `DELIVERY` splits identically with accurate `COD_CASH_HELD` vs. `YET_TO_PAY` states.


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

#### G1. [AFRI] [CODE] CashIn / UserInfo / Balance payloads must be verified before coding
- AfriMoney granted **"Merchant payment, Cash in and User info"** only. They did **not** mention a balance-enquiry (`RBEREQ`) or merchant-to-merchant transfer permission.
- Action: Confirm with AfriMoney (add to Phase 2 message):
  1. Exact CashIn endpoint path + JSON body for UAT.
  2. Whether wallet balance enquiry is included in "User info".
  3. Whether CashIn can target another merchant wallet (`123000258` → `123000259` / `123000261`). If **not**, sweeps to PRIVATE / DELIVERY must be done manually (AfriMoney portal) and only *recorded* in our ledger.
  4. Are `123000258`–`123000261` **UAT or Production** wallets? (Current code default is UAT `123000306`.)

#### G2. [DECISION] [CODE] Platform coupon discount absorption breaks the bucket totals
- Per `txt/SELLERS_PAYMENT_LEDGER_AND_PAYOUT_IMPLEMENTATION_GUIDE.txt`: *"Platform coupon discounts are absorbed by the platform, never deducted from the seller's net earnings."*
- Effect: customer pays `gross − coupon` into MAIN, but seller net + commission + delivery are calculated on **gross**. MAIN will be short by the coupon amount.
- Decision needed: coupon cost is charged to **PRIVATE (commission)** bucket (recommended → negative `COUPON_ABSORBED` row in PRIVATE), or tracked as a separate "Platform Marketing Expense".
- Same rule needed for **100% coupon** orders (`totalAmount = 0`) and subscription/ad coupons (`SubscriptionPurchase.discountAmount`).

#### G3. [CODE] COD commission receivable is not tracked (Services, Hotel, Restaurant, Self-Delivery Product)
- Code check: `seller-order-line-settlement.ts`, `hotel-ledger.ts`, `restaurant-ledger.ts` mark COD as `COD_COLLECTED_BY_SELLER` and do **not** credit/debit anything. The seller keeps 100% cash, so the **platform commission is never collected**.
- No `remit` / `commission receivable` logic exists in `src/` or `prisma/schema.prisma`.
- Fix: For COD-by-seller, create a PRIVATE split row with `settlementState = "COMMISSION_RECEIVABLE"` and **debit** the seller `netBalance` by the commission (or deduct from the next prepaid payout). Admin view must show "Commission owed by sellers".

#### G4. [CODE] Rider COD cash remittance is not tracked (Product orders)
- Code check: `delivery-dispatch.ts` stores `codAmountCollected` (items + delivery fee) and sets `COD_COLLECTED_BY_RIDER`, but the rider's `netBalance` is **not debited** for the item cash he holds, while the seller is still credited `YET_TO_PAY` by `applySellerCreditForOrderLineDelivered` (platform owes the seller money it never received).
- Fix: Add rider cash-holding ledger (`RiderBalanceTransaction` reason `COD_CASH_HELD` DEBIT for item amount) + Admin "Rider cash remittance" action that clears it when the rider deposits cash into MAIN (`123000258`) or the Float account.

#### G5. [CODE] Refunds, returns, cancellations and exchanges need split reversals
- Plan only mentioned hotel cancellation reversal. Also required:
  - Product return refund (`src/lib/return-refund-wallet.ts`, `ReturnRequest`, seller debit `SellerBalanceTransaction`) → reverse MAIN + PRIVATE (+ DELIVERY if applicable).
  - Exchange top-up payments (`ReturnRequest.exchangeTopUpAmount`) and refund-difference wallet credits → new split rows.
  - Late-success recovery after cancel (`reconcileOrderPayment` wasCancelled path in `src/lib/afrimoney-reconcile.ts`) → must not double-create splits (use the idempotency key).
  - Customer refund source: AfriMoney refunds come from MAIN (or GENERAL for sub/ad); Flot refunds are manual (per Flot response).

#### G6. [DECISION] Food order delivery fee bucket
- `FoodOrder.deliveryFee` exists, but riders are only linked to product `Order` (`RiderDeliveryAssignment.orderId → Order`). Your requirement says DELIVERY bucket is for **product** delivery boys.
- Decision needed: Food `deliveryFee` goes to **MAIN (restaurant)**, **PRIVATE (platform)**, or **DELIVERY**? Plan currently splits Food only into MAIN + PRIVATE — the delivery fee is unassigned.

#### G7. [CODE] Payment status enquiry must use the correct wallet
- Not only Push USSD — every **verify / enquiry / reconcile** call must use the same wallet config used for the payment:
  - `src/lib/afrimoney-reconcile.ts` (`queryAfriMoneyOutcome`) → MAIN
  - `src/lib/ad-payment.ts` (line ~210) and `src/lib/subscriptions.ts` (line ~1662) → GENERAL
  - `src/app/api/afrimoney/test/route.ts` diagnostics → add `?wallet=MAIN|PRIVATE|GENERAL|DELIVERY`
  - `src/app/mobileapi/_helpers/ad-afrimoney.ts` → GENERAL
- Callback route must decide wallet/section from the ref prefix (`ORD/FOOD/HTL` = MAIN, `AD/SUBP/SUBH/SUBR` = GENERAL) and store `merchantWallet` in `PaymentLog`.

#### G8. [CODE] Other payment sources not covered by the split engine
- **Apple IAP subscriptions** (`src/lib/ApplePay/unified-seller-subscription.ts`, `paymentMethod: "APPLE_IAP"`) → GENERAL bucket, gateway `APPLE_IAP` (money settles in Apple account).
- **Customer ads** (`SellerAd.customerUserId`) → GENERAL bucket too.
- **Free trial / Go-live free / Admin grant / 100% coupon** (`SubscriptionPurchase.paymentMethod`) → zero-amount, skip split or write a 0-value audit row.
- **Service orders via `place-service-order`**: `src/app/api/customer/checkout/place-service-order/route.ts` hard-codes `paymentMethod: "COD"` (line 155) → COD split rules (G3) apply.

#### G9. [CODE] Historical data, in-flight payments & migration
- Backfill `PlatformSplitLedger` for already delivered/confirmed orders, bookings, food orders, paid subs/ads (one-time admin script/endpoint, idempotent).
- In-flight PENDING AfriMoney payments created against the old wallet (`123000306`) must still verify with the **old** config — store `merchantWallet` on each payment record (Order / FoodOrder / HotelBooking / SellerAd / SubscriptionPurchase) at creation time and use it for enquiry.

#### G10. [CODE] Security & money-movement safety for CashIn
- Remove hard-coded UAT secrets from `src/lib/afrimoney.ts` defaults (consumer key/secret, API key, PIN `"1234"`) before production; MPINs only from env/secret manager.
- CashIn must be idempotent: unique `externalReferenceId` per payout, persist request **before** calling AfriMoney, never auto-retry a timed-out CashIn without a status enquiry first (prevents double payout).
- Admin RBAC: only finance/super-admin roles can trigger CashIn/sweeps (`src/lib/rbac.ts`, `src/lib/permissions.ts`), with maker-checker (request + approve) for amounts above a threshold.
- Log every CashIn in `PaymentLog` (`eventType: DISBURSED`, `gateway: AFRIMONEY`, `merchantWallet`).

#### G11. [CODE] Rounding & reconciliation rule
- Money fields mix `Float` (Order, OrderItem, HotelBooking, FoodOrder) and `Decimal` (netBalance, balance transactions). Rule: compute splits in Decimal / 2dp, and put any rounding remainder into PRIVATE so `MAIN + PRIVATE + DELIVERY = amount paid (+ coupon adjustment)` exactly.
- Add a daily reconciliation check: sum of ledger by bucket vs AfriMoney wallet balances (if balance API allowed) / Float statement.

#### G12. [DECISION] Sweep timing
- Per-transaction sweep (MAIN → PRIVATE / DELIVERY on every delivery) = many small transfers. Recommended: **daily or weekly batch sweep** (Admin button or cron) using ledger totals. Client to confirm.

#### G13. [CODE] [DEVOPS] Config, env template & mobile docs
- `env.template` has **no AFRIMONEY variables at all** (only Flot) → add all 4-wallet variables (`AFRIMONEY_MAIN_MSISDN`, `AFRIMONEY_MAIN_API_KEY`, `AFRIMONEY_MAIN_PIN`, … for PRIVATE / GENERAL / DELIVERY, plus bridge/token vars).
- Polling change (G7 / Phase 1.2) changes `pollingIntervalMs` / `pollingTimeoutSeconds` returned to mobile in `place-order` responses → update `txt/MOBILE_AFRIMONEY_5MIN_AND_RECHECK_UPDATE_GUIDE.txt` and notify mobile dev.
- Update `txt/SYSTEM_PAYMENT_FLOW_AND_GATEWAY_INTEGRATION_DOC.txt` (it describes 3 accounts) to the final 4-wallet model after Phase 1.

#### G14. [DEVOPS] Callback per wallet
- AfriMoney: *"every number can have one callback"*. Ask them to set the **same** URL on `123000258` and `123000260` (the only collecting wallets). If CashIn sends callbacks, also on `123000259` / `123000261`.
- DevOps must confirm the callback path reaches Amplify (public HTTPS vs VPN `172.31.22.33:8080` forward) — still unverified from previous tests (0 callbacks seen on the bridge).

### 4.3 Decisions Needed From Client Before Phase 1 Coding

| # | Question | Recommended |
| :--- | :--- | :--- |
| D1 | Who bears platform coupon discounts? (G2) | Charge to PRIVATE bucket |
| D2 | Food delivery fee goes to which bucket? (G6) | DELIVERY if platform rider, else MAIN |
| D3 | COD commission collection method? (G3) | Debit seller netBalance / deduct from next payout |
| D4 | Sweep frequency MAIN → PRIVATE / DELIVERY? (G12) | Daily batch |
| D5 | Are seller payouts via AfriMoney CashIn automatic or admin-approved? (G10) | Admin-approved (maker-checker) |

### 4.4 Updated Phase 1 Order (with gaps)
1. Schema: buckets + `PlatformSplitLedger` + `merchantWallet` on payment records & `PaymentLog` (G7, G9).
2. AfriMoney multi-wallet config + correct wallet on push **and** enquiry + callback persistence/fallback + polling fix (G7).
3. Split engine incl. coupon absorption, COD commission receivable, rider COD cash, refunds/returns/exchange reversals, Apple IAP/customer ads/free plans (G2–G5, G8, G11).
4. Admin 4-bucket dashboard + receivables + rider remittance + payout/sweep (manual first).
5. CashIn / UserInfo / Balance client **after** AfriMoney confirms payloads (G1, G10).
6. Backfill script + env template + docs update (G9, G13).
