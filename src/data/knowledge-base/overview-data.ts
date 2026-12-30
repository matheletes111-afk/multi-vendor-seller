import type {
  AuthConceptDoc,
  DbModelDoc,
  FolderMapItem,
  PanelGuideDoc,
  WorkflowDoc,
} from "./types"

export const PANEL_GUIDES: PanelGuideDoc[] = [
  {
    id: "admin",
    name: "Admin & Backoffice Panel",
    role: "ADMIN (+ Backoffice Staff RBAC)",
    webBasePath: "/admin & /backoffice",
    webApiPrefix: "/api/admin/* & /api/backoffice/*",
    mobileApiPrefix: "Web only (no mobile admin app)",
    whatItIs:
      "The master control center for platform owners and staff. Approves sellers and riders, monitors orders, releases payouts, checks payment logs, and manages roles.",
    whoUsesIt: "Super Admin (full access) and Backoffice Staff (only allowed modules).",
    mainPages: [
      "/admin",
      "/admin/all-sellers",
      "/admin/payouts",
      "/admin/riders/live-track",
      "/admin/payment-logs",
      "/admin/roles",
      "/admin/knowledge-base",
    ],
    keyFeatures: [
      "Approve, suspend, or set commission for all 4 seller types",
      "Review payouts, wallet transfers (AfriMoney & Orange Money), and split ledgers",
      "Track riders live on map and review delivery/no-show monitoring",
      "Manage banners, coupons, subscription plans, seller ads, and support tickets",
      "Create Backoffice Staff roles with module-by-module permissions",
    ],
  },
  {
    id: "customer",
    name: "Customer Storefront & Account",
    role: "CUSTOMER",
    webBasePath: "/browse, /customer, /cart, /checkout",
    webApiPrefix: "/api/customer/* & /api/home/*",
    mobileApiPrefix: "/mobileapi/v1/* & /mobileapi/customer/*",
    whatItIs:
      "The shopping, food ordering, hotel booking, and service booking app for everyday buyers.",
    whoUsesIt: "Buyers on web browser or Customer Mobile App.",
    mainPages: [
      "/browse",
      "/product/[id]",
      "/service/[id]",
      "/hotels",
      "/foods",
      "/cart",
      "/checkout",
      "/my-orders",
    ],
    keyFeatures: [
      "Browse products, services, restaurants, and hotels (guest or logged in)",
      "Save wishlist, recent searches, cart items, and delivery addresses",
      "AI-assisted delivery region matching during checkout",
      "Pay via Cash on Delivery, Wallet, Stripe, AfriMoney, Orange Money, or Float",
      "Track orders, scan invoice QR codes, request returns or exchanges",
    ],
  },
  {
    id: "product-seller",
    name: "Product Seller Panel",
    role: "SELLER_PRODUCT",
    webBasePath: "/product-seller",
    webApiPrefix: "/api/product-seller/*",
    mobileApiPrefix: "/mobileapi/product-seller/*",
    whatItIs:
      "The shop dashboard where merchants add physical products, manage variants and stock, ship orders, and request payouts.",
    whoUsesIt: "Physical store owners selling goods.",
    mainPages: [
      "/product-seller",
      "/product-seller/products",
      "/product-seller/orders",
      "/product-seller/admanagement",
      "/product-seller/subscription",
    ],
    keyFeatures: [
      "Add products one by one or via Excel/CSV bulk import",
      "AI weight & box size estimator (Gemini) for shipping calculation",
      "Accept orders, choose self-delivery or rider dispatch, handle return/exchange",
      "Buy subscription plans and promoted ads",
    ],
  },
  {
    id: "service-seller",
    name: "Service Seller Panel",
    role: "SELLER_SERVICE",
    webBasePath: "/service-seller",
    webApiPrefix: "/api/service-seller/*",
    mobileApiPrefix: "/mobileapi/service-seller/*",
    whatItIs:
      "The portal for professionals offering bookable appointments or fixed-price services (repairs, salon, cleaning, etc.).",
    whoUsesIt: "Service providers and technicians.",
    mainPages: [
      "/service-seller",
      "/service-seller/services",
      "/service-seller/orders",
      "/service-seller/subscription",
    ],
    keyFeatures: [
      "Create service packages with time slots or fixed pricing",
      "Manage customer service bookings and completion status",
      "Track net worth, payouts, reviews, and ad campaigns",
    ],
  },
  {
    id: "hotel-seller",
    name: "Hotel Seller Panel",
    role: "SELLER_HOTEL",
    webBasePath: "/hotel-seller",
    webApiPrefix: "/api/hotel-seller/*",
    mobileApiPrefix: "/mobileapi/hotel-seller/*",
    whatItIs:
      "The hospitality dashboard where hotel owners list properties, room types, nightly prices, and manage guest bookings.",
    whoUsesIt: "Hotels, guesthouses, and lodges.",
    mainPages: [
      "/hotel-seller",
      "/hotel-seller/hotels",
      "/hotel-seller/bookings",
      "/hotel-seller/subscription",
    ],
    keyFeatures: [
      "Create and edit hotel listings, room inventory, and photos",
      "View guest check-ins, booking payments, and cancellations",
      "Track hotel ledger revenue, payouts, and promoted ads",
    ],
  },
  {
    id: "restaurant-seller",
    name: "Restaurant Seller Panel",
    role: "SELLER_RESTAURANT",
    webBasePath: "/restaurant-seller",
    webApiPrefix: "/api/restaurant-seller/*",
    mobileApiPrefix: "/mobileapi/restaurant-seller/*",
    whatItIs:
      "The kitchen & menu dashboard where restaurants upload dishes, manage daily orders, and track food delivery revenue.",
    whoUsesIt: "Restaurants and food vendors.",
    mainPages: [
      "/restaurant-seller",
      "/restaurant-seller/foods",
      "/restaurant-seller/orders",
      "/restaurant-seller/subscription",
    ],
    keyFeatures: [
      "Manage food menu items individually or via bulk import",
      "Update live order cooking/dispatch status",
      "View restaurant ledger earnings, payouts, and reviews",
    ],
  },
  {
    id: "rider",
    name: "Delivery Rider App & Portal",
    role: "RIDER",
    webBasePath: "/riderapp",
    webApiPrefix: "/api/riderapp/*",
    mobileApiPrefix: "/mobileapi/rider/*",
    whatItIs:
      "The driver workspace for accepting delivery jobs, sharing live GPS location, verifying delivery OTPs, and cashing out earnings.",
    whoUsesIt: "2-wheeler, 3-wheeler, and 4-wheeler delivery riders.",
    mainPages: [
      "/riderapp",
      "/riderapp/onboarding",
      "/riderapp/orders",
      "/riderapp/revenue",
    ],
    keyFeatures: [
      "Go online/offline and pick working delivery zones",
      "Receive offered orders (filtered by AI vehicle size check)",
      "Stream live GPS coordinates to Socket.IO & database",
      "Complete deliveries with OTP verification and request payouts",
    ],
  },
]

export const CORE_WORKFLOWS: WorkflowDoc[] = [
  {
    id: "checkout-payment",
    title: "1. How Customer Checkout & Payment Works",
    summary:
      "From adding items to cart until money is verified and split between Seller, Rider, and Platform.",
    steps: [
      {
        step: "Browse & Add to Cart",
        detail: "Customer adds products to cart (saved in database or merged from guest cart after login).",
        where: "/api/customer/cart • /mobileapi/customer/cart",
      },
      {
        step: "Address & AI Region Matching",
        detail: "When customer enters an address, Gemini AI maps messy street/city text to an official delivery zone so shipping fee is calculated accurately.",
        where: "src/lib/ai-region-matcher.ts • /api/customer/checkout/ai-match-region",
      },
      {
        step: "Order Created & Payment Started",
        detail: "Order is created in PENDING state (or confirmed immediately for COD/Wallet) and sent to Stripe, AfriMoney, Orange Money, or Float.",
        where: "/api/customer/checkout/place-order • /mobileapi/customer/checkout/place-order",
      },
      {
        step: "Webhook / Verify Payment",
        detail: "Payment gateway calls our webhook (or app polls verify-payment). On success, order moves to confirmed and split ledger records seller & platform shares.",
        where: "/api/webhooks/* • /api/afrimoney/callback • src/lib/platform-split-ledger.ts",
      },
    ],
  },
  {
    id: "rider-dispatch",
    title: "2. How Live Rider Dispatch & GPS Tracking Works",
    summary:
      "How the system picks the right vehicle size, sends jobs to riders, and streams live location on the map.",
    steps: [
      {
        step: "AI Vehicle Selection",
        detail: "Gemini AI + weight/size rules decide if an order needs a 2-wheeler bike, 3-wheeler keke, or 4-wheeler van.",
        where: "src/lib/ai-vehicle-matcher.ts",
      },
      {
        step: "Offer Job to Rider",
        detail: "Dispatch logic offers the order to matching online riders. Admin or seller can also manually assign an available rider.",
        where: "src/lib/delivery-dispatch.ts • /api/admin/orders/[id]/assign-rider",
      },
      {
        step: "Live GPS Streaming via Socket.IO",
        detail: "Rider app sends lat/lng to /api/riderapp/location (or /mobileapi/rider/location), which forwards it to socket-server.js on port 3001 so customers & admins watch live.",
        where: "socket-server.js • src/lib/order-location.ts",
      },
      {
        step: "Stale Job Sweeper",
        detail: "If a rider ignores or delays an accepted job, the dispatch sweeper automatically reassigns or flags no-shows.",
        where: "/api/internal/dispatch-sweeper",
      },
    ],
  },
  {
    id: "seller-lifecycle",
    title: "3. Seller Onboarding, Approval & Subscriptions",
    summary:
      "What happens from the moment a new seller registers until they can sell live on MEEEM.",
    steps: [
      {
        step: "Sign Up + OTP Verification",
        detail: "Seller registers with email/phone + Turnstile bot check, then verifies OTP sent via SendGrid or Twilio.",
        where: "/api/[panel]/auth/registration & verify-otp",
      },
      {
        step: "Onboarding Form & KYC Documents",
        detail: "Seller submits business info, bank/mobile money details, and documents (stored on AWS S3). Middleware blocks dashboard pages until completed.",
        where: "src/middleware.ts • /api/[panel]/onboarding",
      },
      {
        step: "Admin Approval",
        detail: "Admin reviews seller KYC under /admin/all-sellers and approves or rejects. Daily reminder/drip emails nudge unfinished sellers.",
        where: "/api/admin/sellers/[id]/approve • /api/cron/seller-daily-drip",
      },
      {
        step: "Subscription & Ads",
        detail: "Sellers can upgrade plans using Stripe, AfriMoney, Orange Money, Float, or Apple In-App Purchase (iOS). Cron expires old plans automatically.",
        where: "/api/cron/subscription-lifecycle • /mobileapi/seller/iap/*",
      },
    ],
  },
  {
    id: "payouts-splits",
    title: "4. Seller Payouts & Payment Change Requests",
    summary:
      "How earnings move from customer orders into seller/rider wallets and bank/mobile-money payouts.",
    steps: [
      {
        step: "Ledger Recording",
        detail: "Each paid order records platform commission, delivery share, and seller net earnings.",
        where: "src/lib/platform-split-ledger.ts • src/lib/hotel-ledger.ts • src/lib/restaurant-ledger.ts",
      },
      {
        step: "Partner Requests Payout",
        detail: "Sellers and riders request withdrawals from their earned balance.",
        where: "/api/[panel]/payout-requests",
      },
      {
        step: "Admin Disbursement",
        detail: "Admin reviews payout requests and transfers funds (including direct AfriMoney / Orange Money wallet transfers).",
        where: "/api/admin/payouts/disburse • /api/admin/payouts/sweep",
      },
      {
        step: "Bank / Wallet Change Lock",
        detail: "For fraud safety, partners cannot silently swap payout numbers — they submit a payment change request for Admin approval.",
        where: "/api/partner/payment-change-request • /api/admin/payment-change-requests",
      },
    ],
  },
]

export const FOLDER_MAP: FolderMapItem[] = [
  {
    path: "src/app/",
    purpose: "All website pages (Customer storefront, 4 Seller panels, Rider portal, Admin & Backoffice panels).",
  },
  {
    path: "src/app/api/",
    purpose: "422 Next.js backend API routes for Web panels, payment webhooks, cron jobs, and internal tools.",
  },
  {
    path: "src/app/mobileapi/",
    purpose: "359 dedicated mobile API routes using JWT Bearer tokens for Customer, Seller, and Rider mobile apps.",
  },
  {
    path: "src/lib/",
    purpose: "Shared business logic: Auth, Prisma client, Payment gateways, Gemini AI, S3 uploads, Twilio SMS, SendGrid Email, Firebase Push, Dispatch.",
  },
  {
    path: "src/components/ & src/ui/",
    purpose: "Reusable React UI components (Radix UI + Tailwind CSS buttons, cards, tables, modals, forms).",
  },
  {
    path: "src/middleware.ts",
    purpose: "Route guard that checks NextAuth login cookie, role match, seller onboarding status, and suspension before loading protected pages.",
  },
  {
    path: "prisma/schema.prisma",
    purpose: "Single source of truth for all PostgreSQL database tables, columns, and enums.",
  },
  {
    path: "socket-server.js",
    purpose: "Separate Node.js Socket.IO server (port 3001) handling real-time rider GPS coordinates and live order tracking.",
  },
  {
    path: "scripts/",
    purpose: "CLI maintenance & cron runner scripts (database seed, Apple IAP plan linker, daily drip emails, subscription lifecycle).",
  },
]

export const AUTH_CONCEPTS: AuthConceptDoc[] = [
  {
    id: "web-nextauth",
    title: "Web Authentication (NextAuth v5 Cookies)",
    forWho: "All Web Browser Panels",
    howItWorks:
      "When someone logs in on the website, NextAuth creates an encrypted HTTP-only session cookie. Every web page and /api/* route checks auth() automatically.",
    keyFiles: ["src/lib/auth.ts", "src/middleware.ts", "src/app/api/nextauth/[...nextauth]/route.ts"],
    details: [
      "Supports Email/Phone + Password, Email OTP, Phone SMS OTP, 2FA, and Google/Facebook OAuth.",
      "Session includes user.id, user.role, seller approval/onboarding flags, and backoffice staff permissions.",
      "Middleware automatically redirects unapproved or mid-onboarding sellers to /onboarding or /settings.",
    ],
  },
  {
    id: "mobile-jwt",
    title: "Mobile App Authentication (JWT Bearer Tokens)",
    forWho: "Flutter / iOS / Android Mobile Apps",
    howItWorks:
      "Mobile apps do not rely on browser cookies. After login or OTP verify, the server returns an accessToken and refreshToken. Every protected /mobileapi/* call sends Authorization: Bearer <accessToken>.",
    keyFiles: [
      "src/lib/mobile-jwt.ts",
      "src/lib/mobile-auth.ts",
      "src/app/mobileapi/_helpers/customer-auth.ts",
      "src/app/mobileapi/_helpers/seller-auth.ts",
      "src/app/mobileapi/_helpers/rider-auth.ts",
    ],
    details: [
      "Optional extra app-level protection via x-mobile-app-secret header when ENFORCE_MOBILE_APP_SECRET=true.",
      "Each panel has its own auth helper that verifies token role and checks if account is suspended.",
      "Live status endpoints (/mobileapi/*/live-status) let mobile apps check approval/onboarding changes in real time.",
    ],
  },
  {
    id: "admin-rbac",
    title: "Super Admin vs Backoffice Staff (RBAC)",
    forWho: "Admin & Backoffice Portal",
    howItWorks:
      "Both Super Admin and Staff share UserRole.ADMIN, but Backoffice Staff have isBackofficeUser = true and a list of allowed module keys. Super Admin bypasses all checks.",
    keyFiles: ["src/lib/rbac.ts", "src/lib/permissions.ts", "src/app/admin/layout-client.tsx"],
    details: [
      "21+ permission modules exist (orders, payouts, riders, products, hotels, restaurant-orders, etc.).",
      "Sensitive pages like /admin/roles, /admin/riders/monitoring, and /admin/knowledge-base are locked to Super Admin only.",
      "Backoffice staff log in at /backoffice/login while Super Admin logs in at /admin/login.",
    ],
  },
  {
    id: "cron-webhook-auth",
    title: "Cron Jobs, Internal & Webhook Security",
    forWho: "Automated Servers & Payment Gateways",
    howItWorks:
      "Automated callers have no user account, so they authenticate with shared secret headers or cryptographic signatures.",
    keyFiles: [
      "src/app/api/cron/subscription-lifecycle/route.ts",
      "src/app/api/internal/dispatch-sweeper/route.ts",
      "src/app/api/webhooks/stripe/route.ts",
      "src/app/api/afrimoney/callback/route.ts",
    ],
    details: [
      "Cron & internal routes check x-cron-secret, x-internal-secret, or Authorization: Bearer <CRON_SECRET>.",
      "Stripe verifies stripe-signature; Float verifies HTTP Basic Auth; Apple IAP verifies signed JWS payloads.",
      "AfriMoney & Orange Money verify callback secrets/tokens AND double-check status directly with the gateway.",
    ],
  },
]

export const DB_MODELS: DbModelDoc[] = [
  {
    name: "User",
    purpose: "Master login account for every Customer, Seller, Rider, and Admin.",
    keyRelations: "Links to Seller, Rider, BackofficeRole, UserAddress, Order, HotelBooking, FoodOrder.",
  },
  {
    name: "Seller",
    purpose: "Storefront profile for Product, Service, Hotel, or Restaurant sellers (KYC, approval, bank/wallet details, balance).",
    keyRelations: "Belongs to User; owns Products, Services, Hotels, RestaurantMenus, Subscriptions, Ads.",
  },
  {
    name: "Product & ProductVariant",
    purpose: "Physical items for sale and their size/color/SKU variants, prices, stock, and weight/dimensions.",
    keyRelations: "Belongs to Seller and Category/Subcategory.",
  },
  {
    name: "Order & OrderItem",
    purpose: "Customer product or service checkout order, payment status, shipping address, and individual line items (including returns/exchanges).",
    keyRelations: "Belongs to User (customer); links to Seller, RiderDeliveryAssignment, PaymentLog.",
  },
  {
    name: "Hotel, HotelRoom & HotelBooking",
    purpose: "Hotel properties, room inventory, nightly rates, and guest room reservations.",
    keyRelations: "Belongs to Hotel Seller and Customer.",
  },
  {
    name: "FoodItem & FoodOrder",
    purpose: "Restaurant dishes/menus and customer food delivery orders.",
    keyRelations: "Belongs to Restaurant Seller and Customer.",
  },
  {
    name: "Rider & RiderDeliveryAssignment",
    purpose: "Rider vehicle type (2/3/4 wheeler), documents, live GPS coordinates, online status, and assigned delivery jobs.",
    keyRelations: "Belongs to User; links to Order and PayoutRequest.",
  },
  {
    name: "SubscriptionPlan & SellerSubscription",
    purpose: "Subscription tiers (FREE, STANDARD, PREMIUM) and active/queued vendor billing records (Stripe, Mobile Money, Apple IAP).",
    keyRelations: "Links to Seller and Plan.",
  },
  {
    name: "SellerAd",
    purpose: "Promoted/sponsored ads created by sellers or customers with approval status, impressions, clicks, and payment info.",
    keyRelations: "Belongs to Seller or User.",
  },
  {
    name: "PaymentLog & PlatformSplitLedger",
    purpose: "Full audit trail of every payment gateway call, webhook, error, and how money was split between seller, rider, and platform.",
    keyRelations: "Tracks Order, FoodOrder, HotelBooking, Subscription, and SellerAd.",
  },
  {
    name: "PayoutRequest & PaymentChangeRequest",
    purpose: "Seller/Rider withdrawal requests and requests to unlock/update bank or mobile money payout accounts.",
    keyRelations: "Belongs to Seller or Rider; reviewed by Admin.",
  },
]
