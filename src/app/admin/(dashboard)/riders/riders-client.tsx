"use client"

import React, { useState, useEffect, useCallback, useMemo } from "react"
import { useSearchParams, useRouter, usePathname } from "next/navigation"
import { AdminPaymentUnlockButton } from "@/components/admin/admin-payment-unlock-button"
import {
  Search,
  Plus,
  Filter,
  RefreshCw,
  MoreVertical,
  Edit,
  Send,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  MapPin,
  Bike,
  FileText,
  Phone,
  Mail,
  User,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
  Eye,
  SlidersHorizontal,
  ExternalLink,
  Ban,
  X,
  Clock,
  ChevronDown,
  ChevronUp,
  Wallet,
  Building2,
  FileSpreadsheet,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Badge } from "@/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs"
import { LOCATION_ZONES, resolveEffectiveZones } from "@/lib/location-zones"
import { ZoneLocationPicker } from "@/app/riderapp/components/zone-location-picker"
import { VehicleTypeSelector } from "@/app/riderapp/components/vehicle-type-selector"
import { DocUploadPreview } from "@/app/riderapp/components/doc-upload-preview"
import { cn } from "@/lib/utils"
import { CountryCodeSelect } from "@/ui/country-code-select"
import { exportRidersToExcel } from "@/lib/admin-module-export"

interface RiderItem {
  id: string
  name: string | null
  email: string
  image: string | null
  phone: string | null
  phoneCountryCode: string | null
  isEmailVerified: boolean
  createdAt: string
  updatedAt: string
  rider: {
    id: string
    isApproved: boolean
    isSuspended: boolean
    status: "PENDING" | "APPROVED" | "SUSPENDED" | "REJECTED"
    createdByAdmin: boolean
    onboardingCompleted: boolean
    isFirstLogin: boolean
    vehicleTypes: string[]
    vehicleName: string | null
    vehicleNumber: string | null
    drivingLicenseNo: string | null
    profileImage: string | null
    drivingLicenseDoc: string | null
    nationalIdDoc: string | null
    vehicleInsuranceDoc: string | null
    selectedZones: string[]
    selectedLocations: string[]
    deviceTokens: Array<{ token: string; platform: string; lastActiveAt: string }>
    adminFeedback: string | null
    adminNotes: string | null
    paymentOption?: string | null
    preferredPayoutMethod?: string | null
    bankName?: string | null
    bankAddress?: string | null
    accountHolderName?: string | null
    accountNumber?: string | null
    bbanNumber?: string | null
    branchName?: string | null
    mobileMoneyOption?: string | null
    mobileNumber?: string | null
    agentNumber?: string | null
  } | null
}

export function RidersClient() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()

  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1)
  const perPage = Math.min(100, Math.max(1, parseInt(searchParams.get("perPage") ?? "10", 10) || 10))

  const urlSearch = searchParams.get("search") ?? searchParams.get("q") ?? ""
  const urlStatus = (searchParams.get("status") || "ALL").toUpperCase()
  const urlSource = (searchParams.get("source") || "ALL").toUpperCase()
  const urlOnboarding = (searchParams.get("onboarding") || "ALL").toUpperCase()
  const rawUrlZone = searchParams.get("zone") || "ALL"
  const urlZone = rawUrlZone.toUpperCase() === "ALL" ? "ALL" : rawUrlZone
  const urlLocation = searchParams.get("location") || ""

  const [riders, setRiders] = useState<RiderItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState({
    totalAll: 0,
    totalApproved: 0,
    totalPending: 0,
    totalSuspended: 0,
    totalRejected: 0,
    totalAdminCreated: 0,
    totalSelfRegistered: 0,
    totalOnboarded: 0,
    totalOnboardingPending: 0,
  })

  // Input states for immediate responsive typing
  const [search, setSearch] = useState(urlSearch)
  const [locationFilter, setLocationFilter] = useState(urlLocation)

  // Sync inputs when URL changes externally
  useEffect(() => {
    setSearch(urlSearch)
  }, [urlSearch])

  useEffect(() => {
    setLocationFilter(urlLocation)
  }, [urlLocation])

  const updateFilter = useCallback((updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString())
    Object.entries(updates).forEach(([key, val]) => {
      if (val === null || val === "" || val === "ALL") {
        params.delete(key)
      } else {
        params.set(key, val)
      }
    })
    // Reset to page 1 unless page itself was updated
    if (!("page" in updates)) {
      params.delete("page")
    }
    const qs = params.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }, [searchParams, router, pathname])

  const clearFilters = useCallback(() => {
    setSearch("")
    setLocationFilter("")
    router.replace(pathname, { scroll: false })
  }, [router, pathname])

  // Debounced search sync to URL
  useEffect(() => {
    const timer = setTimeout(() => {
      if (search.trim() !== urlSearch) {
        updateFilter({ search: search.trim() || null })
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [search, urlSearch, updateFilter])

  // Debounced location sync to URL
  useEffect(() => {
    const timer = setTimeout(() => {
      if (locationFilter.trim() !== urlLocation) {
        updateFilter({ location: locationFilter.trim() || null })
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [locationFilter, urlLocation, updateFilter])

  // Mobile filter toggle
  const [showMobileFilters, setShowMobileFilters] = useState(false)

  const activeFiltersCount = useMemo(() => {
    let count = 0
    if (urlSearch) count++
    if (urlStatus && urlStatus !== "ALL") count++
    if (urlSource && urlSource !== "ALL") count++
    if (urlOnboarding && urlOnboarding !== "ALL") count++
    if (urlZone && urlZone !== "ALL") count++
    if (urlLocation) count++
    return count
  }, [urlSearch, urlStatus, urlSource, urlOnboarding, urlZone, urlLocation])

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [selectedRider, setSelectedRider] = useState<RiderItem | null>(null)

  // Create Form State
  const [createName, setCreateName] = useState("")
  const [createEmail, setCreateEmail] = useState("")
  const [createPhone, setCreatePhone] = useState("")
  const [createCountryCode, setCreateCountryCode] = useState("+232")
  const [createPaymentOption, setCreatePaymentOption] = useState("Bank")
  const [createBankName, setCreateBankName] = useState("")
  const [createAccountHolderName, setCreateAccountHolderName] = useState("")
  const [createAccountNumber, setCreateAccountNumber] = useState("")
  const [createMobileNumber, setCreateMobileNumber] = useState("")
  const [createAgentNumber, setCreateAgentNumber] = useState("")
  const [createLoading, setCreateLoading] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createSuccess, setCreateSuccess] = useState<string | null>(null)

  // Edit Form State
  const [editName, setEditName] = useState("")
  const [editPhone, setEditPhone] = useState("")
  const [editCountryCode, setEditCountryCode] = useState("+232")
  const [editStatus, setEditStatus] = useState<"PENDING" | "APPROVED" | "SUSPENDED" | "REJECTED">("APPROVED")
  const [editVehicleTypes, setEditVehicleTypes] = useState<string[]>([])
  const [editVehicleName, setEditVehicleName] = useState("")
  const [editVehicleNumber, setEditVehicleNumber] = useState("")
  const [editDrivingLicenseNo, setEditDrivingLicenseNo] = useState("")
  const [editSelectedZones, setEditSelectedZones] = useState<string[]>([])
  const [editSelectedLocations, setEditSelectedLocations] = useState<string[]>([])
  const [editAdminFeedback, setEditAdminFeedback] = useState("")
  const [editAdminNotes, setEditAdminNotes] = useState("")
  const [editOnboardingCompleted, setEditOnboardingCompleted] = useState(false)
  const [editPassword, setEditPassword] = useState("")
  const [editNationalIdDoc, setEditNationalIdDoc] = useState<string | null>(null)
  const [editDrivingLicenseDoc, setEditDrivingLicenseDoc] = useState<string | null>(null)
  const [editVehicleInsuranceDoc, setEditVehicleInsuranceDoc] = useState<string | null>(null)
  const [editProfileImage, setEditProfileImage] = useState<string | null>(null)

  // Edit Payment State
  const [editPaymentOption, setEditPaymentOption] = useState("Bank")
  const [editBankName, setEditBankName] = useState("")
  const [editAccountHolderName, setEditAccountHolderName] = useState("")
  const [editAccountNumber, setEditAccountNumber] = useState("")
  const [editBbanNumber, setEditBbanNumber] = useState("")
  const [editBranchName, setEditBranchName] = useState("")
  const [editBankAddress, setEditBankAddress] = useState("")
  const [editMobileNumber, setEditMobileNumber] = useState("")
  const [editAgentNumber, setEditAgentNumber] = useState("")

  const [editLoading, setEditLoading] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [editSuccess, setEditSuccess] = useState<string | null>(null)

  // Resend Invite State
  const [resendLoading, setResendLoading] = useState(false)
  // Suspend Action State
  const [suspendLoadingId, setSuspendLoadingId] = useState<string | null>(null)
  // Quick Approve State
  const [approveLoadingId, setApproveLoadingId] = useState<string | null>(null)

  // Track expanded delivery zones per rider row
  const [expandedZonesRiders, setExpandedZonesRiders] = useState<Record<string, boolean>>({})
  const toggleExpandZones = (riderId: string) => {
    setExpandedZonesRiders((prev) => ({
      ...prev,
      [riderId]: !prev[riderId],
    }))
  }

  // Export Excel State and Handler
  const [isExporting, setIsExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)

  const handleExportExcel = async () => {
    if (isExporting) return
    setIsExporting(true)
    setExportMessage(null)
    try {
      const q = new URLSearchParams(searchParams.toString())
      q.set("export", "true")
      const res = await fetch(`/api/admin/riders?${q.toString()}`)
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || "Failed to fetch riders for export")
      }
      const list = data.riders || []
      if (list.length === 0) {
        setExportMessage({ type: "error", text: "No riders found matching the current filters to export." })
        return
      }
      await exportRidersToExcel(list)
      setExportMessage({ type: "success", text: `Export successful! Downloaded all ${list.length} filtered riders to Excel.` })
      setTimeout(() => setExportMessage(null), 6000)
    } catch (err: any) {
      console.error("Export error:", err)
      setExportMessage({ type: "error", text: err?.message || "Failed to export riders." })
    } finally {
      setIsExporting(false)
    }
  }

  const fetchRiders = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const res = await fetch(`/api/admin/riders?${searchParams.toString()}`)
      const data = await res.json()
      if (res.ok) {
        setRiders(data.riders || [])
        setTotal(data.pagination?.total || 0)
        setTotalPages(data.pagination?.totalPages || 1)
        if (data.stats) {
          setStats(data.stats)
        }
      } else {
        setError(data.error || "Failed to load riders directory.")
      }
    } catch (err: any) {
      console.error("Failed to fetch riders:", err)
      setError(err?.message || "Failed to fetch riders.")
    } finally {
      setLoading(false)
    }
  }, [searchParams])

  useEffect(() => {
    fetchRiders()
  }, [fetchRiders])

  // Open Edit Modal
  const openEditModal = (rider: RiderItem) => {
    setSelectedRider(rider)
    setEditName(rider.name || "")
    setEditPhone(rider.phone || "")
    setEditCountryCode(rider.phoneCountryCode || "+232")
    setEditStatus(rider.rider?.status || "PENDING")
    setEditVehicleTypes(rider.rider?.vehicleTypes || [])
    setEditVehicleName(rider.rider?.vehicleName || "")
    setEditVehicleNumber(rider.rider?.vehicleNumber || "")
    setEditDrivingLicenseNo(rider.rider?.drivingLicenseNo || "")
    setEditSelectedZones(resolveEffectiveZones(rider.rider?.selectedZones, rider.rider?.selectedLocations))
    setEditSelectedLocations(rider.rider?.selectedLocations || [])
    setEditAdminFeedback(rider.rider?.adminFeedback || "")
    setEditAdminNotes(rider.rider?.adminNotes || "")
    setEditOnboardingCompleted(rider.rider?.onboardingCompleted ?? false)
    setEditPassword("")
    setEditNationalIdDoc(rider.rider?.nationalIdDoc || null)
    setEditDrivingLicenseDoc(rider.rider?.drivingLicenseDoc || null)
    setEditVehicleInsuranceDoc(rider.rider?.vehicleInsuranceDoc || null)
    setEditProfileImage(rider.image || rider.rider?.profileImage || null)

    // Payment fields
    setEditPaymentOption(rider.rider?.paymentOption || "Bank")
    setEditBankName(rider.rider?.bankName || "")
    setEditAccountHolderName(rider.rider?.accountHolderName || "")
    setEditAccountNumber(rider.rider?.accountNumber || "")
    setEditBbanNumber(rider.rider?.bbanNumber || "")
    setEditBranchName(rider.rider?.branchName || "")
    setEditBankAddress(rider.rider?.bankAddress || "")
    setEditMobileNumber(rider.rider?.mobileNumber || "")
    setEditAgentNumber(rider.rider?.agentNumber || "")

    setEditError(null)
    setEditSuccess(null)
    setEditModalOpen(true)
  }

  // Handle Create Rider Submit
  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateLoading(true)
    setCreateError(null)
    setCreateSuccess(null)

    try {
      const res = await fetch("/api/admin/riders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName,
          email: createEmail,
          phone: createPhone,
          phoneCountryCode: createCountryCode,
          paymentOption: createPaymentOption,
          bankName: createBankName,
          accountHolderName: createAccountHolderName,
          accountNumber: createAccountNumber,
          mobileNumber: createMobileNumber,
          agentNumber: createAgentNumber,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || "Failed to create rider.")
      }

      setCreateSuccess("Rider account created and welcome email dispatched!")
      setCreateName("")
      setCreateEmail("")
      setCreatePhone("")
      setCreateBankName("")
      setCreateAccountHolderName("")
      setCreateAccountNumber("")
      setCreateMobileNumber("")
      setCreateAgentNumber("")
      fetchRiders()
      setTimeout(() => {
        setCreateModalOpen(false)
        setCreateSuccess(null)
      }, 1500)
    } catch (err: any) {
      setCreateError(err.message || "Failed to create rider.")
    } finally {
      setCreateLoading(false)
    }
  }

  // Handle Edit Rider Submit
  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedRider) return

    if (editStatus === "APPROVED" && !editOnboardingCompleted) {
      setEditError("Cannot approve rider: Onboarding form and KYC documents must be marked as completed first.")
      return
    }

    setEditLoading(true)
    setEditError(null)
    setEditSuccess(null)

    try {
      const res = await fetch(`/api/admin/riders/${selectedRider.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          phone: editPhone,
          phoneCountryCode: editCountryCode,
          status: editStatus,
          vehicleTypes: editVehicleTypes,
          vehicleName: editVehicleName,
          vehicleNumber: editVehicleNumber,
          drivingLicenseNo: editDrivingLicenseNo,
          selectedZones: editSelectedZones,
          selectedLocations: editSelectedLocations,
          adminFeedback: editAdminFeedback,
          adminNotes: editAdminNotes,
          onboardingCompleted: editOnboardingCompleted,
          password: editPassword.trim().length >= 6 ? editPassword.trim() : undefined,
          nationalIdDoc: editNationalIdDoc,
          drivingLicenseDoc: editDrivingLicenseDoc,
          vehicleInsuranceDoc: editVehicleInsuranceDoc,
          profileImage: editProfileImage,
          paymentOption: editPaymentOption,
          bankName: editBankName,
          accountHolderName: editAccountHolderName,
          accountNumber: editAccountNumber,
          bbanNumber: editBbanNumber,
          branchName: editBranchName,
          bankAddress: editBankAddress,
          mobileNumber: editMobileNumber,
          agentNumber: editAgentNumber,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || "Failed to update rider.")
      }

      setEditSuccess("Rider profile updated successfully.")
      fetchRiders()
      setTimeout(() => {
        setEditModalOpen(false)
        setEditSuccess(null)
      }, 1200)
    } catch (err: any) {
      setEditError(err.message || "Failed to update rider.")
    } finally {
      setEditLoading(false)
    }
  }

  // Handle Resend Invite
  const handleResendInvite = async (riderId: string) => {
    try {
      setResendLoading(true)
      const res = await fetch(`/api/admin/riders/${riderId}/resend-invite`, {
        method: "POST",
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed to resend credentials.")
      alert(data.message || "Credentials re-sent successfully!")
    } catch (err: any) {
      alert(err.message || "Failed to resend credentials.")
    } finally {
      setResendLoading(false)
    }
  }

  // Handle Quick Suspend / Unsuspend Rider
  const handleToggleSuspend = async (riderItem: RiderItem, suspend: boolean) => {
    const actionLabel = suspend ? "suspend" : "unsuspend"
    const isOnboarded = Boolean(riderItem.rider?.onboardingCompleted)
    const restoreStatus = isOnboarded ? "APPROVED" : "PENDING"
    const confirmMessage = suspend
      ? `Are you sure you want to suspend rider "${riderItem.name || riderItem.email}"? The rider will be immediately blocked from logging into the rider portal.`
      : `Are you sure you want to unsuspend rider "${riderItem.name || riderItem.email}"? ${
          isOnboarded
            ? "Their active access will be restored."
            : "Their account will be set to Pending Review (onboarding pending)."
        }`

    if (!window.confirm(confirmMessage)) return

    try {
      setSuspendLoadingId(riderItem.id)
      const res = await fetch(`/api/admin/riders/${riderItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: suspend ? "SUSPENDED" : restoreStatus,
          isSuspended: suspend,
          ...(suspend ? {} : { isApproved: isOnboarded }),
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || `Failed to ${actionLabel} rider.`)
      }

      await fetchRiders()
    } catch (err: any) {
      alert(err.message || `Failed to ${actionLabel} rider.`)
    } finally {
      setSuspendLoadingId(null)
    }
  }


  // Handle Quick Approve Rider (Only possible if onboardingCompleted is true)
  const handleQuickApprove = async (riderItem: RiderItem) => {
    if (!riderItem.rider?.onboardingCompleted) {
      alert("Cannot approve rider: Onboarding form and KYC documents must be fully completed first.")
      return
    }

    if (!window.confirm(`Approve rider "${riderItem.name || riderItem.email}" for active delivery operations?`)) {
      return
    }

    try {
      setApproveLoadingId(riderItem.id)
      const res = await fetch(`/api/admin/riders/${riderItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "APPROVED",
          isApproved: true,
          isSuspended: false,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || "Failed to approve rider.")
      }

      await fetchRiders()
    } catch (err: any) {
      alert(err.message || "Failed to approve rider.")
    } finally {
      setApproveLoadingId(null)
    }
  }

  const getStatusBadge = (status?: string, isSuspended?: boolean, onboardingCompleted?: boolean) => {
    if (isSuspended || status === "SUSPENDED") {
      return (
        <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300">
          Suspended
        </Badge>
      )
    }
    if (status === "REJECTED") {
      return (
        <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300">
          Rejected (Needs Correction)
        </Badge>
      )
    }
    if (status === "APPROVED") {
      if (!onboardingCompleted) {
        return (
          <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 gap-1">
            <Clock className="w-3 h-3 text-amber-600" />
            Pending Onboarding
          </Badge>
        )
      }
      return (
        <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1">
          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
          Approved / Active
        </Badge>
      )
    }
    // Status is PENDING
    if (onboardingCompleted) {
      return (
        <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 gap-1 font-semibold">
          <ShieldAlert className="w-3 h-3 text-blue-600" />
          Pending Approval
        </Badge>
      )
    }
    return (
      <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 gap-1">
        <Clock className="w-3 h-3 text-amber-600" />
        Pending Onboarding
      </Badge>
    )
  }

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-4 sm:space-y-6 max-w-[1600px] mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2 sm:gap-2.5">
            <span className="p-1.5 sm:p-2 bg-blue-600/10 text-blue-600 rounded-xl">🚴</span>
            Delivery Riders Management
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 sm:mt-1">
            Create, inspect, and configure delivery riders, vehicle details, and active delivery zones.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchRiders()}
            disabled={loading}
            className="rounded-xl h-9 sm:h-10 gap-1.5 flex-1 sm:flex-none text-xs sm:text-sm"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 sm:w-4 sm:h-4", loading && "animate-spin")} />
            Refresh
          </Button>

          <Button
            onClick={handleExportExcel}
            disabled={isExporting || total === 0}
            className="rounded-xl h-9 sm:h-10 gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs text-xs sm:text-sm cursor-pointer"
          >
            {isExporting ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5" />
            )}
            Export Excel
          </Button>

          <Button
            onClick={() => {
              setCreateError(null)
              setCreateSuccess(null)
              setCreateModalOpen(true)
            }}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl h-9 sm:h-10 gap-1.5 shadow-xs flex-1 sm:flex-none text-xs sm:text-sm"
          >
            <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            Add New Rider
          </Button>
        </div>
      </div>

      {exportMessage && (
        <div
          className={cn(
            "p-3 rounded-xl border flex items-center justify-between text-xs sm:text-sm font-medium animate-in fade-in duration-200",
            exportMessage.type === "success"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
              : "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
          )}
        >
          <span>{exportMessage.text}</span>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            className="text-muted-foreground hover:text-foreground text-xs p-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* KPI METRICS RIBBON (ONBOARDING & STATUS BREAKDOWN) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
        <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border bg-card shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
            <span>Total Fleet</span>
            <Bike className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-foreground mt-1">{stats.totalAll}</div>
          <p className="text-[10px] text-muted-foreground mt-0.5 truncate">All registered riders</p>
        </div>

        <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border bg-card shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
            <span>Approved / Active</span>
            <CheckCircle2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-500 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-emerald-600 mt-1">{stats.totalApproved}</div>
          <p className="text-[10px] text-muted-foreground mt-0.5 truncate">Account approved</p>
        </div>

        <div
          onClick={() => updateFilter({ onboarding: urlOnboarding === "COMPLETED" ? null : "COMPLETED" })}
          className={cn(
            "p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border cursor-pointer transition-all shadow-2xs select-none",
            urlOnboarding === "COMPLETED"
              ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 ring-2 ring-emerald-500/20"
              : "bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/40 hover:border-emerald-400"
          )}
        >
          <div className="text-[10px] sm:text-[11px] font-bold text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
            <span>Onboarded Done</span>
            <CheckCircle2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">{stats.totalOnboarded}</div>
          <p className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 mt-0.5 font-medium truncate">Eligible for offers</p>
        </div>

        <div
          onClick={() => updateFilter({ onboarding: urlOnboarding === "PENDING" ? null : "PENDING" })}
          className={cn(
            "p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border cursor-pointer transition-all shadow-2xs select-none",
            urlOnboarding === "PENDING"
              ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500 ring-2 ring-amber-500/20"
              : "bg-amber-50/50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/40 hover:border-amber-400"
          )}
        >
          <div className="text-[10px] sm:text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center justify-between">
            <span>Onboard Incomplete</span>
            <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-600 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-amber-700 dark:text-amber-300 mt-1">{stats.totalOnboardingPending}</div>
          <p className="text-[10px] text-amber-700/80 dark:text-amber-300/80 mt-0.5 font-medium truncate">Blocked from delivery</p>
        </div>

        <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border bg-card shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
            <span>Admin Created</span>
            <User className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-purple-500 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-purple-600 mt-1">{stats.totalAdminCreated}</div>
          <p className="text-[10px] text-muted-foreground mt-0.5 truncate">Created via portal</p>
        </div>

        <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl border bg-card shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
            <span>Suspended</span>
            <Ban className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-red-500 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-red-600 mt-1">{stats.totalSuspended}</div>
          <p className="text-[10px] text-muted-foreground mt-0.5 truncate">Accounts locked</p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="p-3.5 sm:p-4 bg-card rounded-2xl border shadow-xs space-y-3">
        {/* Mobile Filter Header Toggle */}
        <div className="flex items-center justify-between lg:hidden">
          <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
            <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
            Filter Directory
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowMobileFilters((prev) => !prev)}
            className="h-8 px-2.5 text-xs rounded-xl gap-1.5"
          >
            <Filter className="w-3.5 h-3.5 text-blue-600" />
            <span>{showMobileFilters ? "Fewer Filters" : "More Filters"}</span>
            {activeFiltersCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600 text-white text-[10px] font-bold">
                {activeFiltersCount}
              </span>
            )}
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5 sm:gap-3">
          {/* Search (Always visible) */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search name, email, phone, vehicle..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 pr-8 h-10 rounded-xl text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch("")
                  updateFilter({ search: null })
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Registration Source Filter */}
          <div className={cn(!showMobileFilters && "hidden lg:block")}>
            <Select
              value={urlSource}
              onValueChange={(val) => updateFilter({ source: val })}
            >
              <SelectTrigger className="h-10 rounded-xl text-xs">
                <SelectValue placeholder="Registration Source" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Sources ({stats.totalAll})</SelectItem>
                <SelectItem value="ADMIN">Created by Admin ({stats.totalAdminCreated})</SelectItem>
                <SelectItem value="SELF">Self Registered ({stats.totalSelfRegistered})</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Onboarding Filter */}
          <div className={cn(!showMobileFilters && "hidden lg:block")}>
            <Select
              value={urlOnboarding}
              onValueChange={(val) => updateFilter({ onboarding: val })}
            >
              <SelectTrigger className="h-10 rounded-xl text-xs">
                <SelectValue placeholder="Onboarding Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Onboarding ({stats.totalAll})</SelectItem>
                <SelectItem value="COMPLETED">Onboarded Done ({stats.totalOnboarded})</SelectItem>
                <SelectItem value="PENDING">Pending Form ({stats.totalOnboardingPending})</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Status Filter */}
          <div className={cn(!showMobileFilters && "hidden lg:block")}>
            <Select
              value={urlStatus}
              onValueChange={(val) => updateFilter({ status: val })}
            >
              <SelectTrigger className="h-10 rounded-xl text-xs">
                <SelectValue placeholder="All Statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses ({stats.totalAll})</SelectItem>
                <SelectItem value="APPROVED">Approved / Active ({stats.totalApproved})</SelectItem>
                <SelectItem value="PENDING">Pending Onboarding ({stats.totalPending})</SelectItem>
                <SelectItem value="SUSPENDED">Suspended ({stats.totalSuspended})</SelectItem>
                <SelectItem value="REJECTED">Rejected ({stats.totalRejected})</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Zone Filter */}
          <div className={cn(!showMobileFilters && "hidden lg:block")}>
            <Select
              value={urlZone}
              onValueChange={(val) => updateFilter({ zone: val })}
            >
              <SelectTrigger className="h-10 rounded-xl text-xs">
                <SelectValue placeholder="Filter by Zone" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Delivery Zones</SelectItem>
                {LOCATION_ZONES.map((z) => (
                  <SelectItem key={z.zone} value={z.zone}>
                    {z.zone} ({z.regions.length} locations)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Specific Location Filter */}
          <div className={cn("relative", !showMobileFilters && "hidden lg:block")}>
            <Input
              type="text"
              placeholder="Search location (e.g. Lakka)..."
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              className="pr-8 h-10 rounded-xl text-xs"
            />
            {locationFilter && (
              <button
                type="button"
                onClick={() => {
                  setLocationFilter("")
                  updateFilter({ location: null })
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5"
                title="Clear location filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Horizontally Scrollable Filter Pills on Mobile */}
        <div className="pt-2 border-t border-border/40">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5 -mx-1 px-1">
            <span className="text-[11px] font-semibold text-muted-foreground shrink-0">Status:</span>
            {[
              { label: "All", value: "ALL", count: stats.totalAll },
              { label: "Approved", value: "APPROVED", count: stats.totalApproved },
              { label: "Pending", value: "PENDING", count: stats.totalPending },
              { label: "Suspended", value: "SUSPENDED", count: stats.totalSuspended },
              { label: "Rejected", value: "REJECTED", count: stats.totalRejected },
            ].map((s) => (
              <button
                key={s.value}
                onClick={() => updateFilter({ status: s.value })}
                className={cn(
                  "px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors shrink-0 flex items-center gap-1.5 select-none",
                  urlStatus === s.value
                    ? "bg-blue-600 text-white shadow-xs"
                    : "bg-muted hover:bg-muted/80 text-muted-foreground"
                )}
              >
                <span>{s.label}</span>
                <span
                  className={cn(
                    "text-[10px] px-1.5 py-0.2 rounded-full",
                    urlStatus === s.value
                      ? "bg-blue-700/90 text-white font-bold"
                      : "bg-background/80 text-foreground/70"
                  )}
                >
                  {s.count}
                </span>
              </button>
            ))}

            <span className="text-border shrink-0">|</span>

            <span className="text-[11px] font-semibold text-muted-foreground shrink-0">Onboarding:</span>
            {[
              { label: "All", value: "ALL", count: stats.totalAll },
              { label: "Onboarded", value: "COMPLETED", count: stats.totalOnboarded },
              { label: "Pending Form", value: "PENDING", count: stats.totalOnboardingPending },
            ].map((ob) => (
              <button
                key={ob.value}
                onClick={() => updateFilter({ onboarding: ob.value })}
                className={cn(
                  "px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors shrink-0 flex items-center gap-1.5 select-none",
                  urlOnboarding === ob.value
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "bg-muted hover:bg-muted/80 text-muted-foreground"
                )}
              >
                <span>{ob.label}</span>
                <span
                  className={cn(
                    "text-[10px] px-1.5 py-0.2 rounded-full",
                    urlOnboarding === ob.value
                      ? "bg-emerald-700/90 text-white font-bold"
                      : "bg-background/80 text-foreground/70"
                  )}
                >
                  {ob.count}
                </span>
              </button>
            ))}

            <span className="text-border shrink-0">|</span>

            <span className="text-[11px] font-semibold text-muted-foreground shrink-0">Source:</span>
            {[
              { label: "All Sources", value: "ALL", count: stats.totalAll },
              { label: "Admin Created", value: "ADMIN", count: stats.totalAdminCreated },
              { label: "Self Registered", value: "SELF", count: stats.totalSelfRegistered },
            ].map((src) => (
              <button
                key={src.value}
                onClick={() => updateFilter({ source: src.value })}
                className={cn(
                  "px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors shrink-0 flex items-center gap-1.5 select-none",
                  urlSource === src.value
                    ? "bg-purple-600 text-white shadow-xs"
                    : "bg-muted hover:bg-muted/80 text-muted-foreground"
                )}
              >
                <span>{src.label}</span>
                <span
                  className={cn(
                    "text-[10px] px-1.5 py-0.2 rounded-full",
                    urlSource === src.value
                      ? "bg-purple-700/90 text-white font-bold"
                      : "bg-background/80 text-foreground/70"
                  )}
                >
                  {src.count}
                </span>
              </button>
            ))}

            {activeFiltersCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={clearFilters}
                className="h-7 px-2.5 text-[11px] font-semibold text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-900/50 dark:hover:bg-rose-950/30 rounded-lg gap-1 shrink-0 ml-1"
              >
                <X className="w-3.5 h-3.5" />
                Reset Filters
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Riders Section: Mobile Cards (md:hidden) and Desktop Table (hidden md:block) */}
      <div className="border rounded-2xl bg-card shadow-xs overflow-hidden">
        {error ? (
          <div className="p-8 text-center text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-6 h-6 mx-auto mb-2 text-rose-500" />
            <p className="font-semibold text-sm">{error}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fetchRiders()}
              className="mt-3 text-xs rounded-xl"
            >
              Try Again
            </Button>
          </div>
        ) : loading ? (
          <div className="p-8 text-center text-muted-foreground">
            <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
            Loading riders directory...
          </div>
        ) : riders.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            <Bike className="w-10 h-10 mx-auto mb-3 text-slate-300 dark:text-slate-700" />
            <p className="font-semibold text-foreground text-sm">No riders found</p>
            <p className="text-xs mt-1">Try adjusting your search terms or filters.</p>
            {activeFiltersCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={clearFilters}
                className="mt-3 text-xs rounded-xl gap-1 text-blue-600 border-blue-200 hover:bg-blue-50 dark:hover:bg-blue-950/30"
              >
                <X className="w-3.5 h-3.5" />
                Clear All Filters
              </Button>
            )}
          </div>
        ) : (
          <>
            {/* MOBILE CARD VIEW (`md:hidden`) */}
            <div className="block md:hidden divide-y divide-border/60">
              {riders.map((r) => {
                const rawZones = (r.rider?.selectedZones as string[]) || []
                const locs = (r.rider?.selectedLocations as string[]) || []
                const zones = resolveEffectiveZones(rawZones, locs)
                const vehicles = (r.rider?.vehicleTypes as string[]) || []
                const devices = (r.rider?.deviceTokens as any[]) || []
                const isAdminCreated = Boolean(r.rider?.createdByAdmin)
                const isZonesExpanded = Boolean(expandedZonesRiders[r.id])

                return (
                  <div key={r.id} className="p-4 space-y-3 hover:bg-muted/10 transition-colors">
                    {/* Header: Avatar, Name, Email, Status Badge */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-blue-100 dark:bg-blue-950 flex items-center justify-center font-bold text-blue-700 dark:text-blue-300 overflow-hidden shrink-0 border border-blue-200/60 shadow-2xs">
                          {r.image || r.rider?.profileImage ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={r.image || r.rider?.profileImage!}
                              alt={r.name || "Rider"}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            (r.name?.[0] || r.email[0]).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-foreground truncate">
                            {r.name || "Unnamed Rider"}
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground truncate mt-0.5">
                            <Mail className="w-3 h-3 shrink-0" />
                            <span className="truncate">{r.email}</span>
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {getStatusBadge(r.rider?.status, r.rider?.isSuspended, r.rider?.onboardingCompleted)}
                      </div>
                    </div>

                    {/* Meta Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {isAdminCreated ? (
                        <Badge variant="outline" className="text-[10px] font-semibold bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 gap-1 inline-flex items-center">
                          <ShieldAlert className="w-2.5 h-2.5 text-purple-600" />
                          Admin Created
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px] font-semibold bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 inline-flex items-center">
                          <User className="w-2.5 h-2.5 text-emerald-600" />
                          Self Registered
                        </Badge>
                      )}

                      {r.rider?.onboardingCompleted ? (
                        <Badge
                          variant="outline"
                          className="bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-[10px] font-semibold"
                        >
                          <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                          Onboarded
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 gap-1 text-[10px] font-semibold"
                        >
                          <Clock className="w-2.5 h-2.5 text-amber-600" />
                          Pending Form
                        </Badge>
                      )}

                      {devices.length > 0 && (
                        <Badge variant="outline" className="text-[10px]">
                          {devices.length} {devices.length === 1 ? "device" : "devices"}
                        </Badge>
                      )}
                    </div>

                    {/* Contact & Vehicle Info Panel */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl bg-muted/30 text-xs border border-border/40">
                      {/* Phone */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground text-[11px] font-medium flex items-center gap-1">
                          <Phone className="w-3 h-3 text-slate-400" />
                          Phone:
                        </span>
                        {r.phone ? (
                          <a
                            href={`tel:${r.phoneCountryCode || "+232"}${r.phone}`}
                            className="font-semibold text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
                            title="Call rider"
                          >
                            <span>{r.phoneCountryCode} {r.phone}</span>
                          </a>
                        ) : (
                          <span className="text-muted-foreground text-[11px]">Not provided</span>
                        )}
                      </div>

                      {/* Vehicle Types */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground text-[11px] font-medium flex items-center gap-1">
                          <Bike className="w-3 h-3 text-slate-400" />
                          Vehicle:
                        </span>
                        <div className="flex flex-wrap justify-end gap-1">
                          {vehicles.length > 0 ? (
                            vehicles.map((v) => (
                              <Badge key={v} variant="secondary" className="text-[10px] px-1.5 py-0 font-normal">
                                {v.replace("_", " ")}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-muted-foreground text-[11px]">Not set</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Delivery Zones Accordion */}
                    <div className="pt-0.5">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" className="text-[10px] font-semibold bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300">
                            {zones.length} {zones.length === 1 ? "Zone" : "Zones"}
                          </Badge>
                          <span className="text-[11px] text-muted-foreground">({locs.length} locations)</span>
                        </div>

                        {zones.length > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleExpandZones(r.id)}
                            className="text-[11px] font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 flex items-center gap-0.5 cursor-pointer"
                          >
                            <span>{isZonesExpanded ? "Hide Zones" : "View Zones"}</span>
                            {isZonesExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </button>
                        )}
                      </div>

                      {isZonesExpanded && zones.length > 0 && (
                        <div className="mt-2 p-2.5 rounded-xl bg-blue-50/50 dark:bg-blue-950/20 border border-blue-200/60 dark:border-blue-900/40 flex flex-wrap gap-1 max-h-36 overflow-y-auto">
                          {zones.map((z) => (
                            <Badge key={z} variant="secondary" className="text-[10px] px-1.5 py-0.5 font-medium bg-blue-100/80 text-blue-900 border-blue-200 dark:bg-blue-900/40 dark:text-blue-200">
                              {z}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Actions Bar on Mobile */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() => openEditModal(r)}
                        className="h-8 px-3 text-xs rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium flex-1 shadow-2xs"
                      >
                        <Edit className="w-3.5 h-3.5 mr-1" />
                        Manage
                      </Button>

                      {/* Quick Approve Button if pending onboarding review */}
                      {r.rider?.onboardingCompleted && r.rider?.status === "PENDING" && !r.rider?.isSuspended && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={approveLoadingId === r.id}
                          onClick={() => handleQuickApprove(r)}
                          className="h-8 px-2.5 text-xs rounded-xl text-emerald-600 border-emerald-300 bg-emerald-50/50 hover:bg-emerald-100 hover:text-emerald-700"
                        >
                          {approveLoadingId === r.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                              Approve
                            </>
                          )}
                        </Button>
                      )}

                      {/* Quick Suspend / Unsuspend */}
                      {r.rider?.isSuspended || r.rider?.status === "SUSPENDED" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={suspendLoadingId === r.id}
                          onClick={() => handleToggleSuspend(r, false)}
                          className="h-8 px-2.5 text-xs rounded-xl text-emerald-600 border-emerald-200 hover:bg-emerald-50"
                        >
                          {suspendLoadingId === r.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                              Unsuspend
                            </>
                          )}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={suspendLoadingId === r.id}
                          onClick={() => handleToggleSuspend(r, true)}
                          className="h-8 px-2.5 text-xs rounded-xl text-red-600 border-red-200 hover:bg-red-50"
                        >
                          {suspendLoadingId === r.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <>
                              <Ban className="w-3.5 h-3.5 mr-1 text-red-600" />
                              Suspend
                            </>
                          )}
                        </Button>
                      )}

                      {/* Dropdown Menu */}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="h-8 w-8 p-0 rounded-xl">
                            <MoreVertical className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52 rounded-xl">
                          <DropdownMenuLabel className="text-xs">Rider Actions</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => openEditModal(r)}>
                            <Eye className="w-3.5 h-3.5 mr-2 text-slate-500" />
                            View Full Profile
                          </DropdownMenuItem>
                          {r.rider?.onboardingCompleted && r.rider?.status === "PENDING" && (
                            <DropdownMenuItem
                              onClick={() => handleQuickApprove(r)}
                              disabled={approveLoadingId === r.id}
                              className="text-emerald-600 focus:text-emerald-700 focus:bg-emerald-50 dark:focus:bg-emerald-950/30 cursor-pointer font-medium"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 mr-2 text-emerald-600" />
                              Approve Rider
                            </DropdownMenuItem>
                          )}
                          {!r.rider?.onboardingCompleted && (
                            <DropdownMenuItem
                              onClick={() => handleResendInvite(r.id)}
                              disabled={resendLoading}
                            >
                              <Send className="w-3.5 h-3.5 mr-2 text-blue-600" />
                              Resend Credentials
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          {r.rider?.isSuspended || r.rider?.status === "SUSPENDED" ? (
                            <DropdownMenuItem
                              onClick={() => handleToggleSuspend(r, false)}
                              disabled={suspendLoadingId === r.id}
                              className="text-emerald-600 focus:text-emerald-700 focus:bg-emerald-50 dark:focus:bg-emerald-950/30 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 mr-2 text-emerald-600" />
                              Unsuspend Rider
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onClick={() => handleToggleSuspend(r, true)}
                              disabled={suspendLoadingId === r.id}
                              className="text-red-600 focus:text-red-700 focus:bg-red-50 dark:focus:bg-red-950/30 cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5 mr-2 text-red-600" />
                              Suspend Rider
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* DESKTOP TABLE VIEW (`hidden md:block`) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/50 border-b text-muted-foreground uppercase text-[11px] font-bold tracking-wider">
                  <tr>
                    <th className="p-4 pl-5">Rider</th>
                    <th className="p-4">Contact</th>
                    <th className="p-4">Registration Source</th>
                    <th className="p-4">Vehicles</th>
                    <th className="p-4">Delivery Zones</th>
                    <th className="p-4">Status</th>
                    <th className="p-4">Onboarding</th>
                    <th className="p-4">Devices</th>
                    <th className="p-4 text-right pr-5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {riders.map((r) => {
                    const rawZones = (r.rider?.selectedZones as string[]) || []
                    const locs = (r.rider?.selectedLocations as string[]) || []
                    const zones = resolveEffectiveZones(rawZones, locs)
                    const vehicles = (r.rider?.vehicleTypes as string[]) || []
                    const devices = (r.rider?.deviceTokens as any[]) || []
                    const isAdminCreated = Boolean(r.rider?.createdByAdmin)
                    const isZonesExpanded = Boolean(expandedZonesRiders[r.id])

                    return (
                      <tr key={r.id} className="hover:bg-muted/30 transition-colors">
                        <td className="p-4 pl-5">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-950 flex items-center justify-center font-bold text-blue-700 dark:text-blue-300 overflow-hidden shrink-0 border">
                              {r.image || r.rider?.profileImage ? (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img
                                  src={r.image || r.rider?.profileImage!}
                                  alt={r.name || "Rider"}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                (r.name?.[0] || r.email[0]).toUpperCase()
                              )}
                            </div>
                            <div>
                              <div className="font-bold text-sm text-foreground">
                                {r.name || "Unnamed Rider"}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="p-4">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5 text-foreground font-medium">
                              <Mail className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                              <span className="truncate max-w-[180px]">{r.email}</span>
                            </div>
                            {r.phone && (
                              <div className="flex items-center gap-1.5 text-muted-foreground">
                                <Phone className="w-3.5 h-3.5 shrink-0" />
                                <span>{r.phoneCountryCode} {r.phone}</span>
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="p-4">
                          {isAdminCreated ? (
                            <Badge variant="outline" className="text-[11px] font-semibold bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 gap-1 inline-flex items-center">
                              <ShieldAlert className="w-3 h-3 text-purple-600" />
                              Admin Created
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 inline-flex items-center">
                              <User className="w-3 h-3 text-emerald-600" />
                              Self Registered
                            </Badge>
                          )}
                        </td>

                        <td className="p-4">
                          <div className="flex flex-wrap gap-1 max-w-[160px]">
                            {vehicles.length > 0 ? (
                              vehicles.map((v) => (
                                <Badge key={v} variant="secondary" className="text-[10px] px-1.5 py-0 font-normal">
                                  {v.replace("_", " ")}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-muted-foreground text-[11px]">Not set</span>
                            )}
                          </div>
                        </td>

                        <td className="p-4 align-top">
                          <div className="space-y-1.5 min-w-[180px] max-w-[280px]">
                            <div className="flex items-center gap-1.5">
                              <Badge variant="outline" className="text-[11px] font-semibold bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900">
                                {zones.length} {zones.length === 1 ? "Zone" : "Zones"}
                              </Badge>
                              <span
                                className="text-muted-foreground text-[11px]"
                                title={`${locs.length} total delivery locations selected`}
                              >
                                ({locs.length} locs)
                              </span>
                            </div>

                            {zones.length === 0 ? (
                              <span className="text-muted-foreground text-[11px]">No zones set</span>
                            ) : isZonesExpanded ? (
                              <div className="space-y-1.5 pt-0.5">
                                <div className="flex flex-wrap gap-1 max-h-[150px] overflow-y-auto pr-1">
                                  {zones.map((z) => (
                                    <Badge
                                      key={z}
                                      variant="secondary"
                                      className="text-[10px] px-1.5 py-0 font-medium bg-blue-50/80 text-blue-800 border-blue-200/80 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-900/60"
                                    >
                                      {z}
                                    </Badge>
                                  ))}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => toggleExpandZones(r.id)}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline cursor-pointer"
                                >
                                  <span>See less</span>
                                  <ChevronUp className="w-3 h-3" />
                                </button>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1">
                                  {zones.slice(0, 2).map((z) => (
                                    <Badge
                                      key={z}
                                      variant="secondary"
                                      className="text-[10px] px-1.5 py-0 font-medium bg-muted/80 text-foreground border border-border/50"
                                    >
                                      {z}
                                    </Badge>
                                  ))}
                                  {zones.length > 2 && (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpandZones(r.id)}
                                      className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline px-1 py-0 rounded"
                                    >
                                      <span>+{zones.length - 2} more</span>
                                      <ChevronDown className="w-2.5 h-2.5" />
                                    </button>
                                  )}
                                </div>
                                {zones.length > 2 && (
                                  <div>
                                    <button
                                      type="button"
                                      onClick={() => toggleExpandZones(r.id)}
                                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline cursor-pointer mt-0.5"
                                    >
                                      <span>See more</span>
                                      <ChevronDown className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="p-4">
                          {getStatusBadge(r.rider?.status, r.rider?.isSuspended, r.rider?.onboardingCompleted)}
                        </td>

                        <td className="p-4">
                          {r.rider?.onboardingCompleted ? (
                            <Badge
                              variant="outline"
                              className="bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-[10px] font-semibold"
                            >
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              Onboarded
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 gap-1 text-[10px] font-semibold"
                            >
                              <Clock className="w-3 h-3 text-amber-600" />
                              Pending Form
                            </Badge>
                          )}
                        </td>

                        <td className="p-4">
                          <Badge variant="outline" className="text-[11px]">
                            {devices.length} {devices.length === 1 ? "device" : "devices"}
                          </Badge>
                        </td>

                        <td className="p-4 text-right pr-5">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEditModal(r)}
                              className="h-8 px-2 text-xs rounded-lg text-blue-600 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/30"
                            >
                              <Edit className="w-3.5 h-3.5 mr-1" />
                              Manage
                            </Button>

                            {/* Quick Approve Button for Onboarded riders awaiting review */}
                            {r.rider?.onboardingCompleted && r.rider?.status === "PENDING" && !r.rider?.isSuspended && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={approveLoadingId === r.id}
                                onClick={() => handleQuickApprove(r)}
                                className="h-8 px-2.5 text-xs rounded-lg text-emerald-600 border-emerald-300 bg-emerald-50/50 hover:bg-emerald-100 hover:text-emerald-700 dark:bg-emerald-950/30 dark:border-emerald-800"
                                title="Approve rider for active deliveries"
                              >
                                {approveLoadingId === r.id ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                                    Approve
                                  </>
                                )}
                              </Button>
                            )}

                            {/* Quick Suspend / Unsuspend Button in Row */}
                            {r.rider?.isSuspended || r.rider?.status === "SUSPENDED" ? (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={suspendLoadingId === r.id}
                                onClick={() => handleToggleSuspend(r, false)}
                                className="h-8 px-2.5 text-xs rounded-lg text-emerald-600 border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 dark:border-emerald-900/50 dark:hover:bg-emerald-950/30"
                                title="Unsuspend / Reactivate Rider"
                              >
                                {suspendLoadingId === r.id ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                                    Unsuspend
                                  </>
                                )}
                              </Button>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={suspendLoadingId === r.id}
                                onClick={() => handleToggleSuspend(r, true)}
                                className="h-8 px-2.5 text-xs rounded-lg text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 dark:border-red-900/50 dark:hover:bg-red-950/30"
                                title="Suspend Rider"
                              >
                                {suspendLoadingId === r.id ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <>
                                    <Ban className="w-3.5 h-3.5 mr-1 text-red-600" />
                                    Suspend
                                  </>
                                )}
                              </Button>
                            )}

                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="sm" className="h-8 w-8 p-0 rounded-lg">
                                  <MoreVertical className="w-4 h-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-52 rounded-xl">
                                <DropdownMenuLabel className="text-xs">Rider Actions</DropdownMenuLabel>
                                <DropdownMenuItem onClick={() => openEditModal(r)}>
                                  <Eye className="w-3.5 h-3.5 mr-2 text-slate-500" />
                                  View Full Profile
                                </DropdownMenuItem>
                                {r.rider?.onboardingCompleted && r.rider?.status === "PENDING" && (
                                  <DropdownMenuItem
                                    onClick={() => handleQuickApprove(r)}
                                    disabled={approveLoadingId === r.id}
                                    className="text-emerald-600 focus:text-emerald-700 focus:bg-emerald-50 dark:focus:bg-emerald-950/30 cursor-pointer font-medium"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-2 text-emerald-600" />
                                    Approve Rider
                                  </DropdownMenuItem>
                                )}
                                {!r.rider?.onboardingCompleted && (
                                  <DropdownMenuItem
                                    onClick={() => handleResendInvite(r.id)}
                                    disabled={resendLoading}
                                  >
                                    <Send className="w-3.5 h-3.5 mr-2 text-blue-600" />
                                    Resend Credentials
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuSeparator />
                                {r.rider?.isSuspended || r.rider?.status === "SUSPENDED" ? (
                                  <DropdownMenuItem
                                    onClick={() => handleToggleSuspend(r, false)}
                                    disabled={suspendLoadingId === r.id}
                                    className="text-emerald-600 focus:text-emerald-700 focus:bg-emerald-50 dark:focus:bg-emerald-950/30 cursor-pointer"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-2 text-emerald-600" />
                                    Unsuspend Rider
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem
                                    onClick={() => handleToggleSuspend(r, true)}
                                    disabled={suspendLoadingId === r.id}
                                    className="text-red-600 focus:text-red-700 focus:bg-red-50 dark:focus:bg-red-950/30 cursor-pointer"
                                  >
                                    <Ban className="w-3.5 h-3.5 mr-2 text-red-600" />
                                    Suspend Rider
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination Bar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 border-t bg-muted/20 text-xs">
          <div className="text-muted-foreground">
            Showing <strong className="text-foreground">{riders.length}</strong> of <strong className="text-foreground">{total}</strong> riders
          </div>

          <div className="flex items-center gap-2">
            <Select
              value={perPage.toString()}
              onValueChange={(v) => {
                updateFilter({ perPage: v, page: "1" })
              }}
            >
              <SelectTrigger className="h-8 w-24 rounded-lg text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10 / page</SelectItem>
                <SelectItem value="25">25 / page</SelectItem>
                <SelectItem value="50">50 / page</SelectItem>
              </SelectContent>
            </Select>

            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => updateFilter({ page: Math.max(1, page - 1).toString() })}
                disabled={page <= 1 || loading}
                className="h-8 w-8 p-0 rounded-lg"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>

              <span className="px-2 font-medium">
                {page} / {totalPages || 1}
              </span>

              <Button
                variant="outline"
                size="sm"
                onClick={() => updateFilter({ page: Math.min(totalPages, page + 1).toString() })}
                disabled={page >= totalPages || loading}
                className="h-8 w-8 p-0 rounded-lg"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* CREATE RIDER MODAL */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent className="max-w-md w-[95vw] sm:w-full p-4 sm:p-6 rounded-2xl max-h-[90vh] flex flex-col overflow-hidden">
          <DialogHeader className="pr-8 pb-3 border-b">
            <DialogTitle className="text-base sm:text-lg font-bold flex items-center gap-2">
              <Plus className="w-5 h-5 text-blue-600 shrink-0" />
              Create Delivery Rider
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground mt-1">
              Admin-created riders receive an automatic welcome email containing auto-generated credentials and portal login link.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} className="flex-1 overflow-y-auto space-y-4 pr-1 pt-2">
            {createError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 text-xs border border-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{createError}</span>
              </div>
            )}

            {createSuccess && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs border border-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{createSuccess}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Full Name *</Label>
              <Input
                type="text"
                placeholder="e.g. Samuel Koroma"
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                required
                className="rounded-xl text-xs h-10"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Email Address *</Label>
              <Input
                type="email"
                placeholder="rider@example.com"
                value={createEmail}
                onChange={(e) => setCreateEmail(e.target.value)}
                required
                className="rounded-xl text-xs h-10"
              />
            </div>

            <div className="grid grid-cols-[105px_1fr] sm:grid-cols-[120px_1fr] gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Code *</Label>
                <CountryCodeSelect
                  value={createCountryCode}
                  onChange={(code) => setCreateCountryCode(code)}
                  className="rounded-xl text-xs h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Mobile Number *</Label>
                <Input
                  type="tel"
                  placeholder="e.g. 088994462 or 76123456"
                  value={createPhone}
                  onChange={(e) => setCreatePhone(e.target.value)}
                  required
                  className="rounded-xl text-xs h-10"
                />
              </div>
            </div>

            {/* Optional Payout Option */}
            <div className="pt-2 border-t space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Wallet className="w-3.5 h-3.5 text-blue-600" />
                <span>Payout Option (Optional)</span>
              </div>
              <div className="space-y-1">
                <Select
                  value={createPaymentOption}
                  onValueChange={(val) => setCreatePaymentOption(val)}
                >
                  <SelectTrigger className="h-9 rounded-xl text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Bank">Bank (Direct Transfer)</SelectItem>
                    <SelectItem value="Orange Money">Orange Money</SelectItem>
                    <SelectItem value="AfriMoney">AfriMoney</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {createPaymentOption === "Bank" ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <Input
                    placeholder="Bank Name"
                    value={createBankName}
                    onChange={(e) => setCreateBankName(e.target.value)}
                    className="h-9 text-xs rounded-xl"
                  />
                  <Input
                    placeholder="Account Number"
                    value={createAccountNumber}
                    onChange={(e) => setCreateAccountNumber(e.target.value)}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>
              ) : (
                <div className="space-y-1">
                  <Input
                    type="tel"
                    placeholder={`Registered ${createPaymentOption} Mobile Number`}
                    value={createMobileNumber}
                    onChange={(e) => setCreateMobileNumber(e.target.value)}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/40 text-xs text-blue-900 dark:text-blue-200">
              💡 <strong>Note:</strong> A temporary password will be auto-generated and emailed to the rider. On first login, they will configure their documents and delivery zones.
            </div>

            <DialogFooter className="pt-3 border-t flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateModalOpen(false)}
                disabled={createLoading}
                className="w-full sm:w-auto rounded-xl text-xs h-9"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createLoading}
                className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs h-9 gap-1.5 shadow-xs"
              >
                {createLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                Create & Send Invite
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT / MANAGE RIDER MODAL */}
      <Dialog open={editModalOpen} onOpenChange={setEditModalOpen}>
        <DialogContent className="max-w-4xl w-[95vw] sm:w-full max-h-[90vh] flex flex-col p-4 sm:p-6 rounded-2xl overflow-hidden">
          <DialogHeader className="pb-3 border-b pr-8">
            <DialogTitle className="text-base sm:text-lg font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <Bike className="w-5 h-5 text-blue-600 shrink-0" />
                <span className="truncate max-w-[200px] sm:max-w-[340px]">
                  Manage: {selectedRider?.name || selectedRider?.email}
                </span>
                {selectedRider?.rider?.createdByAdmin ? (
                  <Badge variant="outline" className="text-[10px] sm:text-[11px] font-semibold bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 gap-1 inline-flex items-center">
                    <ShieldAlert className="w-2.5 h-2.5 text-purple-600" />
                    Admin Created
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] sm:text-[11px] font-semibold bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 inline-flex items-center">
                    <User className="w-2.5 h-2.5 text-emerald-600" />
                    Self Registered
                  </Badge>
                )}
              </div>
              <div className="shrink-0 self-start sm:self-auto">
                {selectedRider && getStatusBadge(editStatus, editStatus === "SUSPENDED", editOnboardingCompleted)}
              </div>
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleEditSubmit} className="flex-1 overflow-y-auto space-y-4 pr-1 pt-1">
            {editError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 text-xs border border-red-200">
                {editError}
              </div>
            )}
            {editSuccess && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs border border-emerald-200">
                {editSuccess}
              </div>
            )}

            <Tabs defaultValue="overview" className="w-full">
              {/* Horizontally swipeable Tab Bar on Mobile, 5-col grid on Tablet/Desktop */}
              <div className="overflow-x-auto no-scrollbar -mx-1 px-1">
                <TabsList className="flex w-max sm:w-full sm:grid sm:grid-cols-5 rounded-xl bg-muted/60 p-1 gap-1">
                  <TabsTrigger value="overview" className="text-xs rounded-lg flex items-center gap-1.5 px-3 py-1.5 whitespace-nowrap">
                    <User className="w-3.5 h-3.5 shrink-0" />
                    <span>Overview</span>
                  </TabsTrigger>
                  <TabsTrigger value="documents" className="text-xs rounded-lg flex items-center gap-1.5 px-3 py-1.5 whitespace-nowrap">
                    <FileText className="w-3.5 h-3.5 shrink-0" />
                    <span>Documents</span>
                  </TabsTrigger>
                  <TabsTrigger value="payment" className="text-xs rounded-lg flex items-center gap-1.5 px-3 py-1.5 whitespace-nowrap">
                    <Wallet className="w-3.5 h-3.5 shrink-0" />
                    <span>Payout & Bank</span>
                  </TabsTrigger>
                  <TabsTrigger value="zones" className="text-xs rounded-lg flex items-center gap-1.5 px-3 py-1.5 whitespace-nowrap">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span>Delivery Zones</span>
                  </TabsTrigger>
                  <TabsTrigger value="devices" className="text-xs rounded-lg flex items-center gap-1.5 px-3 py-1.5 whitespace-nowrap">
                    <Bike className="w-3.5 h-3.5 shrink-0" />
                    <span>Devices & Logs</span>
                  </TabsTrigger>
                </TabsList>
              </div>

              {/* OVERVIEW TAB */}
              <TabsContent value="overview" className="space-y-4 pt-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Full Name</Label>
                    <Input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Account Status</Label>
                    <Select
                      value={editStatus}
                      onValueChange={(val: any) => {
                        if (val === "APPROVED" && !editOnboardingCompleted) {
                          setEditError("Cannot approve rider: Onboarding form and KYC documents must be completed first.")
                          return
                        }
                        setEditStatus(val)
                      }}
                    >
                      <SelectTrigger className="h-10 rounded-xl text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem
                          value="APPROVED"
                          disabled={!editOnboardingCompleted}
                          className={!editOnboardingCompleted ? "opacity-50 cursor-not-allowed" : ""}
                        >
                          Approved / Active {!editOnboardingCompleted ? "(Requires Onboarding)" : ""}
                        </SelectItem>
                        <SelectItem value="PENDING">Pending Review</SelectItem>
                        <SelectItem value="SUSPENDED">Suspended (Blocked from Login)</SelectItem>
                        <SelectItem value="REJECTED">Rejected (Needs Correction)</SelectItem>
                      </SelectContent>
                    </Select>
                    {!editOnboardingCompleted && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1 mt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Rider cannot be Approved until onboarding form and KYC documents are completed.
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-[105px_1fr] sm:grid-cols-[120px_1fr] gap-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Country Code</Label>
                    <CountryCodeSelect
                      value={editCountryCode}
                      onChange={(code) => setEditCountryCode(code)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Phone Number</Label>
                    <Input
                      type="tel"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>
                </div>

                {/* Vehicle Types Multi-Select */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Operated Vehicle Types</Label>
                  <VehicleTypeSelector
                    selectedTypes={editVehicleTypes}
                    onChange={setEditVehicleTypes}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Vehicle Brand / Model</Label>
                    <Input
                      type="text"
                      placeholder="e.g. Honda CB Shine 125"
                      value={editVehicleName}
                      onChange={(e) => setEditVehicleName(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Vehicle Plate Number</Label>
                    <Input
                      type="text"
                      placeholder="e.g. SL-204-AB"
                      value={editVehicleNumber}
                      onChange={(e) => setEditVehicleNumber(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Driving License Number</Label>
                    <Input
                      type="text"
                      placeholder="e.g. DL-889021"
                      value={editDrivingLicenseNo}
                      onChange={(e) => setEditDrivingLicenseNo(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>
                </div>

                {/* Admin Feedback (visible to rider on rejection) */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                    Admin Feedback (Shown to Rider if Rejected / Correction Needed)
                  </Label>
                  <Textarea
                    placeholder="e.g. Please re-upload a clearer copy of your Driving License..."
                    value={editAdminFeedback}
                    onChange={(e) => setEditAdminFeedback(e.target.value)}
                    rows={2}
                    className="rounded-xl text-xs"
                  />
                </div>

                {/* Direct Password Reset (Optional) */}
                <div className="space-y-1.5 pt-1">
                  <Label className="text-xs font-semibold">Set New Password (Optional)</Label>
                  <Input
                    type="password"
                    placeholder="Leave blank to keep existing password..."
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    className="rounded-xl text-xs h-10"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Enter at least 6 characters to immediately change the rider&apos;s login password.
                  </p>
                </div>

                {/* Onboarding Status Toggle */}
                <div className="flex items-center justify-between p-3.5 rounded-xl border bg-muted/30">
                  <div className="space-y-0.5">
                    <Label className="text-xs font-semibold cursor-pointer" htmlFor="editOnboardingCompleted">
                      Onboarding Status: {editOnboardingCompleted ? "Completed" : "Pending / Incomplete"}
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      {editOnboardingCompleted
                        ? "Completed — Rider has finished all profile setup & document uploads."
                        : "Incomplete — Rider will be prompted to finish onboarding upon login."}
                    </p>
                  </div>
                  <button
                    type="button"
                    id="editOnboardingCompleted"
                    onClick={() => {
                      setEditOnboardingCompleted((prev) => {
                        const nextVal = !prev
                        if (!nextVal && editStatus === "APPROVED") {
                          setEditStatus("PENDING")
                        }
                        return nextVal
                      })
                    }}
                    className={cn(
                      "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                      editOnboardingCompleted ? "bg-emerald-600" : "bg-gray-200 dark:bg-gray-700"
                    )}
                  >
                    <span
                      className={cn(
                        "pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out",
                        editOnboardingCompleted ? "translate-x-5" : "translate-x-0"
                      )}
                    />
                  </button>
                </div>

                {/* Internal Admin Notes */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Internal Admin Notes (Private)</Label>
                  <Textarea
                    placeholder="Notes for admin reference..."
                    value={editAdminNotes}
                    onChange={(e) => setEditAdminNotes(e.target.value)}
                    rows={2}
                    className="rounded-xl text-xs"
                  />
                </div>
              </TabsContent>

              {/* DOCUMENTS TAB */}
              <TabsContent value="documents" className="space-y-4 pt-3">
                <div className="p-3 bg-muted/40 rounded-xl text-xs text-muted-foreground">
                  View and update rider verification documents. You can preview existing files or click to upload replacement documents.
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <DocUploadPreview
                    label="National ID / Passport"
                    value={editNationalIdDoc}
                    onChange={(file) => {
                      if (!file) {
                        setEditNationalIdDoc(null)
                        return
                      }
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setEditNationalIdDoc(reader.result)
                        }
                      }
                      reader.readAsDataURL(file)
                    }}
                  />

                  <DocUploadPreview
                    label="Driving License"
                    value={editDrivingLicenseDoc}
                    onChange={(file) => {
                      if (!file) {
                        setEditDrivingLicenseDoc(null)
                        return
                      }
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setEditDrivingLicenseDoc(reader.result)
                        }
                      }
                      reader.readAsDataURL(file)
                    }}
                  />

                  <DocUploadPreview
                    label="Vehicle Insurance / Registration"
                    value={editVehicleInsuranceDoc}
                    onChange={(file) => {
                      if (!file) {
                        setEditVehicleInsuranceDoc(null)
                        return
                      }
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setEditVehicleInsuranceDoc(reader.result)
                        }
                      }
                      reader.readAsDataURL(file)
                    }}
                  />

                  <DocUploadPreview
                    label="Profile Photo"
                    value={editProfileImage}
                    onChange={(file) => {
                      if (!file) {
                        setEditProfileImage(null)
                        return
                      }
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setEditProfileImage(reader.result)
                        }
                      }
                      reader.readAsDataURL(file)
                    }}
                  />
                </div>
              </TabsContent>

              {/* PAYOUT & BANK TAB */}
              <TabsContent value="payment" className="space-y-4 pt-3">
                <div className="p-3 bg-muted/40 rounded-xl text-xs text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Configure automated payout methods and banking credentials for this delivery rider.</span>
                  </div>
                  {selectedRider?.rider?.id && (
                    <AdminPaymentUnlockButton
                      partnerType="RIDER"
                      partnerId={selectedRider.rider.id}
                      partnerName={selectedRider.name || "Rider"}
                      isAccepted={selectedRider.rider.status === "APPROVED"}
                      className="h-8 text-xs"
                    />
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Payment Option *</Label>
                  <Select
                    value={editPaymentOption}
                    onValueChange={(val) => setEditPaymentOption(val)}
                  >
                    <SelectTrigger className="h-10 rounded-xl text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Bank">Bank (Direct Transfer)</SelectItem>
                      <SelectItem value="Orange Money">Orange Money (Mobile Wallet)</SelectItem>
                      <SelectItem value="AfriMoney">AfriMoney (Mobile Wallet)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {editPaymentOption === "Bank" ? (
                  <div className="space-y-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border text-xs">
                    <div className="font-semibold flex items-center gap-2 text-foreground">
                      <Building2 className="w-4 h-4 text-blue-600" />
                      Commercial Bank Details
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Bank Name</Label>
                        <Input
                          type="text"
                          placeholder="e.g. Sierra Leone Commercial Bank"
                          value={editBankName}
                          onChange={(e) => setEditBankName(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Account Holder Name</Label>
                        <Input
                          type="text"
                          placeholder="Full name on bank account"
                          value={editAccountHolderName}
                          onChange={(e) => setEditAccountHolderName(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Account Number</Label>
                        <Input
                          type="text"
                          placeholder="e.g. 0102938475"
                          value={editAccountNumber}
                          onChange={(e) => setEditAccountNumber(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">BBAN Number</Label>
                        <Input
                          type="text"
                          placeholder="Basic Bank Account Number"
                          value={editBbanNumber}
                          onChange={(e) => setEditBbanNumber(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Branch Name / IFSC</Label>
                        <Input
                          type="text"
                          placeholder="Branch location or code"
                          value={editBranchName}
                          onChange={(e) => setEditBranchName(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Bank Address</Label>
                        <Input
                          type="text"
                          placeholder="e.g. Freetown, Sierra Leone"
                          value={editBankAddress}
                          onChange={(e) => setEditBankAddress(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4 p-4 rounded-xl bg-gradient-to-br from-amber-500/10 to-orange-500/5 border border-amber-500/20 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-foreground">
                      <div className="w-7 h-7 rounded-full bg-amber-600 text-white flex items-center justify-center font-bold text-[10px]">
                        {editPaymentOption === "Orange Money" ? "OM" : "AM"}
                      </div>
                      {editPaymentOption} Mobile Wallet
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Registered Mobile Number</Label>
                        <Input
                          type="tel"
                          placeholder="e.g. 076123456"
                          value={editMobileNumber}
                          onChange={(e) => setEditMobileNumber(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-medium">Agent / Merchant Code (Optional)</Label>
                        <Input
                          type="text"
                          placeholder="e.g. AG-12345"
                          value={editAgentNumber}
                          onChange={(e) => setEditAgentNumber(e.target.value)}
                          className="h-9 rounded-lg text-xs bg-background"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </TabsContent>

              {/* ZONES TAB */}
              <TabsContent value="zones" className="space-y-3 pt-3">
                <ZoneLocationPicker
                  selectedLocations={editSelectedLocations}
                  onChange={(locs, zones) => {
                    setEditSelectedLocations(locs)
                    setEditSelectedZones(zones)
                  }}
                />
              </TabsContent>

              {/* DEVICES TAB */}
              <TabsContent value="devices" className="space-y-3 pt-3">
                <div className="p-3 bg-muted/40 rounded-xl text-xs text-muted-foreground">
                  Registered device tokens for notifications (Laptops, Phones, Tablets).
                </div>

                <div className="space-y-2">
                  {(selectedRider?.rider?.deviceTokens || []).length === 0 ? (
                    <div className="p-6 text-center text-xs text-muted-foreground border rounded-xl">
                      No active device tokens recorded yet.
                    </div>
                  ) : (
                    selectedRider?.rider?.deviceTokens?.map((dev, idx) => (
                      <div key={idx} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 border rounded-xl bg-card text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold text-foreground capitalize">
                            {dev.platform.replace("_", " ")}
                          </span>
                          <p className="text-[11px] text-muted-foreground font-mono break-all max-w-[280px] sm:max-w-[420px]">
                            {dev.token}
                          </p>
                        </div>
                        <Badge variant="outline" className="text-[10px] shrink-0 self-start sm:self-auto">
                          Active: {new Date(dev.lastActiveAt).toLocaleString()}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>
              </TabsContent>
            </Tabs>

            <DialogFooter className="pt-3 border-t flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <div className="w-full sm:w-auto">
                {!selectedRider?.rider?.onboardingCompleted && !editOnboardingCompleted ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => selectedRider && handleResendInvite(selectedRider.id)}
                    disabled={resendLoading}
                    className="w-full sm:w-auto text-xs text-blue-600 hover:text-blue-700 h-9 rounded-xl font-medium"
                  >
                    <Send className="w-3.5 h-3.5 mr-1" />
                    Resend Credentials Email
                  </Button>
                ) : selectedRider ? (
                  editStatus === "SUSPENDED" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setEditStatus(editOnboardingCompleted ? "APPROVED" : "PENDING")}
                      className="w-full sm:w-auto text-xs rounded-xl border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 h-9 font-medium"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                      Unsuspend Rider
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setEditStatus("SUSPENDED")}
                      className="w-full sm:w-auto text-xs rounded-xl border-red-300 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 h-9 font-medium"
                    >
                      <Ban className="w-3.5 h-3.5 mr-1" />
                      Suspend Rider
                    </Button>
                  )
                ) : null}
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditModalOpen(false)}
                  disabled={editLoading}
                  className="flex-1 sm:flex-initial rounded-xl text-xs h-9"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={editLoading}
                  className="flex-1 sm:flex-initial bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs h-9 shadow-xs"
                >
                  {editLoading ? "Saving Changes..." : "Save Changes"}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
