import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyMobileAuth } from "@/lib/mobile-auth-server";
import { uploadPublicFile } from "@/lib/upload-public-file";
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole, PaymentPartnerType } from "@prisma/client";
import { scheduleActivityLog } from "@/lib/activity-logger";
import path from "path";
import { generateSlug } from "@/lib/utils";
import { HEAR_ABOUT_US_OPTIONS, formatHearAboutUs } from "@/lib/onboarding-constants";
import { evaluateSellerDocuments } from "@/lib/seller-approval-validation";
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper";
import { validateOnboardingFile } from "@/lib/onboarding-file-validation";
import {
  isSellerAccepted,
  preflightSellerBankUpdate,
} from "@/lib/payment-lock";
import { finalizePartnerPaymentUnlock } from "@/lib/payment-request-service";
import {
  parseOptionalCoordNumber,
  resolveSellerBusinessCoords,
  resolveSellerStoreCoords,
} from "@/lib/order-location";

/**
 * GET /mobileapi/product-seller/onboarding
 * Fetch current onboarding status and existing data.
 */
export async function GET(request: NextRequest) {
  const auth = await verifyMobileAuth(request, UserRole.SELLER_PRODUCT);
  if (!auth.success) return auth.errorResponse;

  const { seller } = auth;

  // Map DB step to mobile step (1-5)
  // DB Step 1-2 -> Mobile 1, DB Step 3 -> Mobile 2, etc.
  const mobileStep = Math.max(1, seller.onboardingStep - 1);

  const sectionNames = ["business", "kyc", "bank", "store", "agreement"];
  const activeMobileStep = seller.status === "CORRECTION_NEEDED" ? 1 : mobileStep;
  const currentSection = sectionNames[activeMobileStep - 1] || "business";

  return NextResponse.json({
    success: true,
    data: {
      user: auth.user,
      onboardingCompleted: seller.onboardingCompleted,
      onboardingStep: seller.onboardingStep,
      status: seller.status, // PENDING, APPROVED, CORRECTION_NEEDED, REJECTED
      adminFeedback: seller.adminFeedback,
      isApproved: seller.isApproved,
      isSuspended: seller.isSuspended,
      mobileStep: seller.status === "CORRECTION_NEEDED" ? 1 : mobileStep,
      currentStep: seller.status === "CORRECTION_NEEDED" ? 1 : mobileStep,
      step: seller.onboardingStep,
      section: currentSection,
      stepName: currentSection,
      businessInfo: seller.businessInfo,
      kyc: seller.kyc,
      bankDetails: seller.bankDetails,
      store: seller.store,
      selectedCategories: seller.selectedCategories,
      nationIdentityNumber: seller.nationIdentityNumber,
      agreement: seller.agreement,
      hearAboutUsOptions: HEAR_ABOUT_US_OPTIONS,
    },
  });
}

/**
 * POST /mobileapi/product-seller/onboarding
 * Submit data for a specific onboarding step.
 */
export async function POST(request: NextRequest) {
  const auth = await verifyMobileAuth(request, UserRole.SELLER_PRODUCT);
  if (!auth.success) return auth.errorResponse;

  const { seller, user } = auth;
  const contentType = request.headers.get("content-type") ?? "";

  let formData: FormData | null = null;
  let jsonBody: any = null;

  if (contentType.includes("multipart/form-data")) {
    formData = await request.formData();
  } else {
    jsonBody = await request.json();
  }

  const explicit1Based = formData ? (formData.get("mobileStep") || formData.get("currentStep")) : (jsonBody?.mobileStep || jsonBody?.currentStep);
  const rawStepVal = formData ? (formData.get("step") || formData.get("onboardingStep") || explicit1Based) : (jsonBody?.step || jsonBody?.onboardingStep || explicit1Based);

  const getField = (name: string): any => {
    if (formData) return formData.get(name);
    return jsonBody?.data?.[name] ?? jsonBody?.[name];
  };
  const hasField = (name: string): boolean => {
    const val = getField(name);
    return val !== undefined && val !== null && val !== "";
  };
  const hasAny = (...names: string[]): boolean => names.some(n => hasField(n));

  // Determine step: signature detection > section > explicit 1-based > fallback number
  let mobileStep = 0;
  const section = (getField("section") || getField("stepName") || "").toString().toLowerCase();

  if (section === "business" || section === "businessinfo") mobileStep = 1;
  else if (section === "kyc" || section === "identity") mobileStep = 2;
  else if (section === "bank" || section === "bankdetails" || section === "payment") mobileStep = 3;
  else if (section === "store" || section === "categories") mobileStep = 4;
  else if (section === "agreement" || section === "legal") mobileStep = 5;

  // 1. Signature detection for Bank / Payment Details (mobileStep = 3, dbStep = 4)
  if (!mobileStep && (
    hasAny("paymentOption", "mobileMoneyOption", "bankName", "accountHolderName", "accountNumber", "bbanNumber", "branchName", "bankAddress", "bankPassbook", "passbook", "bankLetter", "preferredPayoutMethod") ||
    (hasField("mobileNumber") && !hasField("businessName") && !hasField("storeName")) ||
    (hasField("agentNumber") && !hasField("businessName"))
  )) {
    mobileStep = 3;
  }

  // 2. Signature detection for Agreement (mobileStep = 5, dbStep = 6)
  if (!mobileStep && hasAny("agreedToTerms", "agreedToCommission", "agreedToReturnPolicy", "agreedToPrivacy", "hearAboutUs", "hearAboutUsOther", "otherHearAboutUs")) {
    mobileStep = 5;
  }

  // 3. Signature detection for Store Setup & Categories (mobileStep = 4, dbStep = 5)
  if (!mobileStep && (hasAny("storeLogo", "storeBanner", "categoryIds", "customCategories", "suggestionCount") || (hasField("storeName") && !hasField("businessRegNumber")))) {
    mobileStep = 4;
  }

  // 4. Signature detection for KYC / Identity (mobileStep = 2, dbStep = 3)
  if (!mobileStep && hasAny("idType", "idNumber", "idFront", "idBack", "selfie", "nationIdentityNumber")) {
    mobileStep = 2;
  }

  // 5. Signature detection for Business Information (mobileStep = 1, dbStep = 2)
  if (!mobileStep && hasAny("businessName", "businessType", "businessRegNumber", "busRegCert", "taxIdNumber", "haveGst", "cityCouncilCert", "addressProof")) {
    mobileStep = 1;
  }

  // Fallback 1: Explicit 1-based parameter (mobileStep or currentStep)
  if (!mobileStep && explicit1Based !== undefined && explicit1Based !== null) {
    const parsed = parseInt(explicit1Based as string, 10);
    if (!isNaN(parsed) && parsed >= 1 && parsed <= 5) {
      mobileStep = parsed;
    }
  }

  // Fallback 2: General step / onboardingStep number resolution
  if (!mobileStep && rawStepVal !== undefined && rawStepVal !== null) {
    const parsed = parseInt(rawStepVal as string, 10);
    if (!isNaN(parsed)) {
      if (parsed === 1) mobileStep = 1;
      else if (parsed === 6) mobileStep = 5;
      else if (parsed === seller.onboardingStep) mobileStep = parsed - 1; // 2-based DB step match
      else if (parsed === seller.onboardingStep - 1) mobileStep = parsed; // 1-based mobile step match
      else if (parsed >= 1 && parsed <= 5) mobileStep = parsed; // default 1-based step
      else if (parsed > 5) mobileStep = 5;
    }
  }

  if (mobileStep === 0) {
    return NextResponse.json(
      { success: false, error: "Invalid onboarding step or missing step data." },
      { status: 400 }
    );
  }

  // Map mobile step back to database step
  const dbStep = mobileStep + 1;

  try {
    if (mobileStep === 1) {
      // Step 1: Business Information
      const haveGst = formData ? (formData.get("haveGst") === "true") : !!jsonBody.data.haveGst;

      const businessData = formData ? {
        businessName: formData.get("businessName") as string,
        businessType: formData.get("businessType") as string,
        businessRegNumber: formData.get("businessRegNumber") as string,
        taxIdNumber: formData.get("taxIdNumber") as string,
        street: formData.get("street") as string,
        city: formData.get("city") as string,
        district: formData.get("district") as string,
        postalCode: formData.get("postalCode") as string,
        natureOfBusiness: formData.get("natureOfBusiness") as string,
        haveGst,
        gstInvNo: haveGst ? (formData.get("gstInvNo") as string) : null,
        gstCustomerName: haveGst ? (formData.get("gstCustomerName") as string) : null,
        latitude: parseOptionalCoordNumber(formData.get("latitude")),
        longitude: parseOptionalCoordNumber(formData.get("longitude")),
        busRegCertUrl: seller.businessInfo?.busRegCertUrl || null,
        cityCouncilCertUrl: seller.businessInfo?.cityCouncilCertUrl || null,
        gstTinCertUrl: seller.businessInfo?.gstTinCertUrl || null,
        addressProofUrl: seller.businessInfo?.addressProofUrl || null,
      } : {
        ...jsonBody.data,
        haveGst,
        taxIdNumber: jsonBody.data.taxIdNumber,
        gstInvNo: haveGst ? jsonBody.data.gstInvNo : null,
        gstCustomerName: haveGst ? jsonBody.data.gstCustomerName : null,
        latitude: parseOptionalCoordNumber(jsonBody.data?.latitude),
        longitude: parseOptionalCoordNumber(jsonBody.data?.longitude),
        busRegCertUrl: jsonBody.data?.busRegCertUrl || seller.businessInfo?.busRegCertUrl || null,
        cityCouncilCertUrl: jsonBody.data?.cityCouncilCertUrl || seller.businessInfo?.cityCouncilCertUrl || null,
        gstTinCertUrl: jsonBody.data?.gstTinCertUrl || seller.businessInfo?.gstTinCertUrl || null,
        addressProofUrl: jsonBody.data?.addressProofUrl || seller.businessInfo?.addressProofUrl || null,
      };

      // Handle Profile Image if present
      if (formData) {
        const profileImage = formData.get("profileImage") as File | null;
        if (profileImage && profileImage.size > 0) {
          const val = validateOnboardingFile(profileImage, { imagesOnly: true, maxSizeMb: 4.5 });
          if (!val.isValid) {
            return NextResponse.json({ success: false, error: `Profile Picture: ${val.error}` }, { status: 400 });
          }
          const url = await uploadPublicFile({
            folder: "profile",
            ext: path.extname(profileImage.name) || ".jpg",
            contentType: profileImage.type || "image/jpeg",
            buffer: Buffer.from(await profileImage.arrayBuffer()),
            prefix: "profile",
          });
          await prisma.user.update({ where: { id: user.id }, data: { image: url } });
        }
      }

      // Handle Business Reg Cert and other certs if present
      if (formData) {
        const docFiles = [
          { file: formData.get("busRegCert") as File | null, label: "Business Registration" },
          { file: formData.get("cityCouncilCert") as File | null, label: "City Council Certificate" },
          { file: formData.get("gstTinCert") as File | null, label: "GST TIN Certificate" },
          { file: formData.get("addressProof") as File | null, label: "Address Proof" },
        ];
        for (const item of docFiles) {
          if (item.file && item.file.size > 0) {
            const val = validateOnboardingFile(item.file, { maxSizeMb: 4.5 });
            if (!val.isValid) {
              return NextResponse.json({ success: false, error: `${item.label}: ${val.error}` }, { status: 400 });
            }
          }
        }
        const certFile = formData.get("busRegCert") as File | null;
        if (certFile && certFile.size > 0) {
          const url = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(certFile.name) || ".pdf",
            contentType: certFile.type || "application/pdf",
            buffer: Buffer.from(await certFile.arrayBuffer()),
            prefix: "bus-reg",
          });
          (businessData as any).busRegCertUrl = url;
        }

        const fileCC = formData.get("cityCouncilCert") as File | null;
        if (fileCC && fileCC.size > 0) {
          const url = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileCC.name) || ".pdf",
            contentType: fileCC.type || "application/pdf",
            buffer: Buffer.from(await fileCC.arrayBuffer()),
            prefix: "city-council",
          });
          (businessData as any).cityCouncilCertUrl = url;
        }

        const fileGST = formData.get("gstTinCert") as File | null;
        if (fileGST && fileGST.size > 0) {
          const url = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileGST.name) || ".pdf",
            contentType: fileGST.type || "application/pdf",
            buffer: Buffer.from(await fileGST.arrayBuffer()),
            prefix: "gst-tin",
          });
          (businessData as any).gstTinCertUrl = url;
        }

        const fileAP = formData.get("addressProof") as File | null;
        if (fileAP && fileAP.size > 0) {
          const url = await uploadPublicFile({
            folder: "onboarding/business",
            ext: path.extname(fileAP.name) || ".pdf",
            contentType: fileAP.type || "application/pdf",
            buffer: Buffer.from(await fileAP.arrayBuffer()),
            prefix: "address-proof",
          });
          (businessData as any).addressProofUrl = url;
        }
      }

      if (!businessData.busRegCertUrl) {
        return NextResponse.json({ success: false, error: "Business Registration Certificate is mandatory." }, { status: 400 });
      }
      if (haveGst && !businessData.gstTinCertUrl) {
        return NextResponse.json({ success: false, error: "GST TIN Certificate is mandatory when selling with GST." }, { status: 400 });
      }

      const bizCoords = await resolveSellerBusinessCoords(businessData, seller);
      businessData.latitude = bizCoords?.latitude ?? null;
      businessData.longitude = bizCoords?.longitude ?? null;

      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          onboardingStep: Math.max(seller.onboardingStep, 3), // Move to identity
          businessInfo: {
            upsert: {
              create: { ...businessData as any },
              update: { ...businessData as any },
            },
          },
        },
      });
    }

    else if (mobileStep === 2) {
      // Step 2: Identity Verification (KYC)
      const nationIdentityNumber = formData ? (formData.get("nationIdentityNumber") as string) : jsonBody.data.nationIdentityNumber;

      const kycData: any = formData ? {
        idType: formData.get("idType") as string,
        idNumber: formData.get("idNumber") as string,
      } : { ...jsonBody.data };

      if (nationIdentityNumber) {
        await prisma.seller.update({
          where: { id: seller.id },
          data: { nationIdentityNumber },
        })
      }

      if (formData) {
        const files = [
          { key: "idFront", label: "ID Front" },
          { key: "idBack", label: "ID Back" },
          { key: "selfie", label: "Selfie Check" },
        ];
        for (const item of files) {
          const file = formData.get(item.key) as File | null;
          if (file && file.size > 0) {
            const val = validateOnboardingFile(file, { imagesOnly: true, maxSizeMb: 4.5 });
            if (!val.isValid) {
              return NextResponse.json({ success: false, error: `${item.label}: ${val.error}` }, { status: 400 });
            }
            kycData[`${item.key}Url`] = await uploadPublicFile({
              folder: "onboarding/kyc",
              ext: path.extname(file.name) || ".jpg",
              contentType: file.type || "image/jpeg",
              buffer: Buffer.from(await file.arrayBuffer()),
              prefix: item.key,
            });
          }
        }
      }

      const finalIdFront = kycData.idFrontUrl || seller.kyc?.idFrontUrl;
      const finalIdBack = kycData.idBackUrl || seller.kyc?.idBackUrl;
      const finalSelfie = kycData.selfieUrl || seller.kyc?.selfieUrl;

      if (!finalIdFront) {
        return NextResponse.json({ success: false, error: "National ID / Passport Front document is mandatory." }, { status: 400 });
      }
      const isPassport = kycData.idType?.toLowerCase() === "passport";
      if (!isPassport && !finalIdBack) {
        return NextResponse.json({ success: false, error: "National ID / Passport Back document is mandatory." }, { status: 400 });
      }
      if (!finalSelfie) {
        return NextResponse.json({ success: false, error: "Selfie / Face Verification is mandatory." }, { status: 400 });
      }

      kycData.idFrontUrl = finalIdFront;
      kycData.idBackUrl = finalIdBack;
      kycData.selfieUrl = finalSelfie;

      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          onboardingStep: Math.max(seller.onboardingStep, 4), // Move to bank
          kyc: {
            upsert: {
              create: { ...kycData },
              update: { ...kycData },
            },
          },
        },
      });
    }

    else if (mobileStep === 3) {
      // Step 3: Bank Details & Mobile Money
      let passbookUrl = seller.bankDetails?.passbookUrl || null;
      let bankLetterUrl = seller.bankDetails?.bankLetterUrl || null;
      let passbook: File | null = null;
      let bankLetter: File | null = null;

      if (formData) {
        passbook = (formData.get("bankPassbook") || formData.get("passbook")) as File | null;
        bankLetter = formData.get("bankLetter") as File | null;

        if (passbook && passbook.size > 0) {
          const val = validateOnboardingFile(passbook, { maxSizeMb: 4.5 });
          if (!val.isValid) {
            return NextResponse.json({ success: false, error: `Bank Passbook: ${val.error}` }, { status: 400 });
          }
        }
        if (bankLetter && bankLetter.size > 0) {
          const val = validateOnboardingFile(bankLetter, { maxSizeMb: 4.5 });
          if (!val.isValid) {
            return NextResponse.json({ success: false, error: `Bank Letter: ${val.error}` }, { status: 400 });
          }
        }
      } else if (jsonBody?.data) {
        if (jsonBody.data.passbookUrl !== undefined) passbookUrl = jsonBody.data.passbookUrl;
        if (jsonBody.data.bankLetterUrl !== undefined) bankLetterUrl = jsonBody.data.bankLetterUrl;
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
      };

      const hasNewBankFiles = Boolean((passbook && passbook.size > 0) || (bankLetter && bankLetter.size > 0));
      const preflight = await preflightSellerBankUpdate({
        partnerType: PaymentPartnerType.SELLER_PRODUCT,
        partnerId: seller.id,
        isAccepted: isSellerAccepted(seller),
        existingDetails: seller.bankDetails,
        rawBankInput: rawInput,
        hasNewBankFiles,
        strictSectionSave: true,
        requireFields: true,
      });
      if (!preflight.ok) {
        return NextResponse.json({ success: false, error: preflight.error }, { status: preflight.status });
      }

      if (preflight.action === "ALLOW") {
        const bankData = { ...preflight.bankData };
        if (bankData.paymentOption === "Bank" && formData) {
          if (passbook && passbook.size > 0) {
            bankData.passbookUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(passbook.name) || ".jpg",
              contentType: passbook.type || "image/jpeg",
              buffer: Buffer.from(await passbook.arrayBuffer()),
              prefix: "bank-passbook",
            });
          }
          if (bankLetter && bankLetter.size > 0) {
            bankData.bankLetterUrl = await uploadPublicFile({
              folder: "onboarding/bank",
              ext: path.extname(bankLetter.name) || ".pdf",
              contentType: bankLetter.type || "application/pdf",
              buffer: Buffer.from(await bankLetter.arrayBuffer()),
              prefix: "bank-letter",
            });
          }
        }
        await prisma.seller.update({
          where: { id: seller.id },
          data: {
            onboardingStep: Math.max(seller.onboardingStep, 5), // Move to store
            bankDetails: {
              upsert: {
                create: bankData as any,
                update: bankData as any,
              },
            },
          },
        });
        if (preflight.activeRequestId) {
          await finalizePartnerPaymentUnlock(preflight.activeRequestId, bankData);
        }
      }
    }

    else if (mobileStep === 4) {
      // Step 4: Store Setup & Categories
      let categoryIds = formData ? formData.getAll("categoryIds") : (jsonBody.data.categoryIds || []);
      
      const zipCodeRaw = (formData ? (formData.get("zipCode") || formData.get("postalCode")) : (jsonBody?.data?.zipCode || jsonBody?.data?.postalCode)) as string | null;
      const latRaw = formData ? (formData.get("lat") || formData.get("storeLat")) : (jsonBody?.data?.lat ?? jsonBody?.data?.storeLat);
      const lngRaw = formData ? (formData.get("lng") || formData.get("storeLng")) : (jsonBody?.data?.lng ?? jsonBody?.data?.storeLng);

      const storeAddressVal = (formData ? formData.get("address") : jsonBody?.data?.address) as string | null || null;
      const storeCityVal = (formData ? formData.get("city") : jsonBody?.data?.city) as string | null || null;
      const storeStateVal = (formData ? formData.get("state") : jsonBody?.data?.state) as string | null || null;
      const storeCountryVal = (formData ? formData.get("country") : jsonBody?.data?.country) as string | null || null;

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
      );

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
      };

      if (formData) {
        const logo = formData.get("storeLogo") as File | null;
        const banner = formData.get("storeBanner") as File | null;

        for (const [f, label] of [[logo, "Store Logo"], [banner, "Store Banner"]] as const) {
          if (f && f.size > 0) {
            const val = validateOnboardingFile(f, { imagesOnly: true, maxSizeMb: 4.5 });
            if (!val.isValid) {
              return NextResponse.json({ success: false, error: `${label}: ${val.error}` }, { status: 400 });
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
          });
        }
        if (banner && banner.size > 0) {
          storeData.banner = await uploadPublicFile({
            folder: "onboarding/store",
            ext: path.extname(banner.name) || ".jpg",
            contentType: banner.type || "image/jpeg",
            buffer: Buffer.from(await banner.arrayBuffer()),
            prefix: "store-banner",
          });
        }
      }

      const suggestionCountRaw = formData ? formData.get("suggestionCount") : jsonBody.data?.suggestionCount;
      const suggestionCount = parseInt(suggestionCountRaw as string) || 0;

      for (let i = 0; i < suggestionCount; i++) {
        const suggestedId = formData ? formData.get(`suggestion_id_${i}`) as string : jsonBody.data[`suggestion_id_${i}`];
        const suggestedName = formData ? formData.get(`suggestion_name_${i}`) as string : jsonBody.data[`suggestion_name_${i}`];
        const suggestedDesc = formData ? formData.get(`suggestion_description_${i}`) as string : jsonBody.data[`suggestion_description_${i}`];

        if (suggestedName || suggestedId) {
          let existing = null;
          if (suggestedId) {
            existing = await prisma.category.findUnique({ where: { id: suggestedId } });
          }

          if (!existing && suggestedName) {
            existing = await prisma.category.findFirst({
              where: {
                OR: [
                  { name: { equals: suggestedName, mode: 'insensitive' } },
                  { slug: generateSlug(suggestedName) }
                ]
              }
            });
          }

          if (existing) {
            if (existing.isActive === false) {
              let imageUrl = existing.image;
              let mobileIconUrl = existing.mobileIcon;

              if (formData) {
                const img = formData.get(`suggestion_image_${i}`) as File | null;
                const icon = formData.get(`suggestion_mobile_icon_${i}`) as File | null;
                if (img && img.size > 0) {
                  imageUrl = await uploadPublicFile({
                    folder: "categories",
                    ext: path.extname(img.name) || ".jpg",
                    contentType: img.type || "image/jpeg",
                    buffer: Buffer.from(await img.arrayBuffer()),
                    prefix: "category",
                  });
                }
                if (icon && icon.size > 0) {
                  mobileIconUrl = await uploadPublicFile({
                    folder: "categories",
                    ext: path.extname(icon.name) || ".png",
                    contentType: icon.type || "image/png",
                    buffer: Buffer.from(await icon.arrayBuffer()),
                    prefix: "mobile",
                  });
                }
              } else if (jsonBody?.data) {
                imageUrl = jsonBody.data[`suggestion_image_${i}`] || imageUrl;
                mobileIconUrl = jsonBody.data[`suggestion_mobile_icon_${i}`] || mobileIconUrl;
              }

              await prisma.category.update({
                where: { id: existing.id },
                data: {
                  name: suggestedName || existing.name,
                  slug: suggestedName ? generateSlug(suggestedName) : existing.slug,
                  description: suggestedDesc ?? existing.description,
                  image: imageUrl || existing.image,
                  mobileIcon: mobileIconUrl || existing.mobileIcon,
                }
              });
            }
            if (!categoryIds.includes(existing.id)) {
              categoryIds.push(existing.id);
            }
          } else {
            let imageUrl = "";
            let mobileIconUrl = "";

            if (formData) {
              const img = formData.get(`suggestion_image_${i}`) as File | null;
              const icon = formData.get(`suggestion_mobile_icon_${i}`) as File | null;
              if (img && img.size > 0) {
                imageUrl = await uploadPublicFile({
                  folder: "categories",
                  ext: path.extname(img.name) || ".jpg",
                  contentType: img.type || "image/jpeg",
                  buffer: Buffer.from(await img.arrayBuffer()),
                  prefix: "category",
                });
              }
              if (icon && icon.size > 0) {
                mobileIconUrl = await uploadPublicFile({
                  folder: "categories",
                  ext: path.extname(icon.name) || ".png",
                  contentType: icon.type || "image/png",
                  buffer: Buffer.from(await icon.arrayBuffer()),
                  prefix: "mobile",
                });
              }
            } else if (jsonBody?.data) {
              imageUrl = jsonBody.data[`suggestion_image_${i}`] || "";
              mobileIconUrl = jsonBody.data[`suggestion_mobile_icon_${i}`] || "";
            }

            let slug = generateSlug(suggestedName);
            const slugExists = await prisma.category.findUnique({ where: { slug } });
            if (slugExists) {
              slug = `${slug}-${Date.now()}`;
            }

            const newCat = await prisma.category.create({
              data: {
                name: suggestedName,
                slug,
                description: suggestedDesc,
                image: imageUrl || null,
                mobileIcon: mobileIconUrl || null,
                isActive: false,
                isFeatured: false,
              }
            });
            categoryIds.push(newCat.id);
          }
        }
      }

      const finalLogo = storeData.logo || seller.store?.logo;
      const finalBanner = storeData.banner || seller.store?.banner;

      if (!finalLogo) {
        return NextResponse.json({ success: false, error: "Store Logo is mandatory." }, { status: 400 });
      }

      if (!categoryIds || categoryIds.length === 0) {
        return NextResponse.json({ success: false, error: "Please select at least one product category." }, { status: 400 });
      }

      storeData.logo = finalLogo;
      storeData.banner = finalBanner;

      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          onboardingStep: Math.max(seller.onboardingStep, 6), // Move to agreement
          selectedCategories: {
            set: categoryIds.map((id: string) => ({ id })),
          },
          store: {
            upsert: {
              create: { ...storeData },
              update: { ...storeData },
            },
          },
        },
      });
    }

    else if (mobileStep === 5) {
      // Step 5: Agreement & Completion
      const rawHearAboutUs = formData ? (formData.get("hearAboutUs") as string) : ((jsonBody?.data?.hearAboutUs ?? jsonBody?.hearAboutUs) as string);
      const rawHearAboutUsOther = formData ? (formData.get("hearAboutUsOther") as string) : ((jsonBody?.data?.hearAboutUsOther ?? jsonBody?.hearAboutUsOther) as string);

      if (!rawHearAboutUs || !rawHearAboutUs.trim()) {
        return NextResponse.json({ success: false, error: "Please select how you heard about us." }, { status: 400 });
      }
      if (rawHearAboutUs.trim() === "Other" && (!rawHearAboutUsOther || !rawHearAboutUsOther.trim())) {
        return NextResponse.json({ success: false, error: "Please specify where you heard about our platform." }, { status: 400 });
      }

      const agreementData = formData ? {
        agreedToTerms: formData.get("agreedToTerms") === "true",
        agreedToCommission: formData.get("agreedToCommission") === "true",
        agreedToReturnPolicy: formData.get("agreedToReturnPolicy") === "true",
        agreedToPrivacy: formData.get("agreedToPrivacy") === "true",
        hearAboutUs: formatHearAboutUs(rawHearAboutUs, rawHearAboutUsOther),
      } : {
        agreedToTerms: !!jsonBody?.data?.agreedToTerms,
        agreedToCommission: !!jsonBody?.data?.agreedToCommission,
        agreedToReturnPolicy: !!jsonBody?.data?.agreedToReturnPolicy,
        agreedToPrivacy: !!jsonBody?.data?.agreedToPrivacy,
        hearAboutUs: formatHearAboutUs(rawHearAboutUs, rawHearAboutUsOther),
      };

      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          agreement: {
            upsert: {
              create: { ...agreementData },
              update: { ...agreementData },
            },
          },
        },
      });

      // Strict validation before marking complete
      const verifySeller = await prisma.seller.findUnique({
        where: { id: seller.id },
        include: { businessInfo: true, kyc: true, bankDetails: true, agreement: true, store: true, user: true } as any,
      });
      const docEval = evaluateSellerDocuments(verifySeller, "PRODUCT");
      if (!docEval.isComplete) {
        return NextResponse.json({
          success: false,
          error: `Cannot complete onboarding: Missing required documents: ${docEval.missingDocuments.join(", ")}`,
        }, { status: 400 });
      }

      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          onboardingCompleted: true,
          onboardingStep: 6, // Final completed state in DB
          status: "PENDING", // Reset to pending for admin review
          adminFeedback: null, // Clear old correction feedback
        },
      });
    }

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.PARTNER,
      actorRole: UserRole.SELLER_PRODUCT,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorPhone: user.phone,
      partnerSector: "PRODUCT",
      partnerId: seller.id,
      partnerDisplayName: seller.store?.name || seller.businessInfo?.businessName || user.name,
      channel: ActivityChannel.MOBILE_APP,
      category: ActivityCategory.ONBOARDING,
      action: mobileStep === 5 ? "PARTNER_ONBOARDING_COMPLETED" : "ONBOARDING_STEP_SAVED",
      status: mobileStep === 5 ? ActivityStatus.SUCCESS : ActivityStatus.INFO,
      entityType: "SELLER",
      entityId: seller.id,
      entityRef: seller.store?.name || seller.id,
      summary:
        mobileStep === 5
          ? `Mobile Product Seller ${seller.store?.name || user.name || seller.id} completed onboarding`
          : `Mobile Product Seller ${seller.store?.name || user.name || seller.id} saved onboarding step ${mobileStep}`,
      details: { mobileStep, onboardingCompleted: mobileStep === 5 },
    });

    return NextResponse.json({
      success: true,
      message: `Step ${mobileStep} saved successfully`,
      data: {
        nextStep: mobileStep < 5 ? mobileStep + 1 : null,
        onboardingCompleted: (mobileStep === 5),
      },
    });

  } catch (error: any) {
    console.error("Mobile product seller onboarding error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "Failed to save onboarding step" },
      { status: 500 }
    );
  }
}
