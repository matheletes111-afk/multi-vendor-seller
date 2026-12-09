# Mobile Seller API — 2-Step Bulk & Single Soft-Delete Guide
**Panels Covered:** Product Seller, Service Seller, Restaurant Seller (Foods), Hotel Seller (Hotels & Rooms)

---

## 1. Key Behavior & Business Rules

1. **Soft Delete Only (`isDeleted: true`, `isActive: false`)**
   - Items are never hard-deleted from the database.
   - `Product` and `Service` slugs are automatically suffixed with `-deleted-<timestamp>-...` so sellers can re-create items with the same name later without duplicate-slug errors.
   - Deleting a `Hotel` automatically soft-deletes (`isDeleted: true`, `isActive: false`) all child `Room` records inside the same database transaction.
   - Any `ACTIVE` or `PENDING_APPROVAL` `SellerAd` linked to a soft-deleted Product, Service, Food, or Hotel is automatically paused (`status: "PAUSED"`).
2. **Customer Order / Booking Protection (Historical + Active)**
   - Any item with **1 or more** customer orders/bookings (`OrderItem`, `FoodOrderItem`, or `HotelBooking`) is **NEVER deleted**.
   - **Mixed Bulk Selection:** If a seller selects 5 items where 2 have customer orders and 3 do not:
     - The **3 unordered items** are soft-deleted.
     - The **2 ordered items** remain intact (`skippedItems` / `blockedItems`) and a clear descriptive message lists them.
   - **All Ordered:** Returns HTTP `409 Conflict` immediately in Step 1 (`canDelete: false`) with the exact blocked items list and counts.
   - **Live Race Guard:** Customer orders are re-checked inside `prisma.$transaction` during Step 2 in case a customer placed an order between Modal 1 and Modal 2.
3. **Suspended Seller Guard**
   - Suspended sellers (`isSuspended: true`) receive HTTP `403 Forbidden`.
4. **Mandatory 2-Step Confirmation (No Accidental Single-Tap Deletes)**
   - **Both** Bulk Delete and Single Delete enforce a **2-step API contract**:
     - **Step 1 (`confirmStep: 1`):** Preview only (no DB writes). Returns `deletableItems`, `blockedItems`, and a short-lived (`10m`) signed `confirmationToken`.
     - **Step 2 (`confirmStep: 2` + `confirmationToken`):** Validates the signed token, executes soft-delete inside a transaction, and returns the final deleted & skipped summary.
   - Calling `DELETE` without `confirmStep: 2` + valid `confirmationToken` will **never** mutate data.

---

## 2. Authentication

All endpoints require the seller's Mobile JWT Bearer Token:

```http
Authorization: Bearer <accessToken>
Content-Type: application/json
```

Allowed Roles per Panel:
- Product Seller: `SELLER_PRODUCT`
- Service Seller: `SELLER_SERVICE`
- Restaurant Seller: `SELLER_RESTAURANT`
- Hotel Seller: `SELLER_HOTEL`

---

## 3. Endpoints Matrix (Mobile API)

| Seller Panel | Action | Method & Endpoint | Request Body / Params |
| :--- | :--- | :--- | :--- |
| **Product Seller** | Bulk Soft-Delete | `DELETE /mobileapi/product-seller/product` | `{ "ids": ["..."], "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Product Seller** | Single Soft-Delete | `DELETE /mobileapi/product-seller/product/{id}` | `{ "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Service Seller** | Bulk Soft-Delete | `DELETE /mobileapi/service-seller/service` | `{ "ids": ["..."], "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Service Seller** | Single Soft-Delete | `DELETE /mobileapi/service-seller/service/{id}` | `{ "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Restaurant (Foods)** | Bulk Soft-Delete | `DELETE /mobileapi/restaurant-seller/foods` | `{ "ids": ["..."], "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Restaurant (Foods)** | Single Soft-Delete | `DELETE /mobileapi/restaurant-seller/foods/{id}` | `{ "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Hotel Seller** | Bulk Soft-Delete | `DELETE /mobileapi/hotel-seller/hotels` | `{ "ids": ["..."], "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Hotel Seller** | Single Soft-Delete | `DELETE /mobileapi/hotel-seller/hotels/{id}` | `{ "confirmStep": 1 \| 2, "confirmationToken"?: "..." }` |
| **Hotel Room** | Single Room Delete Guard | `DELETE /mobileapi/hotel-seller/rooms/{id}` | Blocks with `409` if room has bookings |

> **Query-string fallback (if mobile HTTP client strips `DELETE` bodies):**
> You may also pass `?ids=id1,id2&confirmStep=1` (Step 1) and `?ids=id1,id2&confirmStep=2&confirmationToken=<token>` (Step 2) — or `{ confirmStep, confirmationToken }` in URL query for single `/[id]` endpoints.
> Maximum batch size: **200 IDs** per bulk delete call.

---

## 4. List Endpoint Additions (UI Indicators)

Each panel's list (`GET`) response already includes or now includes order/booking counts so the app can optionally show an `"Ordered"` badge in list rows:
- `GET /mobileapi/product-seller/product` -> `item._count.orderItems`
- `GET /mobileapi/service-seller/service` -> `item._count.orderItems`
- `GET /mobileapi/restaurant-seller/foods` -> `item._count.orderItems`
- `GET /mobileapi/hotel-seller/hotels` -> `item._count.rooms`, `item._count.bookings`

---

## 5. Step-by-Step Request & Response Payloads

### Step 1: Preview & Order Check (Trigger when user taps "Delete Selected" or "Delete")

**Request:**
```http
DELETE /mobileapi/restaurant-seller/foods
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "ids": ["food_1", "food_2", "food_3"],
  "confirmStep": 1
}
```

#### Response 1A — Partial or Full Deletable (`200 OK`)
Open **Confirmation Modal 1** with `deletableItems`, `blockedItems` warning box (if non-empty), and store `confirmationToken` in memory.

```json
{
  "success": true,
  "confirmStep": 1,
  "canDelete": true,
  "requiresSecondConfirmation": true,
  "confirmationToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "message": "2 food items can be deleted. 1 food item have customer orders and will NOT be deleted (Jollof Rice (3 customer orders)). Complete second confirmation to proceed.",
  "summary": {
    "requestedCount": 3,
    "deletableCount": 2,
    "blockedCount": 1,
    "notFoundCount": 0
  },
  "deletableItems": [
    { "id": "food_1", "name": "Club Sandwich", "orderCount": 0 },
    { "id": "food_3", "name": "Iced Tea", "orderCount": 0 }
  ],
  "blockedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ],
  "skippedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ],
  "notFoundIds": [],
  "data": {
    "confirmStep": 1,
    "requiresSecondConfirmation": true,
    "confirmationToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "summary": {
      "requestedCount": 3,
      "deletableCount": 2,
      "blockedCount": 1,
      "notFoundCount": 0
    },
    "deletableItems": [
      { "id": "food_1", "name": "Club Sandwich", "orderCount": 0 },
      { "id": "food_3", "name": "Iced Tea", "orderCount": 0 }
    ],
    "blockedItems": [
      {
        "id": "food_2",
        "name": "Jollof Rice",
        "orderCount": 3,
        "reason": "Has 3 customer orders"
      }
    ]
  }
}
```

#### Response 1B — All Selected Items Have Customer Orders (`409 Conflict`)
Show **"Cannot Delete"** alert/dialog with `message` and `blockedItems` list. Do **not** proceed to Modal 2.

```json
{
  "success": false,
  "confirmStep": 1,
  "canDelete": false,
  "requiresSecondConfirmation": false,
  "error": "Cannot delete \"Jollof Rice\" because 3 customer orders exist.",
  "message": "Cannot delete \"Jollof Rice\" because 3 customer orders exist.",
  "summary": {
    "requestedCount": 1,
    "deletableCount": 0,
    "blockedCount": 1,
    "notFoundCount": 0
  },
  "deletableItems": [],
  "blockedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ],
  "skippedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ]
}
```

---

### Step 2: Final Confirmation & Execute Soft-Delete (Trigger from Confirmation Modal 2)

> **Mobile UX Guideline for 2 Confirmation Modals:**
> 1. **Modal 1 ("Confirm Delete — Step 1 of 2"):** Display `deletableItems` count/list and highlight any `blockedItems` with existing customer orders that will be skipped. Button: `"Continue (Step 1/2)"`.
> 2. **Modal 2 ("Final Confirmation — Step 2 of 2"):** Require an explicit checkbox (`"Yes, I confirm soft-deleting X items"`) before enabling `"Confirm Soft Delete"` button, then call Step 2 below.

**Request:**
```http
DELETE /mobileapi/restaurant-seller/foods
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "ids": ["food_1", "food_2", "food_3"],
  "confirmStep": 2,
  "confirmationToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

*(For single delete `DELETE /mobileapi/restaurant-seller/foods/{id}`, `ids` in the body is optional—just pass `{ "confirmStep": 2, "confirmationToken": "..." }`.)*

#### Response 2A — Success (`200 OK`)
```json
{
  "success": true,
  "confirmStep": 2,
  "message": "Successfully deleted 2 food items. 1 food item could not be deleted because customer orders exist: Jollof Rice (3 customer orders).",
  "count": 2,
  "deletedCount": 2,
  "skippedCount": 1,
  "deletedItems": [
    { "id": "food_1", "name": "Club Sandwich", "orderCount": 0 },
    { "id": "food_3", "name": "Iced Tea", "orderCount": 0 }
  ],
  "skippedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ],
  "blockedItems": [
    {
      "id": "food_2",
      "name": "Jollof Rice",
      "orderCount": 3,
      "reason": "Has 3 customer orders"
    }
  ],
  "notFoundIds": [],
  "data": {
    "count": 2,
    "deletedCount": 2,
    "skippedCount": 1,
    "deletedItems": [
      { "id": "food_1", "name": "Club Sandwich", "orderCount": 0 },
      { "id": "food_3", "name": "Iced Tea", "orderCount": 0 }
    ],
    "skippedItems": [
      {
        "id": "food_2",
        "name": "Jollof Rice",
        "orderCount": 3,
        "reason": "Has 3 customer orders"
      }
    ],
    "blockedItems": [
      {
        "id": "food_2",
        "name": "Jollof Rice",
        "orderCount": 3,
        "reason": "Has 3 customer orders"
      }
    ]
  }
}
```

#### Error Status Codes
- `400 Bad Request`: Missing IDs, >200 IDs, missing/expired `confirmationToken` (`10m` TTL), or `ids` mismatch with Step 1 token.
- `401 Unauthorized`: Invalid or missing mobile bearer token.
- `403 Forbidden`: Wrong seller role or seller account is suspended (`isSuspended: true`).
- `404 Not Found`: Seller profile or requested item(s) not found / already deleted.
- `409 Conflict`: All selected items (or the single selected item) have existing customer orders/bookings (`deletableItems: []`).

---

## 6. Reference Flutter / Dart Flow Pseudo-Code

```dart
Future<void> startTwoStepDelete({
  required String endpoint,
  required List<String> ids,
}) async {
  // 1. Call Step 1 Preview (no data mutated yet)
  final step1Res = await api.delete(endpoint, body: {
    'ids': ids,
    'confirmStep': 1,
  });

  if (step1Res.statusCode == 409 || !(step1Res.data['canDelete'] ?? false)) {
    // Show blocked dialog listing step1Res.data['blockedItems']
    showBlockedByOrdersDialog(
      message: step1Res.data['message'] ?? step1Res.data['error'],
      blockedItems: step1Res.data['blockedItems'] ?? [],
    );
    return;
  }

  final String token = step1Res.data['confirmationToken'];
  final List deletable = step1Res.data['deletableItems'] ?? [];
  final List blocked = step1Res.data['blockedItems'] ?? [];

  // 2. Show Confirmation Modal 1 (Review deletable vs skipped ordered items)
  final bool? step1Accepted = await showConfirmModal1(
    deletableItems: deletable,
    blockedItems: blocked,
  );
  if (step1Accepted != true) return;

  // 3. Show Confirmation Modal 2 (Final explicit checkbox + Confirm button)
  final bool? step2Confirmed = await showConfirmModal2(
    deleteCount: deletable.length,
    skippedCount: blocked.length,
  );
  if (step2Confirmed != true) return;

  // 4. Execute Step 2 Soft-Delete
  final step2Res = await api.delete(endpoint, body: {
    'ids': ids,
    'confirmStep': 2,
    'confirmationToken': token,
  });

  if (step2Res.data['success'] == true) {
    showSnackbarOrBanner(step2Res.data['message']);
    clearSelectionAndReloadList();
  } else {
    showErrorDialog(step2Res.data['error'] ?? step2Res.data['message']);
  }
}
```
