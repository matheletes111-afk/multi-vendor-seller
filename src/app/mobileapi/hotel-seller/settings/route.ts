import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole, PaymentPartnerType, ActivityActorGroup, ActivityCategory, ActivityChannel } from "@prisma/client"
import { scheduleActivityLog } from "@/lib/activity-logger"
import path from "path"
import bcrypt from "bcryptjs"
import { getMobileHotelRestaurantSellerAuth } from "../../_helpers/hotel-restaurant-seller-auth"
import { uploadPublicFile } from "@/lib/upload-public-file"
import { validatePassword } from "@/lib/password-validation"
import { sanitizeInput } from "@/lib/html-sanitization"
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper"
import { checkDisallowedName } from "@/lib/name-validation"
import { validateAndCheckUniqueSettingsPhone } from "@/lib/phone-otp-lookup"
import {
  extractSectionBankPreflightInput,
  getPartnerPaymentLockState,
  isSellerAccepted,
  preflightSellerBankUpdate,
} from "@/lib/payment-lock"
import { finalizePartnerPaymentUnlock } from "@/lib/payment-request-service"

export const dynamic = 'force-dynamic'

function getImageExtFromContentType(contentType?: string | null) {
  const ct = (contentType || "").toLowerCase()
  if (ct.includes("png")) return ".png"
  if (ct.includes("jpeg") || ct.includes("jpg")) return ".jpg"
  if (ct.includes("webp")) return ".webp"
  if (ct.includes("gif")) return ".gif"
  return ".jpg"
}

/**
 * GET /mobileapi/hotel-seller/settings
 * Fetch full profile of the hotel seller.
 */
export async function GET(request: NextRequest) {
  const authStatus = getMobileHotelRestaurantSellerAuth(request, UserRole.SELLER_HOTEL)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId

  try {
    const seller = await prisma.hotelSeller.findUnique({
      where: { userId },
      include: {
        businessInfo: true,
        kyc: true,
        bankDetails: true,
        agreement: true,
        user: {
          select: { id: true, name: true, email: true, image: true, phone: true, phoneCountryCode: true },
        },
      },
    })

    if (!seller) {
      return NextResponse.json({ success: false, error: "Seller profile not found" }, { status: 404 })
    }

    const { getPresignedUrlOrOriginal } = await import("@/lib/s3-presigned")
    seller.logo = await getPresignedUrlOrOriginal(seller.logo)
    seller.banner = await getPresignedUrlOrOriginal(seller.banner)
    seller.mainPhoto = await getPresignedUrlOrOriginal(seller.mainPhoto)

    if (seller.businessInfo) {
      const [busReg, cityCouncil, gstTin, addrProof] = await Promise.all([
        getPresignedUrlOrOriginal(seller.businessInfo.busRegCertUrl),
        getPresignedUrlOrOriginal(seller.businessInfo.cityCouncilCertUrl),
        getPresignedUrlOrOriginal(seller.businessInfo.gstTinCertUrl),
        getPresignedUrlOrOriginal(seller.businessInfo.addressProofUrl)
      ])
      seller.businessInfo.busRegCertUrl = busReg
      seller.businessInfo.cityCouncilCertUrl = cityCouncil
      seller.businessInfo.gstTinCertUrl = gstTin
      seller.businessInfo.addressProofUrl = addrProof
    }

    if (seller.kyc) {
      const [front, back, selfie] = await Promise.all([
        getPresignedUrlOrOriginal(seller.kyc.idFrontUrl),
        getPresignedUrlOrOriginal(seller.kyc.idBackUrl),
        getPresignedUrlOrOriginal(seller.kyc.selfieUrl)
      ])
      seller.kyc.idFrontUrl = front
      seller.kyc.idBackUrl = back
      seller.kyc.selfieUrl = selfie
    }

    if (seller.bankDetails) {
      const [passbook, bankLetter] = await Promise.all([
        getPresignedUrlOrOriginal(seller.bankDetails.passbookUrl),
        getPresignedUrlOrOriginal(seller.bankDetails.bankLetterUrl)
      ])
      seller.bankDetails.passbookUrl = passbook
      seller.bankDetails.bankLetterUrl = bankLetter
    }

    const paymentLock = await getPartnerPaymentLockState(
      PaymentPartnerType.SELLER_HOTEL,
      seller.id,
      isSellerAccepted(seller)
    )

    return NextResponse.json({ success: true, data: { ...seller, paymentLock } })
  } catch (error) {
    console.error("Error in mobile settings GET API:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

/**
 * PUT /mobileapi/hotel-seller/settings
 * Update settings by section (user, business, kyc, bank, property) via multipart/form-data.
 */
export async function PUT(request: NextRequest) {
  const authStatus = getMobileHotelRestaurantSellerAuth(request, UserRole.SELLER_HOTEL)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId

  try {
    const seller = await prisma.hotelSeller.findUnique({
      where: { userId },
      include: { user: true, businessInfo: true, kyc: true, bankDetails: true }
    })

    if (!seller) {
      return NextResponse.json({ success: false, error: "Seller profile not found" }, { status: 404 })
    }

    const contentType = request.headers.get("content-type") ?? ""
    const isMultipart = contentType.includes("multipart/form-data")
    let fd: FormData | null = null
    let body: any = null

    if (isMultipart) {
      fd = await request.formData()
    } else {
      body = await request.json().catch(() => ({}))
    }

    const getVal = (key: string): any => {
      if (fd) return fd.get(key)
      return body?.[key] ?? body?.data?.[key]
    }

    const section = (getVal("section") as string) || (body?.section as string) || ""

    const hasUser = section === "user" || !!body?.user || body?.email !== undefined || body?.name !== undefined || body?.phone !== undefined || (fd !== null && (fd.has("name") || fd.has("email") || fd.has("phone") || fd.has("password") || fd.has("profileImage") || fd.has("phoneCountryCode")))
    const hasBusiness = section === "business" || !!body?.business || !!body?.businessInfo || (fd !== null && (fd.has("businessName") || fd.has("hotelName") || fd.has("businessType") || fd.has("businessRegNumber") || fd.has("regNumber") || fd.has("taxIdNumber") || fd.has("busRegCert") || fd.has("cityCouncilCert") || fd.has("gstTinCert") || fd.has("addressProof") || fd.has("street") || fd.has("landmark") || fd.has("city") || fd.has("district") || fd.has("state") || fd.has("managerName") || fd.has("pocContact")))
    const hasKyc = section === "kyc" || !!body?.kyc || (fd !== null && (fd.has("idType") || fd.has("idNumber") || fd.has("idFront") || fd.has("idBack") || fd.has("selfie")))
    const hasBank = section === "bank" || !!body?.bankDetails || !!body?.bank || (fd !== null && (fd.has("paymentOption") || fd.has("bankName") || fd.has("accountNumber") || fd.has("mobileNumber") || fd.has("agentNumber") || fd.has("bankPassbook") || fd.has("passbook") || fd.has("bankLetter")))
    const hasHotel = section === "property" || section === "hotel" || section === "outlet" || !!body?.hotel || !!body?.property || (fd !== null && (fd.has("logo") || fd.has("banner") || fd.has("mainPhoto") || fd.has("categories") || fd.has("estimateHotelCount") || fd.has("estimateRoomCount")))

    let bankPreflight: Awaited<ReturnType<typeof preflightSellerBankUpdate>> | null = null
    let extractedBankFiles: { passbookFile: File | null; bankLetterFile: File | null } = {
      passbookFile: null,
      bankLetterFile: null,
    }
    if (hasBank) {
      const extracted = extractSectionBankPreflightInput({
        fd,
        body,
        existingDetails: seller.bankDetails,
      })
      extractedBankFiles = {
        passbookFile: extracted.passbookFile,
        bankLetterFile: extracted.bankLetterFile,
      }
      bankPreflight = await preflightSellerBankUpdate({
        partnerType: PaymentPartnerType.SELLER_HOTEL,
        partnerId: seller.id,
        isAccepted: isSellerAccepted(seller),
        existingDetails: seller.bankDetails,
        rawBankInput: extracted.rawBankInput,
        hasNewBankFiles: extracted.hasNewBankFiles,
        strictSectionSave:
          section === "bank" ||
          (!hasUser && !hasBusiness && !hasKyc && !hasHotel) ||
          extracted.hasNewBankFiles,
        requireFields: false,
      })
      if (!bankPreflight.ok) {
        return NextResponse.json(
          { success: false, error: bankPreflight.error },
          { status: bankPreflight.status }
        )
      }
    }

    // 1. Handle User Profile
    if (hasUser) {
      const userObj = body?.user || {}
      const nameRaw = fd ? fd.get("name") : (userObj.name !== undefined ? userObj.name : getVal("name"))
      const name = nameRaw !== null && nameRaw !== undefined ? sanitizeInput(nameRaw as string) : undefined
      const emailRaw = fd ? (fd.get("email") as string | null) : (userObj.email !== undefined ? userObj.email : getVal("email"))
      const phone = ((fd ? fd.get("phone") : (userObj.phone ?? getVal("phone"))) as string)?.trim()
      const phoneCountryCode = ((fd ? fd.get("phoneCountryCode") : (userObj.phoneCountryCode ?? getVal("phoneCountryCode"))) as string)?.trim()
      const password = ((fd ? fd.get("password") : (userObj.password ?? getVal("password"))) as string)?.trim()
      const currentPassword = ((fd ? fd.get("currentPassword") : (userObj.currentPassword ?? getVal("currentPassword"))) as string)?.trim() || ""
      const profileImageFile = fd ? (fd.get("profileImage") as File | null) : null

      const userData: any = {}
      if (name) {
        const nameCheck = await checkDisallowedName(name)
        if (!nameCheck.isAllowed) return NextResponse.json({ success: false, error: nameCheck.error! }, { status: 400 })
        userData.name = name
      }
      if (emailRaw !== null && emailRaw !== undefined) {
        const trimmedEmail = String(emailRaw).trim().toLowerCase()
        if (trimmedEmail) {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
          if (!emailRegex.test(trimmedEmail)) {
            return NextResponse.json({ success: false, error: "Please enter a valid email address." }, { status: 400 })
          }
          const existingUser = await prisma.user.findFirst({
            where: { email: trimmedEmail, NOT: { id: userId } },
          })
          if (existingUser) {
            return NextResponse.json({ success: false, error: "This email address is already registered to another account." }, { status: 400 })
          }
          userData.email = trimmedEmail
        } else {
          userData.email = null
        }
      }
      if (phone || phoneCountryCode) {
        const phoneRes = await validateAndCheckUniqueSettingsPhone({
          phoneInput: phone,
          countryCodeInput: phoneCountryCode,
          currentPhone: seller.user?.phone,
          currentCountryCode: seller.user?.phoneCountryCode,
          excludeUserId: userId,
        })
        if (!phoneRes.ok) {
          return NextResponse.json({ success: false, error: phoneRes.error }, { status: phoneRes.status })
        }
        userData.phone = phoneRes.phone
        userData.phoneCountryCode = phoneRes.phoneCountryCode
      }
      if (password) {
        const passwordValidation = validatePassword(password)
        if (!passwordValidation.isValid) {
          return NextResponse.json({ success: false, error: passwordValidation.error }, { status: 400 })
        }
        const dbUser = await prisma.user.findUnique({
          where: { id: userId },
          select: { password: true }
        })
        if (dbUser?.password) {
          if (!currentPassword) {
            return NextResponse.json({ success: false, error: "Current password is required to change password" }, { status: 400 })
          }
          const isPasswordCorrect = await bcrypt.compare(currentPassword, dbUser.password)
          if (!isPasswordCorrect) {
            return NextResponse.json({ success: false, error: "Incorrect current password" }, { status: 400 })
          }
        }
        userData.password = await bcrypt.hash(password, 10)
      }

      if (profileImageFile && profileImageFile.size > 0) {
        const ext = path.extname(profileImageFile.name) || getImageExtFromContentType(profileImageFile.type)
        userData.image = await uploadPublicFile({
          folder: "profile",
          ext,
          contentType: profileImageFile.type,
          buffer: Buffer.from(await profileImageFile.arrayBuffer()),
          prefix: "profile",
        })
      } else if (!fd && userObj.image !== undefined) {
        userData.image = userObj.image
      }

      if (Object.keys(userData).length > 0) {
        await prisma.user.update({ where: { id: userId }, data: userData })
      }
    }

    // 2. Handle Business Info
    if (hasBusiness) {
      const busObj = body?.businessInfo || body?.business || {}
      const getBus = (k: string) => fd ? (fd.get(k) as string) : (busObj[k] ?? getVal(k))

      const businessName = ((getBus("businessName") ?? getBus("hotelName")) as string)?.trim()
      const businessType = (getBus("businessType") as string)?.trim()
      const businessRegNumber = ((getBus("businessRegNumber") ?? getBus("regNumber")) as string)?.trim()
      const taxIdNumber = (getBus("taxIdNumber") as string)?.trim()
      const haveGstRaw = getBus("haveGst")
      const gstInvNo = (getBus("gstInvNo") as string)?.trim()
      const gstCustomerName = (getBus("gstCustomerName") as string)?.trim()
      const landmark = (getBus("landmark") as string)?.trim()
      const street = (getBus("street") as string)?.trim()
      const city = (getBus("city") as string)?.trim()
      const district = (getBus("district") as string)?.trim()
      const state = (getBus("state") as string)?.trim()
      const managerName = (getBus("managerName") as string)?.trim()
      const pocContact = (getBus("pocContact") as string)?.trim()

      const busData: any = {}
      if (businessName) busData.businessName = businessName
      if (businessType) busData.businessType = businessType
      if (businessRegNumber !== undefined && businessRegNumber !== null) busData.businessRegNumber = businessRegNumber
      if (taxIdNumber !== undefined && taxIdNumber !== null) busData.taxIdNumber = taxIdNumber
      if (landmark !== undefined && landmark !== null) busData.landmark = landmark
      if (street !== undefined && street !== null) busData.street = street
      if (city !== undefined && city !== null) busData.city = city
      if (district !== undefined && district !== null) busData.district = district
      if (state !== undefined && state !== null) busData.state = state
      if (managerName) busData.managerName = managerName
      if (pocContact) busData.pocContact = pocContact

      if (haveGstRaw !== null && haveGstRaw !== undefined) {
        const h = haveGstRaw === "true" || haveGstRaw === true
        busData.haveGst = h
        busData.gstInvNo = h ? gstInvNo : null
        busData.gstCustomerName = h ? gstCustomerName : null
      }

      if (fd) {
        const busRegCert = fd.get("busRegCert") as File | null
        const cityCouncilCert = fd.get("cityCouncilCert") as File | null
        const gstTinCert = fd.get("gstTinCert") as File | null
        const addressProof = fd.get("addressProof") as File | null

        if (busRegCert && busRegCert.size > 0) {
          busData.busRegCertUrl = await uploadPublicFile({
            folder: "hotel-onboarding/business",
            ext: path.extname(busRegCert.name) || ".pdf",
            contentType: busRegCert.type,
            buffer: Buffer.from(await busRegCert.arrayBuffer()),
            prefix: "hotel-bus-reg",
          })
        }
        if (cityCouncilCert && cityCouncilCert.size > 0) {
          busData.cityCouncilCertUrl = await uploadPublicFile({
            folder: "hotel-onboarding/business",
            ext: path.extname(cityCouncilCert.name) || ".pdf",
            contentType: cityCouncilCert.type,
            buffer: Buffer.from(await cityCouncilCert.arrayBuffer()),
            prefix: "hotel-city-council",
          })
        }
        if (gstTinCert && gstTinCert.size > 0) {
          busData.gstTinCertUrl = await uploadPublicFile({
            folder: "hotel-onboarding/business",
            ext: path.extname(gstTinCert.name) || ".pdf",
            contentType: gstTinCert.type,
            buffer: Buffer.from(await gstTinCert.arrayBuffer()),
            prefix: "hotel-gst-tin",
          })
        }
        if (addressProof && addressProof.size > 0) {
          busData.addressProofUrl = await uploadPublicFile({
            folder: "hotel-onboarding/business",
            ext: path.extname(addressProof.name) || ".pdf",
            contentType: addressProof.type,
            buffer: Buffer.from(await addressProof.arrayBuffer()),
            prefix: "hotel-address-proof",
          })
        }
      } else {
        const b = (k: string) => (getBus(k) !== undefined && typeof getBus(k) === "string") ? (getBus(k) as string).trim() : undefined
        if (b("busRegCertUrl")) busData.busRegCertUrl = b("busRegCertUrl")
        if (b("cityCouncilCertUrl")) busData.cityCouncilCertUrl = b("cityCouncilCertUrl")
        if (b("gstTinCertUrl")) busData.gstTinCertUrl = b("gstTinCertUrl")
        if (b("addressProofUrl")) busData.addressProofUrl = b("addressProofUrl")
      }

      if (Object.keys(busData).length > 0) {
        await prisma.hotelBusinessInfo.upsert({
          where: { hotelSellerId: seller.id },
          update: busData,
          create: { ...busData, hotelSellerId: seller.id }
        })
      }
    }

    // 3. Handle KYC
    if (hasKyc) {
      const kycObj = body?.kyc || {}
      const getKyc = (k: string) => fd ? (fd.get(k) as string) : (kycObj[k] ?? getVal(k))

      const idType = (getKyc("idType") as string)?.trim()
      const idNumber = (getKyc("idNumber") as string)?.trim()

      const kycData: any = {}
      if (idType) kycData.idType = idType
      if (idNumber) kycData.idNumber = idNumber

      if (fd) {
        const idFront = fd.get("idFront") as File | null
        const idBack = fd.get("idBack") as File | null
        const selfie = fd.get("selfie") as File | null

        if (idFront && idFront.size > 0) kycData.idFrontUrl = await uploadPublicFile({ folder: "hotel-onboarding/kyc", ext: path.extname(idFront.name), contentType: idFront.type, buffer: Buffer.from(await idFront.arrayBuffer()), prefix: "hotel-id-front" })
        if (idBack && idBack.size > 0) kycData.idBackUrl = await uploadPublicFile({ folder: "hotel-onboarding/kyc", ext: path.extname(idBack.name), contentType: idBack.type, buffer: Buffer.from(await idBack.arrayBuffer()), prefix: "hotel-id-back" })
        if (selfie && selfie.size > 0) kycData.selfieUrl = await uploadPublicFile({ folder: "hotel-onboarding/kyc", ext: path.extname(selfie.name), contentType: selfie.type, buffer: Buffer.from(await selfie.arrayBuffer()), prefix: "hotel-selfie" })
      } else {
        const k = (key: string) => (getKyc(key) !== undefined && typeof getKyc(key) === "string") ? (getKyc(key) as string).trim() : undefined
        if (k("idFrontUrl")) kycData.idFrontUrl = k("idFrontUrl")
        if (k("idBackUrl")) kycData.idBackUrl = k("idBackUrl")
        if (k("selfieUrl")) kycData.selfieUrl = k("selfieUrl")
      }

      if (Object.keys(kycData).length > 0) {
        await prisma.hotelKYC.upsert({
          where: { hotelSellerId: seller.id },
          update: kycData,
          create: { ...kycData, hotelSellerId: seller.id }
        })
      }
    }

    // 4. Handle Bank
    if (hasBank && bankPreflight?.ok && bankPreflight.action === "ALLOW") {
      const bankData = { ...bankPreflight.bankData }
      if (bankData.paymentOption === "Bank" && fd) {
        const { passbookFile, bankLetterFile } = extractedBankFiles
        if (passbookFile && passbookFile.size > 0) {
          bankData.passbookUrl = await uploadPublicFile({
            folder: "hotel-onboarding/bank",
            ext: path.extname(passbookFile.name) || ".jpg",
            contentType: passbookFile.type || "image/jpeg",
            buffer: Buffer.from(await passbookFile.arrayBuffer()),
            prefix: "hotel-bank-passbook",
          })
        }
        if (bankLetterFile && bankLetterFile.size > 0) {
          bankData.bankLetterUrl = await uploadPublicFile({
            folder: "hotel-onboarding/bank",
            ext: path.extname(bankLetterFile.name) || ".pdf",
            contentType: bankLetterFile.type || "application/pdf",
            buffer: Buffer.from(await bankLetterFile.arrayBuffer()),
            prefix: "hotel-bank-letter",
          })
        }
      }

      await prisma.hotelBankDetails.upsert({
        where: { hotelSellerId: seller.id },
        update: bankData as any,
        create: { ...bankData, hotelSellerId: seller.id } as any,
      })
      if (bankPreflight.activeRequestId) {
        await finalizePartnerPaymentUnlock(bankPreflight.activeRequestId, bankData)
      }
    }

    // 5. Handle Property Visuals
    if (hasHotel) {
      const propObj = body?.hotel || body?.property || {}
      const getProp = (k: string) => fd ? (fd.get(k) as string) : (propObj[k] ?? getVal(k))

      const countRaw = getProp("estimateHotelCount")
      const estimateHotelCount = countRaw ? parseInt(countRaw as string) : NaN
      const roomRaw = getProp("estimateRoomCount")
      const estimateRoomCount = roomRaw ? parseInt(roomRaw as string) : NaN
      const categories = fd ? fd.getAll("categories") : (Array.isArray(propObj.categories) ? propObj.categories : (Array.isArray(getVal("categories")) ? getVal("categories") : []))

      const propData: any = {}
      if (!isNaN(estimateHotelCount)) propData.estimateHotelCount = estimateHotelCount
      if (!isNaN(estimateRoomCount)) propData.estimateRoomCount = estimateRoomCount
      const categoriesSpecified = fd ? (section === "property" || section === "hotel" || fd.has("categories")) : (propObj.categories !== undefined || getVal("categories") !== undefined)
      if (categoriesSpecified) {
        propData.categories = JSON.stringify(categories)
      } else if (categories.length > 0) {
        propData.categories = JSON.stringify(categories)
      }

      if (fd) {
        const logo = fd.get("logo") as File | null
        const banner = fd.get("banner") as File | null
        const mainPhoto = fd.get("mainPhoto") as File | null

        if (logo && logo.size > 0) propData.logo = await uploadPublicFile({ folder: "hotel-onboarding/property", ext: path.extname(logo.name), contentType: logo.type, buffer: Buffer.from(await logo.arrayBuffer()), prefix: "hotel-logo" })
        if (banner && banner.size > 0) propData.banner = await uploadPublicFile({ folder: "hotel-onboarding/property", ext: path.extname(banner.name), contentType: banner.type, buffer: Buffer.from(await banner.arrayBuffer()), prefix: "hotel-banner" })
        if (mainPhoto && mainPhoto.size > 0) propData.mainPhoto = await uploadPublicFile({ folder: "hotel-onboarding/property", ext: path.extname(mainPhoto.name), contentType: mainPhoto.type, buffer: Buffer.from(await mainPhoto.arrayBuffer()), prefix: "hotel-main-photo" })
      } else {
        const p = (key: string) => (getProp(key) !== undefined && typeof getProp(key) === "string") ? (getProp(key) as string).trim() : undefined
        if (p("logo")) propData.logo = p("logo")
        if (p("banner")) propData.banner = p("banner")
        if (p("mainPhoto")) propData.mainPhoto = p("mainPhoto")
      }

      if (Object.keys(propData).length > 0) {
        await prisma.hotelSeller.update({
          where: { id: seller.id },
          data: propData
        })
      }
    }

    if (!hasUser && !hasBusiness && !hasKyc && !hasBank && !hasHotel) {
      return NextResponse.json({ success: false, error: "Invalid section or empty request" }, { status: 400 })
    }

    const passwordRaw = fd ? fd.get("password") : (body?.user?.password ?? getVal("password"))
    const passwordChanged = typeof passwordRaw === "string" && passwordRaw.trim().length > 0
    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_HOTEL,
      actorUserId: userId,
      actorName: seller.user?.name,
      actorEmail: seller.user?.email,
      actorPhone: seller.user?.phone,
      partnerSector: "HOTEL",
      partnerId: seller.id,
      partnerDisplayName: seller.businessInfo?.businessName || seller.user?.name,
      category: ActivityCategory.ACCOUNT,
      action: passwordChanged ? "PASSWORD_CHANGED" : "SETTINGS_UPDATED",
      channel: ActivityChannel.MOBILE_APP,
      entityType: "HotelSeller",
      entityId: seller.id,
      summary: passwordChanged
        ? "Hotel seller changed password via mobile settings"
        : `Hotel seller updated settings via mobile (${[hasUser && "user", hasBusiness && "business", hasKyc && "kyc", hasBank && "bank", hasHotel && "property"].filter(Boolean).join(", ")})`,
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Error in mobile settings PUT API:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

export const PATCH = PUT

