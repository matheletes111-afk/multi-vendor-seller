"use client"

import { useState, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { Eye, EyeOff, FileText, CheckCircle2, AlertCircle, Camera, User, LogOut, LayoutDashboard, Settings as SettingsIcon, Info, Scale, UserX } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Checkbox } from "@/ui/checkbox-v2"
import { PageLoader } from "@/components/ui/page-loader"
import { ProfilePictureInput } from "@/components/profile-picture-input"
import { LegalPolicyTabContent } from "@/components/legal/legal-policy-tab-content"
import { DeleteAccountTabContent } from "@/components/account/delete-account-tab-content"
import { cn } from "@/lib/utils"
import { validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"
import { CountryCodeSelect } from "@/ui/country-code-select"
import { PaymentLockBanner, type PartnerPaymentLockInfo } from "@/components/settings/payment-lock-banner"

const CUISINES = [
  "Italian", "Indian", "Chinese", "Japanese", "Mexican", "Thai", "French", "American", "Mediterranean", "Continental", "Pizza", "Pasta", "Biryani", "Burgers", "Fast Food", "Salads", "Desserts", "Bakeries", "Beverages", "Arabic", "Turkish", "Lebanese", "Greek", "Spanish", "Korean", "Vietnamese", "African", "Caribbean", "Brazilian", "Steakhouse", "Seafood", "Sushi", "BBQ", "Sandwiches", "Healthy", "Vegan", "Ice Cream", "Coffee & Tea", "Juices", "Other"
]

const SERVICE_TYPES = [
  "Delivery", "Dine-in", "Takeaway"
]

export default function RestaurantSettingsClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { update } = useSession()
  const [activeTab, setActiveTab] = useState<"general" | "legal" | "delete-account">(() => {
    const tab = searchParams.get("tab")
    if (tab === "legal") return "legal"
    if (tab === "delete-account" || tab === "delete") return "delete-account"
    return "general"
  })

  const handleTabChange = (tab: "general" | "legal" | "delete-account") => {
    setActiveTab(tab)
    const params = new URLSearchParams(searchParams.toString())
    if (tab === "general") {
      params.delete("tab")
    } else {
      params.set("tab", tab)
    }
    const newUrl = params.toString() ? `?${params.toString()}` : window.location.pathname
    router.replace(newUrl, { scroll: false })
  }

  useEffect(() => {
    const tab = searchParams.get("tab")
    if (tab === "legal") setActiveTab("legal")
    else if (tab === "delete-account" || tab === "delete") setActiveTab("delete-account")
    else if (!tab || tab === "general") setActiveTab("general")
  }, [searchParams])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [seller, setSeller] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [showCurrentPassword, setShowCurrentPassword] = useState(false)
  const [haveGst, setHaveGst] = useState(false)
  const [paymentOption, setPaymentOption] = useState<string>("Bank")
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([])
  const [selectedServices, setSelectedServices] = useState<string[]>([])
  const [previews, setPreviews] = useState<Record<string, { file: File, url: string }>>({})

  useEffect(() => {
    async function loadData() {
      try {
        const res = await fetch("/api/restaurant-seller/settings")
        if (res.ok) {
          const s = await res.json()
          setSeller(s)
          if (s.businessInfo) setHaveGst(!!s.businessInfo.haveGst)
          if (s.bankDetails) {
            const opt = s.bankDetails.paymentOption || 
              (s.bankDetails.preferredPayoutMethod === "Mobile Wallet" || s.bankDetails.preferredPayoutMethod === "Mobile Money" || s.bankDetails.mobileMoneyOption
                ? (s.bankDetails.mobileMoneyOption?.toLowerCase().includes("afri") ? "AfriMoney" : "Orange Money")
                : "Bank")
            setPaymentOption(opt)
          }
          if (s.primaryCuisine) {
              if (Array.isArray(s.primaryCuisine)) {
                  setSelectedCuisines(s.primaryCuisine)
              } else if (typeof s.primaryCuisine === "string") {
                  try {
                      const c = JSON.parse(s.primaryCuisine)
                      if (Array.isArray(c)) setSelectedCuisines(c)
                  } catch { /* ignore */ }
              }
          }
          if (s.serviceTypes) {
              if (Array.isArray(s.serviceTypes)) {
                  setSelectedServices(s.serviceTypes)
              } else if (typeof s.serviceTypes === "string") {
                  try {
                      const sv = JSON.parse(s.serviceTypes)
                      if (Array.isArray(sv)) setSelectedServices(sv)
                  } catch { /* ignore */ }
              }
          }
          if (s.isApproved) {
            update({ isApproved: true, status: s.status || "APPROVED" }).catch(() => {})
            if (typeof window !== "undefined" && window.location.search.includes("error=AccountPendingApproval")) {
              const url = new URL(window.location.href)
              url.searchParams.delete("error")
              window.history.replaceState({}, "", url.pathname + (url.search ? url.search : ""))
            }
          }
        }
      } finally {
        setLoading(false)
      }
    }
    loadData()

    const handleApprovalChanged = (e: any) => {
      const detail = e?.detail
      if (!detail) return
      setSeller((prev: any) => {
        if (!prev) return prev
        return {
          ...prev,
          isApproved: detail.isApproved,
          status: detail.status,
          adminFeedback: detail.adminFeedback,
        }
      })
      if (detail.isApproved) {
        if (typeof window !== "undefined" && window.location.search.includes("error=AccountPendingApproval")) {
          const url = new URL(window.location.href)
          url.searchParams.delete("error")
          window.history.replaceState({}, "", url.pathname + (url.search ? url.search : ""))
        }
      }
    }

    window.addEventListener("approval:status_changed", handleApprovalChanged)
    return () => {
      window.removeEventListener("approval:status_changed", handleApprovalChanged)
    }
  }, [update])

  const paramsError = searchParams.get("error")

  const getErrorMessage = (err: string | null) => {
    if (!err) return null
    if (err === "AccountPendingApproval") {
      if (seller?.isApproved) return null
      return "Your account is currently pending approval by our administration team. You will be notified once your account has been verified and active."
    }
    return err
  }

  async function handleSave(e: React.FormEvent<HTMLFormElement>, section: string) {
    e.preventDefault()
    setSaving(section)
    setError(null)
    setSuccess(null)

    const form = e.currentTarget
    const formData = new FormData(form)
    formData.append("section", section)
    
    // Attach compressed preview files for inputs in this section form
    Object.entries(previews).forEach(([k, val]) => {
      if (val?.file && (form.elements.namedItem(k) || form.querySelector(`[name="${k}"]`))) {
        formData.set(k, val.file)
      }
    })
    
    if (section === "property") {
        selectedCuisines.forEach(c => formData.append("cuisines", c))
        selectedServices.forEach(s => formData.append("services", s))
    }

    if (section === "bank") {
      const chosenOption = paymentOption || (formData.get("paymentOption") as string)?.trim() || "Bank"
      formData.set("paymentOption", chosenOption)
      if (chosenOption !== "Bank") {
        const mobileNumber = (formData.get("mobileNumber") as string)?.trim()
        if (!mobileNumber) {
          setError(`Mobile Number is required for ${chosenOption}.`)
          setSaving(null)
          return
        }
      }
    }

    if (section === "user") {
        const phone = (formData.get("phone") as string | null)?.trim()
        const phoneCountryCode = (formData.get("phoneCountryCode") as string | null)?.trim()
        if (!phone || !phoneCountryCode) {
            setError("Phone and country code are required.")
            setSaving(null)
            return
        }
        const validation = validateRegistrationPhoneAndCountryCode(phone, phoneCountryCode)
        if (!validation.isValid) {
            setError(validation.error || "Please enter a valid phone number and country code.")
            setSaving(null)
            return
        }
    }

    let isReloading = false
    try {
        const res = await fetch("/api/restaurant-seller/settings", { method: "PUT", body: formData })
        if (!res.ok) {
            const data = await res.json()
            throw new Error(data.error || "Failed to update settings")
        }
        isReloading = false
        if (section === "user") {
            setSuccess("Profile details updated successfully! Reloading...")
            isReloading = true
            setTimeout(() => {
                window.location.reload()
            }, 1500)
        } else {
            setSuccess(`${section.charAt(0).toUpperCase() + section.slice(1)} details updated successfully!`)
            const refresh = await fetch("/api/restaurant-seller/settings")
            if (refresh.ok) setSeller(await refresh.json())
        }
    } catch (err: any) {
        setError(err.message)
    } finally {
        if (!isReloading) {
            setSaving(null)
        }
    }
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>, key: string) => {
    const rawFile = e.target.files?.[0]
    if (!rawFile) return
    setError(null)

    let file: File = rawFile

    if (rawFile.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|avif|bmp|tiff?)$/i.test(rawFile.name)) {
      try {
        const { compressImage } = await import("@/lib/image-compressor")
        const compressed = await compressImage(rawFile, 1200, 1200, 0.8)
        file = compressed

        try {
          const dataTransfer = new DataTransfer()
          dataTransfer.items.add(compressed)
          e.target.files = dataTransfer.files
        } catch (dtErr) {
          console.warn("Could not set e.target.files via DataTransfer:", dtErr)
        }
      } catch (err) {
        console.error("Image compression error:", err)
      }
    }

    if (file.size > 4.5 * 1024 * 1024) {
      setError("File size exceeds 4.5 MB limit. Please select or compress a smaller file.")
      e.target.value = ""
      setPreviews(prev => {
        const copy = { ...prev }
        if (copy[key]) URL.revokeObjectURL(copy[key].url)
        delete copy[key]
        return copy
      })
      return
    }

    const url = URL.createObjectURL(file)
    setPreviews(prev => {
      if (prev[key]) URL.revokeObjectURL(prev[key].url)
      return { ...prev, [key]: { file, url } }
    })
  }

  if (loading || !seller) return <PageLoader message="Loading restaurant settings…" />

  const isApproved = seller.isApproved
  const isPending = seller.status === "PENDING"
  const isCorrection = seller.status === "CORRECTION_NEEDED"
  const isRejected = seller.status === "REJECTED"

  return (
    <div className="container mx-auto py-8 px-4 max-w-5xl">
      <div className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold">Restaurant Settings</h1>
        <div className="flex gap-2">
            {!isApproved && isPending && <Badge variant="outline" className="bg-yellow-100 text-yellow-800 border-yellow-200">Pending Approval</Badge>}
            {isCorrection && <Badge variant="destructive">Correction Needed</Badge>}
            {isRejected && <Badge variant="destructive">Rejected</Badge>}
            {isApproved && <Badge className="bg-green-100 text-green-800 border-green-200">Approved & Active</Badge>}
        </div>
      </div>

      {!isApproved && (
        <Alert className="mb-6 border-blue-200 bg-blue-50/80 text-blue-950 dark:bg-blue-950/40 dark:text-blue-200 dark:border-blue-800">
          <Info className="h-5 w-5 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
          <div>
            <AlertTitle className="font-semibold text-blue-900 dark:text-blue-100 text-base">Starter Package Notice</AlertTitle>
            <AlertDescription className="text-sm mt-1 text-blue-800 dark:text-blue-300 leading-relaxed">
              You are currently on the <strong>Free Starter Package</strong>. After your account is reviewed and approved by Admin, you will be able to select and switch to your desired subscription package from the Subscription page.
            </AlertDescription>
          </div>
        </Alert>
      )}

      {(getErrorMessage(paramsError) || error) && (
        <Alert variant="destructive" className="mb-6">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{getErrorMessage(paramsError) || error}</AlertDescription>
        </Alert>
      )}

      {success && (
        <Alert className="mb-6 border-green-200 bg-green-50 text-green-800">
          <CheckCircle2 className="h-4 w-4 text-green-600" />
          <AlertTitle>Success</AlertTitle>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      )}

      {isCorrection && seller.adminFeedback && (
          <Alert variant="destructive" className="mb-6 border-2">
            <AlertTitle className="font-bold">Admin Feedback:</AlertTitle>
            <AlertDescription className="text-lg italic">"{seller.adminFeedback}"</AlertDescription>
          </Alert>
      )}

      {/* Settings Tab Navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 mb-8 pb-2">
        <button
          type="button"
          onClick={() => handleTabChange("general")}
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-2xl transition-all",
            activeTab === "general"
              ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
              : "text-slate-600 hover:text-emerald-600 hover:bg-emerald-50"
          )}
        >
          <SettingsIcon className="w-4 h-4" />
          <span>Restaurant & Account Settings</span>
        </button>
        <button
          type="button"
          onClick={() => handleTabChange("legal")}
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-2xl transition-all",
            activeTab === "legal"
              ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
              : "text-slate-600 hover:text-emerald-600 hover:bg-emerald-50"
          )}
        >
          <Scale className="w-4 h-4 text-amber-400" />
          <span>Terms & Policies</span>
        </button>
        <button
          type="button"
          onClick={() => handleTabChange("delete-account")}
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-2xl transition-all",
            activeTab === "delete-account"
              ? "bg-rose-600 text-white shadow-md"
              : "text-rose-600 hover:text-rose-700 hover:bg-rose-50"
          )}
        >
          <UserX className="w-4 h-4" />
          <span>Delete Account</span>
        </button>
      </div>

      {activeTab === "delete-account" ? (
        <DeleteAccountTabContent
          role="SELLER_RESTAURANT"
          panelName="Restaurant Partner Account"
          panelSlug="restaurant-seller"
        />
      ) : activeTab === "legal" ? (
        <LegalPolicyTabContent
          role="SELLER_RESTAURANT"
          isAcceptedOnboarding={!!seller?.agreement?.agreedToTerms}
        />
      ) : (
        <div className="grid gap-8">
        {/* USER INFO */}
        <Card>
          <CardHeader><CardTitle>Account Profile</CardTitle><CardDescription>Primary login and contact info</CardDescription></CardHeader>
          <CardContent>
            <form onSubmit={(e) => handleSave(e, "user")} className="space-y-4">
               <div className="grid md:grid-cols-2 gap-4">
                   <div className="space-y-2">
                     <Label>Email (Optional)</Label>
                     <Input
                       name="email"
                       type="email"
                       defaultValue={seller.user.email || ""}
                       placeholder="restaurant@example.com"
                     />
                     <p className="text-[11px] text-muted-foreground">Add your email to receive order alerts, invoices, and password reset codes via email.</p>
                   </div>
                   <div className="space-y-2"><Label>Full Name</Label><Input name="name" defaultValue={seller.user.name || ""} /></div>
               </div>
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Country Code</Label>
                    <CountryCodeSelect
                      name="phoneCountryCode"
                      defaultValue={seller.user.phoneCountryCode || "+232"}
                    />
                  </div>
                  <div className="space-y-2"><Label>Phone Number</Label><Input name="phone" defaultValue={seller.user.phone || ""} /></div>
                </div>
                <div className="grid md:grid-cols-2 gap-4 border-t pt-4">
                  <div className="space-y-2">
                    <Label>Current Password (Required for password change)</Label>
                    <div className="relative">
                      <Input 
                        name="currentPassword" 
                        type={showCurrentPassword ? "text" : "password"} 
                        placeholder="Enter current password" 
                        className="pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>New Password (Optional)</Label>
                    <div className="relative">
                      <Input 
                        name="password" 
                        type={showPassword ? "text" : "password"} 
                        placeholder="Leave blank to keep current" 
                        className="pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">Must be at least 8 characters and contain uppercase, lowercase, a number, and a special character.</p>
                  </div>
                </div>
               <div className="pt-2"><Label>Profile Picture</Label><ProfilePictureInput currentImage={seller.user.image} fileInputName="profileImage" urlInputName="image" /></div>
               <Button type="submit" disabled={saving === "user"}>{saving === "user" ? "Saving..." : "Update Profile"}</Button>
            </form>
          </CardContent>
        </Card>

        {/* BUSINESS INFO */}
        <Card>
          <CardHeader><CardTitle>Business Details</CardTitle><CardDescription>Legal restaurant entity information</CardDescription></CardHeader>
          <CardContent>
            <form onSubmit={(e) => handleSave(e, "business")} className="space-y-4">
               <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-2"><Label>Legal Business Name</Label><Input name="businessName" defaultValue={seller.businessInfo?.businessName || ""} /></div>
                  <div className="space-y-2">
                    <Label>Business Type</Label>
                    <Select name="businessType" defaultValue={seller.businessInfo?.businessType || "Individual"}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Individual">Individual</SelectItem>
                        <SelectItem value="Proprietor">Proprietor</SelectItem>
                        <SelectItem value="Partnership">Partnership</SelectItem>
                        <SelectItem value="Company">Company</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
               </div>
               <div className="grid md:grid-cols-2 gap-4 pt-4 border-t">
                  <div className="space-y-2"><Label>Business Registration Number</Label><Input name="businessRegNumber" defaultValue={seller.businessInfo?.businessRegNumber || ""} placeholder="e.g. BRN-123456" /></div>
                  <div className="space-y-2"><Label>TIN / PAN Number</Label><Input name="taxIdNumber" defaultValue={seller.businessInfo?.taxIdNumber || ""} /></div>
               </div>
               <div className="pt-4 border-t">
                  <div className="flex items-center gap-2">
                      <Checkbox id="haveGst" name="haveGst" value="true" checked={haveGst} onChange={(e: any) => setHaveGst(e.target.checked)} />
                      <Label htmlFor="haveGst" className="cursor-pointer">Business has GST</Label>
                  </div>
               </div>
               <div className="grid md:grid-cols-2 gap-4 pt-4 border-t">
                  <div className="space-y-2">
                    <Label htmlFor="managerName">Manager (POC) Name *</Label>
                    <Input id="managerName" name="managerName" defaultValue={seller.businessInfo?.managerName || ""} required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="pocContact">POC Contact Number *</Label>
                    <Input id="pocContact" name="pocContact" defaultValue={seller.businessInfo?.pocContact || ""} required />
                  </div>
               </div>
               {haveGst && (
                   <div className="grid md:grid-cols-2 gap-4 p-4 bg-slate-50 rounded-xl border animate-in fade-in zoom-in-95 duration-200">
                      <div className="space-y-2"><Label>GST Number</Label><Input name="gstInvNo" defaultValue={seller.businessInfo?.gstInvNo || ""} /></div>
                      <div className="space-y-2"><Label>GST Customer Name</Label><Input name="gstCustomerName" defaultValue={seller.businessInfo?.gstCustomerName || ""} /></div>
                   </div>
               )}
               <div className="grid md:grid-cols-2 gap-4 pt-4 border-t">
                  <div className="space-y-2"><Label>Street Address</Label><Input name="street" defaultValue={seller.businessInfo?.street || ""} placeholder="Street name / building" /></div>
                  <div className="space-y-2"><Label>Landmark</Label><Input name="landmark" defaultValue={seller.businessInfo?.landmark || ""} /></div>
               </div>
               <div className="grid md:grid-cols-3 gap-4 pt-4 border-t">
                  <div className="space-y-2"><Label>City</Label><Input name="city" defaultValue={seller.businessInfo?.city || ""} /></div>
                  <div className="space-y-2"><Label>Area / District</Label><Input name="district" defaultValue={seller.businessInfo?.district || ""} /></div>
                  <div className="space-y-2"><Label>State</Label><Input name="state" defaultValue={seller.businessInfo?.state || ""} /></div>
               </div>
               <div className="pt-2">
                  <Label>Registration Certificate</Label>
                  <div className="flex items-center gap-3 mt-1">
                     <Input name="busRegCert" type="file" className="max-w-xs" onChange={(e) => handleFileChange(e, "busRegCert")} />
                     {seller.businessInfo?.busRegCertUrl && <a href={seller.businessInfo.busRegCertUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                  </div>
               </div>
               <div className="pt-2">
                  <Label>City Council Certificate (Optional)</Label>
                  <div className="flex items-center gap-3 mt-1">
                     <Input name="cityCouncilCert" type="file" className="max-w-xs" onChange={(e) => handleFileChange(e, "cityCouncilCert")} />
                     {seller.businessInfo?.cityCouncilCertUrl && <a href={seller.businessInfo.cityCouncilCertUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                  </div>
               </div>
               <div className="pt-2">
                  <Label>GST TIN Certificate</Label>
                  <div className="flex items-center gap-3 mt-1">
                     <Input name="gstTinCert" type="file" className="max-w-xs" onChange={(e) => handleFileChange(e, "gstTinCert")} />
                     {seller.businessInfo?.gstTinCertUrl && <a href={seller.businessInfo.gstTinCertUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                  </div>
               </div>
               <div className="pt-2">
                  <Label>Proof of Address (Edsa, Guma, etc.) (Optional)</Label>
                  <div className="flex items-center gap-3 mt-1">
                     <Input name="addressProof" type="file" className="max-w-xs" onChange={(e) => handleFileChange(e, "addressProof")} />
                     {seller.businessInfo?.addressProofUrl && <a href={seller.businessInfo.addressProofUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                  </div>
               </div>
               <Button type="submit" disabled={saving === "business"}>{saving === "business" ? "Saving..." : "Update Business Info"}</Button>
            </form>
          </CardContent>
        </Card>

        {/* KYC & LICENSE */}
        <Card>
          <CardHeader><CardTitle>KYC & Food License</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={(e) => handleSave(e, "kyc")} className="space-y-4">
               <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>ID Type</Label>
                    <Select name="idType" defaultValue={seller.kyc?.idType || "National ID Card"}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="National ID Card">National ID Card</SelectItem>
                        <SelectItem value="Passport">Passport</SelectItem>
                        <SelectItem value="Driver's License">Driver's License</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2"><Label>ID Number</Label><Input name="idNumber" defaultValue={seller.kyc?.idNumber || ""} /></div>
               </div>
               <div className="space-y-2 pt-4 border-t">
                  <Label>Food License Number</Label>
                  <Input name="foodLicenseNumber" defaultValue={seller.kyc?.foodLicenseNumber || ""} />
               </div>
               <div className="grid md:grid-cols-2 gap-4 pt-2">
                  <div className="space-y-2">
                    <Label>ID Front</Label>
                    <div className="mt-1">
                      {seller.kyc?.idFrontUrl && <a href={seller.kyc.idFrontUrl} target="_blank" className="text-primary hover:underline text-xs flex items-center gap-1 mb-2"><FileText className="h-4 w-4" /> View Current</a>}
                      <Input name="idFront" type="file" onChange={(e) => handleFileChange(e, "idFront")} />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>ID Back</Label>
                    <div className="mt-1">
                      {seller.kyc?.idBackUrl && <a href={seller.kyc.idBackUrl} target="_blank" className="text-primary hover:underline text-xs flex items-center gap-1 mb-2"><FileText className="h-4 w-4" /> View Current</a>}
                      <Input name="idBack" type="file" onChange={(e) => handleFileChange(e, "idBack")} />
                    </div>
                  </div>
               </div>
               <div className="grid md:grid-cols-2 gap-4 pt-2 border-t">
                  <div className="space-y-2">
                    <Label>Selfie Verification</Label>
                    <div className="mt-1">
                      {seller.kyc?.selfieUrl && <a href={seller.kyc.selfieUrl} target="_blank" className="text-primary hover:underline text-xs flex items-center gap-1 mb-2"><FileText className="h-4 w-4" /> View Current</a>}
                      <Input name="selfie" type="file" onChange={(e) => handleFileChange(e, "selfie")} />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>Food License Copy</Label>
                    <div className="mt-1">
                      {seller.kyc?.foodLicenseUrl && <a href={seller.kyc.foodLicenseUrl} target="_blank" className="text-primary hover:underline text-xs flex items-center gap-1 mb-2"><FileText className="h-4 w-4" /> View Current</a>}
                      <Input name="foodLicense" type="file" onChange={(e) => handleFileChange(e, "foodLicense")} />
                    </div>
                  </div>
               </div>
               <Button type="submit" disabled={saving === "kyc"}>{saving === "kyc" ? "Saving..." : "Update KYC & License"}</Button>
            </form>
          </CardContent>
        </Card>

        {/* OUTLET INFO */}
        <Card>
           <CardHeader><CardTitle>Outlet Visuals & Setup</CardTitle></CardHeader>
           <CardContent>
             <form onSubmit={(e) => handleSave(e, "property")} className="space-y-6">
                <div className="space-y-2"><Label>Estimate Restaurant Count</Label><Input name="estimateRestaurantCount" type="number" defaultValue={seller.estimateRestaurantCount || ""} /></div>
                
                <div className="grid md:grid-cols-2 gap-6 pt-4 border-t">
                   <div className="space-y-3">
                      <Label>Primary Cuisines</Label>
                      <div className="grid grid-cols-1 gap-1 p-3 bg-slate-50 rounded-xl border max-h-40 overflow-y-auto">
                        {CUISINES.map(c => (
                            <label key={c} className="flex items-center gap-2 cursor-pointer p-1">
                               <input 
                                  type="checkbox" 
                                  checked={selectedCuisines.includes(c)}
                                  onChange={(e) => {
                                      if (e.target.checked) setSelectedCuisines([...selectedCuisines, c])
                                      else setSelectedCuisines(selectedCuisines.filter(x => x !== c))
                                  }}
                               />
                               <span className="text-xs font-medium">{c}</span>
                            </label>
                        ))}
                      </div>
                   </div>
                   <div className="space-y-3">
                      <Label>Service Types</Label>
                      <div className="grid grid-cols-1 gap-1 p-3 bg-slate-50 rounded-xl border">
                        {SERVICE_TYPES.map(s => (
                            <label key={s} className="flex items-center gap-2 cursor-pointer p-1">
                               <input 
                                  type="checkbox" 
                                  checked={selectedServices.includes(s)}
                                  onChange={(e) => {
                                      if (e.target.checked) setSelectedServices([...selectedServices, s])
                                      else setSelectedServices(selectedServices.filter(x => x !== s))
                                  }}
                               />
                               <span className="text-xs font-medium">{s}</span>
                            </label>
                        ))}
                      </div>
                   </div>
                </div>

                <div className="grid md:grid-cols-3 gap-6 pt-4 border-t">
                   <div className="space-y-2">
                      <Label>Restaurant Logo</Label>
                      <div className="mt-1 flex flex-col items-center gap-2 p-4 border rounded-xl bg-slate-50">
                        { (previews.logo || seller.logo) && <img src={previews.logo ? previews.logo.url : seller.logo} className="w-20 h-20 object-cover rounded-lg border shadow-sm" /> }
                        <Input name="logo" type="file" accept="image/*" onChange={(e) => handleFileChange(e, "logo")} />
                      </div>
                   </div>
                   <div className="space-y-2">
                      <Label>Banner Image (Optional)</Label>
                      <div className="mt-1 flex flex-col items-center gap-2 p-4 border rounded-xl bg-slate-50">
                        { (previews.banner || seller.banner) && <img src={previews.banner ? previews.banner.url : seller.banner} className="w-full aspect-video object-cover rounded-lg border shadow-sm" /> }
                        <Input name="banner" type="file" accept="image/*" onChange={(e) => handleFileChange(e, "banner")} />
                      </div>
                   </div>
                   <div className="space-y-2">
                      <Label>Main Outlet Photo</Label>
                      <div className="mt-1 flex flex-col items-center gap-2 p-4 border rounded-xl bg-slate-50">
                        { (previews.mainPhoto || seller.mainPhoto) && <img src={previews.mainPhoto ? previews.mainPhoto.url : seller.mainPhoto} className="w-full aspect-video object-cover rounded-lg border shadow-sm" /> }
                        <Input name="mainPhoto" type="file" accept="image/*" onChange={(e) => handleFileChange(e, "mainPhoto")} />
                      </div>
                   </div>
                </div>
                <Button type="submit" disabled={saving === "property"}>{saving === "property" ? "Saving..." : "Update Outlet Visuals"}</Button>
             </form>
           </CardContent>
        </Card>

        {/* BANK DETAILS */}
        {(() => {
          const isPaymentLocked = Boolean(seller.paymentLock?.isLocked)
          return (
        <Card id="bank">
           <CardHeader><CardTitle>Payment & Payout Details</CardTitle></CardHeader>
           <CardContent>
             <PaymentLockBanner
               paymentLock={seller.paymentLock as PartnerPaymentLockInfo | null}
               userEmail={seller.user?.email}
               onLockUpdated={(nextLock) =>
                 setSeller((prev: any) => (prev ? { ...prev, paymentLock: nextLock } : prev))
               }
             />
             <form
               key={`bank-${seller.paymentLock?.lockStatus || "init"}-${seller.bankDetails?.updatedAt || ""}`}
               onSubmit={(e) => handleSave(e, "bank")}
               className="space-y-4"
             >
                <fieldset disabled={isPaymentLocked} className="space-y-4 disabled:opacity-75">
                <div className="space-y-2">
                  <Label htmlFor="paymentOption">Payment Option *</Label>
                  <select
                    id="paymentOption"
                    name="paymentOption"
                    value={paymentOption}
                    onChange={(e) => setPaymentOption(e.target.value)}
                    className="w-full h-11 sm:h-12 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="Bank">Bank</option>
                    <option value="Orange Money">Orange Money</option>
                    <option value="AfriMoney">AfriMoney</option>
                  </select>
                  <p className="text-xs text-muted-foreground">
                    Select Bank for wire transfers, or Orange Money / AfriMoney for instant mobile wallet payouts.
                  </p>
                </div>

                {paymentOption === "Bank" ? (
                  <div className="space-y-4 pt-2">
                    <div className="grid md:grid-cols-2 gap-4">
                       <div className="space-y-2"><Label>Bank Name</Label><Input name="bankName" defaultValue={seller.bankDetails?.bankName || ""} /></div>
                       <div className="space-y-2"><Label>Bank Address</Label><Input name="bankAddress" defaultValue={seller.bankDetails?.bankAddress || ""} /></div>
                    </div>
                    <div className="grid md:grid-cols-2 gap-4">
                       <div className="space-y-2"><Label>Account Holder</Label><Input name="accountHolderName" defaultValue={seller.bankDetails?.accountHolderName || ""} /></div>
                       <div className="space-y-2"><Label>Account Number</Label><Input name="accountNumber" defaultValue={seller.bankDetails?.accountNumber || ""} /></div>
                    </div>
                    <div className="grid md:grid-cols-2 gap-4">
                       <div className="space-y-2"><Label>BBAN Number</Label><Input name="bbanNumber" defaultValue={seller.bankDetails?.bbanNumber || ""} /></div>
                       <div className="space-y-2"><Label>Branch / IFSC</Label><Input name="branchName" defaultValue={seller.bankDetails?.branchName || ""} /></div>
                    </div>
                    <div className="grid md:grid-cols-2 gap-4 pt-2">
                       <div className="space-y-2">
                          <Label>Bank Passbook / Cheque Copy (Optional)</Label>
                          <div className="flex items-center gap-3 mt-1">
                             <Input name="passbook" type="file" onChange={(e) => handleFileChange(e, "passbook")} />
                             {seller.bankDetails?.passbookUrl && <a href={seller.bankDetails.passbookUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                          </div>
                       </div>
                       <div className="space-y-2">
                          <Label>Bank Letter with Account No. (Optional)</Label>
                          <div className="flex items-center gap-3 mt-1">
                             <Input name="bankLetter" type="file" onChange={(e) => handleFileChange(e, "bankLetter")} />
                             {seller.bankDetails?.bankLetterUrl && <a href={seller.bankDetails.bankLetterUrl} target="_blank" className="text-primary hover:underline text-sm flex items-center gap-1"><FileText className="h-4 w-4" /> View Current</a>}
                          </div>
                       </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border bg-emerald-50/20 space-y-4 pt-2">
                    <div className="flex items-center gap-2 pb-2 border-b border-emerald-100">
                      <div className="w-8 h-8 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-xs">
                        {paymentOption === "Orange Money" ? "OM" : "AM"}
                      </div>
                      <span className="font-semibold text-sm">{paymentOption} Account Information</span>
                    </div>
                    <div className="grid md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="mobileNumber">Mobile Number *</Label>
                        <Input
                          id="mobileNumber"
                          name="mobileNumber"
                          defaultValue={seller.bankDetails?.mobileNumber || ""}
                          placeholder="e.g., 076123456 / +232 76 123456"
                          required
                        />
                        <p className="text-xs text-muted-foreground">Phone number registered with {paymentOption}.</p>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="agentNumber">Agent Number <span className="text-muted-foreground font-normal">(Optional - for payments)</span></Label>
                        <Input
                          id="agentNumber"
                          name="agentNumber"
                          defaultValue={seller.bankDetails?.agentNumber || ""}
                          placeholder="e.g., AG-98765 (Optional)"
                        />
                        <p className="text-xs text-muted-foreground">Your merchant or agent code (can be added later for payouts).</p>
                      </div>
                    </div>
                  </div>
                )}
                </fieldset>
                {!isPaymentLocked && (
                  <Button type="submit" disabled={saving === "bank"}>{saving === "bank" ? "Saving..." : "Update Payment Info"}</Button>
                )}
             </form>
           </CardContent>
        </Card>
          )
        })()}
      </div>
      )}
    </div>
  )
}
