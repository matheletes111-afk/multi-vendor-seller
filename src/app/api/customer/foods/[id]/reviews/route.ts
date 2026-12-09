import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { scheduleActivityLog } from "@/lib/activity-logger"

// POST: Add a new food review
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session || !session.user || session.user.role !== "CUSTOMER") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { id: foodItemId } = await params
    const body = await request.json()
    const { rating, comment, imageUrls } = body

    if (!rating || rating < 1 || rating > 5) {
      return NextResponse.json({ success: false, error: "Rating must be between 1 and 5" }, { status: 400 })
    }

    const finalImages = Array.isArray(imageUrls)
      ? imageUrls.filter((url): url is string => typeof url === "string" && url.trim().length > 0)
      : []

    // Check if food item exists
    const food = await prisma.foodItem.findUnique({
      where: { id: foodItemId }
    })
    if (!food) {
      return NextResponse.json({ success: false, error: "Food item not found" }, { status: 404 })
    }

    // Verify if customer has purchased this food item
    const hasBought = await prisma.foodOrder.findFirst({
      where: {
        customerId: session.user.id,
        status: "DELIVERED",
        items: {
          some: {
            foodItemId
          }
        }
      }
    })
    if (!hasBought) {
      return NextResponse.json({ success: false, error: "You can only review food items you have purchased and received." }, { status: 403 })
    }

    // Check if user already reviewed this food item
    const existingReview = await prisma.foodReview.findFirst({
      where: {
        userId: session.user.id,
        foodItemId
      }
    })
    if (existingReview) {
      return NextResponse.json({ success: false, error: "You have already reviewed this item. Use PUT to edit it." }, { status: 400 })
    }

    const review = await prisma.foodReview.create({
      data: {
        userId: session.user.id,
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
      actorUserId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      partnerSector: "RESTAURANT",
      partnerId: food.restaurantSellerId,
      channel: ActivityChannel.WEB,
      category: ActivityCategory.REVIEW,
      action: "FOOD_REVIEW_SUBMITTED",
      status: ActivityStatus.SUCCESS,
      entityType: "FOOD_REVIEW",
      entityId: review.id,
      entityRef: food.name,
      summary: `Customer reviewed food "${food.name}" (${review.rating}★)${comment ? `: "${String(comment).slice(0, 100)}"` : ""}`,
      rating: review.rating,
      details: { foodItemId, foodName: food.name, comment: comment || null },
    })

    return NextResponse.json({ success: true, data: review }, { status: 201 })
  } catch (error) {
    console.error("Web add food review error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

// PUT: Edit an existing food review
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session || !session.user || session.user.role !== "CUSTOMER") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { id: foodItemId } = await params
    const body = await request.json()
    const { rating, comment, imageUrls } = body

    if (!rating || rating < 1 || rating > 5) {
      return NextResponse.json({ success: false, error: "Rating must be between 1 and 5" }, { status: 400 })
    }

    const finalImages = Array.isArray(imageUrls)
      ? imageUrls.filter((url): url is string => typeof url === "string" && url.trim().length > 0)
      : []

    const existingReview = await prisma.foodReview.findFirst({
      where: {
        userId: session.user.id,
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
      actorUserId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      partnerSector: "RESTAURANT",
      channel: ActivityChannel.WEB,
      category: ActivityCategory.REVIEW,
      action: "FOOD_REVIEW_UPDATED",
      status: ActivityStatus.SUCCESS,
      entityType: "FOOD_REVIEW",
      entityId: updated.id,
      summary: `Customer updated food review to ${updated.rating}★`,
      rating: updated.rating,
      details: { foodItemId, comment: updated.comment || null },
    })

    return NextResponse.json({ success: true, data: updated })
  } catch (error) {
    console.error("Web update food review error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}
