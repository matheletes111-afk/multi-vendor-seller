import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { uploadPublicFile } from "@/lib/upload-public-file"
import path from "path"
import { UserRole } from "@prisma/client"
import { sanitizeInput } from "@/lib/html-sanitization"
import { handleSellerCatalogDelete, parseDeleteRequestPayload } from "@/lib/seller-bulk-delete"

const MAX_BYTES = 10 * 1024 * 1024 // 10 MB limit for incoming images (auto-compressed down to 1-2MB WebP)
const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/avif",
  "image/bmp",
  "image/x-ms-bmp",
  "image/tiff",
]
const ALLOWED_IMAGE_EXTS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
  ".avif",
  ".bmp",
  ".tiff",
  ".tif",
]

async function validateAndUploadHotelImage(file: File, folder: string, prefix: string): Promise<string> {
  if (file.size > MAX_BYTES) {
    throw new Error(`File "${file.name}" is too large. Maximum allowed size is 10 MB.`)
  }

  const type = (file.type || "").toLowerCase().trim()
  const extFromName = path.extname(file.name || "").toLowerCase().trim()
  const isAllowedExt = ALLOWED_IMAGE_EXTS.includes(extFromName)
  const isAllowedMime = type && (ALLOWED_IMAGE_TYPES.includes(type) || (type.startsWith("image/") && type !== "image/svg+xml"))

  if (!isAllowedMime && !isAllowedExt) {
    throw new Error(`"${file.name}": Invalid file type. Please upload an image file (JPEG, PNG, WebP, HEIC, GIF, AVIF, BMP).`)
  }

  const ext = extFromName || (type.includes("png") ? ".png" : type.includes("webp") ? ".webp" : ".jpg")
  return await uploadPublicFile({
    folder,
    ext,
    contentType: file.type || "image/jpeg",
    buffer: Buffer.from(await file.arrayBuffer()),
    prefix,
  })
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth()
  if (!session?.user || session.user.role !== UserRole.SELLER_HOTEL) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = await prisma.hotelSeller.findUnique({
    where: { userId: session.user.id },
  })

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const hotel = await prisma.hotel.findUnique({
    where: {
      id: id,
      hotelSellerId: seller.id,
      isDeleted: false
    },
    include: {
      rooms: {
        where: { isDeleted: false }
      }
    }
  })

  if (!hotel) {
    return NextResponse.json({ error: "Hotel not found" }, { status: 404 })
  }

  return NextResponse.json(hotel)
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth()
  if (!session?.user || session.user.role !== UserRole.SELLER_HOTEL) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = await prisma.hotelSeller.findUnique({
    where: { userId: session.user.id },
  })

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const existingHotel = await prisma.hotel.findUnique({
    where: { id: id, hotelSellerId: seller.id }
  })

  if (!existingHotel) {
    return NextResponse.json({ error: "Hotel not found" }, { status: 404 })
  }

  const formData = await request.formData()
  const name = typeof formData.get("name") === "string" ? sanitizeInput(formData.get("name") as string) : ""
  const description = typeof formData.get("description") === "string" ? sanitizeInput(formData.get("description") as string) : ""
  const starRatingRaw = formData.get("starRating") as string
  const starRating = starRatingRaw ? parseInt(starRatingRaw, 10) : undefined
  const amenitiesRaw = formData.get("amenities") as string
  const checkInPolicy = typeof formData.get("checkInPolicy") === "string" ? sanitizeInput(formData.get("checkInPolicy") as string) : ""
  const checkOutPolicy = typeof formData.get("checkOutPolicy") === "string" ? sanitizeInput(formData.get("checkOutPolicy") as string) : ""
  const address = typeof formData.get("address") === "string" ? sanitizeInput(formData.get("address") as string) : ""
  const city = typeof formData.get("city") === "string" ? sanitizeInput(formData.get("city") as string) : ""
  const state = typeof formData.get("state") === "string" ? sanitizeInput(formData.get("state") as string) : ""
  const latRaw = formData.get("lat") as string
  const lat = latRaw ? parseFloat(latRaw) : undefined
  const lngRaw = formData.get("lng") as string
  const lng = lngRaw ? parseFloat(lngRaw) : undefined
 
  const newImageFiles = formData.getAll("newImages") as File[]
  const existingImagesRaw = formData.get("existingImages") as string // JSON array of URLs to keep
 
  const logoFile = formData.get("logo") as File | null
  const bannerFile = formData.get("banner") as File | null
 
  const roomsRaw = formData.get("rooms") as string
  const roomsList = roomsRaw ? JSON.parse(roomsRaw) : []
 
  // Sanitize rooms items
  for (const r of roomsList) {
    if (typeof r.name === "string") r.name = sanitizeInput(r.name)
    if (typeof r.description === "string") r.description = sanitizeInput(r.description)
    if (Array.isArray(r.amenities)) {
      r.amenities = r.amenities.map((a: string) => sanitizeInput(a))
    }
  }
  const roomsToDeleteIds = roomsList
    .filter((r: any) => typeof r?.id === "string" && r.id && r.isDeleted)
    .map((r: any) => r.id as string)
  if (roomsToDeleteIds.length > 0) {
    const bookedRooms = await prisma.room.findMany({
      where: {
        id: { in: roomsToDeleteIds },
        hotelId: id,
        bookings: { some: {} },
      },
      select: { id: true, name: true, _count: { select: { bookings: true } } },
    })
    if (bookedRooms.length > 0) {
      return NextResponse.json(
        {
          error: `Cannot remove room(s) because customer bookings exist: ${bookedRooms
            .map((r) => `${r.name} (${r._count.bookings} booking${r._count.bookings === 1 ? "" : "s"})`)
            .join(", ")}`,
        },
        { status: 409 }
      )
    }
  }

  const newRooms = roomsList.filter((r: any) => !r.id && !r.isDeleted)

  if (newRooms.length > 0) {
    const { checkHotelRoomLimit } = await import("@/lib/subscriptions")
    const roomLimitCheck = await checkHotelRoomLimit(seller.id)
    const existingRoomsCount = roomLimitCheck.current
    const newRoomsCount = newRooms.length
    if (roomLimitCheck.limit !== null && (existingRoomsCount + newRoomsCount) > roomLimitCheck.limit) {
      return NextResponse.json(
        { error: `Room listing limit reached (Limit: ${roomLimitCheck.limit}, Current: ${existingRoomsCount}). Cannot add ${newRoomsCount} more rooms. Please upgrade your plan.` },
        { status: 403 }
      )
    }
  }

  try {
    const amenities = amenitiesRaw ? JSON.parse(amenitiesRaw) : undefined
    const existingImages = existingImagesRaw ? JSON.parse(existingImagesRaw) : (existingHotel.images as string[])

    const imageUrls: string[] = [...existingImages]
    for (const file of newImageFiles) {
      if (file && file.size > 0) {
        const url = await validateAndUploadHotelImage(file, "hotels/gallery", "hotel-img")
        imageUrls.push(url)
      }
    }

    let logoUrl = existingHotel.logo
    if (logoFile && logoFile.size > 0) {
      logoUrl = await validateAndUploadHotelImage(logoFile, "hotels/logos", "hotel-logo")
    }

    let bannerUrl = existingHotel.banner
    if (bannerFile && bannerFile.size > 0) {
      bannerUrl = await validateAndUploadHotelImage(bannerFile, "hotels/banners", "hotel-banner")
    }

    // Upload room images first (outside transaction to prevent timeout)
    const processedRooms: { action: string; roomData: any; roomImageUrls?: string[] }[] = []
    for (let i = 0; i < roomsList.length; i++) {
      const roomData = roomsList[i]
      if (roomData.id) {
        if (roomData.isDeleted) {
          processedRooms.push({ action: "delete", roomData })
        } else {
          const roomNewImages = formData.getAll(`room_${roomData.id}_newImages`) as File[]
          const existingRoomImages = roomData.existingImages || []
          const roomImageUrls: string[] = [...existingRoomImages]

          for (const file of roomNewImages) {
            if (file && file.size > 0) {
              const url = await validateAndUploadHotelImage(file, "rooms/gallery", "room-img")
              roomImageUrls.push(url)
            }
          }
          processedRooms.push({ action: "update", roomData, roomImageUrls })
        }
      } else {
        if (roomData.isDeleted) continue

        const roomImages = formData.getAll(`room_new_${roomData.index}_images`) as File[]
        const roomImageUrls: string[] = []

        for (const file of roomImages) {
          if (file && file.size > 0) {
            const url = await validateAndUploadHotelImage(file, "rooms/gallery", "room-img")
            roomImageUrls.push(url)
          }
        }
        processedRooms.push({ action: "create", roomData, roomImageUrls })
      }
    }

    const updatedHotel = await prisma.$transaction(async (tx) => {
      const updated = await tx.hotel.update({
        where: { id: id },
        data: {
          name: name || undefined,
          description: description || undefined,
          starRating,
          amenities: amenities as any,
          checkInPolicy: checkInPolicy || undefined,
          checkOutPolicy: checkOutPolicy || undefined,
          address: address || undefined,
          city: city || undefined,
          state: state || undefined,
          lat,
          lng,
          images: imageUrls as any,
          logo: logoUrl,
          banner: bannerUrl,
        },
      })

      // Sync rooms inside transaction (performing DB writes only)
      for (const item of processedRooms) {
        const { action, roomData, roomImageUrls } = item
        if (action === "delete") {
          await tx.room.update({
            where: { id: roomData.id, hotelId: id },
            data: { isDeleted: true, isActive: false }
          })
        } else if (action === "update") {
          await tx.room.update({
            where: { id: roomData.id },
            data: {
              name: roomData.name,
              description: roomData.description,
              price: parseFloat(roomData.price) || 0,
              capacityAdults: parseInt(roomData.capacityAdults, 10) || 2,
              capacityChildren: parseInt(roomData.capacityChildren, 10) || 0,
              totalRooms: parseInt(roomData.totalRooms, 10) || 1,
              amenities: roomData.amenities || [],
              images: roomImageUrls as any,
            }
          })
        } else if (action === "create") {
          await tx.room.create({
            data: {
              hotelId: id,
              name: roomData.name,
              description: roomData.description,
              price: parseFloat(roomData.price) || 0,
              capacityAdults: parseInt(roomData.capacityAdults, 10) || 2,
              capacityChildren: parseInt(roomData.capacityChildren, 10) || 0,
              totalRooms: parseInt(roomData.totalRooms, 10) || 1,
              amenities: roomData.amenities || [],
              images: roomImageUrls as any,
            }
          })
        }
      }

      return updated
    })

    return NextResponse.json(updatedHotel)
  } catch (error: any) {
    console.error("Update hotel error:", error)
    return NextResponse.json({ error: error.message || "Failed to update hotel" }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await auth()
  if (!session?.user || session.user.role !== UserRole.SELLER_HOTEL) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = await prisma.hotelSeller.findUnique({
    where: { userId: session.user.id },
  })

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  try {
    const parsed = await parseDeleteRequestPayload(request, id)
    return await handleSellerCatalogDelete({
      entity: "HOTEL",
      sellerId: seller.id,
      isSuspended: seller.isSuspended,
      ...parsed,
      isSingle: true,
    })
  } catch (error: any) {
    console.error("Delete hotel error:", error)
    return NextResponse.json({ error: "Failed to delete hotel" }, { status: 500 })
  }
}
