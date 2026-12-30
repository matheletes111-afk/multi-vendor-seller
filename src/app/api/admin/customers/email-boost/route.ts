import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { sendAdminCustomCustomerEmail } from "@/lib/email"
import { sendPushNotificationToUser } from "@/lib/firebase-messaging"
import { scheduleActivityLog } from "@/lib/activity-logger"
import {
  requireAdminCustomerAccess,
  VALID_CUSTOMER_HOTEL_WHERE,
  VALID_CUSTOMER_ORDER_WHERE,
} from "@/lib/admin-customer-helpers"

export const dynamic = "force-dynamic"

type AudienceFilter = "ALL" | "VERIFIED_ONLY" | "ACTIVE_BUYERS" | "NO_ORDERS_YET" | "SELECTED"

function buildAudienceWhere(audience: AudienceFilter, search?: string, customerIds?: string[]) {
  const andConditions: any[] = [
    { email: { not: null } },
    { NOT: { email: "" } },
  ]

  if (audience === "VERIFIED_ONLY") {
    andConditions.push({ isEmailVerified: true })
  } else if (audience === "ACTIVE_BUYERS") {
    andConditions.push({
      OR: [
        { orders: { some: VALID_CUSTOMER_ORDER_WHERE } },
        { foodOrders: { some: VALID_CUSTOMER_ORDER_WHERE } },
        { hotelBookings: { some: VALID_CUSTOMER_HOTEL_WHERE } },
      ],
    })
  } else if (audience === "NO_ORDERS_YET") {
    andConditions.push(
      { orders: { none: VALID_CUSTOMER_ORDER_WHERE } },
      { foodOrders: { none: VALID_CUSTOMER_ORDER_WHERE } },
      { hotelBookings: { none: VALID_CUSTOMER_HOTEL_WHERE } }
    )
  } else if (audience === "SELECTED" && customerIds && customerIds.length > 0) {
    andConditions.push({ id: { in: customerIds } })
  }

  if (search && search.trim()) {
    const q = search.trim()
    andConditions.push({
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { email: { contains: q, mode: "insensitive" } },
      ],
    })
  }

  return {
    role: UserRole.CUSTOMER,
    AND: andConditions,
  }
}

/**
 * GET /api/admin/customers/email-boost
 * Preview how many customers will receive the email boost.
 */
export async function GET(request: NextRequest) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse

    const { searchParams } = new URL(request.url)
    const audience = (searchParams.get("audience") || "ALL").toUpperCase() as AudienceFilter
    const search = searchParams.get("search") || undefined
    const customerIdsParam = searchParams.get("customerIds")
    const customerIds = customerIdsParam
      ? customerIdsParam.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined

    const where = buildAudienceWhere(audience, search, customerIds)

    const [totalCustomers, reachableCount, sampleRecipients] = await Promise.all([
      prisma.user.count({ where: { role: UserRole.CUSTOMER } }),
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        take: 50,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          name: true,
          email: true,
          isEmailVerified: true,
        },
      }),
    ])

    return NextResponse.json({
      success: true,
      totalCustomers,
      total: reachableCount,
      recipients: sampleRecipients.filter((r) => Boolean(r.email && r.email.trim())),
    })
  } catch (error: any) {
    console.error("[Admin Customer Email Boost GET] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to preview email boost recipients" },
      { status: 500 }
    )
  }
}

/**
 * POST /api/admin/customers/email-boost
 * Sends a General Customer Email Boost (Message, Offer, Survey, Announcement) in batches
 * AND creates In-App Notifications + FCM Push alerts for each customer.
 */
export async function POST(request: NextRequest) {
  try {
    const access = await requireAdminCustomerAccess()
    if (access.errorResponse) return access.errorResponse
    const session = access.session!

    const body = await request.json().catch(() => ({}))
    const audience = String(body.audience || "ALL").toUpperCase() as AudienceFilter
    const campaignType = String(body.campaignType || "MESSAGE").toUpperCase()
    const subject = typeof body.subject === "string" ? body.subject.trim() : ""
    const message = typeof body.message === "string" ? body.message.trim() : ""
    const ctaText = typeof body.ctaText === "string" ? body.ctaText.trim() : ""
    const ctaUrl = typeof body.ctaUrl === "string" ? body.ctaUrl.trim() : ""
    const sendInAppNotification = body.sendInAppNotification !== false
    const dryRun = body.dryRun === true
    const search = typeof body.search === "string" ? body.search : undefined
    const customerIds = Array.isArray(body.customerIds) ? body.customerIds : undefined
    const offset = Math.max(parseInt(String(body.offset ?? "0"), 10) || 0, 0)
    const limit = Math.min(Math.max(parseInt(String(body.limit ?? "15"), 10) || 15, 1), 50)

    if (!dryRun) {
      if (!subject) {
        return NextResponse.json({ error: "Please write an email subject." }, { status: 400 })
      }
      if (!message) {
        return NextResponse.json({ error: "Please write a message to send." }, { status: 400 })
      }
    }

    const labelMap: Record<string, string> = {
      MESSAGE: "Customer Message",
      OFFER: "Special Offer",
      SURVEY: "Customer Survey",
      ANNOUNCEMENT: "Important Update",
    }
    const campaignLabel = labelMap[campaignType] || "Customer Message"

    const where = buildAudienceWhere(audience, search, customerIds)

    const [totalEligible, chunk] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip: offset,
        take: limit,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, name: true, email: true },
      }),
    ])

    let sent = 0
    let failed = 0
    let inAppNotified = 0
    const errors: Array<{ email: string; error: string }> = []

    if (!dryRun) {
      const concurrency = 5
      for (let i = 0; i < chunk.length; i += concurrency) {
        const subBatch = chunk.slice(i, i + concurrency)
        const results = await Promise.allSettled(
          subBatch.map(async (customer) => {
            const emailAddr = customer.email?.trim()
            if (!emailAddr) {
              return { ok: false as const, email: "", error: "Missing email address" }
            }
            const res = await sendAdminCustomCustomerEmail({
              to: emailAddr,
              customerName: customer.name,
              subject,
              message,
              campaignLabel,
              ctaText: ctaText || null,
              ctaUrl: ctaUrl || null,
              adminName: session.user.name || "MEEEM Team",
            })
            return {
              ok: res.success,
              email: emailAddr,
              error: res.error?.message || "Failed to send",
            }
          })
        )

        for (const r of results) {
          if (r.status === "fulfilled" && r.value.ok) {
            sent += 1
          } else {
            failed += 1
            if (r.status === "fulfilled" && r.value.email) {
              errors.push({ email: r.value.email, error: r.value.error })
            }
          }
        }
      }

      // Send In-App Notification + FCM Push along with the email boost
      if (sendInAppNotification && chunk.length > 0) {
        const shortBody = message.length > 240 ? `${message.slice(0, 237)}...` : message
        const safeLink =
          ctaUrl && /^https?:\/\//i.test(ctaUrl) ? ctaUrl : "/customer"
        try {
          const created = await prisma.inAppNotification.createMany({
            data: chunk.map((c) => ({
              userId: c.id,
              title: subject,
              body: shortBody,
              type: `CUSTOMER_BOOST_${campaignType}`,
              link: safeLink,
            })),
          })
          inAppNotified = created.count
        } catch (err) {
          console.error("[Admin Customer Email Boost] In-app notification batch error:", err)
        }

        // Best-effort FCM push alerts in parallel
        await Promise.allSettled(
          chunk.map((c) =>
            sendPushNotificationToUser(c.id, {
              title: subject,
              body: message.length > 120 ? `${message.slice(0, 117)}...` : message,
            })
          )
        )
      }
    } else {
      sent = chunk.length
    }

    const hasMore = offset + limit < totalEligible
    const nextOffset = hasMore ? offset + limit : null

    if (!dryRun && !hasMore) {
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.ADMIN,
        actorRole: UserRole.ADMIN,
        actorUserId: session.user.id,
        actorName: session.user.name,
        actorEmail: session.user.email,
        channel: ActivityChannel.ADMIN_PANEL,
        category: ActivityCategory.ADMIN_GOVERNANCE,
        action: "CUSTOMER_EMAIL_BOOST_COMPLETED",
        status: ActivityStatus.SUCCESS,
        entityType: "USER",
        entityRef: audience,
        summary: `Admin completed General Customer Email Boost "${subject}" (${campaignLabel}) to ${audience}`,
        details: { audience, campaignType, totalEligible, sendInAppNotification },
      })
    }

    return NextResponse.json({
      success: true,
      dryRun,
      totalEligible,
      processedInBatch: chunk.length,
      sent,
      failed,
      inAppNotified,
      hasMore,
      nextOffset,
      errors: errors.slice(0, 5),
    })
  } catch (error: any) {
    console.error("[Admin Customer Email Boost POST] Error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to run email boost" },
      { status: 500 }
    )
  }
}
