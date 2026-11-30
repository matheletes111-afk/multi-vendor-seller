import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import { validateRestaurantSellerApproval } from "@/lib/seller-approval-validation"
import { notifySellerAccountStatus } from "@/lib/notifications"
import { PlanType } from "@prisma/client"
import { assignFreePlanOnApproval } from "@/lib/subscriptions"

/** 
 * POST /api/admin/restaurant-sellers/[id]/status
 * Handles approval, suspension, and rejection of restaurant sellers.
 */
export async function POST(
  request: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await props.params
    const { action, feedback } = await request.json()

    if (!id) {
      return NextResponse.json({ error: "ID is required" }, { status: 400 })
    }

    const seller = await prisma.restaurantSeller.findUnique({
      where: { id },
      include: {
        user: true,
        businessInfo: true,
        kyc: true,
        bankDetails: true,
        agreement: true,
      }
    })
    if (!seller) {
      return NextResponse.json({ error: "Seller not found" }, { status: 404 })
    }

    let updateData: any = { adminFeedback: feedback || null }

    if (action === "approve") {
      const validation = validateRestaurantSellerApproval(seller)
      if (!validation.canApprove) {
        return NextResponse.json(
          {
            error: `Cannot approve restaurant seller: Onboarding is incomplete. ${validation.missingItems.join(". ")}`,
            missingItems: validation.missingItems,
          },
          { status: 400 }
        )
      }
      updateData.isApproved = true
      updateData.status = "APPROVED"
      updateData.onboardingCompleted = true
      updateData.isSuspended = false
    } else if (action === "suspend") {
      updateData.isSuspended = true
    } else if (action === "unsuspend") {
      updateData.isSuspended = false
    } else if (action === "reject") {
      updateData.isApproved = false
      updateData.status = "REJECTED"
      updateData.adminFeedback = feedback
    } else if (action === "correction") {
      updateData.isApproved = false
      updateData.status = "CORRECTION_NEEDED"
      updateData.onboardingCompleted = false
      updateData.adminFeedback = feedback
    }

    const updatedSeller = await prisma.restaurantSeller.update({
      where: { id },
      data: updateData
    })

    if (action === "approve") {
      await assignFreePlanOnApproval(PlanType.RESTAURANT, id).catch((err) => {
        console.error("[restaurant/status] Failed to assign free plan on approval:", err)
      })
    }

    const statusAction =
      action === "approve"
        ? "APPROVE"
        : action === "reject"
        ? "REJECT"
        : action === "correction"
        ? "CORRECTION"
        : action === "suspend"
        ? "SUSPEND"
        : action === "unsuspend"
        ? "UNSUSPEND"
        : null

    if (statusAction) {
      try {
        await notifySellerAccountStatus({
          userId: seller.userId,
          name: seller.user?.name ?? "Restaurant Partner",
          email: seller.user?.email,
          phone: seller.user?.phone,
          phoneCountryCode: seller.user?.phoneCountryCode,
          action: statusAction,
          feedback: feedback ?? null,
        })
      } catch (notifyErr) {
        console.error("Failed to send restaurant seller status notification:", notifyErr)
      }
    }

    return NextResponse.json({ success: true, seller: updatedSeller })
  } catch (error: any) {
    console.error("Restaurant status update error:", error)
    return NextResponse.json({ error: error.message || "Failed to update status" }, { status: 500 })
  }
}
