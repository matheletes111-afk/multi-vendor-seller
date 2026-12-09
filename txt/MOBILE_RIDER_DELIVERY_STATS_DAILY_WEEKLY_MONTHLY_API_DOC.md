# MEEEM Rider Mobile App API Documentation — Daily, Weekly, Monthly & Custom Date Range Delivery Counts

**Target Audience:** Flutter / React Native / Android / iOS Mobile Developers  
**Base URL:** `https://<domain>/mobileapi/rider`  
**Web Equivalent Base URL:** `https://<domain>/api/riderapp`  
**Authentication:** Bearer Token (`Authorization: Bearer <accessToken>`)  
**Currency:** `NLe`  

---

## 1. Overview

Riders can now view their **delivery counts and realized delivery earnings** broken down across:
- **Daily (`daily` / `today`)** — Deliveries completed today (`00:00:00` to `23:59:59.999` server local day)
- **Weekly (`weekly` / `week`)** — Deliveries completed over the last 7 calendar days (today + previous 6 days), alongside **This Calendar Week (`thisWeek` / `this_week`, Monday–Today)**
- **Monthly (`monthly` / `month`)** — Deliveries completed in the current calendar month (1st of month–Today), alongside **Last 30 Days (`last30Days` / `last_30_days`)**
- **All Time (`allTime` / `all`)** — Lifetime totals
- **Custom Time Range (`custom` via `startDate` & `endDate`)** — Any custom calendar date window (`YYYY-MM-DD`) or ISO-8601 datetime range

This data is available through:
1. A new dedicated lightweight endpoint: **`GET /mobileapi/rider/delivery-stats`**
2. Additive fields inside existing endpoints (100% backwards-compatible):
   - **`GET /mobileapi/rider/settings`**
   - **`GET /mobileapi/rider/revenue`**
   - **`GET /mobileapi/rider/orders`**

---

## 2. Period Definitions & Date Boundary Rules

| Key / Preset | Meaning | Start Boundary | End Boundary | Timestamp Used |
|---|---|---|---|---|
| `today` (alias: `daily`) | Today | `YYYY-MM-DD 00:00:00.000` | `YYYY-MM-DD 23:59:59.999` | `deliveredAt` (for `DELIVERED`), else `offeredAt` |
| `yesterday` | Yesterday | Yesterday `00:00:00.000` | Yesterday `23:59:59.999` | Same |
| `week` (alias: `weekly`) | Rolling 7 Days (Today + previous 6 days) | `today - 6 days 00:00:00.000` | `today 23:59:59.999` | Same |
| `this_week` | Current Calendar Week | Monday `00:00:00.000` | `today 23:59:59.999` | Same |
| `month` (alias: `monthly`) | Current Calendar Month | 1st of month `00:00:00.000` | `today 23:59:59.999` | Same |
| `last_30_days` | Past 30 Calendar Days | `today - 29 days 00:00:00.000` | `today 23:59:59.999` | Same |
| `all` | Lifetime | `null` | `null` | All assignments |
| `custom` | User Selected Date Range | `startDate` (`00:00:00.000` if date-only) | `endDate` (`23:59:59.999` if date-only) | Same |

> **Important Fee Calculation Rule:**  
> Earnings per `DELIVERED` assignment are computed using the rider's allocated `shippingAmount` across their assigned `order.items`, falling back to `order.shipping` if item shipping amounts are zero. Earnings are counted only for `DELIVERED` assignments.

> **Auto Custom Detection:**  
> Passing either `startDate` or `endDate` automatically treats the query as `period=custom`, even if `period` is omitted.

---

## 3. Primary Dedicated Endpoint

### `GET /mobileapi/rider/delivery-stats`

Best endpoint for Rider Dashboard KPI cards, Analytics/Performance screens, Custom Date Range pickers, and Day-by-Day Bar Charts.

#### Headers
```http
Authorization: Bearer <accessToken>
Accept: application/json
```

#### Query Parameters

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `period` | string | No | `week` (or `custom` if dates provided) | Preset key: `today`, `yesterday`, `week`, `this_week`, `month`, `last_30_days`, `all`, `custom` |
| `startDate` | string | No | `null` | Custom range start (`YYYY-MM-DD` recommended, e.g. `2026-12-01`, or full ISO-8601 timestamp) |
| `endDate` | string | No | `null` | Custom range end (`YYYY-MM-DD` recommended, e.g. `2026-12-09`, or full ISO-8601 timestamp) |
| `includeBreakdown` | boolean | No | `true` | Pass `false` to omit `dailyBreakdown` array for smaller payload |

#### Example Requests
```http
# 1. Default (Weekly breakdown + Daily/Monthly summary cards)
GET /mobileapi/rider/delivery-stats

# 2. Monthly View with day-by-day breakdown
GET /mobileapi/rider/delivery-stats?period=month

# 3. Custom Date Range
GET /mobileapi/rider/delivery-stats?period=custom&startDate=2026-12-01&endDate=2026-12-09

# 4. Open-ended Custom Range (from Dec 1 to Now)
GET /mobileapi/rider/delivery-stats?startDate=2026-12-01
```

#### Success Response (`200 OK`)

```json
{
  "success": true,
  "data": {
    "filters": {
      "period": "custom",
      "startDate": "2026-12-01T00:00:00.000Z",
      "endDate": "2026-12-09T23:59:59.999Z",
      "isCustom": true
    },
    "summary": {
      "daily": {
        "label": "Daily (Today)",
        "period": "today",
        "deliveredCount": 4,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 0,
        "totalAssignedCount": 5,
        "earnings": 120.5,
        "prepaidEarnings": 70.0,
        "codEarnings": 50.5,
        "startDate": "2026-12-09T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      },
      "weekly": {
        "label": "Weekly (Last 7 Days)",
        "period": "week",
        "deliveredCount": 26,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 2,
        "totalAssignedCount": 29,
        "earnings": 815.0,
        "prepaidEarnings": 500.0,
        "codEarnings": 315.0,
        "startDate": "2026-12-03T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      },
      "thisWeek": {
        "label": "This Week (Mon-Today)",
        "period": "this_week",
        "deliveredCount": 11,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 0,
        "totalAssignedCount": 12,
        "earnings": 340.0,
        "prepaidEarnings": 220.0,
        "codEarnings": 120.0,
        "startDate": "2026-12-07T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      },
      "monthly": {
        "label": "Monthly (This Month)",
        "period": "month",
        "deliveredCount": 34,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 2,
        "totalAssignedCount": 37,
        "earnings": 1060.0,
        "prepaidEarnings": 640.0,
        "codEarnings": 420.0,
        "startDate": "2026-12-01T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      },
      "last30Days": {
        "label": "Last 30 Days",
        "period": "last_30_days",
        "deliveredCount": 98,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 5,
        "totalAssignedCount": 104,
        "earnings": 2980.0,
        "prepaidEarnings": 1800.0,
        "codEarnings": 1180.0,
        "startDate": "2026-11-10T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      },
      "allTime": {
        "label": "All Time",
        "period": "all",
        "deliveredCount": 240,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 12,
        "totalAssignedCount": 253,
        "earnings": 7450.0,
        "prepaidEarnings": 4500.0,
        "codEarnings": 2950.0,
        "startDate": null,
        "endDate": null
      },
      "custom": {
        "label": "Custom (2026-12-01 to 2026-12-09)",
        "period": "custom",
        "deliveredCount": 34,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 2,
        "totalAssignedCount": 37,
        "earnings": 1060.0,
        "prepaidEarnings": 640.0,
        "codEarnings": 420.0,
        "startDate": "2026-12-01T00:00:00.000Z",
        "endDate": "2026-12-09T23:59:59.999Z"
      }
    },
    "selectedRange": {
      "label": "Custom (2026-12-01 to 2026-12-09)",
      "period": "custom",
      "deliveredCount": 34,
      "inProgressCount": 1,
      "offeredCount": 0,
      "cancelledCount": 2,
      "totalAssignedCount": 37,
      "earnings": 1060.0,
      "prepaidEarnings": 640.0,
      "codEarnings": 420.0,
      "startDate": "2026-12-01T00:00:00.000Z",
      "endDate": "2026-12-09T23:59:59.999Z"
    },
    "dailyBreakdown": [
      {
        "date": "2026-12-01",
        "label": "Dec 1",
        "deliveredCount": 5,
        "inProgressCount": 0,
        "offeredCount": 0,
        "cancelledCount": 1,
        "earnings": 150.0
      },
      {
        "date": "2026-12-09",
        "label": "Dec 9",
        "deliveredCount": 4,
        "inProgressCount": 1,
        "offeredCount": 0,
        "cancelledCount": 0,
        "earnings": 120.5
      }
    ],
    "currency": "NLe",
    "generatedAt": "2026-12-09T14:15:00.000Z"
  }
}
```

#### Error Responses

- **`400 Bad Request`** (Invalid period, malformed date, or `startDate > endDate`):
```json
{
  "success": false,
  "error": "Invalid date range: startDate cannot be after endDate."
}
```
- **`401 Unauthorized`** — Missing or expired JWT Bearer token.
- **`403 Forbidden`** — User is not a `RIDER` or rider account is `SUSPENDED`.

---

## 4. Additive Fields on Existing Rider Endpoints (Zero Regression)

To minimize extra network round-trips on home/orders/revenue screens, the same stats are also returned inside existing endpoints without altering any previously existing response keys.

### 4.1 `GET /mobileapi/rider/settings` (Dashboard Bootstrap)

Inside `data.stats` (existing fields `completedDeliveriesCount`, `totalEarnings`, `activeDeliveriesCount` remain unchanged):

```json
{
  "success": true,
  "data": {
    "stats": {
      "completedDeliveriesCount": 240,
      "totalEarnings": 7450.0,
      "activeDeliveriesCount": 1,
      "dailyDeliveriesCount": 4,
      "weeklyDeliveriesCount": 26,
      "monthlyDeliveriesCount": 34,
      "deliveryStats": {
        "daily": { "...": "..." },
        "weekly": { "...": "..." },
        "thisWeek": { "...": "..." },
        "monthly": { "...": "..." },
        "last30Days": { "...": "..." },
        "allTime": { "...": "..." },
        "custom": null,
        "selectedRange": { "...": "..." },
        "dailyBreakdown": [ "..." ]
      }
    },
    "deliveryStats": { "...same object..." }
  }
}
```

### 4.2 `GET /mobileapi/rider/revenue`

Added query params:
- `startDate` (`YYYY-MM-DD` / ISO)
- `endDate` (`YYYY-MM-DD` / ISO)
- Expanded `period` support: `all`, `today`, `yesterday`, `week`, `this_week`, `month`, `last_30_days`, `custom`

Added fields inside `data`:
- `data.deliveryStats` (`{ daily, weekly, thisWeek, monthly, last30Days, allTime, custom, selectedRange }`)
- `data.dailyBreakdown` (`DailyBreakdownPoint[]`)
- `data.filters`: `{ status, period, startDate, endDate, isCustom, search }`

All existing `data.summary`, `data.riderBankDetails`, `data.count`, `data.deliveries` fields remain unchanged.

### 4.3 `GET /mobileapi/rider/orders`

Added query params (all optional, existing `?tab=active|offered|completed|cancelled|all` works identically):
- `period`: `all`, `today`, `yesterday`, `week`, `this_week`, `month`, `last_30_days`, `custom`
- `startDate`: `YYYY-MM-DD` or ISO-8601
- `endDate`: `YYYY-MM-DD` or ISO-8601
- `search`: Order #, customer name/phone, shipping city, or store name

> **Important:** When `tab=completed`, date filtering evaluates `deliveredAt` (falling back to `offeredAt` only if `deliveredAt` is null), so completed deliveries always match the exact day counts in `deliveryStats`.

Added top-level response fields alongside existing `success`, `tab`, `count`, `data`:
- `filters`: `{ period, startDate, endDate, isCustom, search }`
- `counts`: `{ all, active, offered, completed, cancelled }`
- `deliveryStats`: `{ daily, weekly, thisWeek, monthly, last30Days, allTime, custom, selectedRange }`
- `dailyBreakdown`: `DailyBreakdownPoint[]`

---

## 5. Flutter / Dart Reference Implementation

### 5.1 Data Models (`rider_delivery_stats_model.dart`)

```dart
class DeliveryBucketStats {
  final String label;
  final String period;
  final int deliveredCount;
  final int inProgressCount;
  final int offeredCount;
  final int cancelledCount;
  final int totalAssignedCount;
  final double earnings;
  final double prepaidEarnings;
  final double codEarnings;
  final String? startDate;
  final String? endDate;

  DeliveryBucketStats({
    required this.label,
    required this.period,
    required this.deliveredCount,
    required this.inProgressCount,
    required this.offeredCount,
    required this.cancelledCount,
    required this.totalAssignedCount,
    required this.earnings,
    required this.prepaidEarnings,
    required this.codEarnings,
    this.startDate,
    this.endDate,
  });

  factory DeliveryBucketStats.fromJson(Map<String, dynamic> json) {
    return DeliveryBucketStats(
      label: json['label'] ?? '',
      period: json['period'] ?? '',
      deliveredCount: (json['deliveredCount'] ?? 0) as int,
      inProgressCount: (json['inProgressCount'] ?? 0) as int,
      offeredCount: (json['offeredCount'] ?? 0) as int,
      cancelledCount: (json['cancelledCount'] ?? 0) as int,
      totalAssignedCount: (json['totalAssignedCount'] ?? 0) as int,
      earnings: (json['earnings'] ?? 0).toDouble(),
      prepaidEarnings: (json['prepaidEarnings'] ?? 0).toDouble(),
      codEarnings: (json['codEarnings'] ?? 0).toDouble(),
      startDate: json['startDate'],
      endDate: json['endDate'],
    );
  }
}

class DailyBreakdownPoint {
  final String date; // YYYY-MM-DD
  final String label; // e.g. "Dec 9"
  final int deliveredCount;
  final int inProgressCount;
  final int offeredCount;
  final int cancelledCount;
  final double earnings;

  DailyBreakdownPoint({
    required this.date,
    required this.label,
    required this.deliveredCount,
    required this.inProgressCount,
    required this.offeredCount,
    required this.cancelledCount,
    required this.earnings,
  });

  factory DailyBreakdownPoint.fromJson(Map<String, dynamic> json) {
    return DailyBreakdownPoint(
      date: json['date'] ?? '',
      label: json['label'] ?? '',
      deliveredCount: (json['deliveredCount'] ?? 0) as int,
      inProgressCount: (json['inProgressCount'] ?? 0) as int,
      offeredCount: (json['offeredCount'] ?? 0) as int,
      cancelledCount: (json['cancelledCount'] ?? 0) as int,
      earnings: (json['earnings'] ?? 0).toDouble(),
    );
  }
}

class RiderDeliveryStatsResponse {
  final DeliveryBucketStats daily;
  final DeliveryBucketStats weekly;
  final DeliveryBucketStats thisWeek;
  final DeliveryBucketStats monthly;
  final DeliveryBucketStats last30Days;
  final DeliveryBucketStats allTime;
  final DeliveryBucketStats? custom;
  final DeliveryBucketStats selectedRange;
  final List<DailyBreakdownPoint> dailyBreakdown;
  final String currency;

  RiderDeliveryStatsResponse({
    required this.daily,
    required this.weekly,
    required this.thisWeek,
    required this.monthly,
    required this.last30Days,
    required this.allTime,
    this.custom,
    required this.selectedRange,
    required this.dailyBreakdown,
    required this.currency,
  });

  factory RiderDeliveryStatsResponse.fromJson(Map<String, dynamic> data) {
    final summary = data['summary'] ?? {};
    final rawBreakdown = (data['dailyBreakdown'] as List<dynamic>? ?? []);
    return RiderDeliveryStatsResponse(
      daily: DeliveryBucketStats.fromJson(summary['daily'] ?? {}),
      weekly: DeliveryBucketStats.fromJson(summary['weekly'] ?? {}),
      thisWeek: DeliveryBucketStats.fromJson(summary['thisWeek'] ?? {}),
      monthly: DeliveryBucketStats.fromJson(summary['monthly'] ?? {}),
      last30Days: DeliveryBucketStats.fromJson(summary['last30Days'] ?? {}),
      allTime: DeliveryBucketStats.fromJson(summary['allTime'] ?? {}),
      custom: summary['custom'] != null
          ? DeliveryBucketStats.fromJson(summary['custom'])
          : null,
      selectedRange: DeliveryBucketStats.fromJson(data['selectedRange'] ?? {}),
      dailyBreakdown: rawBreakdown
          .map((item) => DailyBreakdownPoint.fromJson(item))
          .toList(),
      currency: data['currency'] ?? 'NLe',
    );
  }
}
```

### 5.2 API Call Helper (`rider_stats_service.dart`)

```dart
Future<RiderDeliveryStatsResponse> fetchDeliveryStats({
  required String baseUrl,
  required String accessToken,
  String period = 'week',
  String? startDate, // Format: YYYY-MM-DD
  String? endDate,   // Format: YYYY-MM-DD
  bool includeBreakdown = true,
}) async {
  final queryParams = <String, String>{
    'period': period,
    'includeBreakdown': includeBreakdown.toString(),
  };

  if (period == 'custom' || startDate != null || endDate != null) {
    queryParams['period'] = 'custom';
    if (startDate != null && startDate.isNotEmpty) {
      queryParams['startDate'] = startDate;
    }
    if (endDate != null && endDate.isNotEmpty) {
      queryParams['endDate'] = endDate;
    }
  }

  final uri = Uri.parse('$baseUrl/mobileapi/rider/delivery-stats')
      .replace(queryParameters: queryParams);

  final response = await http.get(
    uri,
    headers: {
      'Authorization': 'Bearer $accessToken',
      'Accept': 'application/json',
    },
  );

  final jsonBody = jsonDecode(response.body);
  if (response.statusCode != 200 || jsonBody['success'] != true) {
    throw Exception(jsonBody['error'] ?? 'Failed to fetch delivery stats');
  }

  return RiderDeliveryStatsResponse.fromJson(jsonBody['data']);
}
```

---

## 6. Mobile UI/UX Integration Guide

1. **Dashboard Summary Cards (4-Card Grid / Horizontal Carousel):**
   - **Today (Daily):** Show `summary.daily.deliveredCount` deliveries + `summary.daily.earnings` NLe + `summary.daily.inProgressCount` active.
   - **Weekly (7 Days):** Show `summary.weekly.deliveredCount` deliveries + `summary.weekly.earnings` NLe. Subtitle: `This week (Mon–Today): ${thisWeek.deliveredCount}`.
   - **Monthly (This Month):** Show `summary.monthly.deliveredCount` deliveries + `summary.monthly.earnings` NLe. Subtitle: `Past 30 days: ${last30Days.deliveredCount}`.
   - **Custom / All Time:** Show `summary.custom.deliveredCount` when a custom range is active, otherwise `summary.allTime.deliveredCount`.
2. **Custom Time Range Picker:**
   - Use Flutter's `showDateRangePicker(...)`, format selected dates as `YYYY-MM-DD`, validate `start <= end`, and call:
     - `/mobileapi/rider/delivery-stats?period=custom&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (for counters + chart)
     - `/mobileapi/rider/orders?tab=completed&period=custom&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (to list matching completed deliveries)
     - `/mobileapi/rider/revenue?period=custom&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (to list matching revenue records)
3. **Daily Breakdown Bar List / Chart:**
   - Plot `dailyBreakdown` (sorted ascending by `date`) with `label` (e.g., `"Dec 9"`), `deliveredCount`, and `earnings`.
   - Days with zero deliveries are automatically filled (up to 120-day ranges) so charts render continuous day bars cleanly.

---

## 7. Mobile Verification Checklist

- [ ] Rider Home Screen displays **Daily**, **Weekly**, and **Monthly** completed delivery counts from `/mobileapi/rider/settings` or `/mobileapi/rider/delivery-stats`.
- [ ] Tapping **Daily / Weekly / Monthly** card navigates to Orders (`tab=completed&period=today|week|month`) and matches the exact delivered count.
- [ ] Selecting a **Custom Date Range (`startDate` to `endDate`)** updates the custom counter card, daily breakdown chart, and revenue/orders list.
- [ ] Passing `startDate > endDate` shows graceful validation before calling the API (and handles HTTP `400` safely).
- [ ] Existing Rider Orders, Active Deliveries, OTP Completion, Payout Requests, and Live GPS tracking continue working without regression.
