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

// GET: Fetch hotel reviews breakdown & detailed reviews
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const origin = getRequestPublicOrigin(request)
    const { id: hotelId } = await params

    const [hotel, reviews, ratingAgg, ratingGroups] = await Promise.all([
      prisma.hotel.findUnique({
        where: { id: hotelId },
        select: { id: true, name: true, starRating: true }
      }),
      prisma.hotelReview.findMany({
        where: { hotelId },
        orderBy: { createdAt: "desc" },
        include: {
          user: { select: { id: true, name: true, image: true } }
        }
      }),
      prisma.hotelReview.aggregate({
        where: { hotelId },
        _avg: { rating: true },
        _count: { rating: true }
      }),
      prisma.hotelReview.groupBy({
        by: ["rating"],
        where: { hotelId },
        _count: { rating: true }
      })
    ])

    if (!hotel) {
      return NextResponse.json({ success: false, error: "Hotel not found" }, { status: 404 })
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
        id: hotel.id,
        name: hotel.name,
        starRating: hotel.starRating ?? 0,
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
    console.error("Hotel reviews GET error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

// POST: Add a new review for a hotel
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = getCustomerId(request)
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Valid customer token required." },
        { status: 401 }
      )
    }

    const { id: hotelId } = await params

    // Verify hotel exists
    const hotel = await prisma.hotel.findFirst({
      where: { id: hotelId, isDeleted: false }
    })
    if (!hotel) {
      return NextResponse.json(
        { success: false, error: "Hotel not found" },
        { status: 404 }
      )
    }

    // Verify if customer has booked this hotel
    const booking = await prisma.hotelBooking.findFirst({
      where: {
        userId,
        hotelId,
        status: "CONFIRMED"
      }
    })
    if (!booking) {
      return NextResponse.json(
        { success: false, error: "You can only review hotels you have booked." },
        { status: 400 }
      )
    }

    // Check if review already exists
    const existingReview = await prisma.hotelReview.findFirst({
      where: { userId, hotelId }
    })
    if (existingReview) {
      return NextResponse.json(
        { success: false, error: "Review already submitted. Use PUT to edit your review." },
        { status: 409 }
      )
    }

    const body = await request.json()
    const { rating, comment, imageUrls } = body

    const numRating = Number(rating)
    if (isNaN(numRating) || numRating < 1 || numRating > 5 || !Number.isInteger(numRating)) {
      return NextResponse.json(
        { success: false, error: "Rating must be an integer between 1 and 5." },
        { status: 400 }
      )
    }

    const finalImages = Array.isArray(imageUrls)
      ? imageUrls.filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url))
      : []

    const safeComment = comment ? String(comment).trim().slice(0, 1000) : null

    const newReview = await prisma.hotelReview.create({
      data: {
        userId,
        hotelId,
        rating: numRating,
        comment: safeComment,
        images: finalImages
      }
    })

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: userId,
      partnerSector: "HOTEL",
      partnerId: hotel.hotelSellerId,
      partnerDisplayName: hotel.name,
      channel: ActivityChannel.MOBILE_APP,
      category: ActivityCategory.REVIEW,
      action: "HOTEL_REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      entityType: "HOTEL_REVIEW",
      entityId: newReview.id,
      entityRef: hotel.name,
      summary: `Customer left ${numRating}★ mobile review on "${hotel.name}"${safeComment ? `: "${safeComment.slice(0, 100)}"` : ""}`,
      rating: numRating,
      details: { hotelId, hotelName: hotel.name, comment: safeComment },
    })

    return NextResponse.json(
      {
        success: true,
        message: "Review submitted successfully",
        data: { id: newReview.id }
      },
      { status: 201 }
    )
  } catch (error: any) {
    console.error("Hotel Review POST Error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}

// PUT: Edit an existing review for a hotel
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = getCustomerId(request)
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Valid customer token required." },
        { status: 401 }
      )
    }

    const { id: hotelId } = await params

    const existingReview = await prisma.hotelReview.findFirst({
      where: { userId, hotelId }
    })
    if (!existingReview) {
      return NextResponse.json(
        { success: false, error: "Review not found." },
        { status: 404 }
      )
    }

    const body = await request.json()
    const { rating, comment, imageUrls } = body

    const numRating = Number(rating)
    if (isNaN(numRating) || numRating < 1 || numRating > 5 || !Number.isInteger(numRating)) {
      return NextResponse.json(
        { success: false, error: "Rating must be an integer between 1 and 5." },
        { status: 400 }
      )
    }

    const finalImages = Array.isArray(imageUrls)
      ? imageUrls.filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url))
      : []

    const safeComment = comment !== undefined
      ? (comment === null ? null : String(comment).trim().slice(0, 1000))
      : existingReview.comment

    const updatedReview = await prisma.hotelReview.update({
      where: { id: existingReview.id },
      data: {
        rating: numRating,
        comment: safeComment,
        images: imageUrls !== undefined ? finalImages : existingReview.images as any
      }
    })

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.CUSTOMER,
      actorRole: UserRole.CUSTOMER,
      actorUserId: userId,
      partnerSector: "HOTEL",
      channel: ActivityChannel.MOBILE_APP,
      category: ActivityCategory.REVIEW,
      action: "HOTEL_REVIEW_UPDATED",
      status: ActivityStatus.SUCCESS,
      entityType: "HOTEL_REVIEW",
      entityId: updatedReview.id,
      summary: `Customer updated mobile hotel review to ${numRating}★`,
      rating: numRating,
      details: { hotelId, comment: safeComment },
    })

    return NextResponse.json({
      success: true,
      message: "Review updated successfully",
      data: { id: updatedReview.id }
    })
  } catch (error: any) {
    console.error("Hotel Review PUT Error:", error)
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    )
  }
}
