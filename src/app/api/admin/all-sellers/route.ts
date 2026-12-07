import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import { getPaginationFromSearchParams } from "@/lib/admin-pagination"
import type { Prisma } from "@prisma/client"
import {
  validateProductOrServiceSellerApproval,
  validateHotelSellerApproval,
  validateRestaurantSellerApproval,
  evaluateSellerDocuments,
  SellerDocumentEvaluation,
} from "@/lib/seller-approval-validation"
import {
  sendSellerApprovalEmail,
  sendSellerSuspensionEmail,
} from "@/lib/email"
import { getPresignedUrlOrOriginal } from "@/lib/s3-presigned"
import { buildDateRangeFilter } from "@/lib/admin-date-filters"
import { filterSellersByItemUpload } from "@/lib/admin-seller-filters"

export interface UnifiedSellerItem {
  id: string
  sellerType: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT"
  userId: string
  userName: string | null
  userEmail: string | null
  userPhone: string | null
  userPhoneCountryCode?: string | null
  businessName: string | null
  storeName?: string | null
  isApproved: boolean
  isSuspended: boolean
  status: string
  onboardingCompleted: boolean
  onboardingStep: number
  adminFeedback?: string | null
  createdAt: string | Date
  updatedAt: string | Date
  subscriptionPlan?: string | null
  itemsCount: number
  totalSales?: number
  ordersCount?: number
  city?: string | null
  state?: string | null
  logo?: string | null
  banner?: string | null
  commissionRate?: number | null
  baseCommissionRate?: number
  documentEvaluation?: SellerDocumentEvaluation
  referredBy?: string | null
  hearAboutUs?: string | null
  raw: any
}

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const { skip, take, page, perPage } = getPaginationFromSearchParams({
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? undefined,
      defaultPerPage: 20,
    })

    const search = searchParams.get("search")?.trim() || searchParams.get("q")?.trim() || ""
    const sellerTypeParam = (searchParams.get("sellerType") || searchParams.get("type") || "ALL").toUpperCase()
    const statusParam = (searchParams.get("status") || searchParams.get("tab") || "ALL").toUpperCase()
    const timeframe = searchParams.get("timeframe")?.trim()
    const specificDate = searchParams.get("specificDate")?.trim()
    const startDate = searchParams.get("startDate")?.trim()
    const endDate = searchParams.get("endDate")?.trim()
    const docStatus = (searchParams.get("docStatus") || "ALL").toUpperCase()
    const itemUpload = (searchParams.get("itemUpload") || "ALL").toUpperCase()
    const sortBy = (searchParams.get("sortBy") || "createdAt").toLowerCase()
    const sortOrder = (searchParams.get("sortOrder") || "desc").toLowerCase() as "asc" | "desc"

    // ── Build Date Filter ──
    const dateFilter = buildDateRangeFilter({
      timeframe,
      specificDate,
      startDate,
      endDate,
    })

    // ── Status helper ──
    const getStatusWhere = (status: string) => {
      switch (status) {
        case "PENDING":
          return {
            isApproved: false,
            isSuspended: false,
            onboardingCompleted: true,
            status: { notIn: ["REJECTED", "CORRECTION_NEEDED"] as any },
          }
        case "APPROVED":
          return { isApproved: true, isSuspended: false }
        case "SUSPENDED":
          return { isSuspended: true }
        case "ONBOARDING":
          return {
            onboardingCompleted: false,
            isSuspended: false,
            isApproved: false,
            status: { notIn: ["REJECTED", "CORRECTION_NEEDED"] as any },
          }
        case "REJECTED":
          return { status: "REJECTED" as const, isSuspended: false }
        case "CORRECTION":
        case "CORRECTION_NEEDED":
          return { status: "CORRECTION_NEEDED" as const, isSuspended: false }
        default:
          return {}
      }
    }

    const statusWhere = getStatusWhere(statusParam)

    // ── Prepare queries ──
    const queryProduct = sellerTypeParam === "ALL" || sellerTypeParam === "PRODUCT"
    const queryService = sellerTypeParam === "ALL" || sellerTypeParam === "SERVICE"
    const queryHotel = sellerTypeParam === "ALL" || sellerTypeParam === "HOTEL"
    const queryRestaurant = sellerTypeParam === "ALL" || sellerTypeParam === "RESTAURANT"

    // 1. Product & Service Seller where clause
    const sellerWhere: Prisma.SellerWhereInput = {
      ...statusWhere,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
      ...(sellerTypeParam === "PRODUCT"
        ? { type: "PRODUCT" }
        : sellerTypeParam === "SERVICE"
        ? { type: "SERVICE" }
        : {}),
    }

    if (search) {
      sellerWhere.OR = [
        { id: { contains: search, mode: "insensitive" } },
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
        { user: { phone: { contains: search, mode: "insensitive" } } },
        { store: { name: { contains: search, mode: "insensitive" } } },
        { store: { city: { contains: search, mode: "insensitive" } } },
        { store: { state: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessName: { contains: search, mode: "insensitive" } } },
        { businessInfo: { city: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessRegNumber: { contains: search, mode: "insensitive" } } },
        { businessInfo: { taxIdNumber: { contains: search, mode: "insensitive" } } },
        { kyc: { idNumber: { contains: search, mode: "insensitive" } } },
        { agreement: { hearAboutUs: { contains: search, mode: "insensitive" } } },
      ]
    }

    // 2. Hotel Seller where clause
    const hotelWhere: Prisma.HotelSellerWhereInput = {
      ...statusWhere,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    }

    if (search) {
      hotelWhere.OR = [
        { id: { contains: search, mode: "insensitive" } },
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
        { user: { phone: { contains: search, mode: "insensitive" } } },
        { businessInfo: { pocContact: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessName: { contains: search, mode: "insensitive" } } },
        { businessInfo: { city: { contains: search, mode: "insensitive" } } },
        { businessInfo: { state: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessRegNumber: { contains: search, mode: "insensitive" } } },
        { businessInfo: { taxIdNumber: { contains: search, mode: "insensitive" } } },
        { kyc: { idNumber: { contains: search, mode: "insensitive" } } },
        { hotels: { some: { name: { contains: search, mode: "insensitive" } } } },
        { hotels: { some: { city: { contains: search, mode: "insensitive" } } } },
        { agreement: { hearAboutUs: { contains: search, mode: "insensitive" } } },
      ]
    }

    // 3. Restaurant Seller where clause
    const restaurantWhere: Prisma.RestaurantSellerWhereInput = {
      ...statusWhere,
      ...(dateFilter ? { createdAt: dateFilter } : {}),
    }

    if (search) {
      restaurantWhere.OR = [
        { id: { contains: search, mode: "insensitive" } },
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
        { user: { phone: { contains: search, mode: "insensitive" } } },
        { businessInfo: { pocContact: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessName: { contains: search, mode: "insensitive" } } },
        { businessInfo: { city: { contains: search, mode: "insensitive" } } },
        { businessInfo: { state: { contains: search, mode: "insensitive" } } },
        { businessInfo: { businessRegNumber: { contains: search, mode: "insensitive" } } },
        { businessInfo: { taxIdNumber: { contains: search, mode: "insensitive" } } },
        { kyc: { idNumber: { contains: search, mode: "insensitive" } } },
        { kyc: { foodLicenseNumber: { contains: search, mode: "insensitive" } } },
        { agreement: { hearAboutUs: { contains: search, mode: "insensitive" } } },
      ]
    }

    // ── Fetch aggregate metrics & filtered counts concurrently ──
    const [
      totalProductCount,
      totalServiceCount,
      totalHotelCount,
      totalRestaurantCount,
      pendingProductCount,
      pendingHotelCount,
      pendingRestaurantCount,
      suspendedProductCount,
      suspendedHotelCount,
      suspendedRestaurantCount,
      approvedProductCount,
      approvedHotelCount,
      approvedRestaurantCount,
    ] = await Promise.all([
      prisma.seller.count({ where: { type: "PRODUCT" } }),
      prisma.seller.count({ where: { type: "SERVICE" } }),
      prisma.hotelSeller.count(),
      prisma.restaurantSeller.count(),
      prisma.seller.count({ where: { isApproved: false, isSuspended: false, onboardingCompleted: true, status: { notIn: ["REJECTED", "CORRECTION_NEEDED"] } } }),
      prisma.hotelSeller.count({ where: { isApproved: false, isSuspended: false, onboardingCompleted: true, status: { notIn: ["REJECTED", "CORRECTION_NEEDED"] } } }),
      prisma.restaurantSeller.count({ where: { isApproved: false, isSuspended: false, onboardingCompleted: true, status: { notIn: ["REJECTED", "CORRECTION_NEEDED"] } } }),
      prisma.seller.count({ where: { isSuspended: true } }),
      prisma.hotelSeller.count({ where: { isSuspended: true } }),
      prisma.restaurantSeller.count({ where: { isSuspended: true } }),
      prisma.seller.count({ where: { isApproved: true, isSuspended: false } }),
      prisma.hotelSeller.count({ where: { isApproved: true, isSuspended: false } }),
      prisma.restaurantSeller.count({ where: { isApproved: true, isSuspended: false } }),
    ])

    // Fetch records to merge, document-evaluate, filter, and sort, plus global settings
    const [globalSetting, sellersRaw, hotelSellersRaw, restaurantSellersRaw] = (await Promise.all([
      (prisma as any).globalSetting.findFirst({
        select: {
          baseCommission: true,
          productBaseCommission: true,
          serviceBaseCommission: true,
          hotelBaseCommission: true,
          restaurantBaseCommission: true,
        },
      }) as Promise<{
        baseCommission?: number
        productBaseCommission?: number
        serviceBaseCommission?: number
        hotelBaseCommission?: number
        restaurantBaseCommission?: number
      } | null>,
      (queryProduct || queryService)
        ? prisma.seller.findMany({
            where: sellerWhere,
            include: {
              user: true,
              store: true,
              businessInfo: true,
              kyc: true,
              bankDetails: true,
              selectedCategories: true,
              selectedServiceCategories: true,
              agreement: true,
              subscription: { include: { plan: true } },
              orderItems: {
                where: { itemStatus: { not: "CANCELLED" } },
                select: { subtotal: true, price: true, quantity: true },
              },
              _count: {
                select: {
                  products: { where: { isDeleted: false } },
                  services: { where: { isDeleted: false } },
                  orders: true,
                },
              },
            },
            orderBy: { createdAt: "desc" },
          })
        : [],
      queryHotel
        ? prisma.hotelSeller.findMany({
            where: hotelWhere,
            include: {
              user: true,
              businessInfo: true,
              kyc: true,
              bankDetails: true,
              agreement: true,
              subscription: { include: { plan: true } },
              hotels: {
                include: {
                  bookings: {
                    where: { status: { not: "CANCELLED" } },
                    select: { totalPrice: true },
                  },
                },
              },
            },
            orderBy: { createdAt: "desc" },
          })
        : [],
      queryRestaurant
        ? prisma.restaurantSeller.findMany({
            where: restaurantWhere,
            include: {
              user: true,
              businessInfo: true,
              kyc: true,
              bankDetails: true,
              agreement: true,
              subscription: { include: { plan: true } },
              foods: true,
              foodOrders: {
                where: { status: { not: "CANCELLED" } },
                select: { totalAmount: true },
              },
            },
            orderBy: { createdAt: "desc" },
          })
        : [],
    ])) as [any, any[], any[], any[]]

    const fallbackBaseCommission = globalSetting?.baseCommission ?? 10.0
    const productBaseCommission = globalSetting?.productBaseCommission ?? fallbackBaseCommission
    const serviceBaseCommission = globalSetting?.serviceBaseCommission ?? fallbackBaseCommission
    const hotelBaseCommission = globalSetting?.hotelBaseCommission ?? fallbackBaseCommission
    const restaurantBaseCommission = globalSetting?.restaurantBaseCommission ?? fallbackBaseCommission

    // ── Normalize to unified items with document evaluations ──
    const unifiedList: UnifiedSellerItem[] = []

    // 1. Sellers (Product / Service)
    for (const s of sellersRaw) {
      const isProduct = s.type === "PRODUCT"
      const docEval = evaluateSellerDocuments(s, isProduct ? "PRODUCT" : "SERVICE")
      const totalSales = s.orderItems?.reduce((acc: number, it: any) => acc + (it.subtotal || (it.price * it.quantity) || 0), 0) || 0
      unifiedList.push({
        id: s.id,
        sellerType: isProduct ? "PRODUCT" : "SERVICE",
        userId: s.userId,
        userName: s.user?.name || null,
        userEmail: s.user?.email || null,
        userPhone: s.user?.phone || s.store?.phone || null,
        userPhoneCountryCode: s.user?.phoneCountryCode || null,
        businessName: s.businessInfo?.businessName || s.store?.name || null,
        storeName: s.store?.name || null,
        isApproved: s.isApproved,
        isSuspended: s.isSuspended,
        status: s.status,
        onboardingCompleted: s.onboardingCompleted,
        onboardingStep: s.onboardingStep,
        adminFeedback: s.adminFeedback,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        subscriptionPlan: s.subscription?.plan?.displayName || s.subscription?.plan?.name || null,
        itemsCount: isProduct ? (s._count?.products ?? 0) : (s._count?.services ?? 0),
        totalSales,
        ordersCount: s._count?.orders ?? 0,
        city: s.store?.city || s.businessInfo?.city || null,
        state: s.store?.state || s.businessInfo?.district || null,
        logo: s.store?.logo || null,
        banner: s.store?.banner || null,
        commissionRate: s.commissionRate,
        baseCommissionRate: isProduct ? productBaseCommission : serviceBaseCommission,
        documentEvaluation: docEval,
        referredBy: s.agreement?.hearAboutUs || null,
        hearAboutUs: s.agreement?.hearAboutUs || null,
        raw: s,
      })
    }

    // 2. Hotel Sellers
    for (const h of hotelSellersRaw) {
      const docEval = evaluateSellerDocuments(h, "HOTEL")
      const totalSales = h.hotels?.reduce((acc: number, hotel: any) => {
        const hotelTotal = hotel.bookings?.reduce((bAcc: number, b: any) => bAcc + (b.totalPrice || 0), 0) || 0
        return acc + hotelTotal
      }, 0) || 0
      unifiedList.push({
        id: h.id,
        sellerType: "HOTEL",
        userId: h.userId,
        userName: h.user?.name || null,
        userEmail: h.user?.email || null,
        userPhone: h.user?.phone || h.businessInfo?.pocContact || null,
        userPhoneCountryCode: h.user?.phoneCountryCode || null,
        businessName: h.businessInfo?.businessName || h.hotels?.[0]?.name || null,
        storeName: h.hotels?.[0]?.name || null,
        isApproved: h.isApproved,
        isSuspended: h.isSuspended,
        status: h.status,
        onboardingCompleted: h.onboardingCompleted,
        onboardingStep: h.onboardingStep,
        adminFeedback: h.adminFeedback,
        createdAt: h.createdAt,
        updatedAt: h.updatedAt,
        subscriptionPlan: h.subscription?.plan?.displayName || h.subscription?.plan?.name || null,
        itemsCount: h.hotels?.filter((ht: any) => !ht.isDeleted).length ?? 0,
        totalSales,
        city: h.businessInfo?.city || h.hotels?.[0]?.city || null,
        state: h.businessInfo?.state || h.hotels?.[0]?.state || null,
        logo: h.logo || null,
        banner: h.banner || null,
        commissionRate: h.commissionRate,
        baseCommissionRate: hotelBaseCommission,
        documentEvaluation: docEval,
        referredBy: h.agreement?.hearAboutUs || null,
        hearAboutUs: h.agreement?.hearAboutUs || null,
        raw: h,
      })
    }

    // 3. Restaurant Sellers
    for (const r of restaurantSellersRaw) {
      const docEval = evaluateSellerDocuments(r, "RESTAURANT")
      const totalSales = r.foodOrders?.reduce((acc: number, o: any) => acc + (o.totalAmount || 0), 0) || 0
      unifiedList.push({
        id: r.id,
        sellerType: "RESTAURANT",
        userId: r.userId,
        userName: r.user?.name || null,
        userEmail: r.user?.email || null,
        userPhone: r.user?.phone || r.businessInfo?.pocContact || null,
        userPhoneCountryCode: r.user?.phoneCountryCode || null,
        businessName: r.businessInfo?.businessName || null,
        storeName: null,
        isApproved: r.isApproved,
        isSuspended: r.isSuspended,
        status: r.status,
        onboardingCompleted: r.onboardingCompleted,
        onboardingStep: r.onboardingStep,
        adminFeedback: r.adminFeedback,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        subscriptionPlan: r.subscription?.plan?.displayName || r.subscription?.plan?.name || null,
        itemsCount: r.foods?.filter((f: any) => !f.isDeleted).length ?? 0,
        totalSales,
        ordersCount: r.foodOrders?.length ?? 0,
        city: r.businessInfo?.city || null,
        state: r.businessInfo?.state || null,
        logo: r.logo || null,
        banner: r.banner || null,
        commissionRate: r.commissionRate,
        baseCommissionRate: restaurantBaseCommission,
        documentEvaluation: docEval,
        referredBy: r.agreement?.hearAboutUs || null,
        hearAboutUs: r.agreement?.hearAboutUs || null,
        raw: r,
      })
    }

    // ── Filter by Document Completeness if requested ──
    let filteredList = unifiedList
    if (docStatus === "COMPLETE") {
      filteredList = filteredList.filter((item) => item.documentEvaluation?.isComplete === true)
    } else if (docStatus === "INCOMPLETE") {
      filteredList = filteredList.filter((item) => item.documentEvaluation?.isComplete === false)
    } else if (
      docStatus === "COMPLETE_UNDER_REVIEW" ||
      docStatus === "DOC_COMPLETE_UNDER_REVIEW" ||
      sortBy === "doccompleteunderreview" ||
      sortBy === "documentcompleteunderreview" ||
      sortBy === "doc_complete_under_review"
    ) {
      filteredList = filteredList.filter(
        (item) =>
          item.documentEvaluation?.isComplete === true &&
          !item.isApproved &&
          !item.isSuspended &&
          item.status !== "REJECTED" &&
          item.status !== "CORRECTION_NEEDED" &&
          item.status !== "CORRECTION"
      )
    }

    // ── Filter by Item Upload Status ──
    filteredList = filterSellersByItemUpload(filteredList, itemUpload)

    // ── Multi-Column Sorting ──
    const modifier = sortOrder === "asc" ? 1 : -1
    filteredList.sort((a, b) => {
      const dateA = new Date(a.createdAt).getTime() || 0
      const dateB = new Date(b.createdAt).getTime() || 0
      const newestFirst = dateB - dateA // Newer registration always comes first for tie-breakers

      switch (sortBy) {
        case "name": {
          const valA = (a.userName || a.userEmail || "").trim().toLowerCase()
          const valB = (b.userName || b.userEmail || "").trim().toLowerCase()
          if (!valA && valB) return 1
          if (valA && !valB) return -1
          const diff = valA.localeCompare(valB) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "email": {
          const valA = (a.userEmail || "").trim().toLowerCase()
          const valB = (b.userEmail || "").trim().toLowerCase()
          if (!valA && valB) return 1
          if (valA && !valB) return -1
          const diff = valA.localeCompare(valB) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "store":
        case "storename":
        case "businessname": {
          const valA = (a.businessName || a.storeName || a.userName || "").trim().toLowerCase()
          const valB = (b.businessName || b.storeName || b.userName || "").trim().toLowerCase()
          if (!valA && valB) return 1
          if (valA && !valB) return -1
          const diff = valA.localeCompare(valB) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "sellertype":
        case "type": {
          const diff = a.sellerType.localeCompare(b.sellerType) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "status": {
          // Exactly mirrors renderStatusBadge in UI:
          // 1. Approved (isApproved && !isSuspended)
          // 2. Pending Review (pending && onboardingCompleted)
          // 3. Onboarding (incomplete onboarding steps)
          // 4. Correction Needed
          // 5. Rejected
          // 6. Suspended (isSuspended)
          const getStatusRank = (item: UnifiedSellerItem) => {
            if (item.isSuspended) return 6
            if (item.status === "REJECTED") return 5
            if (item.status === "CORRECTION" || item.status === "CORRECTION_NEEDED") return 4
            if (item.isApproved) return 1
            if (!item.onboardingCompleted) return 3
            return 2 // Pending Review
          }
          const rankA = getStatusRank(a)
          const rankB = getStatusRank(b)
          const rankDiff = (rankA - rankB) * modifier
          if (rankDiff !== 0) return rankDiff
          return newestFirst
        }
        case "plan":
        case "subscription":
        case "subscriptionplan": {
          const valA = (a.subscriptionPlan || "Free").toLowerCase()
          const valB = (b.subscriptionPlan || "Free").toLowerCase()
          const diff = valA.localeCompare(valB) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "items":
        case "itemscount": {
          const diff = ((a.itemsCount || 0) - (b.itemsCount || 0)) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "sales":
        case "totalsales": {
          const diff = ((a.totalSales || 0) - (b.totalSales || 0)) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "commission":
        case "commissionrate": {
          const valA = a.commissionRate ?? a.baseCommissionRate ?? 10
          const valB = b.commissionRate ?? b.baseCommissionRate ?? 10
          const diff = (valA - valB) * modifier
          if (diff !== 0) return diff
          return newestFirst
        }
        case "documents":
        case "docstatus": {
          // Document Status:
          // desc = Complete First (complete sellers first, then higher completion ratio, then newest)
          // asc = Incomplete First (incomplete sellers first, then lower completion ratio, then newest)
          const completeA = a.documentEvaluation?.isComplete ? 1 : 0
          const completeB = b.documentEvaluation?.isComplete ? 1 : 0

          if (completeA !== completeB) {
            return sortOrder === "desc" ? (completeB - completeA) : (completeA - completeB)
          }

          const ratioA = a.documentEvaluation?.totalRequired
            ? (a.documentEvaluation.uploadedCount / a.documentEvaluation.totalRequired)
            : (completeA ? 1 : 0)
          const ratioB = b.documentEvaluation?.totalRequired
            ? (b.documentEvaluation.uploadedCount / b.documentEvaluation.totalRequired)
            : (completeB ? 1 : 0)

          if (ratioA !== ratioB) {
            return sortOrder === "desc" ? (ratioB - ratioA) : (ratioA - ratioB)
          }

          return newestFirst
        }
        case "doccompleteunderreview":
        case "documentcompleteunderreview":
        case "doc_complete_under_review": {
          const isTarget = (item: UnifiedSellerItem) =>
            item.documentEvaluation?.isComplete === true &&
            !item.isApproved &&
            !item.isSuspended &&
            item.status !== "REJECTED" &&
            item.status !== "CORRECTION_NEEDED" &&
            item.status !== "CORRECTION"
              ? 1
              : 0
          const isTargetA = isTarget(a)
          const isTargetB = isTarget(b)
          if (isTargetA !== isTargetB) {
            return sortOrder === "asc" ? (isTargetA - isTargetB) : (isTargetB - isTargetA)
          }
          return newestFirst
        }
        case "date":
        case "createdat":
        default: {
          // For Registration Date Oldest: older dates first (dateA - dateB)
          // For Registration Date Newest: newer dates first (dateB - dateA)
          return sortOrder === "asc" ? (dateA - dateB) : (dateB - dateA)
        }
      }
    })

    const isExport = searchParams.get("export") === "true" || searchParams.get("all") === "true"
    const totalCount = filteredList.length
    const totalPages = isExport ? 1 : Math.ceil(totalCount / perPage)

    // Slice to current page unless export requested
    const pagedItems = isExport ? filteredList : filteredList.slice(skip, skip + take)

    // Presign document URLs for items on this page (skip during export for maximum speed)
    if (!isExport) {
      await Promise.all(
        pagedItems.map(async (item) => {
          if (item.logo) item.logo = await getPresignedUrlOrOriginal(item.logo)
          if (item.banner) item.banner = await getPresignedUrlOrOriginal(item.banner)

          if (item.raw) {
            if (item.raw.logo) item.raw.logo = await getPresignedUrlOrOriginal(item.raw.logo)
            if (item.raw.banner) item.raw.banner = await getPresignedUrlOrOriginal(item.raw.banner)
            if (item.raw.mainPhoto) item.raw.mainPhoto = await getPresignedUrlOrOriginal(item.raw.mainPhoto)
            if (item.raw.store?.logo) item.raw.store.logo = await getPresignedUrlOrOriginal(item.raw.store.logo)
            if (item.raw.store?.banner) item.raw.store.banner = await getPresignedUrlOrOriginal(item.raw.store.banner)
          }

          if (item.raw?.businessInfo) {
            const [busReg, cityCouncil, gstTin, addrProof] = await Promise.all([
              getPresignedUrlOrOriginal(item.raw.businessInfo.busRegCertUrl),
              getPresignedUrlOrOriginal(item.raw.businessInfo.cityCouncilCertUrl),
              getPresignedUrlOrOriginal(item.raw.businessInfo.gstTinCertUrl),
              getPresignedUrlOrOriginal(item.raw.businessInfo.addressProofUrl),
            ])
            item.raw.businessInfo.busRegCertUrl = busReg
            item.raw.businessInfo.cityCouncilCertUrl = cityCouncil
            item.raw.businessInfo.gstTinCertUrl = gstTin
            item.raw.businessInfo.addressProofUrl = addrProof
          }

          if (item.raw?.kyc) {
            const [front, back, selfie] = await Promise.all([
              getPresignedUrlOrOriginal(item.raw.kyc.idFrontUrl),
              getPresignedUrlOrOriginal(item.raw.kyc.idBackUrl),
              getPresignedUrlOrOriginal(item.raw.kyc.selfieUrl),
            ])
            item.raw.kyc.idFrontUrl = front
            item.raw.kyc.idBackUrl = back
            item.raw.kyc.selfieUrl = selfie
            if (item.raw.kyc.foodLicenseUrl) {
              item.raw.kyc.foodLicenseUrl = await getPresignedUrlOrOriginal(item.raw.kyc.foodLicenseUrl)
            }
          }

          if (item.raw?.bankDetails) {
            const [passbook, letter] = await Promise.all([
              getPresignedUrlOrOriginal(item.raw.bankDetails.passbookUrl),
              getPresignedUrlOrOriginal(item.raw.bankDetails.bankLetterUrl),
            ])
            item.raw.bankDetails.passbookUrl = passbook
            item.raw.bankDetails.bankLetterUrl = letter
          }

          if (item.documentEvaluation?.documentsList) {
            await Promise.all(
              item.documentEvaluation.documentsList.map(async (doc: any) => {
                if (doc.url) {
                  doc.url = await getPresignedUrlOrOriginal(doc.url)
                }
              })
            )
          }
        })
      )
    }

    const stats = {
      totalAll: totalProductCount + totalServiceCount + totalHotelCount + totalRestaurantCount,
      totalProduct: totalProductCount,
      totalService: totalServiceCount,
      totalHotel: totalHotelCount,
      totalRestaurant: totalRestaurantCount,
      totalPending: pendingProductCount + pendingHotelCount + pendingRestaurantCount,
      totalSuspended: suspendedProductCount + suspendedHotelCount + suspendedRestaurantCount,
      totalApproved: approvedProductCount + approvedHotelCount + approvedRestaurantCount,
    }

    return NextResponse.json({
      sellers: pagedItems,
      totalCount,
      totalPages,
      page,
      perPage,
      stats,
      baseCommissions: {
        product: productBaseCommission,
        service: serviceBaseCommission,
        hotel: hotelBaseCommission,
        restaurant: restaurantBaseCommission,
        base: fallbackBaseCommission,
      },
    })
  } catch (error: any) {
    console.error("Error fetching all sellers:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to fetch master sellers directory" },
      { status: 500 }
    )
  }
}

/**
 * POST /api/admin/all-sellers
 * Bulk / single actions for all 4 seller types: approve, suspend, unsuspend, reject, correction.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !isAdmin(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json()
    const { action, sellers, feedback } = body as {
      action: "approve" | "suspend" | "unsuspend" | "reject" | "correction"
      sellers: Array<{ id: string; type: "PRODUCT" | "SERVICE" | "HOTEL" | "RESTAURANT" }>
      feedback?: string
    }

    if (!action || !sellers || !Array.isArray(sellers) || sellers.length === 0) {
      return NextResponse.json({ error: "Action and sellers list are required" }, { status: 400 })
    }

    const results: Array<{
      id: string
      type: string
      name?: string
      success: boolean
      error?: string
    }> = []

    for (const item of sellers) {
      const { id, type } = item
      try {
        if (type === "PRODUCT" || type === "SERVICE") {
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
            },
          })

          if (!seller) {
            results.push({ id, type, success: false, error: "Seller not found" })
            continue
          }

          const sellerName = seller.store?.name || seller.businessInfo?.businessName || seller.user?.name || "Seller"

          if (action === "approve") {
            const validation = validateProductOrServiceSellerApproval(seller)
            if (!validation.canApprove) {
              results.push({
                id,
                type,
                name: sellerName,
                success: false,
                error: `Incomplete onboarding: ${validation.missingItems.join(". ")}`,
              })
              continue
            }

            await prisma.seller.update({
              where: { id },
              data: {
                isApproved: true,
                onboardingCompleted: true,
                status: "APPROVED",
                isSuspended: false,
                adminFeedback: feedback || null,
              },
            })

            if (seller.user?.email || seller.user?.phone) {
              try {
                await sendSellerApprovalEmail({
                  to: seller.user?.email,
                  toPhone: seller.user?.phone,
                  phoneCountryCode: seller.user?.phoneCountryCode,
                  name: seller.user?.name ?? sellerName,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "suspend") {
            await prisma.seller.update({
              where: { id },
              data: { isSuspended: true, adminFeedback: feedback || null },
            })
            if (seller.user?.email || seller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: seller.user?.email,
                  toPhone: seller.user?.phone,
                  phoneCountryCode: seller.user?.phoneCountryCode,
                  name: seller.user?.name ?? sellerName,
                  isSuspended: true,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "unsuspend") {
            await prisma.seller.update({
              where: { id },
              data: { isSuspended: false },
            })
            if (seller.user?.email || seller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: seller.user?.email,
                  toPhone: seller.user?.phone,
                  phoneCountryCode: seller.user?.phoneCountryCode,
                  name: seller.user?.name ?? sellerName,
                  isSuspended: false,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "reject") {
            await prisma.seller.update({
              where: { id },
              data: { isApproved: false, status: "REJECTED", adminFeedback: feedback || null },
            })
          } else if (action === "correction") {
            await prisma.seller.update({
              where: { id },
              data: { isApproved: false, status: "CORRECTION_NEEDED", adminFeedback: feedback || null },
            })
          }

          results.push({ id, type, name: sellerName, success: true })
        } else if (type === "HOTEL") {
          const hotelSeller = await prisma.hotelSeller.findUnique({
            where: { id },
            include: {
              user: true,
              businessInfo: true,
              kyc: true,
              bankDetails: true,
              agreement: true,
            },
          })

          if (!hotelSeller) {
            results.push({ id, type, success: false, error: "Hotel seller not found" })
            continue
          }

          const sellerName = hotelSeller.businessInfo?.businessName || hotelSeller.user?.name || "Hotel Partner"

          if (action === "approve") {
            const validation = validateHotelSellerApproval(hotelSeller)
            if (!validation.canApprove) {
              results.push({
                id,
                type,
                name: sellerName,
                success: false,
                error: `Incomplete onboarding: ${validation.missingItems.join(". ")}`,
              })
              continue
            }

            await prisma.hotelSeller.update({
              where: { id },
              data: {
                isApproved: true,
                onboardingCompleted: true,
                status: "APPROVED",
                isSuspended: false,
                adminFeedback: feedback || null,
              },
            })

            if (hotelSeller.user?.email || hotelSeller.user?.phone) {
              try {
                await sendSellerApprovalEmail({
                  to: hotelSeller.user?.email,
                  toPhone: hotelSeller.user?.phone,
                  phoneCountryCode: hotelSeller.user?.phoneCountryCode,
                  name: hotelSeller.user?.name ?? sellerName,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "suspend") {
            await prisma.hotelSeller.update({
              where: { id },
              data: { isSuspended: true, adminFeedback: feedback || null },
            })
            if (hotelSeller.user?.email || hotelSeller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: hotelSeller.user?.email,
                  toPhone: hotelSeller.user?.phone,
                  phoneCountryCode: hotelSeller.user?.phoneCountryCode,
                  name: hotelSeller.user?.name ?? sellerName,
                  isSuspended: true,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "unsuspend") {
            await prisma.hotelSeller.update({
              where: { id },
              data: { isSuspended: false },
            })
            if (hotelSeller.user?.email || hotelSeller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: hotelSeller.user?.email,
                  toPhone: hotelSeller.user?.phone,
                  phoneCountryCode: hotelSeller.user?.phoneCountryCode,
                  name: hotelSeller.user?.name ?? sellerName,
                  isSuspended: false,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "reject") {
            await prisma.hotelSeller.update({
              where: { id },
              data: { isApproved: false, status: "REJECTED", adminFeedback: feedback || null },
            })
          } else if (action === "correction") {
            await prisma.hotelSeller.update({
              where: { id },
              data: { isApproved: false, status: "CORRECTION_NEEDED", adminFeedback: feedback || null },
            })
          }

          results.push({ id, type, name: sellerName, success: true })
        } else if (type === "RESTAURANT") {
          const restaurantSeller = await prisma.restaurantSeller.findUnique({
            where: { id },
            include: {
              user: true,
              businessInfo: true,
              kyc: true,
              bankDetails: true,
              agreement: true,
            },
          })

          if (!restaurantSeller) {
            results.push({ id, type, success: false, error: "Restaurant seller not found" })
            continue
          }

          const sellerName = restaurantSeller.businessInfo?.businessName || restaurantSeller.user?.name || "Restaurant Partner"

          if (action === "approve") {
            const validation = validateRestaurantSellerApproval(restaurantSeller)
            if (!validation.canApprove) {
              results.push({
                id,
                type,
                name: sellerName,
                success: false,
                error: `Incomplete onboarding: ${validation.missingItems.join(". ")}`,
              })
              continue
            }

            await prisma.restaurantSeller.update({
              where: { id },
              data: {
                isApproved: true,
                onboardingCompleted: true,
                status: "APPROVED",
                isSuspended: false,
                adminFeedback: feedback || null,
              },
            })

            if (restaurantSeller.user?.email || restaurantSeller.user?.phone) {
              try {
                await sendSellerApprovalEmail({
                  to: restaurantSeller.user?.email,
                  toPhone: restaurantSeller.user?.phone,
                  phoneCountryCode: restaurantSeller.user?.phoneCountryCode,
                  name: restaurantSeller.user?.name ?? sellerName,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "suspend") {
            await prisma.restaurantSeller.update({
              where: { id },
              data: { isSuspended: true, adminFeedback: feedback || null },
            })
            if (restaurantSeller.user?.email || restaurantSeller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: restaurantSeller.user?.email,
                  toPhone: restaurantSeller.user?.phone,
                  phoneCountryCode: restaurantSeller.user?.phoneCountryCode,
                  name: restaurantSeller.user?.name ?? sellerName,
                  isSuspended: true,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "unsuspend") {
            await prisma.restaurantSeller.update({
              where: { id },
              data: { isSuspended: false },
            })
            if (restaurantSeller.user?.email || restaurantSeller.user?.phone) {
              try {
                await sendSellerSuspensionEmail({
                  to: restaurantSeller.user?.email,
                  toPhone: restaurantSeller.user?.phone,
                  phoneCountryCode: restaurantSeller.user?.phoneCountryCode,
                  name: restaurantSeller.user?.name ?? sellerName,
                  isSuspended: false,
                })
              } catch (e) {
                console.error("Email send error:", e)
              }
            }
          } else if (action === "reject") {
            await prisma.restaurantSeller.update({
              where: { id },
              data: { isApproved: false, status: "REJECTED", adminFeedback: feedback || null },
            })
          } else if (action === "correction") {
            await prisma.restaurantSeller.update({
              where: { id },
              data: { isApproved: false, status: "CORRECTION_NEEDED", adminFeedback: feedback || null },
            })
          }

          results.push({ id, type, name: sellerName, success: true })
        } else {
          results.push({ id, type, success: false, error: `Invalid seller type: ${type}` })
        }
      } catch (err: any) {
        console.error(`Error processing seller ${id}:`, err)
        results.push({ id, type, success: false, error: err?.message || "Internal server error" })
      }
    }

    const succeededCount = results.filter((r) => r.success).length
    const failedCount = results.filter((r) => !r.success).length

    return NextResponse.json({
      success: failedCount === 0,
      total: sellers.length,
      succeeded: succeededCount,
      failed: failedCount,
      results,
    })
  } catch (error: any) {
    console.error("Bulk action failed:", error)
    return NextResponse.json(
      { error: error?.message || "Failed to execute bulk action" },
      { status: 500 }
    )
  }
}
