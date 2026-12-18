import { NextRequest, NextResponse } from "next/server"
import { getMobileRiderAuth } from "@/app/mobileapi/_helpers/rider-auth"
import { prisma } from "@/lib/prisma"
import { validateAndCheckUniqueSettingsPhone } from "@/lib/phone-otp-lookup"
import { validateAndFormatPaymentDetails } from "@/lib/payment-details-helper"
import {
  authorizePartnerPaymentUpdate,
  getPartnerPaymentLockState,
  isRiderAccepted,
} from "@/lib/payment-lock"
import { finalizePartnerPaymentUnlock } from "@/lib/payment-request-service"
import { PaymentPartnerType } from "@prisma/client"

// GET /mobileapi/rider/profile — Fetch authenticated rider profile
export async function GET(request: NextRequest) {
  try {
    const authResult = await getMobileRiderAuth(request)
    if (!authResult.ok) {
      const statusCode = authResult.error === "suspended" ? 403 : 401
      const errorMessage =
        authResult.error === "suspended"
          ? "Your rider account has been suspended. Please contact support."
          : "Unauthorized: Invalid or expired mobile session."
      return NextResponse.json({ success: false, error: errorMessage }, { status: statusCode })
    }

    const { user, rider } = authResult
    const vehicleTypeResult = (rider?.vehicleTypes as string[])?.[0] || "2_WHEELER"

    const paymentLock = rider
      ? await getPartnerPaymentLockState(
          PaymentPartnerType.RIDER,
          rider.id,
          isRiderAccepted(rider)
        )
      : null

    return NextResponse.json({
      success: true,
      data: {
        user,
        rider: rider ? {
          ...rider,
          vehicleType: vehicleTypeResult,
        } : null,
        paymentLock,
        isSalaryBased: true,
        hidePaymentSection: true,
        requiresBankSanction: false,
      },
    })
  } catch (error) {
    console.error("Mobile rider profile GET error:", error)
    return NextResponse.json(
      { success: false, error: "Failed to load rider profile." },
      { status: 500 }
    )
  }
}

// PATCH /mobileapi/rider/profile — Update basic profile fields
export async function PATCH(request: NextRequest) {
  try {
    const authResult = await getMobileRiderAuth(request)
    if (!authResult.ok) {
      const statusCode = authResult.error === "suspended" ? 403 : 401
      const errorMessage =
        authResult.error === "suspended"
          ? "Your rider account has been suspended. Please contact support."
          : "Unauthorized: Invalid or expired mobile session."
      return NextResponse.json({ success: false, error: errorMessage }, { status: statusCode })
    }

    const userId = authResult.userId
    const body = await request.json().catch(() => ({}))
    const {
      name,
      email,
      phone,
      phoneCountryCode,
      profileImage,
      vehicleType,
      vehicleTypes,
      vehicleName,
      vehicleNumber,
      drivingLicenseNo,
      selectedZones,
      selectedLocations,
      isOnline,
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

    const userUpdates: {
      name?: string
      email?: string | null
      phone?: string | null
      phoneCountryCode?: string | null
      image?: string | null
    } = {}

    if (email !== undefined) {
      const trimmedEmail = typeof email === "string" ? email.trim().toLowerCase() : ""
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
        userUpdates.email = trimmedEmail
      } else {
        userUpdates.email = null
      }
    }

    if (name !== undefined) userUpdates.name = String(name).trim()
    const hasPhoneInput = phone !== undefined && String(phone || "").trim().length > 0
    const hasCcInput = phoneCountryCode !== undefined && String(phoneCountryCode || "").trim().length > 0
    if (hasPhoneInput || (phone === undefined && hasCcInput)) {
      const phoneRes = await validateAndCheckUniqueSettingsPhone({
        phoneInput: phone !== undefined ? String(phone || "") : undefined,
        countryCodeInput: phoneCountryCode !== undefined ? String(phoneCountryCode || "") : undefined,
        currentPhone: authResult.user.phone,
        currentCountryCode: authResult.user.phoneCountryCode,
        excludeUserId: userId,
      })
      if (!phoneRes.ok) {
        return NextResponse.json({ success: false, error: phoneRes.error }, { status: phoneRes.status })
      }
      userUpdates.phone = phoneRes.phone
      userUpdates.phoneCountryCode = phoneRes.phoneCountryCode
    } else if (phone !== undefined) {
      userUpdates.phone = null
      if (phoneCountryCode !== undefined) {
        userUpdates.phoneCountryCode = null
      }
    }
    const finalEmail = userUpdates.email !== undefined ? userUpdates.email : authResult.user.email
    const finalPhone = userUpdates.phone !== undefined ? userUpdates.phone : authResult.user.phone
    if (!finalEmail && !finalPhone) {
      return NextResponse.json(
        { success: false, error: "You must keep either an email address or a phone number on your account." },
        { status: 400 }
      )
    }
    if (profileImage !== undefined) userUpdates.image = profileImage || null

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

    let activePaymentUnlockId: string | null = null
    let shouldApplyPaymentUpdate = hasPaymentField
    let parsedPaymentToSave: any = null

    if (hasPaymentField) {
      const parsedPayment = validateAndFormatPaymentDetails(
        {
          paymentOption: paymentOption ?? authResult.rider?.paymentOption ?? "Bank",
          bankName: bankName !== undefined ? bankName : authResult.rider?.bankName,
          accountHolderName: accountHolderName !== undefined ? accountHolderName : authResult.rider?.accountHolderName,
          accountNumber: accountNumber !== undefined ? accountNumber : authResult.rider?.accountNumber,
          bbanNumber: bbanNumber !== undefined ? bbanNumber : authResult.rider?.bbanNumber,
          branchName: branchName !== undefined ? branchName : authResult.rider?.branchName,
          bankAddress: bankAddress !== undefined ? bankAddress : authResult.rider?.bankAddress,
          mobileNumber: mobileNumber !== undefined ? mobileNumber : authResult.rider?.mobileNumber,
          agentNumber: agentNumber !== undefined ? agentNumber : authResult.rider?.agentNumber,
        },
        { requireFields: false }
      ).data

      const paymentGuard = await authorizePartnerPaymentUpdate({
        partnerType: PaymentPartnerType.RIDER,
        partnerId: authResult.rider.id,
        isAccepted: isRiderAccepted(authResult.rider),
        existingDetails: authResult.rider,
        incomingDetails: parsedPayment,
        strictSectionSave: false,
      })
      if (paymentGuard.action === "BLOCK") {
        return NextResponse.json({ success: false, error: paymentGuard.error }, { status: 403 })
      }
      if (paymentGuard.action === "SKIP_UNCHANGED") {
        shouldApplyPaymentUpdate = false
      } else {
        activePaymentUnlockId = paymentGuard.activeRequestId
        parsedPaymentToSave = parsedPayment
      }
    }

    if (Object.keys(userUpdates).length > 0) {
      await prisma.user.update({
        where: { id: userId },
        data: userUpdates,
      })
    }

    const riderUpdates: any = {}
    if (isOnline !== undefined) {
      riderUpdates.isOnline = Boolean(isOnline)
      riderUpdates.lastLocationUpdate = new Date()
    }
    if (vehicleType !== undefined) {
      riderUpdates.vehicleTypes = [String(vehicleType).trim()]
    } else if (vehicleTypes !== undefined) {
      riderUpdates.vehicleTypes = Array.isArray(vehicleTypes) ? vehicleTypes.slice(0, 1) : [String(vehicleTypes)]
    }
    if (vehicleName !== undefined) riderUpdates.vehicleName = vehicleName ? String(vehicleName).trim() : null
    if (vehicleNumber !== undefined) riderUpdates.vehicleNumber = vehicleNumber ? String(vehicleNumber).trim() : null
    if (drivingLicenseNo !== undefined) riderUpdates.drivingLicenseNo = drivingLicenseNo ? String(drivingLicenseNo).trim() : null
    if (profileImage !== undefined) riderUpdates.profileImage = profileImage || null
    if (selectedZones !== undefined) riderUpdates.selectedZones = selectedZones
    if (selectedLocations !== undefined) riderUpdates.selectedLocations = selectedLocations

    if (shouldApplyPaymentUpdate && parsedPaymentToSave) {
      riderUpdates.paymentOption = parsedPaymentToSave.paymentOption
      riderUpdates.preferredPayoutMethod = parsedPaymentToSave.preferredPayoutMethod
      riderUpdates.bankName = parsedPaymentToSave.bankName
      riderUpdates.bankAddress = parsedPaymentToSave.bankAddress
      riderUpdates.accountHolderName = parsedPaymentToSave.accountHolderName
      riderUpdates.accountNumber = parsedPaymentToSave.accountNumber
      riderUpdates.bbanNumber = parsedPaymentToSave.bbanNumber
      riderUpdates.branchName = parsedPaymentToSave.branchName
      riderUpdates.mobileMoneyOption = parsedPaymentToSave.mobileMoneyOption
      riderUpdates.mobileNumber = parsedPaymentToSave.mobileNumber
      riderUpdates.agentNumber = parsedPaymentToSave.agentNumber
    }

    const updatedRider = await prisma.rider.update({
      where: { userId },
      data: riderUpdates,
    })

    if (shouldApplyPaymentUpdate && activePaymentUnlockId && parsedPaymentToSave) {
      await finalizePartnerPaymentUnlock(activePaymentUnlockId, parsedPaymentToSave)
    }

    const updatedVehicleType = (updatedRider.vehicleTypes as string[])?.[0] || "2_WHEELER"

    return NextResponse.json({
      success: true,
      message: "Profile updated successfully.",
      data: {
        rider: {
          ...updatedRider,
          vehicleType: updatedVehicleType,
        },
        isSalaryBased: true,
        hidePaymentSection: true,
        requiresBankSanction: false,
      },
    })
  } catch (error) {
    console.error("Mobile rider profile PATCH error:", error)
    return NextResponse.json(
      { success: false, error: "Failed to update rider profile." },
      { status: 500 }
    )
  }
}
