import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { verifyMobileAccessToken } from "@/lib/mobile-jwt"
import { getRequestPublicOrigin, toPublicMediaUrl, toPublicMediaUrlList } from "@/lib/media-url"
import { scheduleActivityLog } from "@/lib/activity-logger"

export const dynamic = "force-dynamic"

function getCustomerId(request: NextRequest): string | null {
  const auth = request.headers.get("Authorization")
  if (!auth?.startsWith("Bearer ")) return null
  const token = auth.slice(7).trim()
  const payload = verifyMobileAccessToken(token)
  if (!payload || payload.role !== "CUSTOMER") return null
  return payload.userId
}

// GET: Get food reviews and breakdown
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const origin = getRequestPublicOrigin(request)
    const { id: foodItemId } = await params

    const [food, reviews, ratingAgg, ratingGroups] = await Promise.all([
      prisma.foodItem.findUnique({
        where: { id: foodItemId },
        select: { id: true, name: true }
      }),
      prisma.foodReview.findMany({
        where: { foodItemId },
        orderBy: { createdAt: "desc" },
        include: {
          user: { select: { id: true, name: true, image: true } }
        }
      }),
      prisma.foodReview.aggregate({
        where: { foodItemId },
        _avg: { rating: true },
        _count: { rating: true }
      }),
      prisma.foodReview.groupBy({
        by: ["rating"],
        where: { foodItemId },
        _count: { rating: true }
      })
    ])

    if (!food) {
      return NextResponse.json({ success: false, error: "Food item not found" }, { status: 404 })
    }

    const breakdown: Record<string, number> = { "5": 0, "4": 0, "3": 0, "2": 0, "1": 0 }
    ratingGroups.forEach(g => {
      if (g.rating >= 1 && g.rating <= 5) {
        breakdown[String(g.rating)] = g._count.rating
      }
    })

    const reviewCount = ratingAgg._count.rating ?? 0
    const averageRating = parseFloat(Number(ratingAgg._avg.rating ?? 0).toFixed(1))

    return NextResponse.json({
      success: true,
      data: {
        id: food.id,
        name: food.name,
        averageRating,
        totalReviews: reviewCount,
        reviewCount,
        reviewsCount: reviewCount,
        breakdown,
        reviews: reviews.map(r => ({
          id: r.id,
          userId: r.userId,
          userName: r.user?.name || "Customer",
          userAvatar: toPublicMediaUrl(r.user?.image || null, origin),
          rating: r.rating,
          comment: r.comment,
          images: toPublicMediaUrlList(r.images, origin),
          createdAt: r.createdAt.toISOString()
        }))
      }
    })
  } catch (error) {
    console.error("Food reviews GET error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

// POST: Add a new food review via mobile
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = getCustomerId(request)
    if (!userId) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { id: foodItemId } = await params
    const body = await request.json()
    const { rating, comment, imageUrls } = body

    if (!rating || rating < 1 || rating > 5) {
      return NextResponse.json({ success: false, error: "Rating must be between 1 and 5" }, { status: 400 })
    }

    const origin = getRequestPublicOrigin(request)
    const rawImages = Array.isArray(imageUrls)
      ? imageUrls.filter(
          (url): url is string =>
            typeof url === "string" && /^(https?:\/\/|\/)/.test(url.trim())
        )
      : []
    const finalImages = toPublicMediaUrlList(rawImages, origin)

    const food = await prisma.foodItem.findUnique({
      where: { id: foodItemId }
    })
    if (!food) {
      return NextResponse.json({ success: false, error: "Food item not found" }, { status: 404 })
    }

    const existingReview = await prisma.foodReview.findFirst({
      where: {
        userId,
        foodItemId
      }
    })
    if (existingReview) {
      return NextResponse.json({ success: false, error: "You have already reviewed this item. Use PUT to edit it." }, { status: 400 })
    }

    const review = await prisma.foodReview.create({
      data: {
        userId,
        foodItemId,
        rating: parseInt(String(rating)),
        comment: comment || null,
        images: finalImages
      }
    })

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: userId,
      partnerSector: "RESTAURANT",
      partnerId: food.restaurantSellerId,
      channel: ActivityChannel.MOBILE_APP,
      category: ActivityCategory.REVIEW,
      action: "FOOD_REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      entityType: "FOOD_REVIEW",
      entityId: review.id,
      entityRef: food.name,
      summary: `Customer left ${review.rating}★ mobile review on "${food.name}"${comment ? `: "${String(comment).slice(0, 100)}"` : ""}`,
      rating: review.rating,
      details: { foodItemId, foodName: food.name, comment: comment || null },
    })

    return NextResponse.json(
      {
        success: true,
        data: {
          ...review,
          images: toPublicMediaUrlList(review.images, origin),
        },
      },
      { status: 201 }
    )
  } catch (error) {
    console.error("Mobile add food review error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

// PUT: Edit an existing food review via mobile
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = getCustomerId(request)
    if (!userId) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { id: foodItemId } = await params
    const body = await request.json()
    const { rating, comment, imageUrls } = body

    if (!rating || rating < 1 || rating > 5) {
      return NextResponse.json({ success: false, error: "Rating must be between 1 and 5" }, { status: 400 })
    }

    const origin = getRequestPublicOrigin(request)
    const rawImages = Array.isArray(imageUrls)
      ? imageUrls.filter(
          (url): url is string =>
            typeof url === "string" && /^(https?:\/\/|\/)/.test(url.trim())
        )
      : []
    const finalImages = toPublicMediaUrlList(rawImages, origin)

    const existingReview = await prisma.foodReview.findFirst({
      where: {
        userId,
        foodItemId
      }
    })
    if (!existingReview) {
      return NextResponse.json({ success: false, error: "Review not found" }, { status: 404 })
    }

    const updated = await prisma.foodReview.update({
      where: { id: existingReview.id },
      data: {
        rating: parseInt(String(rating)),
        comment: comment !== undefined ? comment : existingReview.comment,
        images: imageUrls !== undefined ? finalImages : existingReview.images as any
      }
    })

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: userId,
      partnerSector: "RESTAURANT",
      channel: ActivityChannel.MOBILE_APP,
      category: ActivityCategory.REVIEW,
      action: "FOOD_REVIEW_UPDATED",
      status: ActivityStatus.SUCCESS,
      entityType: "FOOD_REVIEW",
      entityId: updated.id,
      summary: `Customer updated mobile food review to ${updated.rating}★`,
      rating: updated.rating,
      details: { foodItemId, comment: updated.comment || null },
    })

    return NextResponse.json({
      success: true,
      data: {
        ...updated,
        images: toPublicMediaUrlList(updated.images, origin),
      },
    })
  } catch (error) {
    console.error("Mobile update food review error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
