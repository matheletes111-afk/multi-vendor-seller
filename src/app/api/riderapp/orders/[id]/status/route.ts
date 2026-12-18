import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { handleRiderStatusUpdate } from "@/lib/delivery-dispatch"
import { resolveEnrichedAssignmentById } from "@/lib/order-location"
import { uploadPublicFile } from "@/lib/upload-public-file"
import { DeliveryAssignmentStatus } from "@prisma/client"

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json(
        {
          error: "Your rider session has expired. Please sign in again.",
          code: "SESSION_EXPIRED",
        },
        { status: 401 }
      )
    }
    if (session.user.role !== "RIDER") {
      return NextResponse.json(
        {
          error:
            "Active browser session belongs to another portal/account. Please sign in to the Rider Portal again (use Incognito or a separate browser when testing Customer and Rider on the same site).",
          code: "ROLE_MISMATCH",
        },
        { status: 401 }
      )
    }

    const { id } = await params
    const body = await req.json()
    const { status, otp, proofImage, pickupPhotos, cancellationReason, latitude, longitude } = body

    if (!status) {
      return NextResponse.json({ error: "Status is required" }, { status: 400 })
    }

    const rider = await prisma.rider.findUnique({
      where: { userId: session.user.id },
      select: { id: true },
    })

    if (!rider) {
      return NextResponse.json({ error: "Rider profile not found" }, { status: 404 })
    }

    const assignment = await prisma.riderDeliveryAssignment.findFirst({
      where: {
        riderId: rider.id,
        OR: [{ id }, { orderId: id }],
      },
    })

    if (!assignment) {
      return NextResponse.json(
        { error: "Assignment not found for this order" },
        { status: 404 }
      )
    }

    let finalProofImage = proofImage || null
    if (proofImage && typeof proofImage === "string" && proofImage.startsWith("data:image/")) {
      try {
        const matches = proofImage.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/)
        if (matches && matches.length === 3) {
          const mimeType = matches[1]
          const buffer = Buffer.from(matches[2], "base64")
          const ext = mimeType.includes("png") ? ".png" : mimeType.includes("webp") ? ".webp" : ".jpg"
          finalProofImage = await uploadPublicFile({
            folder: "review-images/delivery-proofs",
            ext,
            contentType: mimeType,
            buffer,
            prefix: `proof-${id.slice(0, 8)}`,
          })
        }
      } catch (uploadErr) {
        console.error("Proof image upload error:", uploadErr)
      }
    }

    // Process multiple pickup photos
    const finalPickupPhotos: string[] = []
    if (Array.isArray(pickupPhotos) && pickupPhotos.length > 0) {
      for (let i = 0; i < pickupPhotos.length; i++) {
        const photo = pickupPhotos[i]
        if (typeof photo === "string" && photo.startsWith("data:image/")) {
          try {
            const matches = photo.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/)
            if (matches && matches.length === 3) {
              const mimeType = matches[1]
              const buffer = Buffer.from(matches[2], "base64")
              const ext = mimeType.includes("png") ? ".png" : mimeType.includes("webp") ? ".webp" : ".jpg"
              const url = await uploadPublicFile({
                folder: "review-images/pickup-proofs",
                ext,
                contentType: mimeType,
                buffer,
                prefix: `pickup-${id.slice(0, 8)}-${i + 1}`,
              })
              if (url) finalPickupPhotos.push(url)
            }
          } catch (err) {
            console.error(`Error uploading base64 pickup photo #${i}:`, err)
            // Fallback: preserve photo data so it is not lost even if storage upload encounters an issue
            finalPickupPhotos.push(photo)
          }
        } else if (typeof photo === "string" && (photo.startsWith("http") || photo.startsWith("/"))) {
          finalPickupPhotos.push(photo)
        }
      }
    }

    const result = await handleRiderStatusUpdate(
      assignment.id,
      rider.id,
      status as DeliveryAssignmentStatus,
      {
        otp,
        proofImage: finalProofImage,
        pickupPhotos: finalPickupPhotos.length > 0 ? finalPickupPhotos : undefined,
        cancellationReason,
        latitude: typeof latitude === "number" ? latitude : undefined,
        longitude: typeof longitude === "number" ? longitude : undefined,
      }
    )

    if (!result.success) {
      return NextResponse.json({ error: result.message }, { status: 400 })
    }

    const enrichedAssignment = result.assignment?.id
      ? await resolveEnrichedAssignmentById(result.assignment.id).catch(() => null)
      : null

    return NextResponse.json({
      success: true,
      message: `Delivery status updated to ${status}`,
      assignment: enrichedAssignment ?? result.assignment,
    })
  } catch (error: any) {
    console.error("[API] Update delivery status error:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to update delivery status" },
      { status: 500 }
    )
  }
}
