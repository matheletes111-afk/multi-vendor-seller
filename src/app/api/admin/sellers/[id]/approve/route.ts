import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import { notifySellerAccountStatus } from "@/lib/notifications"
import { PlanType } from "@prisma/client"
import { assignFreePlanOnApproval } from "@/lib/subscriptions"

import { validateProductOrServiceSellerApproval } from "@/lib/seller-approval-validation"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  
  if (!session?.user || !isAdmin(session.user)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 })
  }

  try {
    const { id } = await params

    const seller = await prisma.seller.findUnique({
      where: { id },
      include: {
        user: true,
        store: true,
        businessInfo: true,
        kyc: true,
        bankDetails: true,
        selectedCategories: true,
        selectedServiceCategories: true,
        agreement: true,
      }
    })

    if (!seller) {
      return NextResponse.json({ error: "Seller not found" }, { status: 404 })
    }

    const validation = validateProductOrServiceSellerApproval(seller)
    if (!validation.canApprove) {
      return NextResponse.json(
        {
          error: `Cannot approve seller: Onboarding is incomplete. ${validation.missingItems.join(". ")}`,
          missingItems: validation.missingItems,
        },
        { status: 400 }
      )
    }

    await prisma.seller.update({
      where: { id },
      data: { isApproved: true, onboardingCompleted: true, status: "APPROVED", isSuspended: false, adminFeedback: null },
    })

    // Assign initial 90-day Free Trial strictly on admin approval (idempotent)
    await assignFreePlanOnApproval(PlanType.PRODUCT_SERVICE, id).catch((err) => {
      console.error("[approve] Failed to assign free plan on approval:", err)
    })

    // ── Send Notification (Email + SMS + Mobile Push) ─────────────────────────
    try {
      await notifySellerAccountStatus({
        userId: seller.userId,
        name: seller.user?.name ?? "Seller",
        email: seller.user?.email,
        phone: seller.user?.phone,
        phoneCountryCode: seller.user?.phoneCountryCode,
        action: "APPROVE",
      })
    } catch (emailErr) {
      console.error("Failed to send seller approval notification:", emailErr)
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: "Failed to approve seller" }, { status: 500 })
  }
}

