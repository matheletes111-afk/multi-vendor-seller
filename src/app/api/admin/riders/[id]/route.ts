import { NextRequest, NextResponse } from "next/server"
import { ActivityActorGroup, ActivityCategory, ActivityChannel, ActivityStatus, UserRole } from "@prisma/client"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { scheduleActivityLog } from "@/lib/activity-logger"
import { isAdmin } from "@/lib/rbac"
import { validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"
import { sendRiderSuspensionEmail } from "@/lib/email"
import { resolveEffectiveZones } from "@/lib/location-zones"
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper"

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await context.params
    const user = await prisma.user.findFirst({
      where: {
        OR: [{ id }, { rider: { id } }],
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        phoneCountryCode: true,
        image: true,
        role: true,
        isEmailVerified: true,
        createdAt: true,
        updatedAt: true,
        rider: true,
      },
    })

    if (!user || !user.rider) {
      return NextResponse.json({ error: "Rider not found" }, { status: 404 })
    }

    const effectiveZones = resolveEffectiveZones(
      user.rider.selectedZones as string[],
      user.rider.selectedLocations as string[]
    )
    const riderData = {
      ...user.rider,
      selectedZones: effectiveZones,
    }

    return NextResponse.json({
      success: true,
      user: {
        ...user,
        rider: riderData,
      },
      rider: riderData,
    })
  } catch (error) {
    console.error("Admin GET single rider error:", error)
    return NextResponse.json({ error: "Failed to load rider details." }, { status: 500 })
  }
}

import bcrypt from "bcryptjs"
import { uploadPublicFile } from "@/lib/upload-public-file"

async function resolveDocUrl(
  val: string | null | undefined,
  folder: string,
  prefix: string
): Promise<string | null | undefined> {
  if (val === undefined) return undefined
  if (!val || val.trim() === "") return null
  const trimmed = val.trim()
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed
  }
  if (trimmed.startsWith("data:")) {
    const matches = trimmed.match(/^data:([A-Za-z0-9-+\/]+);base64,(.+)$/)
    if (matches && matches.length === 3) {
      const mimeType = matches[1]
      const buffer = Buffer.from(matches[2], "base64")
      const ext = mimeType.includes("pdf") ? ".pdf" : mimeType.includes("png") ? ".png" : mimeType.includes("webp") ? ".webp" : ".jpg"
      return await uploadPublicFile({
        folder,
        ext,
        contentType: mimeType,
        buffer,
        prefix,
      })
    }
  }
  return trimmed
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await context.params
    const body = await request.json()
    const {
      name,
      email,
      phone,
      phoneCountryCode,
      password,
      status,
      isSuspended,
      isApproved,
      onboardingCompleted,
      isFirstLogin,
      adminFeedback,
      adminNotes,
      selectedZones,
      selectedLocations,
      vehicleTypes,
      vehicleName,
      vehicleNumber,
      drivingLicenseNo,
      nationalIdDoc,
      drivingLicenseDoc,
      vehicleInsuranceDoc,
      profileImage,
      paymentOption,
      bankName,
      accountHolderName,
      accountNumber,
      bbanNumber,
      branchName,
      bankAddress,
      mobileNumber,
      agentNumber,
    } = body

    const user = await prisma.user.findFirst({
      where: {
        OR: [{ id }, { rider: { id } }],
      },
      include: { rider: true },
    })

    if (!user || !user.rider) {
      return NextResponse.json({ error: "Rider not found" }, { status: 404 })
    }

    // User updates
    const userUpdates: any = {}
    if (name !== undefined) userUpdates.name = name?.trim() || null
    if (email !== undefined && email.trim() !== "") {
      const cleanEmail = email.toLowerCase().trim()
      if (cleanEmail !== user.email) {
        const existingEmail = await prisma.user.findUnique({ where: { email: cleanEmail } })
        if (existingEmail) {
          return NextResponse.json({ error: "An account with this email already exists." }, { status: 400 })
        }
        userUpdates.email = cleanEmail
      }
    }
    if (password && typeof password === "string" && password.trim().length >= 6) {
      userUpdates.password = await bcrypt.hash(password.trim(), 10)
      userUpdates.verifyEmailOtp = null
    }
    if (phone !== undefined && phoneCountryCode !== undefined) {
      if (phone && phoneCountryCode) {
        const phoneValidation = validateRegistrationPhoneAndCountryCode(phone, phoneCountryCode)
        if (!phoneValidation.isValid) {
          return NextResponse.json(
            { error: phoneValidation.error || "Invalid mobile number or country code." },
            { status: 400 }
          )
        }
        userUpdates.phone = phoneValidation.cleanedPhone
        userUpdates.phoneCountryCode = phoneValidation.cleanedCountryCode
      } else {
        userUpdates.phone = phone || null
        userUpdates.phoneCountryCode = phoneCountryCode || null
      }
    }

    // Rider updates
    const riderUpdates: any = {}

    // Determine effective onboarding status after this update
    const willBeOnboarded =
      onboardingCompleted !== undefined
        ? Boolean(onboardingCompleted)
        : Boolean(user.rider.onboardingCompleted)

    // Validation: Admin cannot approve a rider if onboarding is not completed!
    if ((status === "APPROVED" || isApproved === true) && !willBeOnboarded) {
      return NextResponse.json(
        {
          error:
            "Cannot approve rider: Onboarding profile, vehicle details, and KYC documents must be fully completed first.",
        },
        { status: 400 }
      )
    }

    if (status !== undefined) {
      riderUpdates.status = status
      if (status === "APPROVED") {
        riderUpdates.isApproved = true
        riderUpdates.isSuspended = false
      } else if (status === "SUSPENDED") {
        riderUpdates.isSuspended = true
      } else if (status === "REJECTED") {
        riderUpdates.isApproved = false
      } else if (status === "PENDING") {
        riderUpdates.isApproved = false
      }
    }

    if (isSuspended !== undefined) riderUpdates.isSuspended = Boolean(isSuspended)
    if (isApproved !== undefined) riderUpdates.isApproved = Boolean(isApproved)
    if (onboardingCompleted !== undefined) {
      riderUpdates.onboardingCompleted = Boolean(onboardingCompleted)
      // If onboarding is explicitly marked false/incomplete, they can no longer be approved
      if (!onboardingCompleted) {
        riderUpdates.isApproved = false
        if (riderUpdates.status === "APPROVED" || user.rider.status === "APPROVED") {
          riderUpdates.status = "PENDING"
        }
      }
    }
    if (isFirstLogin !== undefined) riderUpdates.isFirstLogin = Boolean(isFirstLogin)
    if (adminFeedback !== undefined) riderUpdates.adminFeedback = adminFeedback
    if (adminNotes !== undefined) riderUpdates.adminNotes = adminNotes
    if (selectedLocations !== undefined) riderUpdates.selectedLocations = selectedLocations
    if (selectedZones !== undefined || selectedLocations !== undefined) {
      const finalLocs = selectedLocations !== undefined ? selectedLocations : (user.rider.selectedLocations as string[]) || []
      const finalZones = selectedZones !== undefined ? selectedZones : (user.rider.selectedZones as string[]) || []
      riderUpdates.selectedZones = resolveEffectiveZones(finalZones, finalLocs)
    }
    if (vehicleTypes !== undefined) riderUpdates.vehicleTypes = vehicleTypes
    if (vehicleName !== undefined) riderUpdates.vehicleName = vehicleName ? String(vehicleName).trim() : null
    if (vehicleNumber !== undefined) riderUpdates.vehicleNumber = vehicleNumber
    if (drivingLicenseNo !== undefined) riderUpdates.drivingLicenseNo = drivingLicenseNo

    // Document & Image Updates
    if (profileImage !== undefined) {
      const resolvedProfile = await resolveDocUrl(profileImage, "profile", `pfp-${user.id.slice(0, 8)}`)
      riderUpdates.profileImage = resolvedProfile
      userUpdates.image = resolvedProfile
    }
    if (nationalIdDoc !== undefined) {
      riderUpdates.nationalIdDoc = await resolveDocUrl(nationalIdDoc, "onboarding/kyc", `nid-${user.id.slice(0, 8)}`)
    }
    if (drivingLicenseDoc !== undefined) {
      riderUpdates.drivingLicenseDoc = await resolveDocUrl(drivingLicenseDoc, "onboarding/kyc", `dl-${user.id.slice(0, 8)}`)
    }
    if (vehicleInsuranceDoc !== undefined) {
      riderUpdates.vehicleInsuranceDoc = await resolveDocUrl(vehicleInsuranceDoc, "onboarding/kyc", `ins-${user.id.slice(0, 8)}`)
    }

    // Payment & Payout details update
    const hasPaymentField =
      paymentOption !== undefined ||
      bankName !== undefined ||
      accountHolderName !== undefined ||
      accountNumber !== undefined ||
      bbanNumber !== undefined ||
      branchName !== undefined ||
      bankAddress !== undefined ||
      mobileNumber !== undefined ||
      agentNumber !== undefined

    if (hasPaymentField) {
      const parsedPayment = validateAndFormatPaymentDetails(
        {
          paymentOption: paymentOption ?? user.rider.paymentOption ?? "Bank",
          bankName: bankName !== undefined ? bankName : user.rider.bankName,
          accountHolderName: accountHolderName !== undefined ? accountHolderName : user.rider.accountHolderName,
          accountNumber: accountNumber !== undefined ? accountNumber : user.rider.accountNumber,
          bbanNumber: bbanNumber !== undefined ? bbanNumber : user.rider.bbanNumber,
          branchName: branchName !== undefined ? branchName : user.rider.branchName,
          bankAddress: bankAddress !== undefined ? bankAddress : user.rider.bankAddress,
          mobileNumber: mobileNumber !== undefined ? mobileNumber : user.rider.mobileNumber,
          agentNumber: agentNumber !== undefined ? agentNumber : user.rider.agentNumber,
        },
        { requireFields: false }
      ).data

      riderUpdates.paymentOption = parsedPayment.paymentOption
      riderUpdates.preferredPayoutMethod = parsedPayment.preferredPayoutMethod
      riderUpdates.bankName = parsedPayment.bankName
      riderUpdates.bankAddress = parsedPayment.bankAddress
      riderUpdates.accountHolderName = parsedPayment.accountHolderName
      riderUpdates.accountNumber = parsedPayment.accountNumber
      riderUpdates.bbanNumber = parsedPayment.bbanNumber
      riderUpdates.branchName = parsedPayment.branchName
      riderUpdates.mobileMoneyOption = parsedPayment.mobileMoneyOption
      riderUpdates.mobileNumber = parsedPayment.mobileNumber
      riderUpdates.agentNumber = parsedPayment.agentNumber
    }

    if (Object.keys(userUpdates).length > 0) {
      await prisma.user.update({
        where: { id: user.id },
        data: userUpdates,
      })
    }

    const updatedRider = await prisma.rider.update({
      where: { userId: user.id },
      data: riderUpdates,
    })

    if (
      riderUpdates.isSuspended !== undefined &&
      riderUpdates.isSuspended !== user.rider.isSuspended &&
      (user.email || user.phone)
    ) {
      try {
        await sendRiderSuspensionEmail({
          to: user.email,
          toPhone: user.phone,
          phoneCountryCode: user.phoneCountryCode,
          name: user.name ?? "Delivery Rider",
          isSuspended: riderUpdates.isSuspended,
        })
      } catch (emailErr) {
        console.error("Failed to send rider suspension email:", emailErr)
      }
    }

    const actionLabel =
      riderUpdates.isSuspended === true && !user.rider.isSuspended
        ? "RIDER_SUSPENDED"
        : riderUpdates.isSuspended === false && user.rider.isSuspended
        ? "RIDER_UNSUSPENDED"
        : riderUpdates.isApproved === true && !user.rider.isApproved
        ? "RIDER_APPROVED"
        : riderUpdates.status && riderUpdates.status !== user.rider.status
        ? `RIDER_${String(riderUpdates.status).toUpperCase()}`
        : "RIDER_UPDATED_BY_ADMIN"

    scheduleActivityLog({
      request,
      actorGroup: ActivityActorGroup.ADMIN,
      actorRole: UserRole.ADMIN,
      actorUserId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      partnerSector: "RIDER",
      partnerId: updatedRider.id,
      partnerDisplayName: user.name || updatedRider.vehicleNumber || "Rider",
      channel: ActivityChannel.ADMIN_PANEL,
      category: ActivityCategory.ONBOARDING,
      action: actionLabel,
      status: ActivityStatus.SUCCESS,
      entityType: "RIDER",
      entityId: updatedRider.id,
      entityRef: user.name || updatedRider.vehicleNumber || updatedRider.id,
      summary: `Admin updated rider ${user.name || updatedRider.id} (${actionLabel})`,
      details: { status: updatedRider.status, isApproved: updatedRider.isApproved, isSuspended: updatedRider.isSuspended },
    })

    return NextResponse.json({
      success: true,
      message: "Rider updated successfully.",
      rider: updatedRider,
    })
  } catch (error) {
    console.error("Admin update rider error:", error)
    return NextResponse.json({ error: "Failed to update rider." }, { status: 500 })
  }
}

