import { PaymentChangeRequestStatus, PaymentPartnerType, Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { validateAndFormatPaymentDetails, type ParsedPaymentDetails } from "@/lib/payment-details-helper"

type PrismaClientLike = typeof prisma | Prisma.TransactionClient

export interface PaymentSnapshot {
  paymentOption: string | null
  preferredPayoutMethod: string | null
  mobileMoneyOption: string | null
  mobileNumber: string | null
  agentNumber: string | null
  bankName: string | null
  bankAddress: string | null
  accountHolderName: string | null
  accountNumber: string | null
  bbanNumber: string | null
  branchName: string | null
  passbookUrl: string | null
  bankLetterUrl: string | null
}

export interface PartnerPaymentLockState {
  isAccepted: boolean
  isLocked: boolean
  lockStatus: "EDITABLE" | "LOCKED" | "PENDING_REQUEST" | "UNLOCKED"
  activeRequestId: string | null
  unlockExpiresAt: string | null
  pendingRequest: {
    id: string
    reason: string
    createdAt: string
  } | null
  lastRejectedRequest: {
    id: string
    adminNote: string | null
    reviewedAt: string | null
  } | null
  officialSupportEmail: string
}

export interface ResolvedPartnerContext {
  partnerType: PaymentPartnerType
  partnerId: string
  partnerName: string
  isAccepted: boolean
  currentSnapshot: PaymentSnapshot
  user: {
    id: string
    name: string | null
    email: string | null
    phone: string | null
    phoneCountryCode: string | null
    role: string
  }
}

export const PARTNER_TYPE_LABELS: Record<PaymentPartnerType, string> = {
  SELLER_PRODUCT: "Product Seller",
  SELLER_SERVICE: "Service Seller",
  SELLER_HOTEL: "Hotel Seller",
  SELLER_RESTAURANT: "Restaurant Seller",
  RIDER: "Delivery Rider",
}

export function getOfficialSupportEmail(): string {
  return (
    process.env.OFFICIAL_SUPPORT_EMAIL?.trim() ||
    process.env.SUPPORT_EMAIL?.trim() ||
    process.env.SENDGRID_FROM_EMAIL?.trim() ||
    "support@meeemsl.com"
  )
}

function cleanStr(val: unknown): string | null {
  if (typeof val !== "string") return null
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function extractPaymentSnapshot(source: any): PaymentSnapshot {
  if (!source) {
    return {
      paymentOption: null,
      preferredPayoutMethod: null,
      mobileMoneyOption: null,
      mobileNumber: null,
      agentNumber: null,
      bankName: null,
      bankAddress: null,
      accountHolderName: null,
      accountNumber: null,
      bbanNumber: null,
      branchName: null,
      passbookUrl: null,
      bankLetterUrl: null,
    }
  }
  return {
    paymentOption: cleanStr(source.paymentOption),
    preferredPayoutMethod: cleanStr(source.preferredPayoutMethod),
    mobileMoneyOption: cleanStr(source.mobileMoneyOption),
    mobileNumber: cleanStr(source.mobileNumber),
    agentNumber: cleanStr(source.agentNumber),
    bankName: cleanStr(source.bankName),
    bankAddress: cleanStr(source.bankAddress),
    accountHolderName: cleanStr(source.accountHolderName),
    accountNumber: cleanStr(source.accountNumber),
    bbanNumber: cleanStr(source.bbanNumber),
    branchName: cleanStr(source.branchName),
    passbookUrl: cleanStr(source.passbookUrl),
    bankLetterUrl: cleanStr(source.bankLetterUrl),
  }
}

export function formatPaymentSnapshotSummary(snapshot: PaymentSnapshot | null | undefined): string {
  if (!snapshot) return "Not configured"
  const opt = snapshot.paymentOption || snapshot.preferredPayoutMethod || "Not set"
  if (opt === "Orange Money" || opt === "AfriMoney" || snapshot.mobileMoneyOption) {
    const parts = [opt]
    if (snapshot.mobileNumber) parts.push(`Mobile: ${snapshot.mobileNumber}`)
    if (snapshot.agentNumber) parts.push(`Agent #: ${snapshot.agentNumber}`)
    return parts.join(" | ")
  }
  const parts = [opt]
  if (snapshot.bankName) parts.push(snapshot.bankName)
  if (snapshot.accountHolderName) parts.push(snapshot.accountHolderName)
  if (snapshot.accountNumber) parts.push(`Acc: ${snapshot.accountNumber}`)
  else if (snapshot.bbanNumber) parts.push(`BBAN: ${snapshot.bbanNumber}`)
  return parts.join(" | ")
}

export function arePaymentDetailsChanged(
  existingSource: any,
  incomingSource: any
): boolean {
  const existing = extractPaymentSnapshot(existingSource)
  const incoming = extractPaymentSnapshot(incomingSource)

  const keysToCompare: (keyof PaymentSnapshot)[] = [
    "paymentOption",
    "mobileNumber",
    "agentNumber",
    "bankName",
    "bankAddress",
    "accountHolderName",
    "accountNumber",
    "bbanNumber",
    "branchName",
    "passbookUrl",
    "bankLetterUrl",
  ]

  return keysToCompare.some((key) => (existing[key] ?? null) !== (incoming[key] ?? null))
}

export function isSellerAccepted(seller: { isApproved?: boolean | null; status?: string | null } | null | undefined): boolean {
  if (!seller) return false
  return Boolean(seller.isApproved) || seller.status === "APPROVED"
}

export function isRiderAccepted(rider: { status?: string | null } | null | undefined): boolean {
  if (!rider) return false
  return rider.status === "APPROVED"
}

export async function getPartnerPaymentLockState(
  partnerType: PaymentPartnerType,
  partnerId: string,
  isAccepted: boolean,
  db: PrismaClientLike = prisma
): Promise<PartnerPaymentLockState> {
  const officialSupportEmail = getOfficialSupportEmail()

  // Riders operate on company salary (internal cash), so payment/bank lock is disabled for riders.
  if (!isAccepted || !partnerId || partnerType === PaymentPartnerType.RIDER) {
    return {
      isAccepted: Boolean(isAccepted),
      isLocked: false,
      lockStatus: "EDITABLE",
      activeRequestId: null,
      unlockExpiresAt: null,
      pendingRequest: null,
      lastRejectedRequest: null,
      officialSupportEmail,
    }
  }

  const now = new Date()

  // Expire stale approved unlock windows automatically
  await db.paymentChangeRequest.updateMany({
    where: {
      partnerType,
      partnerId,
      status: PaymentChangeRequestStatus.APPROVED,
      unlockExpiresAt: { lt: now },
    },
    data: {
      status: PaymentChangeRequestStatus.EXPIRED,
    },
  })

  const [activeApproved, pending, lastRejected] = await Promise.all([
    db.paymentChangeRequest.findFirst({
      where: {
        partnerType,
        partnerId,
        status: PaymentChangeRequestStatus.APPROVED,
        OR: [{ unlockExpiresAt: null }, { unlockExpiresAt: { gte: now } }],
      },
      orderBy: { reviewedAt: "desc" },
    }),
    db.paymentChangeRequest.findFirst({
      where: {
        partnerType,
        partnerId,
        status: PaymentChangeRequestStatus.PENDING,
      },
      orderBy: { createdAt: "desc" },
    }),
    db.paymentChangeRequest.findFirst({
      where: {
        partnerType,
        partnerId,
        status: PaymentChangeRequestStatus.REJECTED,
      },
      orderBy: { reviewedAt: "desc" },
    }),
  ])

  if (activeApproved) {
    return {
      isAccepted: true,
      isLocked: false,
      lockStatus: "UNLOCKED",
      activeRequestId: activeApproved.id,
      unlockExpiresAt: activeApproved.unlockExpiresAt ? activeApproved.unlockExpiresAt.toISOString() : null,
      pendingRequest: null,
      lastRejectedRequest: null,
      officialSupportEmail,
    }
  }

  if (pending) {
    return {
      isAccepted: true,
      isLocked: true,
      lockStatus: "PENDING_REQUEST",
      activeRequestId: null,
      unlockExpiresAt: null,
      pendingRequest: {
        id: pending.id,
        reason: pending.reason,
        createdAt: pending.createdAt.toISOString(),
      },
      lastRejectedRequest: null,
      officialSupportEmail,
    }
  }

  return {
    isAccepted: true,
    isLocked: true,
    lockStatus: "LOCKED",
    activeRequestId: null,
    unlockExpiresAt: null,
    pendingRequest: null,
    lastRejectedRequest: lastRejected
      ? {
          id: lastRejected.id,
          adminNote: lastRejected.adminNote,
          reviewedAt: lastRejected.reviewedAt ? lastRejected.reviewedAt.toISOString() : null,
        }
      : null,
    officialSupportEmail,
  }
}

export async function authorizePartnerPaymentUpdate({
  partnerType,
  partnerId,
  isAccepted,
  existingDetails,
  incomingDetails,
  strictSectionSave = false,
}: {
  partnerType: PaymentPartnerType
  partnerId: string
  isAccepted: boolean
  existingDetails: any
  incomingDetails?: any
  strictSectionSave?: boolean
}): Promise<
  | { action: "ALLOW"; lockState: PartnerPaymentLockState; activeRequestId: string | null }
  | { action: "SKIP_UNCHANGED"; lockState: PartnerPaymentLockState; activeRequestId: null }
  | { action: "BLOCK"; lockState: PartnerPaymentLockState; error: string }
> {
  const lockState = await getPartnerPaymentLockState(partnerType, partnerId, isAccepted)

  // Once accepted, preserve both locked state and active one-time unlock windows
  // when unrelated multi-section saves resubmit unchanged payment details.
  if (
    lockState.lockStatus !== "EDITABLE" &&
    !strictSectionSave &&
    incomingDetails !== undefined &&
    !arePaymentDetailsChanged(existingDetails, incomingDetails)
  ) {
    return {
      action: "SKIP_UNCHANGED",
      lockState,
      activeRequestId: null,
    }
  }

  if (!lockState.isLocked) {
    return {
      action: "ALLOW",
      lockState,
      activeRequestId: lockState.activeRequestId,
    }
  }

  const error =
    lockState.lockStatus === "PENDING_REQUEST"
      ? "Your payment details are locked while your change request is pending Admin confirmation."
      : "Payment & bank details are locked once your partner account is approved. Please submit an official change request from Settings and wait for Admin confirmation."

  return {
    action: "BLOCK",
    lockState,
    error,
  }
}

export async function preflightSellerBankUpdate({
  partnerType,
  partnerId,
  isAccepted,
  existingDetails,
  rawBankInput,
  hasNewBankFiles = false,
  strictSectionSave = false,
  requireFields = false,
}: {
  partnerType: PaymentPartnerType
  partnerId: string
  isAccepted: boolean
  existingDetails: any
  rawBankInput: any
  hasNewBankFiles?: boolean
  strictSectionSave?: boolean
  requireFields?: boolean
}): Promise<
  | { ok: false; status: 400 | 403; error: string }
  | {
      ok: true
      action: "ALLOW" | "SKIP_UNCHANGED"
      activeRequestId: string | null
      bankData: ParsedPaymentDetails
    }
> {
  const { data: bankData, error: valErr } = validateAndFormatPaymentDetails(rawBankInput, {
    requireFields,
  })
  if (valErr) {
    return { ok: false, status: 400, error: valErr }
  }

  const guard = await authorizePartnerPaymentUpdate({
    partnerType,
    partnerId,
    isAccepted,
    existingDetails,
    incomingDetails: hasNewBankFiles ? { ...bankData, __newFiles: true } : bankData,
    strictSectionSave,
  })
  if (guard.action === "BLOCK") {
    return { ok: false, status: 403, error: guard.error }
  }

  return {
    ok: true,
    action: guard.action,
    activeRequestId: guard.activeRequestId,
    bankData,
  }
}

export function extractSectionBankPreflightInput({
  fd,
  body,
  existingDetails,
}: {
  fd: FormData | null
  body?: any
  existingDetails: any
}) {
  const bankObj = body?.bankDetails || body?.bank || {}
  const getVal = (key: string): any => (fd ? fd.get(key) : (body?.[key] ?? body?.data?.[key]))
  const getBank = (k: string) => (fd ? (fd.get(k) as string | null) : (bankObj[k] ?? getVal(k)))
  const passbookFile = fd ? ((fd.get("passbook") || fd.get("bankPassbook")) as File | null) : null
  const bankLetterFile = fd ? (fd.get("bankLetter") as File | null) : null
  const passbookUrl = fd
    ? (fd.has("passbookUrl") ? (fd.get("passbookUrl") as string) : (existingDetails?.passbookUrl || null))
    : (getBank("passbookUrl") !== undefined ? getBank("passbookUrl") : (existingDetails?.passbookUrl || null))
  const bankLetterUrl = fd
    ? (fd.has("bankLetterUrl") ? (fd.get("bankLetterUrl") as string) : (existingDetails?.bankLetterUrl || null))
    : (getBank("bankLetterUrl") !== undefined ? getBank("bankLetterUrl") : (existingDetails?.bankLetterUrl || null))
  const hasNewBankFiles = Boolean(
    (passbookFile && passbookFile.size > 0) || (bankLetterFile && bankLetterFile.size > 0)
  )

  return {
    passbookFile,
    bankLetterFile,
    hasNewBankFiles,
    rawBankInput: {
      paymentOption: getBank("paymentOption"),
      mobileNumber: getBank("mobileNumber"),
      agentNumber: getBank("agentNumber"),
      bankName: getBank("bankName"),
      bankAddress: getBank("bankAddress"),
      accountHolderName: getBank("accountHolderName"),
      accountNumber: getBank("accountNumber"),
      bbanNumber: getBank("bbanNumber"),
      branchName: getBank("branchName"),
      mobileMoneyOption: getBank("mobileMoneyOption"),
      preferredPayoutMethod: getBank("preferredPayoutMethod"),
      passbookUrl,
      bankLetterUrl,
    },
  }
}

export async function completePartnerPaymentUnlock(
  requestId: string | null | undefined,
  newDetailsSource: any
) {
  if (!requestId) return null
  const updated = await prisma.paymentChangeRequest.updateMany({
    where: {
      id: requestId,
      status: PaymentChangeRequestStatus.APPROVED,
    },
    data: {
      status: PaymentChangeRequestStatus.COMPLETED,
      completedAt: new Date(),
      newSnapshot: extractPaymentSnapshot(newDetailsSource) as any,
    },
  })
  if (updated.count === 0) return null
  return prisma.paymentChangeRequest.findUnique({ where: { id: requestId } })
}

export async function resolvePartnerContextByUserId(
  userId: string,
  preferredType?: PaymentPartnerType | null
): Promise<ResolvedPartnerContext | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      phoneCountryCode: true,
      role: true,
      seller: {
        include: {
          store: { select: { name: true } },
          businessInfo: { select: { businessName: true } },
          bankDetails: true,
        },
      },
      hotelSeller: {
        include: {
          businessInfo: { select: { businessName: true } },
          bankDetails: true,
        },
      },
      restaurantSeller: {
        include: {
          businessInfo: { select: { businessName: true } },
          bankDetails: true,
        },
      },
      rider: true,
    },
  })

  if (!user) return null

  const targetType: PaymentPartnerType | null =
    preferredType ||
    (user.role === "SELLER_PRODUCT"
      ? PaymentPartnerType.SELLER_PRODUCT
      : user.role === "SELLER_SERVICE"
        ? PaymentPartnerType.SELLER_SERVICE
        : user.role === "SELLER_HOTEL"
          ? PaymentPartnerType.SELLER_HOTEL
          : user.role === "SELLER_RESTAURANT"
            ? PaymentPartnerType.SELLER_RESTAURANT
            : user.role === "RIDER"
              ? PaymentPartnerType.RIDER
              : null)

  if (!targetType) return null

  if (
    (targetType === PaymentPartnerType.SELLER_PRODUCT ||
      targetType === PaymentPartnerType.SELLER_SERVICE) &&
    user.seller
  ) {
    return {
      partnerType:
        user.seller.type === "SERVICE"
          ? PaymentPartnerType.SELLER_SERVICE
          : PaymentPartnerType.SELLER_PRODUCT,
      partnerId: user.seller.id,
      partnerName:
        user.seller.store?.name ||
        user.seller.businessInfo?.businessName ||
        user.name ||
        "Seller",
      isAccepted: isSellerAccepted(user.seller),
      currentSnapshot: extractPaymentSnapshot(user.seller.bankDetails),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        phoneCountryCode: user.phoneCountryCode,
        role: user.role,
      },
    }
  }

  if (targetType === PaymentPartnerType.SELLER_HOTEL && user.hotelSeller) {
    return {
      partnerType: PaymentPartnerType.SELLER_HOTEL,
      partnerId: user.hotelSeller.id,
      partnerName:
        user.hotelSeller.businessInfo?.businessName || user.name || "Hotel Seller",
      isAccepted: isSellerAccepted(user.hotelSeller),
      currentSnapshot: extractPaymentSnapshot(user.hotelSeller.bankDetails),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        phoneCountryCode: user.phoneCountryCode,
        role: user.role,
      },
    }
  }

  if (targetType === PaymentPartnerType.SELLER_RESTAURANT && user.restaurantSeller) {
    return {
      partnerType: PaymentPartnerType.SELLER_RESTAURANT,
      partnerId: user.restaurantSeller.id,
      partnerName:
        user.restaurantSeller.businessInfo?.businessName ||
        user.name ||
        "Restaurant Seller",
      isAccepted: isSellerAccepted(user.restaurantSeller),
      currentSnapshot: extractPaymentSnapshot(user.restaurantSeller.bankDetails),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        phoneCountryCode: user.phoneCountryCode,
        role: user.role,
      },
    }
  }

  if (targetType === PaymentPartnerType.RIDER && user.rider) {
    return {
      partnerType: PaymentPartnerType.RIDER,
      partnerId: user.rider.id,
      partnerName: user.name || "Delivery Rider",
      isAccepted: isRiderAccepted(user.rider),
      currentSnapshot: extractPaymentSnapshot(user.rider),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        phoneCountryCode: user.phoneCountryCode,
        role: user.role,
      },
    }
  }

  return null
}

export async function resolvePartnerContextById(
  partnerType: PaymentPartnerType,
  partnerId: string
): Promise<ResolvedPartnerContext | null> {
  if (
    partnerType === PaymentPartnerType.SELLER_PRODUCT ||
    partnerType === PaymentPartnerType.SELLER_SERVICE
  ) {
    const seller = await prisma.seller.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, role: true } },
        store: { select: { name: true } },
        businessInfo: { select: { businessName: true } },
        bankDetails: true,
      },
    })
    if (!seller?.user) return null
    return {
      partnerType:
        seller.type === "SERVICE"
          ? PaymentPartnerType.SELLER_SERVICE
          : PaymentPartnerType.SELLER_PRODUCT,
      partnerId: seller.id,
      partnerName:
        seller.store?.name || seller.businessInfo?.businessName || seller.user.name || "Seller",
      isAccepted: isSellerAccepted(seller),
      currentSnapshot: extractPaymentSnapshot(seller.bankDetails),
      user: seller.user,
    }
  }

  if (partnerType === PaymentPartnerType.SELLER_HOTEL) {
    const seller = await prisma.hotelSeller.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, role: true } },
        businessInfo: { select: { businessName: true } },
        bankDetails: true,
      },
    })
    if (!seller?.user) return null
    return {
      partnerType: PaymentPartnerType.SELLER_HOTEL,
      partnerId: seller.id,
      partnerName: seller.businessInfo?.businessName || seller.user.name || "Hotel Seller",
      isAccepted: isSellerAccepted(seller),
      currentSnapshot: extractPaymentSnapshot(seller.bankDetails),
      user: seller.user,
    }
  }

  if (partnerType === PaymentPartnerType.SELLER_RESTAURANT) {
    const seller = await prisma.restaurantSeller.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, role: true } },
        businessInfo: { select: { businessName: true } },
        bankDetails: true,
      },
    })
    if (!seller?.user) return null
    return {
      partnerType: PaymentPartnerType.SELLER_RESTAURANT,
      partnerId: seller.id,
      partnerName: seller.businessInfo?.businessName || seller.user.name || "Restaurant Seller",
      isAccepted: isSellerAccepted(seller),
      currentSnapshot: extractPaymentSnapshot(seller.bankDetails),
      user: seller.user,
    }
  }

  if (partnerType === PaymentPartnerType.RIDER) {
    const rider = await prisma.rider.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, phoneCountryCode: true, role: true } },
      },
    })
    if (!rider?.user) return null
    return {
      partnerType: PaymentPartnerType.RIDER,
      partnerId: rider.id,
      partnerName: rider.user.name || "Delivery Rider",
      isAccepted: isRiderAccepted(rider),
      currentSnapshot: extractPaymentSnapshot(rider),
      user: rider.user,
    }
  }

  return null
}

export function getPartnerSettingsHref(partnerType: PaymentPartnerType): string {
  switch (partnerType) {
    case PaymentPartnerType.SELLER_PRODUCT:
      return "/product-seller/settings#bank"
    case PaymentPartnerType.SELLER_SERVICE:
      return "/service-seller/settings#bank"
    case PaymentPartnerType.SELLER_HOTEL:
      return "/hotel-seller/settings#bank"
    case PaymentPartnerType.SELLER_RESTAURANT:
      return "/restaurant-seller/settings#bank"
    case PaymentPartnerType.RIDER:
      return "/riderapp/settings?tab=payout"
  }
}

export function getPartnerAdminDetailHref(
  partnerType: PaymentPartnerType,
  partnerId: string
): string {
  switch (partnerType) {
    case PaymentPartnerType.SELLER_PRODUCT:
    case PaymentPartnerType.SELLER_SERVICE:
      return `/admin/sellers/${partnerId}`
    case PaymentPartnerType.SELLER_HOTEL:
      return `/admin/hotel-sellers/${partnerId}`
    case PaymentPartnerType.SELLER_RESTAURANT:
      return `/admin/restaurant-sellers/${partnerId}`
    case PaymentPartnerType.RIDER:
      return `/admin/riders`
  }
}
