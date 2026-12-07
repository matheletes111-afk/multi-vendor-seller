/**
 * Targeted deletion script for the 3 dummy hotel sellers:
 *   1. ponomip524@ofags.com ("demo user" / "good house" / phone 89579345439)
 *   2. fojanoy587@proguidex.com ("demo hotel" / "virama" / phone 665657654234)
 *   3. "example Hotel" / "Grand Hotel" / phone 6294617568 / ejebjw, euebej
 *
 * Modes:
 *   node scripts/delete-dummy-hotel-sellers.mjs
 *       DRY RUN (default). Verifies exact targets and runs inside a transaction that ROLLS BACK.
 *
 *   node scripts/delete-dummy-hotel-sellers.mjs --confirm-live-delete
 *       Executes the same verified transaction and COMMITS.
 */

import { PrismaClient } from "@prisma/client"

const prisma = new PrismaClient()
const CONFIRM = process.argv.includes("--confirm-live-delete")

const TARGETS = [
  {
    label: "Dummy Seller 1 (good house / demo user)",
    email: "ponomip524@ofags.com",
    expectedPhone: "89579345439",
    expectedUserName: "demo user",
    expectedBusinessOrHotel: "good house",
    expectedCityHint: "lknefee",
  },
  {
    label: "Dummy Seller 2 (virama / demo hotel)",
    email: "fojanoy587@proguidex.com",
    expectedPhone: "665657654234",
    expectedUserName: "demo hotel",
    expectedBusinessOrHotel: "virama",
    expectedCityHint: "x4d5d5",
  },
  {
    label: "Dummy Seller 3 (Grand Hotel / example Hotel)",
    email: null,
    expectedPhone: "6294617568",
    expectedUserName: "example hotel",
    expectedBusinessOrHotel: "grand hotel",
    expectedCityHint: "ejebjw",
  },
]

const sellerInclude = {
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      createdAt: true,
    },
  },
  businessInfo: {
    select: {
      businessName: true,
      city: true,
      state: true,
      pocContact: true,
    },
  },
  hotels: {
    select: {
      id: true,
      name: true,
      city: true,
      state: true,
      isDeleted: true,
      _count: {
        select: {
          rooms: true,
          bookings: true,
        },
      },
    },
  },
}

function matchesTarget(seller, spec) {
  const emailLower = (seller.user?.email || "").trim().toLowerCase()
  const phoneDigits = `${seller.user?.phone || ""}`.replace(/[^0-9]/g, "")
  const pocDigits = `${seller.businessInfo?.pocContact || ""}`.replace(/[^0-9]/g, "")
  const userNameLower = (seller.user?.name || "").trim().toLowerCase()
  const businessLower = (seller.businessInfo?.businessName || "").trim().toLowerCase()
  const hotelNamesLower = seller.hotels.map((h) => h.name.trim().toLowerCase())
  const cityText = [
    seller.businessInfo?.city,
    seller.businessInfo?.state,
    ...seller.hotels.map((h) => h.city),
    ...seller.hotels.map((h) => h.state),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()

  const idMatched = spec.email
    ? emailLower === spec.email.toLowerCase()
    : phoneDigits.includes(spec.expectedPhone) || pocDigits.includes(spec.expectedPhone)

  if (!idMatched) return false

  const nameMatched =
    userNameLower === spec.expectedUserName ||
    businessLower === spec.expectedBusinessOrHotel ||
    hotelNamesLower.includes(spec.expectedBusinessOrHotel)

  const cityMatched = !spec.expectedCityHint || cityText.includes(spec.expectedCityHint)

  return nameMatched && cityMatched
}

async function main() {
  const candidates = await prisma.hotelSeller.findMany({
    where: {
      OR: [
        {
          user: {
            email: {
              in: TARGETS.map((t) => t.email).filter(Boolean),
              mode: "insensitive",
            },
          },
        },
        {
          user: {
            phone: {
              contains: "6294617568",
            },
          },
        },
        {
          businessInfo: {
            pocContact: {
              contains: "6294617568",
            },
          },
        },
      ],
    },
    include: sellerInclude,
  })

  const matchedSellers = []
  const seenIds = new Set()

  for (const spec of TARGETS) {
    const hits = candidates.filter((s) => matchesTarget(s, spec))
    if (hits.length !== 1) {
      throw new Error(
        `Safety abort for "${spec.label}": expected exactly 1 match, found ${hits.length}. ` +
          `Candidate matches: ${hits.map((h) => `${h.id} (${h.user?.email || h.user?.phone} / ${h.user?.name})`).join(", ") || "none"}`
      )
    }
    const seller = hits[0]
    if (seenIds.has(seller.id)) {
      throw new Error(`Duplicate seller match detected for ID ${seller.id}. Aborting.`)
    }
    seenIds.add(seller.id)
    matchedSellers.push(seller)
  }

  const targetHotelSellerIds = matchedSellers.map((s) => s.id)
  const targetUserIds = matchedSellers.map((s) => s.userId)
  const expectedOwnedHotelCount = matchedSellers.reduce((acc, s) => acc + s.hotels.length, 0)

  console.log("=== MATCHED DUMMY HOTEL SELLERS (3) ===")
  for (const s of matchedSellers) {
    console.log(
      `- HotelSeller ${s.id} | user="${s.user?.name}" (${s.user?.email || "no-email"}) | phone=${s.user?.phone || "-"} | business="${s.businessInfo?.businessName || "-"}" | created=${s.createdAt.toISOString()} | hotels=${s.hotels.length}`
    )
    for (const h of s.hotels) {
      console.log(
        `    * Hotel ${h.id} | name="${h.name}" | ${h.city || "-"}, ${h.state || "-"} | rooms=${h._count.rooms} | bookings=${h._count.bookings} | isDeleted=${h.isDeleted}`
      )
    }
  }
  console.log(`Mode: ${CONFIRM ? "LIVE DELETE (COMMIT)" : "DRY RUN (ROLLBACK)"}\n`)

  const ROLLBACK = new Error("__DRY_RUN_ROLLBACK__")
  let summary = null

  try {
    await prisma.$transaction(async (tx) => {
      const beforeTotalHotelSellers = await tx.hotelSeller.count()
      const beforeTotalHotels = await tx.hotel.count()
      const beforeOtherHotels = await tx.hotel.count({
        where: { hotelSellerId: { notIn: targetHotelSellerIds } },
      })

      // Check which of the matched user records are safe to delete (not attached to customer orders or other roles)
      const safeUsersRows = await tx.$queryRawUnsafe(
        `
        SELECT u.id FROM users u
        WHERE u.id = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o."customerId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM food_orders f WHERE f."customerId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM hotel_bookings hb WHERE hb."userId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM riders r WHERE r."userId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM sellers s WHERE s."userId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM restaurant_sellers rs WHERE rs."userId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM hotel_sellers hs WHERE hs."userId" = u.id AND hs.id <> ALL($2::text[]))
        `,
        targetUserIds,
        targetHotelSellerIds
      )
      const safeUserIds = safeUsersRows.map((r) => r.id)

      // Clean up non-FK seller payout requests if any exist for these 3 hotel sellers
      const deletedPayoutRequests = await tx.sellerPayoutRequest.deleteMany({
        where: {
          sellerSector: "HOTEL",
          sellerId: { in: targetHotelSellerIds },
        },
      })

      // Delete ONLY the 3 matched hotel sellers (cascades strictly to their own hotels, rooms, availability, bookings, businessInfo, kyc, bankDetails, agreement, subscription, subscriptionPurchases, ads, balanceTransactions)
      const deletedHotelSellers = await tx.hotelSeller.deleteMany({
        where: { id: { in: targetHotelSellerIds } },
      })

      const deletedUsers =
        safeUserIds.length > 0
          ? await tx.user.deleteMany({
              where: { id: { in: safeUserIds } },
            })
          : { count: 0 }

      const afterTotalHotelSellers = await tx.hotelSeller.count()
      const afterTotalHotels = await tx.hotel.count()
      const afterOtherHotels = await tx.hotel.count({
        where: { hotelSellerId: { notIn: targetHotelSellerIds } },
      })

      // Strict post-delete safety assertions
      if (deletedHotelSellers.count !== TARGETS.length) {
        throw new Error(`Deleted hotelSellers=${deletedHotelSellers.count}, expected ${TARGETS.length}. Rolling back.`)
      }
      if (beforeTotalHotelSellers - afterTotalHotelSellers !== TARGETS.length) {
        throw new Error(
          `HotelSeller count delta mismatch: before=${beforeTotalHotelSellers}, after=${afterTotalHotelSellers}. Rolling back.`
        )
      }
      if (afterOtherHotels !== beforeOtherHotels) {
        throw new Error(
          `Other sellers' hotels changed! before=${beforeOtherHotels}, after=${afterOtherHotels}. Rolling back.`
        )
      }
      if (beforeTotalHotels - afterTotalHotels !== expectedOwnedHotelCount) {
        throw new Error(
          `Total hotels delta (${beforeTotalHotels - afterTotalHotels}) != expected owned hotels (${expectedOwnedHotelCount}). Rolling back.`
        )
      }

      summary = {
        beforeTotalHotelSellers,
        afterTotalHotelSellers,
        beforeTotalHotels,
        afterTotalHotels,
        beforeOtherHotels,
        afterOtherHotels,
        deletedHotelSellers: deletedHotelSellers.count,
        deletedOwnedHotels: beforeTotalHotels - afterTotalHotels,
        deletedPayoutRequests: deletedPayoutRequests.count,
        deletedUsers: deletedUsers.count,
      }

      if (!CONFIRM) {
        throw ROLLBACK
      }
    }, { timeout: 60000, maxWait: 20000 })
    console.log("COMMITTED LIVE DELETE.")
  } catch (err) {
    if (err !== ROLLBACK) {
      throw err
    }
    console.log("DRY RUN COMPLETE (ROLLED BACK - NO DATA MODIFIED).")
  }

  console.log("=== SUMMARY ===")
  console.log(JSON.stringify(summary, null, 2))
}

main()
  .catch((err) => {
    console.error("ERROR:", err.message || err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
