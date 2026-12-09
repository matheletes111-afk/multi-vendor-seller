import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isProductSeller } from "@/lib/rbac"
import { uploadPublicFile } from "@/lib/upload-public-file"
import path from "path"
import { generateSlug } from "@/lib/utils"
import { sendSellerWelcomeEmail, sendAdminNewSellerAlertEmail } from "@/lib/email"
import { formatHearAboutUs } from "@/lib/onboarding-constants"
import { evaluateSellerDocuments } from "@/lib/seller-approval-validation"
import { validateOnboardingFile } from "@/lib/onboarding-file-validation"
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper"
import { resolveSellerBusinessCoords, resolveSellerStoreCoords } from "@/lib/order-location"
import {
  isSellerAccepted,
  preflightSellerBankUpdate,
} from "@/lib/payment-lock"
import { finalizePartnerPaymentUnlock } from "@/lib/payment-request-service"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, PaymentPartnerType, UserRole } from "@prisma/client"
import { scheduleActivityLog } from "@/lib/activity-logger"


export async function GET() {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = (await prisma.seller.findUnique({
    where: { userId: session.user.id },
    include: {
      businessInfo: true,
      kyc: true,
      bankDetails: true,
      agreement: true,
      store: true,
      selectedCategories: true,
      user: {
        select: { image: true, name: true, email: true }
      }
    } as any,
  })) as any

  if (seller) {
    const { getPresignedUrlOrOriginal } = await import("@/lib/s3-presigned")
    if (seller.user?.image) {
      seller.user.image = await getPresignedUrlOrOriginal(seller.user.image)
    }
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
      const [idFront, idBack, selfie] = await Promise.all([
        getPresignedUrlOrOriginal(seller.kyc.idFrontUrl),
        getPresignedUrlOrOriginal(seller.kyc.idBackUrl),
        getPresignedUrlOrOriginal(seller.kyc.selfieUrl)
      ])
      seller.kyc.idFrontUrl = idFront
      seller.kyc.idBackUrl = idBack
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
  }

  return NextResponse.json(seller)
}

export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user || !isProductSeller(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const seller = await prisma.seller.findUnique({
    where: { userId: session.user.id },
    include: { store: true, businessInfo: true, kyc: true, bankDetails: true, user: true } as any
  }) as any

  if (!seller) {
    return NextResponse.json({ error: "Seller not found" }, { status: 404 })
  }

  const contentType = request.headers.get("content-type") ?? ""
  let step: number = 0
  let formData: FormData | null = null
  let jsonBody: any = null

  if (contentType.includes("multipart/form-data")) {
    formData = await request.formData()
    step = parseInt((formData.get("step") || formData.get("mobileStep")) as string, 10)
  } else {
    jsonBody = await request.json()
    step = jsonBody.step || jsonBody.mobileStep
  }

  const getField = (name: string): any => {
    if (formData) return formData.get(name)
    return jsonBody?.data?.[name] ?? jsonBody?.[name]
  }
  const hasField = (name: string): boolean => {
    const val = getField(name)
    return val !== undefined && val !== null && val !== ""
  }
  const hasAny = (...names: string[]): boolean => names.some(n => hasField(n))

  const section = (getField("section") || getField("stepName") || "").toString().toLowerCase()
  if (section === "business" || section === "businessinfo") step = 2
  else if (section === "kyc" || section === "identity") step = 3
  else if (section === "bank" || section === "bankdetails" || section === "payment") step = 4
  else if (section === "store" || section === "categories") step = 5
  else if (section === "agreement" || section === "legal") step = 6

  if (hasAny("paymentOption", "mobileMoneyOption", "bankName", "accountHolderName", "accountNumber", "bbanNumber", "branchName", "bankAddress", "bankPassbook", "passbook", "bankLetter", "preferredPayoutMethod") ||
      (hasField("mobileNumber") && !hasField("businessName") && !hasField("storeName")) ||
      (hasField("agentNumber") && !hasField("businessName"))) {
    step = 4
  } else if (hasAny("agreedToTerms", "agreedToCommission", "agreedToReturnPolicy", "agreedToPrivacy", "hearAboutUs", "hearAboutUsOther", "otherHearAboutUs")) {
    step = 6
  } else if (hasAny("storeLogo", "storeBanner", "categoryIds", "customCategories", "suggestionCount") || (hasField("storeName") && !hasField("businessRegNumber"))) {
    step = 5
  } else if (hasAny("idType", "idNumber", "idFront", "idBack", "selfie", "nationIdentityNumber")) {
    step = 3
  } else if (hasAny("businessName", "businessType", "businessRegNumber", "busRegCert", "taxIdNumber", "haveGst", "cityCouncilCert", "addressProof")) {
    step = 2
  } else if (step === 1) {
    step = 2
  }

  try {
    if (step === 2) {
      // Step 2: Business Information
      const haveGst = formData ? (formData.get("haveGst") === "true") : !!jsonBody.data.haveGst
      const data = formData ? {
        businessName: formData.get("businessName") as string,
        businessType: formData.get("businessType") as string,
        businessRegNumber: formData.get("businessRegNumber") as string,
        taxIdNumber: formData.get("taxIdNumber") as string,
        street: formData.get("street") as string,
        city: formData.get("city") as string,
        district: formData.get("district") as string,
        postalCode: formData.get("postalCode") as string,
        natureOfBusiness: formData.get("natureOfBusiness") as string,
        haveGst: haveGst,
        gstInvNo: haveGst ? (formData.get("gstInvNo") as string) : null,
        gstCustomerName: haveGst ? (formData.get("gstCustomerName") as string) : null,
      } : {
        ...jsonBody.data,
        haveGst: haveGst,
        taxIdNumber: jsonBody.data.taxIdNumber,
        gstInvNo: haveGst ? jsonBody.data.gstInvNo : null,
        gstCustomerName: haveGst ? jsonBody.data.gstCustomerName : null,
      }

      let userImage = seller.user?.image
      if (formData) {
        const profileImageFile = formData.get("profileImage") as File | null
        if (profileImageFile && profileImageFile.size > 0) {
          const val = validateOnboardingFile(profileImageFile, { imagesOnly: true, maxSizeMb: 4.5 })
          if (!val.isValid) {
            return NextResponse.json({ error: `Profile Picture: ${val.error}` }, { status: 400 })
          }
          userImage = await uploadPublicFile({
            folder: "profile",
            ext: path.extname(profileImageFile.name) || ".jpg",
            contentType: profileImageFile.type || "image/jpeg",
            buffer: Buffer.from(await profileImageFile.arrayBuffer()),
            prefix: "profile",
          })
          await prisma.user.update({
            where: { id: session.user.id },
            data: { image: userImage },
          })
        }
      } else if (jsonBody?.data?.image) {
        userImage = jsonBody.data.image
        await prisma.user.update({
          where: { id: session.user.id },
          data: { image: userImage },
        })
      }

      if (!userImage) {
        return NextResponse.json({ error: "Profile Picture is mandatory." }, { status: 400 })
      }

      let busRegCertUrl = seller.businessInfo?.busRegCertUrl
      let cityCouncilCertUrl = seller.businessInfo?.cityCouncilCertUrl
      let gstTinCertUrl = seller.businessInfo?.gstTinCertUrl
      let addressProofUrl = seller.businessInfo?.addressProofUrl

      if (formData) {
        const docFiles = [
          { key: "busRegCert", label: "Business Registration" },
          { key: "cityCouncilCert", label: "City Council Certificate" },
          { key: "gstTinCert", label: "GST TIN Certificate" },
          { key: "addressProof", label: "Address Proof" },
        ]
        for (const item of docFiles) {
          const f = formData.get(item.key) as File | null
          if (f && f.size > 0) {
            const val = validateOnboardingFile(f, { maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `${item.label}: ${val.error}` }, { status: 400 })
            }
          }
        }
        const file = formData.get("busRegCert") as File | null
        if (file && file.size > 0) {
          const buffer = Buffer.from(await file.arrayBuffer())
          busRegCertUrl = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(file.name) || ".pdf",
            contentType: file.type || "application/pdf",
            buffer,
            prefix: "bus-reg",
          })
        }
        const fileCC = formData.get("cityCouncilCert") as File | null
        if (fileCC && fileCC.size > 0) {
          cityCouncilCertUrl = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileCC.name) || ".pdf",
            contentType: fileCC.type || "application/pdf",
            buffer: Buffer.from(await fileCC.arrayBuffer()),
            prefix: "city-council",
          })
        }
        const fileGST = formData.get("gstTinCert") as File | null
        if (fileGST && fileGST.size > 0) {
          gstTinCertUrl = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileGST.name) || ".pdf",
            contentType: fileGST.type || "application/pdf",
            buffer: Buffer.from(await fileGST.arrayBuffer()),
            prefix: "gst-tin",
          })
        }
        const fileAP = formData.get("addressProof") as File | null
        if (fileAP && fileAP.size > 0) {
          addressProofUrl = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileAP.name) || ".pdf",
            contentType: fileAP.type || "application/pdf",
            buffer: Buffer.from(await fileAP.arrayBuffer()),
            prefix: "address-proof",
          })
        }
      } else if (jsonBody?.data) {
        if (jsonBody.data.busRegCertUrl) busRegCertUrl = jsonBody.data.busRegCertUrl
        if (jsonBody.data.cityCouncilCertUrl) cityCouncilCertUrl = jsonBody.data.cityCouncilCertUrl
        if (jsonBody.data.gstTinCertUrl) gstTinCertUrl = jsonBody.data.gstTinCertUrl
        if (jsonBody.data.addressProofUrl) addressProofUrl = jsonBody.data.addressProofUrl
      }

      if (!busRegCertUrl) {
        return NextResponse.json({ error: "Business Registration Certificate is mandatory." }, { status: 400 })
      }
      if (haveGst && !gstTinCertUrl) {
        return NextResponse.json({ error: "GST TIN Certificate is mandatory when selling with GST." }, { status: 400 })
      }

      const rawLat = formData ? formData.get("latitude") : jsonBody?.data?.latitude
      const rawLng = formData ? formData.get("longitude") : jsonBody?.data?.longitude
      const bizCoords = await resolveSellerBusinessCoords(
        {
          street: data.street,
          city: data.city,
          district: data.district,
          postalCode: data.postalCode,
          latitude: rawLat,
          longitude: rawLng,
        },
        seller
      )
      if (bizCoords) {
        data.latitude = bizCoords.latitude
        data.longitude = bizCoords.longitude
      }

      await (prisma as any).sellerBusinessInfo.upsert({
        where: { sellerId: seller.id },
        update: { ...data, busRegCertUrl, cityCouncilCertUrl, gstTinCertUrl, addressProofUrl } as any,
        create: { ...data, busRegCertUrl, cityCouncilCertUrl, gstTinCertUrl, addressProofUrl, sellerId: seller.id } as any,
      })
    } else if (step === 3) {
      // Step 3: KYC
      const nationIdentityNumber = formData ? (formData.get("nationIdentityNumber") as string) : jsonBody.data.nationIdentityNumber

      const data = formData ? {
        idType: formData.get("idType") as string,
        idNumber: formData.get("idNumber") as string,
      } : jsonBody.data

      if (nationIdentityNumber) {
        await prisma.seller.update({
          where: { id: seller.id },
          data: { nationIdentityNumber },
        })
      }

      let idFrontUrl = seller.kyc?.idFrontUrl
      let idBackUrl = seller.kyc?.idBackUrl
      let selfieUrl = seller.kyc?.selfieUrl

      if (formData) {
        const front = formData.get("idFront") as File | null
        const back = formData.get("idBack") as File | null
        const selfie = formData.get("selfie") as File | null

        for (const [f, label] of [[front, "ID Front"], [back, "ID Back"], [selfie, "Selfie Check"]] as const) {
          if (f && f.size > 0) {
            const val = validateOnboardingFile(f, { imagesOnly: true, maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `${label}: ${val.error}` }, { status: 400 })
            }
          }
        }

        if (front && front.size > 0) {
          idFrontUrl = await uploadPublicFile({
            folder: "onboarding/kyc",
            ext: path.extname(front.name) || ".jpg",
            contentType: front.type || "image/jpeg",
            buffer: Buffer.from(await front.arrayBuffer()),
            prefix: "id-front",
          })
        }
        if (back && back.size > 0) {
          idBackUrl = await uploadPublicFile({
            folder: "onboarding/kyc",
            ext: path.extname(back.name) || ".jpg",
            contentType: back.type || "image/jpeg",
            buffer: Buffer.from(await back.arrayBuffer()),
            prefix: "id-back",
          })
        }
        if (selfie && selfie.size > 0) {
          selfieUrl = await uploadPublicFile({
            folder: "onboarding/kyc",
            ext: path.extname(selfie.name) || ".jpg",
            contentType: selfie.type || "image/jpeg",
            buffer: Buffer.from(await selfie.arrayBuffer()),
            prefix: "selfie",
          })
        }
      }

      const idType = (data?.idType || seller.kyc?.idType || "").toLowerCase()
      const isPassport = idType === "passport"

      if (!idFrontUrl) {
        return NextResponse.json({ error: "National ID / Passport Front document is mandatory." }, { status: 400 })
      }
      if (!isPassport && !idBackUrl) {
        return NextResponse.json({ error: "National ID / Passport Back document is mandatory." }, { status: 400 })
      }
      if (!selfieUrl) {
        return NextResponse.json({ error: "Selfie / Face Verification is mandatory." }, { status: 400 })
      }

      await (prisma as any).sellerKYC.upsert({
        where: { sellerId: seller.id },
        update: { ...data, idFrontUrl, idBackUrl, selfieUrl } as any,
        create: { ...data, idFrontUrl, idBackUrl, selfieUrl, sellerId: seller.id } as any,
      })
    } else if (step === 4) {
      // Step 4: Bank Details & Mobile Money
      let passbookUrl = seller.bankDetails?.passbookUrl || null
      let bankLetterUrl = seller.bankDetails?.bankLetterUrl || null
      let file: File | null = null
      let fileBL: File | null = null

      if (formData) {
        file = formData.get("bankPassbook") as File | null
        fileBL = formData.get("bankLetter") as File | null
        for (const [f, label] of [[file, "Bank Passbook"], [fileBL, "Bank Letter"]] as const) {
          if (f && f.size > 0) {
            const val = validateOnboardingFile(f, { maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `${label}: ${val.error}` }, { status: 400 })
            }
          }
        }
      } else if (jsonBody?.data) {
        if (jsonBody.data.passbookUrl !== undefined) passbookUrl = jsonBody.data.passbookUrl
        if (jsonBody.data.bankLetterUrl !== undefined) bankLetterUrl = jsonBody.data.bankLetterUrl
      }

      const rawInput = formData ? {
        paymentOption: formData.get("paymentOption") as string,
        preferredPayoutMethod: formData.get("preferredPayoutMethod") as string,
        mobileMoneyOption: formData.get("mobileMoneyOption") as string,
        mobileNumber: formData.get("mobileNumber") as string,
        agentNumber: formData.get("agentNumber") as string,
        bankName: formData.get("bankName") as string,
        bankAddress: formData.get("bankAddress") as string,
        accountHolderName: formData.get("accountHolderName") as string,
        accountNumber: formData.get("accountNumber") as string,
        bbanNumber: formData.get("bbanNumber") as string,
        branchName: formData.get("branchName") as string,
        passbookUrl,
        bankLetterUrl,
      } : {
        ...jsonBody?.data,
        passbookUrl,
        bankLetterUrl,
      }

      const hasNewBankFiles = Boolean((file && file.size > 0) || (fileBL && fileBL.size > 0))
      const preflight = await preflightSellerBankUpdate({
        partnerType: PaymentPartnerType.SELLER_PRODUCT,
        partnerId: seller.id,
        isAccepted: isSellerAccepted(seller),
        existingDetails: seller.bankDetails,
        rawBankInput: rawInput,
        hasNewBankFiles,
        strictSectionSave: true,
        requireFields: true,
      })
      if (!preflight.ok) {
        return NextResponse.json({ error: preflight.error }, { status: preflight.status })
      }

      if (preflight.action === "ALLOW") {
        const bankData = { ...preflight.bankData }
        if (bankData.paymentOption === "Bank" && formData) {
          if (file && file.size > 0) {
            bankData.passbookUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(file.name) || ".jpg",
              contentType: file.type || "image/jpeg",
              buffer: Buffer.from(await file.arrayBuffer()),
              prefix: "bank-passbook",
            })
          }
          if (fileBL && fileBL.size > 0) {
            bankData.bankLetterUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(fileBL.name) || ".pdf",
              contentType: fileBL.type || "application/pdf",
              buffer: Buffer.from(await fileBL.arrayBuffer()),
              prefix: "bank-letter",
            })
          }
        }
        await (prisma as any).sellerBankDetails.upsert({
          where: { sellerId: seller.id },
          update: bankData as any,
          create: { ...bankData, sellerId: seller.id } as any,
        })
        if (preflight.activeRequestId) {
          await finalizePartnerPaymentUnlock(preflight.activeRequestId, bankData)
        }
      }
    } else if (step === 5) {
      // Step 5: Store Setup & Categories
      let categoryIds = formData ? formData.getAll("categoryIds") : (jsonBody.data.categoryIds || [])
      
      const suggestionCountRaw = formData ? formData.get("suggestionCount") : jsonBody.data.suggestionCount
      const suggestionCount = parseInt(suggestionCountRaw as string) || 0

      for (let i = 0; i < suggestionCount; i++) {
        const suggestedId = formData ? formData.get(`suggestion_id_${i}`) as string : jsonBody.data[`suggestion_id_${i}`]
        const suggestedName = formData ? formData.get(`suggestion_name_${i}`) as string : jsonBody.data[`suggestion_name_${i}`]
        const suggestedDescription = formData ? formData.get(`suggestion_description_${i}`) as string : jsonBody.data[`suggestion_description_${i}`]
        
        let imageUrl: string | undefined = undefined
        let iconUrl: string | undefined = undefined

        if (formData) {
          const imgFile = formData.get(`suggestion_image_${i}`) as File | null
          if (imgFile && imgFile.size > 0) {
            const val = validateOnboardingFile(imgFile, { imagesOnly: true, maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `Suggestion Image: ${val.error}` }, { status: 400 })
            }
            imageUrl = await uploadPublicFile({
              folder: "categories/suggestions",
              ext: path.extname(imgFile.name) || ".jpg",
              contentType: imgFile.type || "image/jpeg",
              buffer: Buffer.from(await imgFile.arrayBuffer()),
              prefix: "cat-sug-img",
            })
          }
          const iconFile = formData.get(`suggestion_mobile_icon_${i}`) as File | null
          if (iconFile && iconFile.size > 0) {
            const val = validateOnboardingFile(iconFile, { imagesOnly: true, maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `Suggestion Icon: ${val.error}` }, { status: 400 })
            }
            iconUrl = await uploadPublicFile({
              folder: "categories/suggestions",
              ext: path.extname(iconFile.name) || ".png",
              contentType: iconFile.type || "image/png",
              buffer: Buffer.from(await iconFile.arrayBuffer()),
              prefix: "cat-sug-ico",
            })
          }
        } else if (jsonBody?.data) {
          imageUrl = jsonBody.data[`suggestion_image_${i}`]
          iconUrl = jsonBody.data[`suggestion_mobile_icon_${i}`]
        }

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

        if (existing) {
          if (existing.isActive === false) {
            await prisma.category.update({
              where: { id: existing.id },
              data: {
                name: suggestedName || existing.name,
                slug: suggestedName ? generateSlug(suggestedName) : existing.slug,
                description: suggestedDescription ?? existing.description,
                image: imageUrl || existing.image,
                mobileIcon: iconUrl || existing.mobileIcon,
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
              description: suggestedDescription,
              image: imageUrl || null,
              mobileIcon: iconUrl || null,
              isActive: false,
            }
          })
          categoryIds.push(newCat.id)
        }
      }

      const zipCodeRaw = (formData ? (formData.get("zipCode") || formData.get("postalCode")) : (jsonBody?.data?.zipCode || jsonBody?.data?.postalCode)) as string | null
      const latRaw = formData ? (formData.get("lat") || formData.get("storeLat")) : (jsonBody?.data?.lat ?? jsonBody?.data?.storeLat)
      const lngRaw = formData ? (formData.get("lng") || formData.get("storeLng")) : (jsonBody?.data?.lng ?? jsonBody?.data?.storeLng)

      const storeAddressVal = (formData ? formData.get("address") : jsonBody?.data?.address) as string | null || null
      const storeCityVal = (formData ? formData.get("city") : jsonBody?.data?.city) as string | null || null
      const storeStateVal = (formData ? formData.get("state") : jsonBody?.data?.state) as string | null || null
      const storeCountryVal = (formData ? formData.get("country") : jsonBody?.data?.country) as string | null || null

      const storeCoords = await resolveSellerStoreCoords(
        {
          address: storeAddressVal,
          city: storeCityVal,
          state: storeStateVal,
          zipCode: zipCodeRaw || null,
          country: storeCountryVal,
          lat: latRaw,
          lng: lngRaw,
        },
        seller
      )

      const storeData: any = {
        name: (formData ? (formData.get("storeName") || formData.get("name")) : (jsonBody?.data?.storeName || jsonBody?.data?.name)) as string || "My Store",
        description: (formData ? formData.get("description") : jsonBody?.data?.description) as string | null || null,
        address: storeAddressVal,
        city: storeCityVal,
        state: storeStateVal,
        country: storeCountryVal,
        zipCode: zipCodeRaw || null,
        phone: (formData ? formData.get("phone") : jsonBody?.data?.phone) as string | null || null,
        website: (formData ? formData.get("website") : jsonBody?.data?.website) as string | null || null,
        ...(storeCoords ? { lat: storeCoords.latitude, lng: storeCoords.longitude } : {}),
      }

      if (formData) {
        const logo = formData.get("storeLogo") as File | null
        const banner = formData.get("storeBanner") as File | null
        for (const [f, label] of [[logo, "Store Logo"], [banner, "Store Banner"]] as const) {
          if (f && f.size > 0) {
            const val = validateOnboardingFile(f, { imagesOnly: true, maxSizeMb: 4.5 })
            if (!val.isValid) {
              return NextResponse.json({ error: `${label}: ${val.error}` }, { status: 400 })
            }
          }
        }
        if (logo && logo.size > 0) {
          storeData.logo = await uploadPublicFile({
            folder: "onboarding/store",
            ext: path.extname(logo.name) || ".jpg",
            contentType: logo.type || "image/jpeg",
            buffer: Buffer.from(await logo.arrayBuffer()),
            prefix: "store-logo",
          })
        }
        if (banner && banner.size > 0) {
          storeData.banner = await uploadPublicFile({
            folder: "onboarding/store",
            ext: path.extname(banner.name) || ".jpg",
            contentType: banner.type || "image/jpeg",
            buffer: Buffer.from(await banner.arrayBuffer()),
            prefix: "store-banner",
          })
        }
      } else if (jsonBody?.data) {
        if (jsonBody.data.logo) storeData.logo = jsonBody.data.logo
        if (jsonBody.data.banner) storeData.banner = jsonBody.data.banner
      }

      const finalLogo = storeData.logo || seller.store?.logo
      if (!finalLogo) {
        return NextResponse.json({ error: "Store Logo is mandatory." }, { status: 400 })
      }

      if (seller.store) {
        await prisma.store.update({
          where: { id: seller.store.id },
          data: storeData,
        })
      } else {
        await prisma.store.create({
          data: { ...storeData, sellerId: seller.id },
        })
      }

      if (categoryIds && Array.isArray(categoryIds)) {
        await (prisma as any).seller.update({
          where: { id: seller.id },
          data: {
            selectedCategories: {
              set: categoryIds.map((id: string) => ({ id })),
            },
          } as any,
        })
      }
    } else if (step === 6) {
      // Step 6: Agreement
      const rawHearAboutUs = (jsonBody?.data?.hearAboutUs || jsonBody?.hearAboutUs || (formData?.get("hearAboutUs") as string)) || null
      const rawHearAboutUsOther = (jsonBody?.data?.hearAboutUsOther || jsonBody?.hearAboutUsOther || (formData?.get("hearAboutUsOther") as string)) || null

      if (!rawHearAboutUs || !rawHearAboutUs.trim()) {
        return NextResponse.json({ error: "Please select how you heard about us." }, { status: 400 })
      }
      if (rawHearAboutUs.trim() === "Other" && (!rawHearAboutUsOther || !rawHearAboutUsOther.trim())) {
        return NextResponse.json({ error: "Please specify where you heard about our platform." }, { status: 400 })
      }

      const agreementData = {
        agreedToTerms: !!(jsonBody?.data?.agreedToTerms ?? (formData?.get("agreedToTerms") === "true" || formData?.get("agreedToTerms") === "on")),
        agreedToCommission: !!(jsonBody?.data?.agreedToCommission ?? (formData?.get("agreedToCommission") === "true" || formData?.get("agreedToCommission") === "on")),
        agreedToReturnPolicy: !!(jsonBody?.data?.agreedToReturnPolicy ?? (formData?.get("agreedToReturnPolicy") === "true" || formData?.get("agreedToReturnPolicy") === "on")),
        agreedToPrivacy: !!(jsonBody?.data?.agreedToPrivacy ?? (formData?.get("agreedToPrivacy") === "true" || formData?.get("agreedToPrivacy") === "on")),
        hearAboutUs: formatHearAboutUs(rawHearAboutUs, rawHearAboutUsOther),
      }
      await (prisma as any).sellerAgreement.upsert({
        where: { sellerId: seller.id },
        update: agreementData as any,
        create: { ...agreementData, sellerId: seller.id } as any,
      })

      // Strict validation before marking complete
      const verifySeller = await prisma.seller.findUnique({
        where: { id: seller.id },
        include: { businessInfo: true, kyc: true, bankDetails: true, agreement: true, store: true, user: true } as any
      })
      const docEval = evaluateSellerDocuments(verifySeller, "PRODUCT")
      if (!docEval.isComplete) {
        return NextResponse.json({
          error: `Cannot complete onboarding: Missing required documents: ${docEval.missingDocuments.join(", ")}`
        }, { status: 400 })
      }

      // Completion!
      await (prisma as any).seller.update({
        where: { id: seller.id },
        data: { onboardingCompleted: true, onboardingStep: 7, status: "PENDING", adminFeedback: null } as any,
      })

      try {
        const fullSeller = await prisma.seller.findUnique({
          where: { id: seller.id },
          include: { user: { select: { email: true, phone: true, phoneCountryCode: true, name: true, role: true } } }
        })
        if (fullSeller && (fullSeller.user?.email || fullSeller.user?.phone)) {
          await sendSellerWelcomeEmail({
            to: fullSeller.user.email,
            toPhone: fullSeller.user.phone,
            phoneCountryCode: fullSeller.user.phoneCountryCode,
            name: fullSeller.user.name ?? "Seller",
          })
          const admins = await prisma.user.findMany({
            where: { role: "ADMIN" },
            select: { email: true, phone: true, phoneCountryCode: true }
          })
          for (const admin of admins) {
            await sendAdminNewSellerAlertEmail({
              to: admin.email,
              toPhone: admin.phone,
              phoneCountryCode: admin.phoneCountryCode,
              sellerName: fullSeller.user.name ?? "Seller",
              sellerEmail: fullSeller.user.email,
              sellerPhone: fullSeller.user.phone,
              sellerRole: fullSeller.user.role,
            })
          }
        }
      } catch (emailErr) {
        console.error("Failed to send seller onboarding completion emails:", emailErr)
      }

      const verified = verifySeller as any
      scheduleActivityLog({
        request,
        actorGroup: ActivityActorGroup.PARTNER,
        actorRole: UserRole.SELLER_PRODUCT,
        actorUserId: session.user.id,
        actorName: session.user.name,
        actorEmail: session.user.email,
        partnerSector: "PRODUCT",
        partnerId: seller.id,
        partnerDisplayName: verified?.store?.name || verified?.businessInfo?.businessName || session.user.name,
        channel: ActivityChannel.WEB,
        category: ActivityCategory.ONBOARDING,
        action: "PARTNER_ONBOARDING_COMPLETED",
        status: ActivityStatus.SUCCESS,
        entityType: "SELLER",
        entityId: seller.id,
        entityRef: verified?.store?.name || seller.id,
        summary: `Product Seller ${verified?.store?.name || session.user.name || seller.id} completed onboarding and submitted for approval`,
      })

      return NextResponse.json({ success: true, completed: true })
    }

    // Update current step
    await (prisma as any).seller.update({
      where: { id: seller.id },
      data: { onboardingStep: Math.max(seller.onboardingStep, step + 1) } as any,
    })

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_PRODUCT,
      actorUserId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      partnerSector: "PRODUCT",
      partnerId: seller.id,
      partnerDisplayName: seller.store?.name || seller.businessInfo?.businessName || session.user.name,
      channel: ActivityChannel.WEB,
      category: ActivityCategory.ONBOARDING,
      action: "ONBOARDING_STEP_SAVED",
      status: ActivityStatus.INFO,
      entityType: "SELLER",
      entityId: seller.id,
      summary: `Product Seller ${seller.store?.name || session.user.name || seller.id} saved onboarding step ${step}`,
      details: { step },
    })

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error("Onboarding API error:", error)
    return NextResponse.json({ error: error.message || "Failed to process onboarding step" }, { status: 500 })
  }
}
