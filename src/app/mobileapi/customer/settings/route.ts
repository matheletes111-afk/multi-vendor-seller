import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import path from "path"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { uploadPublicFile } from "@/lib/upload-public-file"
import { getMobileCustomerAuth } from "@/app/mobileapi/_helpers/customer-auth"
import { validatePassword } from "@/lib/password-validation"
import { sanitizeInput } from "@/lib/html-sanitization"
import { checkDisallowedName } from "@/lib/name-validation"
import { getRequestPublicOrigin, toPublicMediaUrl } from "@/lib/media-url"
import { getEquivalentPhoneVariants, validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"
import { COUNTRIES } from "@/lib/countries"

export const dynamic = "force-dynamic"

type CustomerProfileData = {
  id: string
  name: string | null
  email: string | null
  image: string | null
  phone: string | null
  phoneCountryCode: string | null
}

function unauthorized() {
  return NextResponse.json(
    { success: false, error: "Unauthorized. Valid customer token required." },
    { status: 401 }
  )
}

function getImageExtFromContentType(contentType?: string | null) {
  const ct = (contentType || "").toLowerCase()
  if (ct.includes("png")) return ".png"
  if (ct.includes("jpeg") || ct.includes("jpg")) return ".jpg"
  if (ct.includes("webp")) return ".webp"
  if (ct.includes("gif")) return ".gif"
  return ".jpg"
}

/** GET /mobileapi/customer/settings — fetch customer profile. */
export async function GET(request: NextRequest) {
  const auth = await getMobileCustomerAuth(request)
  if (!auth.ok) return unauthorized()

  const user = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: { id: true, name: true, email: true, image: true, phone: true, phoneCountryCode: true },
  })
  if (!user) {
    return NextResponse.json({ success: false, error: "User not found" }, { status: 404 })
  }

  const origin = getRequestPublicOrigin(request)
  const data: CustomerProfileData = {
    ...user,
    image: toPublicMediaUrl(user.image, origin),
  }
  return NextResponse.json({ success: true, message: "Profile fetched", data })
}

function inferCountryCodeFromE164(rawPhone: string): string | null {
  const trimmed = rawPhone.trim().replace(/[\s\-().,/_]/g, "")
  if (!trimmed.startsWith("+")) return null
  const sorted = [...COUNTRIES].sort((a, b) => b.dialCode.length - a.dialCode.length)
  for (const country of sorted) {
    if (trimmed.startsWith(country.dialCode)) {
      return country.dialCode
    }
  }
  return null
}

/** PUT /mobileapi/customer/settings — update customer profile with JSON or multipart/form-data. */
export async function PUT(request: NextRequest) {
  const auth = await getMobileCustomerAuth(request)
  if (!auth.ok) return unauthorized()

  const contentType = request.headers.get("content-type") ?? ""
  let nameRaw: string | undefined
  let emailRaw: string | null | undefined
  let hasEmailField = false
  let imageUrlRaw: string | null | undefined
  let hasImageField = false
  let phoneRaw: string | null | undefined
  let hasPhoneField = false
  let phoneCountryCodeRaw: string | null | undefined
  let hasPhoneCountryCodeField = false
  let passwordRaw: unknown
  let currentPasswordRaw: string | undefined
  let profileImageFile: File | null = null

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData()
    const getString = (...keys: string[]) => {
      for (const key of keys) {
        const value = formData.get(key)
        if (typeof value === "string") return value
      }
      return undefined
    }
    const getFile = (...keys: string[]) => {
      for (const key of keys) {
        const value = formData.get(key)
        if (value instanceof File) return value
      }
      return null
    }

    nameRaw = getString("name", "user[name]")
    emailRaw = getString("email", "user[email]")
    hasEmailField = emailRaw !== undefined
    const imgStr = getString("image", "imageUrl", "user[image]")
    if (imgStr !== undefined) {
      hasImageField = true
      imageUrlRaw = imgStr.trim()
    }
    phoneRaw = getString("phone", "user[phone]")
    hasPhoneField = phoneRaw !== undefined
    phoneCountryCodeRaw = getString("phoneCountryCode", "phone_country_code", "user[phoneCountryCode]")
    hasPhoneCountryCodeField = phoneCountryCodeRaw !== undefined
    passwordRaw = getString("password", "user[password]")
    currentPasswordRaw = getString("currentPassword", "current_password", "user[currentPassword]")
    profileImageFile = getFile("profileImage", "profile_image", "image")
  } else {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>
    const src =
      body.user && typeof body.user === "object" && !Array.isArray(body.user)
        ? { ...body, ...body.user }
        : body

    if (typeof src.name === "string") nameRaw = src.name
    if (src.email !== undefined) {
      hasEmailField = true
      emailRaw = typeof src.email === "string" ? src.email : ""
    }
    if (src.image !== undefined || src.imageUrl !== undefined) {
      hasImageField = true
      const rawImg = src.image !== undefined ? src.image : src.imageUrl
      imageUrlRaw = typeof rawImg === "string" ? rawImg.trim() : null
    }
    if (src.phone !== undefined) {
      hasPhoneField = true
      phoneRaw = typeof src.phone === "string" ? src.phone : ""
    }
    if (src.phoneCountryCode !== undefined || src.phone_country_code !== undefined) {
      hasPhoneCountryCodeField = true
      const rawCc = src.phoneCountryCode !== undefined ? src.phoneCountryCode : src.phone_country_code
      phoneCountryCodeRaw = typeof rawCc === "string" ? rawCc : ""
    }
    if (src.password !== undefined) {
      passwordRaw = src.password
    }
    const rawCur = src.currentPassword !== undefined ? src.currentPassword : src.current_password
    if (typeof rawCur === "string") {
      currentPasswordRaw = rawCur
    }
  }

  const userData: {
    name?: string
    email?: string | null
    image?: string | null
    phone?: string | null
    phoneCountryCode?: string | null
    password?: string
  } = {}

  if (nameRaw !== undefined) {
    userData.name = sanitizeInput(nameRaw)
    if (userData.name) {
      const nameCheck = await checkDisallowedName(userData.name)
      if (!nameCheck.isAllowed) {
        return NextResponse.json({ success: false, error: nameCheck.error! }, { status: 400 })
      }
    }
  }

  if (hasEmailField) {
    const trimmedEmail = typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : ""
    if (trimmedEmail) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      if (!emailRegex.test(trimmedEmail)) {
        return NextResponse.json({ success: false, error: "Please enter a valid email address." }, { status: 400 })
      }
      const existingUser = await prisma.user.findFirst({
        where: { email: trimmedEmail, NOT: { id: auth.userId } },
      })
      if (existingUser) {
        return NextResponse.json({ success: false, error: "This email address is already registered to another account." }, { status: 400 })
      }
      userData.email = trimmedEmail
    } else {
      userData.email = null
    }
  }

  const currentAccount = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: { email: true, phone: true, phoneCountryCode: true, password: true },
  })
  if (!currentAccount) {
    return NextResponse.json({ success: false, error: "User not found" }, { status: 404 })
  }

  if (hasPhoneField) {
    const trimmedPhone = typeof phoneRaw === "string" ? phoneRaw.trim() : ""
    if (trimmedPhone) {
      const explicitCc =
        typeof phoneCountryCodeRaw === "string" && phoneCountryCodeRaw.trim().length > 0
          ? phoneCountryCodeRaw.trim()
          : null
      const effectiveCc =
        explicitCc ||
        inferCountryCodeFromE164(trimmedPhone) ||
        currentAccount.phoneCountryCode ||
        "+232"
      const phoneVal = validateRegistrationPhoneAndCountryCode(trimmedPhone, effectiveCc)
      if (!phoneVal.isValid) {
        return NextResponse.json(
          { success: false, error: phoneVal.error || "Invalid phone number or country code." },
          { status: 400 }
        )
      }
      userData.phone = phoneVal.cleanedPhone
      userData.phoneCountryCode = phoneVal.cleanedCountryCode
    } else {
      userData.phone = null
      if (hasPhoneCountryCodeField) {
        userData.phoneCountryCode =
          typeof phoneCountryCodeRaw === "string" ? phoneCountryCodeRaw.trim() || null : null
      }
    }
  } else if (hasPhoneCountryCodeField) {
    const trimmedCc = typeof phoneCountryCodeRaw === "string" ? phoneCountryCodeRaw.trim() : ""
    if (trimmedCc) {
      if (currentAccount.phone) {
        const phoneVal = validateRegistrationPhoneAndCountryCode(currentAccount.phone, trimmedCc)
        if (!phoneVal.isValid) {
          return NextResponse.json(
            { success: false, error: phoneVal.error || "Invalid phone country code." },
            { status: 400 }
          )
        }
        userData.phoneCountryCode = phoneVal.cleanedCountryCode
      } else {
        const ccDigits = trimmedCc.replace(/\D/g, "")
        if (!ccDigits || ccDigits.length > 4 || ccDigits.startsWith("0")) {
          return NextResponse.json(
            { success: false, error: "Invalid phone country code. Must be 1 to 4 digits (e.g. +232, +1, +91)." },
            { status: 400 }
          )
        }
        userData.phoneCountryCode = `+${ccDigits}`
      }
    } else {
      userData.phoneCountryCode = null
    }
  }

  if (userData.phone) {
    const variants = getEquivalentPhoneVariants(
      userData.phone,
      userData.phoneCountryCode ?? currentAccount.phoneCountryCode
    )
    const existingPhone = await prisma.user.findFirst({
      where: {
        OR: [
          ...(variants.length > 0 ? [{ phone: { in: variants } }] : []),
          { phone: userData.phone },
        ],
        NOT: { id: auth.userId },
      },
    })
    if (existingPhone) {
      return NextResponse.json(
        { success: false, error: "This phone number is already registered to another account." },
        { status: 400 }
      )
    }
  }

  const finalEmail = userData.email !== undefined ? userData.email : currentAccount.email
  const finalPhone = userData.phone !== undefined ? userData.phone : currentAccount.phone
  if (!finalEmail && !finalPhone) {
    return NextResponse.json(
      { success: false, error: "You must keep either an email address or a phone number on your account." },
      { status: 400 }
    )
  }

  if (passwordRaw !== undefined) {
    if (typeof passwordRaw !== "string") {
      return NextResponse.json({ success: false, error: "Password must be a string" }, { status: 400 })
    }
    const trimmedPassword = passwordRaw.trim()
    if (trimmedPassword) {
      const passwordValidation = validatePassword(trimmedPassword)
      if (!passwordValidation.isValid) {
        return NextResponse.json({ success: false, error: passwordValidation.error }, { status: 400 })
      }
      if (currentAccount.password) {
        const trimmedCur = (currentPasswordRaw ?? "").trim()
        if (!trimmedCur) {
          return NextResponse.json({ success: false, error: "Current password is required to change password" }, { status: 400 })
        }
        const isPasswordCorrect = await bcrypt.compare(trimmedCur, currentAccount.password)
        if (!isPasswordCorrect) {
          return NextResponse.json({ success: false, error: "Incorrect current password" }, { status: 400 })
        }
      }
      userData.password = await bcrypt.hash(trimmedPassword, 10)
    }
  }

  if (profileImageFile && profileImageFile.size > 0) {
    const type = profileImageFile.type?.toLowerCase() ?? ""
    if (!type.startsWith("image/")) {
      return NextResponse.json({ success: false, error: "Profile picture must be an image file" }, { status: 400 })
    }
    try {
      const bytes = await profileImageFile.arrayBuffer()
      const buffer = Buffer.from(bytes)
      const ct = profileImageFile.type || "image/jpeg"
      const ext = path.extname((profileImageFile as { name?: string }).name || "") || getImageExtFromContentType(ct)
      userData.image = await uploadPublicFile({
        folder: "profile",
        ext,
        contentType: ct,
        buffer,
        prefix: "profile",
      })
    } catch (error) {
      console.error("Mobile profile image upload error:", error)
      const message = error instanceof Error ? error.message : "Failed to upload profile image"
      return NextResponse.json({ success: false, error: message }, { status: 500 })
    }
  } else if (hasImageField) {
    userData.image = imageUrlRaw || null
  }

  if (Object.keys(userData).length === 0) {
    return NextResponse.json({ success: true, message: "No changes provided" })
  }

  await prisma.user.update({
    where: { id: auth.userId },
    data: userData,
  })

  const updatedUser = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      phone: true,
      phoneCountryCode: true,
      role: true,
      isEmailVerified: true,
      createdAt: true,
      updatedAt: true,
    },
  })

  const origin = getRequestPublicOrigin(request)
  scheduleActivityLog({
    request,
    actorGroup: ActivityActorGroup.CUSTOMER,
    actorRole: UserRole.CUSTOMER,
    actorUserId: auth.userId,
    actorName: updatedUser?.name || null,
    actorEmail: updatedUser?.email || null,
    actorPhone: updatedUser?.phone || null,
    channel: ActivityChannel.MOBILE_APP,
    category: ActivityCategory.ACCOUNT,
    action: userData.password ? "PASSWORD_CHANGED" : "PROFILE_UPDATED",
    status: ActivityStatus.SUCCESS,
    entityType: "USER",
    entityId: auth.userId,
    entityRef: updatedUser?.email || updatedUser?.phone || updatedUser?.name,
    summary: `Customer ${updatedUser?.name || updatedUser?.email || auth.userId} updated profile settings via Mobile App`,
    details: { updatedFields: Object.keys(userData).filter((k) => k !== "password"), passwordChanged: Boolean(userData.password) },
  })
  return NextResponse.json({
    success: true,
    message: "Profile updated successfully",
    data: updatedUser
      ? {
          ...updatedUser,
          image: toPublicMediaUrl(updatedUser.image, origin),
        }
      : updatedUser,
  })
}

export const PATCH = PUT

