import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { UserRole, Prisma } from "@prisma/client"
import { getMobileSellerAuth } from "../../_helpers/seller-auth"
import { uploadPublicFile } from "@/lib/upload-public-file"
import path from "path"
import bcrypt from "bcryptjs"
import { validatePassword } from "@/lib/password-validation"
import { sanitizeInput } from "@/lib/html-sanitization"
import { checkDisallowedName } from "@/lib/name-validation"
import { validateAndCheckUniqueSettingsPhone } from "@/lib/phone-otp-lookup"
import { generateSlug } from "@/lib/utils"
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper"
import {
  extractSectionBankPreflightInput,
  getPartnerPaymentLockState,
  isSellerAccepted,
  preflightSellerBankUpdate,
} from "@/lib/payment-lock"
import { finalizePartnerPaymentUnlock } from "@/lib/payment-request-service"
import { PaymentPartnerType, ActivityActorGroup, ActivityCategory, ActivityChannel } from "@prisma/client"
import { scheduleActivityLog } from "@/lib/activity-logger"
import {
  parseOptionalCoordNumber,
  resolveSellerBusinessCoords,
  resolveSellerStoreCoords,
} from "@/lib/order-location"

export const dynamic = "force-dynamic"

/**
 * GET /mobileapi/product-seller/settings
 * Retrieve current settings for the authenticated product seller.
 */
export async function GET(request: NextRequest) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId
  try {
    const seller = await prisma.seller.findUnique({
      where: { userId },
      include: {
        store: true,
        businessInfo: true,
        kyc: true,
        bankDetails: true,
        selectedCategories: {
          select: { id: true, name: true, isActive: true }
        },
        user: {
          select: { id: true, name: true, email: true, image: true, phone: true, phoneCountryCode: true },
        },
      },
    })

    if (!seller) return NextResponse.json({ success: false, error: "Seller not found" }, { status: 404 })

    const { getPresignedUrlOrOriginal } = await import("@/lib/s3-presigned")
    if (seller.store?.logo) {
      seller.store.logo = await getPresignedUrlOrOriginal(seller.store.logo)
    }
    if (seller.store?.banner) {
      seller.store.banner = await getPresignedUrlOrOriginal(seller.store.banner)
    }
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
      PaymentPartnerType.SELLER_PRODUCT,
      seller.id,
      isSellerAccepted(seller)
    )

    return NextResponse.json({ success: true, data: { ...seller, paymentLock } })
  } catch (error) {
    console.error("Mobile get settings error:", error)
    return NextResponse.json({ success: false, error: "Failed to fetch settings" }, { status: 500 })
  }
}

/**
 * PUT /mobileapi/product-seller/settings
 * Update settings for the authenticated product seller.
 * Full parity with web settings logic.
 */
export async function PUT(request: NextRequest) {
  const authStatus = await getMobileSellerAuth(request, UserRole.SELLER_PRODUCT)
  if (!authStatus.ok) {
    if (authStatus.error === "unauthorized") return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
  }

  const userId = authStatus.userId
  const seller = await prisma.seller.findUnique({
    where: { userId },
    include: {
      store: true,
      businessInfo: true,
      kyc: true,
      bankDetails: true,
      user: { select: { name: true, email: true, phone: true, phoneCountryCode: true } },
    },
  })

  if (!seller) return NextResponse.json({ success: false, error: "Seller not found" }, { status: 404 })

  const contentType = request.headers.get("content-type") ?? ""

  try {
    if (contentType.includes("multipart/form-data")) {
      const fd = await request.formData()

      const extractedMultipartBank = extractSectionBankPreflightInput({
        fd,
        body: null,
        existingDetails: seller.bankDetails,
      })
      const hasMultipartBankFields =
        fd.get("paymentOption") !== null ||
        fd.get("mobileNumber") !== null ||
        fd.get("agentNumber") !== null ||
        fd.get("bankName") !== null ||
        fd.get("bankAddress") !== null ||
        fd.get("accountHolderName") !== null ||
        fd.get("accountNumber") !== null ||
        fd.get("bbanNumber") !== null ||
        fd.get("branchName") !== null ||
        fd.get("mobileMoneyOption") !== null ||
        fd.get("preferredPayoutMethod") !== null ||
        extractedMultipartBank.hasNewBankFiles

      let multipartBankPreflight: Awaited<ReturnType<typeof preflightSellerBankUpdate>> | null = null
      if (hasMultipartBankFields) {
        const isOnlyBankSave =
          fd.get("name") === null &&
          fd.get("businessName") === null &&
          fd.get("idType") === null &&
          fd.get("storeName") === null &&
          fd.getAll("categoryIds").length === 0

        multipartBankPreflight = await preflightSellerBankUpdate({
          partnerType: PaymentPartnerType.SELLER_PRODUCT,
          partnerId: seller.id,
          isAccepted: isSellerAccepted(seller),
          existingDetails: seller.bankDetails,
          rawBankInput: extractedMultipartBank.rawBankInput,
          hasNewBankFiles: extractedMultipartBank.hasNewBankFiles,
          strictSectionSave: isOnlyBankSave || extractedMultipartBank.hasNewBankFiles,
          requireFields: false,
        })
        if (!multipartBankPreflight.ok) {
          return NextResponse.json(
            { success: false, error: multipartBankPreflight.error },
            { status: multipartBankPreflight.status }
          )
        }
      }

      const userData: Prisma.UserUpdateInput = {}
      const sellerUpdateData: Prisma.SellerUpdateInput = {}
      const storeUpdates: Prisma.StoreUpdateInput = {}

      // 1. User Profile Update
      const nameRaw = fd.get("name") as string | null
      const name = nameRaw !== null ? sanitizeInput(nameRaw) : null
      const emailRaw = fd.get("email") as string | null
      const phone = fd.get("phone") as string | null
      const phoneCountryCode = fd.get("phoneCountryCode") as string | null
      const password = fd.get("password") as string | null
      const currentPassword = fd.get("currentPassword") as string | null
      const profileImage = fd.get("profileImage") as File | null
 
      if (name !== null) userData.name = name
      if (emailRaw !== null) {
        const trimmedEmail = emailRaw.trim().toLowerCase()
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
      if (phone?.trim() || phoneCountryCode?.trim()) {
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
        const passwordValidation = validatePassword(password.trim())
        if (!passwordValidation.isValid) {
          return NextResponse.json({ success: false, error: passwordValidation.error }, { status: 400 })
        }
        const dbUser = await prisma.user.findUnique({
          where: { id: userId },
          select: { password: true }
        })
        if (dbUser?.password) {
          const curPass = (currentPassword || "").trim()
          if (!curPass) {
            return NextResponse.json({ success: false, error: "Current password is required to change password" }, { status: 400 })
          }
          const isPasswordCorrect = await bcrypt.compare(curPass, dbUser.password)
          if (!isPasswordCorrect) {
            return NextResponse.json({ success: false, error: "Incorrect current password" }, { status: 400 })
          }
        }
        userData.password = await bcrypt.hash(password.trim(), 10)
      }

      if (profileImage && profileImage.size > 0) {
        const type = profileImage.type?.toLowerCase() ?? ""
        if (type.startsWith("image/")) {
          userData.image = await uploadPublicFile({
            folder: "profile",
            ext: path.extname(profileImage.name) || ".jpg",
            contentType: profileImage.type || "image/jpeg",
            buffer: Buffer.from(await profileImage.arrayBuffer()),
            prefix: "profile",
          })
        }
      }

      // 2. Seller Data
      const nationIdNumber = fd.get("nationIdentityNumber") as string | null
      if (nationIdNumber !== null) sellerUpdateData.nationIdentityNumber = nationIdNumber.trim() || null

      // 3. Store Visuals, Coordinates & Information (Multipart)
      const storeName = (fd.get("name") || fd.get("storeName")) as string | null
      const storeDesc = (fd.get("description") || fd.get("storeDescription")) as string | null
      const storePhone = (fd.get("storePhone") || fd.get("phone")) as string | null
      const storeWebsite = (fd.get("storeWebsite") || fd.get("website")) as string | null
      const storeCity = (fd.get("storeCity") || fd.get("city")) as string | null
      const storeState = (fd.get("storeState") || fd.get("state")) as string | null
      const storeZipCode = (fd.get("storeZipCode") || fd.get("zipCode")) as string | null
      const storeCountry = (fd.get("storeCountry") || fd.get("country")) as string | null
      const storeLat = (fd.get("storeLat") || fd.get("lat")) as string | null
      const storeLng = (fd.get("storeLng") || fd.get("lng")) as string | null
      const storeAddress = (fd.get("storeAddress") || fd.get("address")) as string | null
      const storeLogo = fd.get("storeLogo") as File | null
      const storeBanner = fd.get("storeBanner") as File | null

      if (storeName !== null && storeName !== undefined) storeUpdates.name = storeName.trim()
      if (storeDesc !== null && storeDesc !== undefined) storeUpdates.description = storeDesc.trim()
      if (storePhone !== null && storePhone !== undefined) storeUpdates.phone = storePhone.trim()
      if (storeWebsite !== null && storeWebsite !== undefined) storeUpdates.website = storeWebsite.trim()
      if (storeCity !== null && storeCity !== undefined) storeUpdates.city = storeCity.trim()
      if (storeState !== null && storeState !== undefined) storeUpdates.state = storeState.trim()
      if (storeZipCode !== null && storeZipCode !== undefined) storeUpdates.zipCode = storeZipCode.trim()
      if (storeCountry !== null && storeCountry !== undefined) storeUpdates.country = storeCountry.trim()
      if (storeAddress !== null && storeAddress !== undefined) storeUpdates.address = storeAddress.trim()

      if (storeLat && storeLng) {
        const lat = parseFloat(storeLat)
        const lng = parseFloat(storeLng)
        if (!isNaN(lat) && !isNaN(lng)) {
          storeUpdates.lat = lat
          storeUpdates.lng = lng
        }
      }

      if (storeLogo && storeLogo.size > 0) {
        storeUpdates.logo = await uploadPublicFile({
          folder: "onboarding/store",
          ext: path.extname(storeLogo.name) || ".jpg",
          contentType: storeLogo.type || "image/jpeg",
          buffer: Buffer.from(await storeLogo.arrayBuffer()),
          prefix: "store-logo",
        })
      }
      if (storeBanner && storeBanner.size > 0) {
        storeUpdates.banner = await uploadPublicFile({
          folder: "onboarding/store",
          ext: path.extname(storeBanner.name) || ".jpg",
          contentType: storeBanner.type || "image/jpeg",
          buffer: Buffer.from(await storeBanner.arrayBuffer()),
          prefix: "store-banner",
        })
      }

      // 4. Documentation & Business Uploads
      const businessName = fd.get("businessName") as string | null
      const businessType = fd.get("businessType") as string | null
      const businessRegNumber = fd.get("businessRegNumber") as string | null
      const haveGst = fd.get("haveGst") as string | null
      const taxIdNumber = fd.get("taxIdNumber") as string | null
      const gstCustomerName = fd.get("gstCustomerName") as string | null
      const gstInvNo = fd.get("gstInvNo") as string | null
      const street = fd.get("street") as string | null
      const city = fd.get("city") as string | null
      const district = fd.get("district") as string | null
      const state = fd.get("state") as string | null
      const postalCode = fd.get("postalCode") as string | null
      const natureOfBusiness = fd.get("natureOfBusiness") as string | null

      const busInfoData: any = {}
      if (businessName !== null) busInfoData.businessName = businessName.trim()
      if (businessType !== null) busInfoData.businessType = businessType.trim()
      if (businessRegNumber !== null) busInfoData.businessRegNumber = businessRegNumber.trim()
      if (haveGst !== null) {
        const h = haveGst === "true"
        busInfoData.haveGst = h
        if (!h) {
          // TIN is always required, do NOT clear it when GST is off
          busInfoData.gstInvNo = null
          busInfoData.gstCustomerName = null
        }
      }
      // TIN is always required regardless of GST status
      if (taxIdNumber !== null) {
        busInfoData.taxIdNumber = taxIdNumber.trim()
      }
      if (gstCustomerName !== null && (busInfoData.haveGst ?? seller.businessInfo?.haveGst)) {
        busInfoData.gstCustomerName = gstCustomerName.trim()
      }
      if (gstInvNo !== null && (busInfoData.haveGst ?? seller.businessInfo?.haveGst)) {
        busInfoData.gstInvNo = gstInvNo.trim()
      }
      if (street !== null) busInfoData.street = street.trim()
      if (city !== null) busInfoData.city = city.trim()
      if (district !== null) busInfoData.district = district.trim()
      if (state !== null) busInfoData.state = state.trim()
      if (postalCode !== null) busInfoData.postalCode = postalCode.trim()
      if (natureOfBusiness !== null) busInfoData.natureOfBusiness = natureOfBusiness.trim()
      const yearsInOpRaw = fd.get("yearsInOperation") as string | null
      if (yearsInOpRaw !== null && yearsInOpRaw !== "" && !isNaN(Number(yearsInOpRaw))) {
        busInfoData.yearsInOperation = parseInt(yearsInOpRaw)
      }
      const latRaw = fd.get("latitude")
      const lngRaw = fd.get("longitude")
      const parsedBusLat = parseOptionalCoordNumber(latRaw)
      const parsedBusLng = parseOptionalCoordNumber(lngRaw)
      if (parsedBusLat !== null) busInfoData.latitude = parsedBusLat
      if (parsedBusLng !== null) busInfoData.longitude = parsedBusLng

      const busRegCert = fd.get("busRegCert") as File | null
      if (busRegCert && busRegCert.size > 0) {
        busInfoData.busRegCertUrl = await uploadPublicFile({
          folder: "onboarding/business",
          ext: path.extname(busRegCert.name) || ".pdf",
          contentType: busRegCert.type || "application/pdf",
          buffer: Buffer.from(await busRegCert.arrayBuffer()),
          prefix: "bus-reg",
        })
      }

      const cityCouncilCert = fd.get("cityCouncilCert") as File | null
      if (cityCouncilCert && cityCouncilCert.size > 0) {
        busInfoData.cityCouncilCertUrl = await uploadPublicFile({
          folder: "onboarding/business",
          ext: path.extname(cityCouncilCert.name) || ".pdf",
          contentType: cityCouncilCert.type || "application/pdf",
          buffer: Buffer.from(await cityCouncilCert.arrayBuffer()),
          prefix: "city-council",
        })
      }

      const gstTinCert = fd.get("gstTinCert") as File | null
      if (gstTinCert && gstTinCert.size > 0) {
        busInfoData.gstTinCertUrl = await uploadPublicFile({
          folder: "onboarding/business",
          ext: path.extname(gstTinCert.name) || ".pdf",
          contentType: gstTinCert.type || "application/pdf",
          buffer: Buffer.from(await gstTinCert.arrayBuffer()),
          prefix: "gst-tin",
        })
      }

      const addressProof = fd.get("addressProof") as File | null
      if (addressProof && addressProof.size > 0) {
        busInfoData.addressProofUrl = await uploadPublicFile({
          folder: "onboarding/business",
          ext: path.extname(addressProof.name) || ".pdf",
          contentType: addressProof.type || "application/pdf",
          buffer: Buffer.from(await addressProof.arrayBuffer()),
          prefix: "address-proof",
        })
      }

      if (Object.keys(busInfoData).length > 0) {
        const bizCoords = await resolveSellerBusinessCoords(busInfoData, seller)
        if (bizCoords) {
          busInfoData.latitude = bizCoords.latitude
          busInfoData.longitude = bizCoords.longitude
        } else {
          delete busInfoData.latitude
          delete busInfoData.longitude
        }
        sellerUpdateData.businessInfo = {
          upsert: {
            update: busInfoData,
            create: { ...busInfoData }
          }
        }
      }

      let multipartPaymentUnlockId: string | null = null
      let multipartBankSnapshot: any = null

      if (multipartBankPreflight?.ok && multipartBankPreflight.action === "ALLOW") {
        const bankData = { ...multipartBankPreflight.bankData }
        if (bankData.paymentOption === "Bank") {
          const { passbookFile, bankLetterFile } = extractedMultipartBank
          if (passbookFile && passbookFile.size > 0) {
            bankData.passbookUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(passbookFile.name) || ".jpg",
              contentType: passbookFile.type || "image/jpeg",
              buffer: Buffer.from(await passbookFile.arrayBuffer()),
              prefix: "bank-passbook",
            })
          }
          if (bankLetterFile && bankLetterFile.size > 0) {
            bankData.bankLetterUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(bankLetterFile.name) || ".pdf",
              contentType: bankLetterFile.type || "application/pdf",
              buffer: Buffer.from(await bankLetterFile.arrayBuffer()),
              prefix: "bank-letter",
            })
          }
        }

        multipartPaymentUnlockId = multipartBankPreflight.activeRequestId
        multipartBankSnapshot = bankData
        sellerUpdateData.bankDetails = {
          upsert: {
            update: bankData as any,
            create: { ...bankData } as any,
          }
        }
      }

      // 5. KYC Uploads
      const kycData: any = {}
      const idType = fd.get("idType") as string | null
      const idNumber = fd.get("idNumber") as string | null
      if (idType !== null) kycData.idType = idType.trim() || null
      if (idNumber !== null) kycData.idNumber = idNumber.trim() || null

      const idFront = fd.get("idFront") as File | null
      const idBack = fd.get("idBack") as File | null
      const selfie = fd.get("selfie") as File | null

      if (idFront && idFront.size > 0) {
        kycData.idFrontUrl = await uploadPublicFile({
          folder: "onboarding/kyc",
          ext: path.extname(idFront.name) || ".jpg",
          contentType: idFront.type || "image/jpeg",
          buffer: Buffer.from(await idFront.arrayBuffer()),
          prefix: "id-front",
        })
      }
      if (idBack && idBack.size > 0) {
        kycData.idBackUrl = await uploadPublicFile({
          folder: "onboarding/kyc",
          ext: path.extname(idBack.name) || ".jpg",
          contentType: idBack.type || "image/jpeg",
          buffer: Buffer.from(await idBack.arrayBuffer()),
          prefix: "id-back",
        })
      }
      if (selfie && selfie.size > 0) {
        kycData.selfieUrl = await uploadPublicFile({
          folder: "onboarding/kyc",
          ext: path.extname(selfie.name) || ".jpg",
          contentType: selfie.type || "image/jpeg",
          buffer: Buffer.from(await selfie.arrayBuffer()),
          prefix: "selfie",
        })
      }

      if (Object.keys(kycData).length > 0) {
        sellerUpdateData.kyc = {
          upsert: {
            update: kycData,
            create: kycData as any
          }
        }
      }

      // Execute Multipart Updates
      if (userData.name) {
        const nameCheck = await checkDisallowedName(userData.name as string)
        if (!nameCheck.isAllowed) return NextResponse.json({ success: false, error: nameCheck.error! }, { status: 400 })
      }
      if (userData.phone) {
        const existing = await prisma.user.findFirst({ where: { phone: userData.phone as string, NOT: { id: userId } } })
        if (existing) return NextResponse.json({ success: false, error: "Phone number already in use" }, { status: 400 })
      }

      if (Object.keys(userData).length > 0) {
        await prisma.user.update({ where: { id: userId }, data: userData })
      }

      if (Object.keys(storeUpdates).length > 0) {
        const resolvedStoreCoords = await resolveSellerStoreCoords(storeUpdates, seller)
        if (resolvedStoreCoords) {
          storeUpdates.lat = resolvedStoreCoords.latitude
          storeUpdates.lng = resolvedStoreCoords.longitude
        }
        sellerUpdateData.store = {
          upsert: {
            update: storeUpdates,
            create: { ...storeUpdates as any, name: (storeUpdates.name as string) || "My Store" }
          }
        }
      }

      if (Object.keys(sellerUpdateData).length > 0) {
        await prisma.seller.update({ where: { id: seller.id }, data: sellerUpdateData })
        if (multipartPaymentUnlockId && multipartBankSnapshot) {
          await finalizePartnerPaymentUnlock(multipartPaymentUnlockId, multipartBankSnapshot)
        }
      }

      const categoryIds = fd.getAll("categoryIds") as string[]

      const suggestionCountRaw = fd.get("suggestionCount")
      const suggestionCount = parseInt(suggestionCountRaw as string) || 0

      for (let i = 0; i < suggestionCount; i++) {
        const suggestedId = (fd.get(`suggestion_id_${i}`) as string)?.trim()
        const suggestedName = (fd.get(`suggestion_name_${i}`) as string)?.trim()
        const suggestedDesc = (fd.get(`suggestion_description_${i}`) as string)?.trim() || null

        if (!suggestedName && !suggestedId) continue

        let existing = null
        if (suggestedId) {
          existing = await prisma.category.findUnique({ where: { id: suggestedId } })
        }
        if (!existing && suggestedName) {
          existing = await prisma.category.findFirst({
            where: {
              OR: [
                { name: { equals: suggestedName, mode: "insensitive" } },
                { slug: generateSlug(suggestedName) }
              ]
            }
          })
        }

        let imageUrl = existing?.image || ""
        let mobileIconUrl = existing?.mobileIcon || ""

        const img = fd.get(`suggestion_image_${i}`) as File | null
        const icon = fd.get(`suggestion_mobile_icon_${i}`) as File | null

        if (img && img.size > 0) {
          imageUrl = await uploadPublicFile({
            folder: "categories",
            ext: path.extname(img.name) || ".jpg",
            contentType: img.type || "image/jpeg",
            buffer: Buffer.from(await img.arrayBuffer()),
            prefix: "category",
          })
        }

        if (icon && icon.size > 0) {
          mobileIconUrl = await uploadPublicFile({
            folder: "categories",
            ext: path.extname(icon.name) || ".png",
            contentType: icon.type || "image/png",
            buffer: Buffer.from(await icon.arrayBuffer()),
            prefix: "mobile",
          })
        }

        if (existing) {
          if (existing.isActive === false) {
            await prisma.category.update({
              where: { id: existing.id },
              data: {
                name: suggestedName || existing.name,
                slug: suggestedName ? generateSlug(suggestedName) : existing.slug,
                description: suggestedDesc ?? existing.description,
                image: imageUrl || existing.image,
                mobileIcon: mobileIconUrl || existing.mobileIcon,
              }
            })
          }
          if (!categoryIds.includes(existing.id)) {
            categoryIds.push(existing.id)
          }
        } else if (suggestedName) {
          let slug = generateSlug(suggestedName)
          const slugExists = await prisma.category.findUnique({ where: { slug } })
          if (slugExists) {
            slug = `${slug}-${Date.now()}`
          }

          const newCat = await prisma.category.create({
            data: {
              name: suggestedName,
              slug,
              description: suggestedDesc,
              image: imageUrl || null,
              mobileIcon: mobileIconUrl || null,
              isActive: false,
            }
          })
          categoryIds.push(newCat.id)
        }
      }

      if (categoryIds.length > 0) {
        await prisma.seller.update({
          where: { id: seller.id },
          data: {
            selectedCategories: {
              set: categoryIds.map(id => ({ id }))
            }
          }
        })
      }

      const multipartPasswordChanged = Boolean((fd.get("password") as string | null)?.trim())
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_PRODUCT,
        actorUserId: userId,
        actorName: (fd.get("name") as string | null)?.trim() || seller.user?.name,
        actorEmail: seller.user?.email,
        actorPhone: seller.user?.phone,
        partnerSector: "PRODUCT",
        partnerId: seller.id,
        partnerDisplayName:
          (fd.get("storeName") as string | null)?.trim() ||
          seller.store?.name ||
          seller.businessInfo?.businessName ||
          seller.user?.name,
        category: ActivityCategory.ACCOUNT,
        action: multipartPasswordChanged ? "PASSWORD_CHANGED" : "SETTINGS_UPDATED",
        channel: ActivityChannel.MOBILE_APP,
        entityType: "Seller",
        entityId: seller.id,
        summary: multipartPasswordChanged
          ? "Product seller changed password via mobile settings"
          : "Product seller updated profile or store settings via mobile",
      })

      return NextResponse.json({ success: true, message: "Settings updated successfully" })
    }

    // JSON Payload Update
    const body = await request.json()
    const { user: userFromBody, store, seller: sData } = body
    const user = userFromBody || (body.email !== undefined || body.name !== undefined || body.phone !== undefined || body.image !== undefined ? body : null)

    let jsonBankPreflight: Awaited<ReturnType<typeof preflightSellerBankUpdate>> | null = null
    if (sData?.bankDetails) {
      const existingBank = seller.bankDetails
      const rawBank = sData.bankDetails
      jsonBankPreflight = await preflightSellerBankUpdate({
        partnerType: PaymentPartnerType.SELLER_PRODUCT,
        partnerId: seller.id,
        isAccepted: isSellerAccepted(seller),
        existingDetails: seller.bankDetails,
        rawBankInput: {
          ...rawBank,
          passbookUrl: rawBank.passbookUrl !== undefined ? rawBank.passbookUrl : (existingBank?.passbookUrl || null),
          bankLetterUrl: rawBank.bankLetterUrl !== undefined ? rawBank.bankLetterUrl : (existingBank?.bankLetterUrl || null),
        },
        hasNewBankFiles: false,
        strictSectionSave: !sData.businessInfo && !sData.kyc && !store && !user,
        requireFields: false,
      })
      if (!jsonBankPreflight.ok) {
        return NextResponse.json({ success: false, error: jsonBankPreflight.error }, { status: jsonBankPreflight.status })
      }
    }

    if (user) {
      const userData: Prisma.UserUpdateInput = {}
      if (user.name !== undefined) {
        userData.name = typeof user.name === "string" ? sanitizeInput(user.name) : undefined
      }
      if (user.email !== undefined) {
        const trimmedEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : ""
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
      if (user.image !== undefined) userData.image = user.image
      const hasJsonPhoneInput = typeof user.phone === "string" && user.phone.trim().length > 0
      const hasJsonCcInput = typeof user.phoneCountryCode === "string" && user.phoneCountryCode.trim().length > 0
      if (hasJsonPhoneInput || hasJsonCcInput) {
        const phoneRes = await validateAndCheckUniqueSettingsPhone({
          phoneInput: typeof user.phone === "string" ? user.phone : undefined,
          countryCodeInput: typeof user.phoneCountryCode === "string" ? user.phoneCountryCode : undefined,
          currentPhone: seller.user?.phone,
          currentCountryCode: seller.user?.phoneCountryCode,
          excludeUserId: userId,
        })
        if (!phoneRes.ok) {
          return NextResponse.json({ success: false, error: phoneRes.error }, { status: phoneRes.status })
        }
        userData.phone = phoneRes.phone
        userData.phoneCountryCode = phoneRes.phoneCountryCode
      } else if (user.phone !== undefined) {
        userData.phone = null
        if (user.phoneCountryCode !== undefined) {
          userData.phoneCountryCode = null
        }
      }
      const finalEmail = userData.email !== undefined ? userData.email : (seller.user?.email ?? null)
      const finalPhone = userData.phone !== undefined ? userData.phone : (seller.user?.phone ?? null)
      if (!finalEmail && !finalPhone) {
        return NextResponse.json(
          { success: false, error: "You must keep either an email address or a phone number on your account." },
          { status: 400 }
        )
      }
      if (user.password !== undefined && user.password !== null) {
        const passwordValidation = validatePassword(user.password.trim())
        if (!passwordValidation.isValid) {
          return NextResponse.json({ success: false, error: passwordValidation.error }, { status: 400 })
        }
        const dbUser = await prisma.user.findUnique({
          where: { id: userId },
          select: { password: true }
        })
        if (dbUser?.password) {
          const curPass = (user.currentPassword || "").trim()
          if (!curPass) {
            return NextResponse.json({ success: false, error: "Current password is required to change password" }, { status: 400 })
          }
          const isPasswordCorrect = await bcrypt.compare(curPass, dbUser.password)
          if (!isPasswordCorrect) {
            return NextResponse.json({ success: false, error: "Incorrect current password" }, { status: 400 })
          }
        }
        userData.password = await bcrypt.hash(user.password.trim(), 10)
      }
      if (Object.keys(userData).length > 0) {
        await prisma.user.update({ where: { id: userId }, data: userData })
      }
    }

    const finalSellerUpdate: Prisma.SellerUpdateInput = {}

    const storeInput = store || body.storeData || (body.storeName !== undefined || body.storeDescription !== undefined ? body : null)
    if (storeInput && Object.keys(storeInput).length > 0) {
      const allowed = ["name", "description", "phone", "website", "address", "city", "state", "zipCode", "country", "logo", "banner", "lat", "lng"]
      const data: any = {}
      for (const k of allowed) {
        if (storeInput[k] !== undefined) data[k] = storeInput[k]
      }
      if (storeInput.storeName !== undefined && data.name === undefined) data.name = storeInput.storeName
      if (storeInput.storeDescription !== undefined && data.description === undefined) data.description = storeInput.storeDescription
      if (storeInput.storePhone !== undefined && data.phone === undefined) data.phone = storeInput.storePhone
      if (storeInput.storeWebsite !== undefined && data.website === undefined) data.website = storeInput.storeWebsite
      if (storeInput.storeAddress !== undefined && data.address === undefined) data.address = storeInput.storeAddress
      if (storeInput.storeCity !== undefined && data.city === undefined) data.city = storeInput.storeCity
      if (storeInput.storeState !== undefined && data.state === undefined) data.state = storeInput.storeState
      if (storeInput.storeZipCode !== undefined && data.zipCode === undefined) data.zipCode = storeInput.storeZipCode
      if (storeInput.storeCountry !== undefined && data.country === undefined) data.country = storeInput.storeCountry
      if (storeInput.storeLat !== undefined && data.lat === undefined) data.lat = storeInput.storeLat
      if (storeInput.storeLng !== undefined && data.lng === undefined) data.lng = storeInput.storeLng

      const parsedStoreLat = parseOptionalCoordNumber(data.lat)
      const parsedStoreLng = parseOptionalCoordNumber(data.lng)
      if (parsedStoreLat !== null) data.lat = parsedStoreLat
      else delete data.lat
      if (parsedStoreLng !== null) data.lng = parsedStoreLng
      else delete data.lng

      if (Object.keys(data).length > 0) {
        const resolvedStoreCoords = await resolveSellerStoreCoords(data, seller)
        if (resolvedStoreCoords) {
          data.lat = resolvedStoreCoords.latitude
          data.lng = resolvedStoreCoords.longitude
        } else {
          delete data.lat
          delete data.lng
        }
        finalSellerUpdate.store = {
          upsert: {
            update: data,
            create: { ...data as any, name: (data.name as string) || "My Store" }
          }
        }
      }
    }

    let jsonPaymentUnlockId: string | null = null
    let jsonBankSnapshot: any = null

    if (sData) {
      // Handle Business Info including GST logic from Web
      if (sData.businessInfo) {
        const allowedBusFields = [
          "businessName", "businessType", "businessRegNumber", "taxIdNumber",
          "busRegCertUrl", "cityCouncilCertUrl", "gstTinCertUrl", "addressProofUrl",
          "street", "city", "district", "postalCode", "state", "natureOfBusiness",
          "haveGst", "gstInvNo", "gstCustomerName", "latitude", "longitude", "yearsInOperation"
        ]
        const cleanBusInfo: any = {}
        for (const key of allowedBusFields) {
          if (sData.businessInfo[key] !== undefined && (typeof sData.businessInfo[key] !== "object" || sData.businessInfo[key] === null)) {
            cleanBusInfo[key] = sData.businessInfo[key]
          }
        }
        if (sData.businessInfo.haveGst !== undefined) {
          const h = sData.businessInfo.haveGst === "true" || sData.businessInfo.haveGst === true
          cleanBusInfo.haveGst = h
          if (!h) {
            cleanBusInfo.gstInvNo = null
            cleanBusInfo.gstCustomerName = null
          }
        }
        if (cleanBusInfo.yearsInOperation !== undefined && cleanBusInfo.yearsInOperation !== null && cleanBusInfo.yearsInOperation !== "") {
          cleanBusInfo.yearsInOperation = parseInt(cleanBusInfo.yearsInOperation)
        }
        if (cleanBusInfo.latitude !== undefined && cleanBusInfo.latitude !== null && cleanBusInfo.latitude !== "") {
          cleanBusInfo.latitude = Number(cleanBusInfo.latitude)
        } else {
          delete cleanBusInfo.latitude
        }
        if (cleanBusInfo.longitude !== undefined && cleanBusInfo.longitude !== null && cleanBusInfo.longitude !== "") {
          cleanBusInfo.longitude = Number(cleanBusInfo.longitude)
        } else {
          delete cleanBusInfo.longitude
        }
        if (Object.keys(cleanBusInfo).length > 0) {
          const bizCoords = await resolveSellerBusinessCoords(cleanBusInfo, seller)
          if (bizCoords) {
            cleanBusInfo.latitude = bizCoords.latitude
            cleanBusInfo.longitude = bizCoords.longitude
          } else {
            delete cleanBusInfo.latitude
            delete cleanBusInfo.longitude
          }
          finalSellerUpdate.businessInfo = {
            upsert: {
              update: cleanBusInfo,
              create: cleanBusInfo as any
            }
          }
        }
      }

      if (sData.bankDetails && jsonBankPreflight?.ok && jsonBankPreflight.action === "ALLOW") {
        const bankData = jsonBankPreflight.bankData
        jsonPaymentUnlockId = jsonBankPreflight.activeRequestId
        jsonBankSnapshot = bankData
        finalSellerUpdate.bankDetails = {
          upsert: {
            update: bankData as any,
            create: { ...bankData } as any,
          }
        }
      }

      if (sData.kyc) {
        const allowedKycFields = ["idType", "idNumber", "idFrontUrl", "idBackUrl", "selfieUrl"]
        const cleanKyc: any = {}
        for (const key of allowedKycFields) {
          if (typeof sData.kyc[key] === "string") {
            cleanKyc[key] = sData.kyc[key].trim() || null
          }
        }
        if (Object.keys(cleanKyc).length > 0) {
          finalSellerUpdate.kyc = {
            upsert: {
              update: cleanKyc,
              create: { ...cleanKyc }
            }
          }
        }
      }

      if (sData.nationIdentityNumber !== undefined) {
        finalSellerUpdate.nationIdentityNumber = typeof sData.nationIdentityNumber === "string" ? sData.nationIdentityNumber.trim() || null : null
      }

      if (sData.categoryIds && Array.isArray(sData.categoryIds)) {
        finalSellerUpdate.selectedCategories = { set: sData.categoryIds.map((id: string) => ({ id })) }
      }
    }

    if (Object.keys(finalSellerUpdate).length > 0) {
      await prisma.seller.update({ where: { id: seller.id }, data: finalSellerUpdate })
      if (jsonPaymentUnlockId && jsonBankSnapshot) {
        await finalizePartnerPaymentUnlock(jsonPaymentUnlockId, jsonBankSnapshot)
      }
    }

    const jsonPasswordChanged = typeof user?.password === "string" && user.password.trim().length > 0
    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_PRODUCT,
      actorUserId: userId,
      actorName: (typeof user?.name === "string" ? user.name.trim() : null) || seller.user?.name,
      actorEmail: (typeof user?.email === "string" ? user.email.trim().toLowerCase() : null) || seller.user?.email,
      actorPhone: seller.user?.phone,
      partnerSector: "PRODUCT",
      partnerId: seller.id,
      partnerDisplayName:
        (typeof store?.name === "string" ? store.name.trim() : null) ||
        seller.store?.name ||
        seller.businessInfo?.businessName ||
        seller.user?.name,
      category: ActivityCategory.ACCOUNT,
      action: jsonPasswordChanged ? "PASSWORD_CHANGED" : "SETTINGS_UPDATED",
      channel: ActivityChannel.MOBILE_APP,
      entityType: "Seller",
      entityId: seller.id,
      summary: jsonPasswordChanged
        ? "Product seller changed password via mobile settings"
        : "Product seller updated store/account settings via mobile",
    })

    return NextResponse.json({ success: true, message: "Settings updated successfully" })

  } catch (error: any) {
    console.error("Mobile settings update error:", error)
    return NextResponse.json({ success: false, error: error.message || "Failed to update settings" }, { status: 500 })
  }
}

export const PATCH = PUT

