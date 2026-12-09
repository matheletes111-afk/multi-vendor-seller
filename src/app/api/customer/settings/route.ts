import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { isCustomer } from "@/lib/rbac"
import path from "path"
import bcrypt from "bcryptjs"
import { uploadPublicFile } from "@/lib/upload-public-file"
import { validatePassword } from "@/lib/password-validation"
import { sanitizeInput } from "@/lib/html-sanitization"

import { checkDisallowedName } from "@/lib/name-validation"
import { getEquivalentPhoneVariants, validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"

function getImageExtFromContentType(contentType?: string | null) {
  const ct = (contentType || "").toLowerCase()
  if (ct.includes("png")) return ".png"
  if (ct.includes("jpeg") || ct.includes("jpg")) return ".jpg"
  if (ct.includes("webp")) return ".webp"
  if (ct.includes("gif")) return ".gif"
  return ".jpg"
}

/** GET current customer user for profile/settings page. */
export async function GET() {
  const session = await auth()
  if (!session?.user || !isCustomer(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, name: true, email: true, image: true, phone: true, phoneCountryCode: true },
  })
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 })
  return NextResponse.json(user)
}

/** PUT update customer profile. Accepts JSON or FormData (for profile image upload). */
export async function PUT(request: NextRequest) {
  const session = await auth()
  if (!session?.user || !isCustomer(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const contentType = request.headers.get("content-type") ?? ""
  const validatePhoneFields = (phone: string | null | undefined, countryCode: string | null | undefined) => {
    if (!phone?.trim() || !countryCode?.trim()) {
      return { error: "Phone and country code are required." }
    }
    const validation = validateRegistrationPhoneAndCountryCode(phone, countryCode)
    if (!validation.isValid) {
      return { error: validation.error || "Invalid phone number or country code." }
    }
    return { cleanedPhone: validation.cleanedPhone, cleanedCountryCode: validation.cleanedCountryCode }
  }
  let userData: {
    name?: string
    email?: string | null
    image?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
    password?: string
  } = {}
  let pendingImageFile: File | null = null

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData()
    const name = formData.get("name") !== null ? sanitizeInput(formData.get("name") as string) : undefined
    const emailRaw = formData.get("email") !== null ? (formData.get("email") as string) : null
    const imageUrl = (formData.get("image") as string)?.trim() || undefined
    const phone = (formData.get("phone") as string) ?? ""
    const phoneCountryCode = (formData.get("phoneCountryCode") as string) ?? ""
    const password = (formData.get("password") as string) ?? ""
    const currentPassword = (formData.get("currentPassword") as string) ?? ""
    const profileImageFile = formData.get("profileImage") as File | null

    if (name !== undefined && name.trim()) userData.name = name
    if (emailRaw !== null) {
      const trimmedEmail = emailRaw.trim().toLowerCase()
      if (trimmedEmail) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        if (!emailRegex.test(trimmedEmail)) {
          return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 })
        }
        const existingUser = await prisma.user.findFirst({
          where: { email: trimmedEmail, NOT: { id: session.user.id } },
        })
        if (existingUser) {
          return NextResponse.json({ error: "This email address is already registered to another account." }, { status: 400 })
        }
        userData.email = trimmedEmail
      } else {
        userData.email = null
      }
    }
    if (phone || phoneCountryCode) {
      const phoneRes = validatePhoneFields(phone, phoneCountryCode)
      if (phoneRes.error) return NextResponse.json({ error: phoneRes.error }, { status: 400 })
      userData.phone = phoneRes.cleanedPhone
      userData.phoneCountryCode = phoneRes.cleanedCountryCode
    }
    if (password.trim()) {
      const passwordValidation = validatePassword(password.trim())
      if (!passwordValidation.isValid) {
        return NextResponse.json({ error: passwordValidation.error }, { status: 400 })
      }
      const dbUser = await prisma.user.findUnique({
        where: { id: session.user.id },
        select: { password: true }
      })
      if (dbUser?.password) {
        if (!currentPassword.trim()) {
          return NextResponse.json({ error: "Current password is required to change password" }, { status: 400 })
        }
        const isPasswordCorrect = await bcrypt.compare(currentPassword.trim(), dbUser.password)
        if (!isPasswordCorrect) {
          return NextResponse.json({ error: "Incorrect current password" }, { status: 400 })
        }
      }
      userData.password = await bcrypt.hash(password.trim(), 10)
    }

    if (profileImageFile && profileImageFile.size > 0) {
      const type = profileImageFile.type?.toLowerCase() ?? ""
      if (!type.startsWith("image/")) {
        return NextResponse.json({ error: "Profile picture must be an image file" }, { status: 400 })
      }
      pendingImageFile = profileImageFile
    } else if (imageUrl !== undefined) {
      userData.image = imageUrl || null
    }
  } else {
    const body = await request.json().catch(() => ({})) as {
      name?: string
      email?: string
      image?: string
      phone?: string
      phoneCountryCode?: string
      password?: string
      currentPassword?: string
    }
    if (body.name !== undefined && typeof body.name === "string" && body.name.trim()) {
      userData.name = sanitizeInput(body.name)
    }
    if (body.email !== undefined) {
      const trimmedEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
      if (trimmedEmail) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        if (!emailRegex.test(trimmedEmail)) {
          return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 })
        }
        const existingUser = await prisma.user.findFirst({
          where: { email: trimmedEmail, NOT: { id: session.user.id } },
        })
        if (existingUser) {
          return NextResponse.json({ error: "This email address is already registered to another account." }, { status: 400 })
        }
        userData.email = trimmedEmail
      } else {
        userData.email = null
      }
    }
    if (body.image !== undefined) userData.image = body.image
    if (body.phone !== undefined || body.phoneCountryCode !== undefined) {
      const phoneRes = validatePhoneFields(body.phone, body.phoneCountryCode)
      if (phoneRes.error) return NextResponse.json({ error: phoneRes.error }, { status: 400 })
      userData.phone = phoneRes.cleanedPhone
      userData.phoneCountryCode = phoneRes.cleanedCountryCode
    }
    if (body.password !== undefined) {
      if (typeof body.password !== "string") {
        return NextResponse.json({ error: "Password must be a string" }, { status: 400 })
      }
      const password = body.password.trim()
      const currentPassword = (body.currentPassword ?? "").trim()
      if (password) {
        const passwordValidation = validatePassword(password)
        if (!passwordValidation.isValid) {
          return NextResponse.json({ error: passwordValidation.error }, { status: 400 })
        }
        const dbUser = await prisma.user.findUnique({
          where: { id: session.user.id },
          select: { password: true }
        })
        if (dbUser?.password) {
          if (!currentPassword) {
            return NextResponse.json({ error: "Current password is required to change password" }, { status: 400 })
          }
          const isPasswordCorrect = await bcrypt.compare(currentPassword, dbUser.password)
          if (!isPasswordCorrect) {
            return NextResponse.json({ error: "Incorrect current password" }, { status: 400 })
          }
        }
        userData.password = await bcrypt.hash(password, 10)
      }
    }
  }

  if (Object.keys(userData).length === 0 && !pendingImageFile) {
    return NextResponse.json({ success: true })
  }
  if (userData.name) {
    const nameCheck = await checkDisallowedName(userData.name)
    if (!nameCheck.isAllowed) {
      return NextResponse.json({ error: nameCheck.error }, { status: 400 })
    }
  }
  if (userData.phone) {
    const variants = getEquivalentPhoneVariants(userData.phone, userData.phoneCountryCode)
    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          ...(variants.length > 0 ? [{ phone: { in: variants } }] : []),
          { phone: userData.phone },
        ],
        NOT: { id: session.user.id },
      }
    })
    if (existing) {
      return NextResponse.json({ error: "Phone number already in use by another account" }, { status: 400 })
    }
  }

  const currentAccount = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { email: true, phone: true },
  })
  const finalEmail = userData.email !== undefined ? userData.email : (currentAccount?.email ?? null)
  const finalPhone = userData.phone !== undefined ? userData.phone : (currentAccount?.phone ?? null)
  if (!finalEmail && !finalPhone) {
    return NextResponse.json(
      { error: "You must keep either an email address or a phone number on your account." },
      { status: 400 }
    )
  }

  if (pendingImageFile) {
    try {
      const bytes = await pendingImageFile.arrayBuffer()
      const buffer = Buffer.from(bytes)
      const ct = pendingImageFile.type || "image/jpeg"
      const ext =
        path.extname((pendingImageFile as { name?: string }).name || "") || getImageExtFromContentType(ct)
      userData.image = await uploadPublicFile({
        folder: "profile",
        ext,
        contentType: ct,
        buffer,
        prefix: "profile",
      })
    } catch (e) {
      console.error("Profile image upload error:", e)
      const message = e instanceof Error ? e.message : "Failed to upload profile image"
      return NextResponse.json({ error: message }, { status: 500 })
    }
  }

  const updatedUser = await prisma.user.update({
    where: { id: session.user.id },
    data: userData,
    select: { id: true, name: true, email: true, image: true, phone: true, phoneCountryCode: true },
  })
  scheduleActivityLog({
    request,
    actorGroup: ActivityActorGroup.CUSTOMER,
    actorRole: UserRole.CUSTOMER,
    actorUserId: session.user.id,
    actorName: updatedUser.name,
    actorEmail: updatedUser.email,
    actorPhone: updatedUser.phone,
    channel: ActivityChannel.WEB,
    category: ActivityCategory.ACCOUNT,
    action: userData.password ? "PASSWORD_CHANGED" : "PROFILE_UPDATED",
    status: ActivityStatus.SUCCESS,
    entityType: "USER",
    entityId: session.user.id,
    entityRef: updatedUser.email || updatedUser.phone || updatedUser.name,
    summary: `Customer ${updatedUser.name || updatedUser.email || session.user.id} updated profile settings via Web`,
    details: { updatedFields: Object.keys(userData).filter((k) => k !== "password"), passwordChanged: Boolean(userData.password) },
  })
  return NextResponse.json({ success: true, user: updatedUser })
}
