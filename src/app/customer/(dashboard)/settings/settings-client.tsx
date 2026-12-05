"use client"

import { useState, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { Eye, EyeOff, Scale, Settings as SettingsIcon, User, UserX } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { PageLoader } from "@/components/ui/page-loader"
import { ProfilePictureInput } from "@/components/profile-picture-input"
import { validatePassword } from "@/lib/password-validation"
import { validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"
import { LegalPolicyTabContent } from "@/components/legal/legal-policy-tab-content"
import { DeleteAccountTabContent } from "@/components/account/delete-account-tab-content"
import { CountryCodeSelect } from "@/ui/country-code-select"
import { cn } from "@/lib/utils"

type UserProfile = {
  id: string
  name: string | null
  email: string | null
  image: string | null
  phone: string | null
  phoneCountryCode: string | null
}

export function CustomerSettingsClient() {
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
  const [user, setUser] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [showCurrentPassword, setShowCurrentPassword] = useState(false)

  useEffect(() => {
    fetch("/api/customer/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then(setUser)
      .finally(() => setLoading(false))
  }, [])

  async function saveProfile(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    setSuccess(null)
    const form = e.currentTarget
    const fd = new FormData(form)
    const phone = ((fd.get("phone") as string | null) ?? "").trim()
    const phoneCountryCode = ((fd.get("phoneCountryCode") as string | null) ?? "").trim()
    const phoneValidation = validateRegistrationPhoneAndCountryCode(phone, phoneCountryCode)
    if (!phoneValidation.isValid) {
      setError(phoneValidation.error || "Please enter a valid phone number and country code.")
      return
    }
    const emailValue = ((fd.get("email") as string | null) ?? "").trim()
    if (emailValue && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setError("Please enter a valid email address.")
      return
    }
    const password = ((fd.get("password") as string) ?? "").trim()
    const confirmPassword = ((fd.get("confirmPassword") as string) ?? "").trim()
    if (password || confirmPassword) {
      if (password !== confirmPassword) {
        setError("New password and confirm password do not match.")
        return
      }
      const passwordValidation = validatePassword(password)
      if (!passwordValidation.isValid) {
        setError(passwordValidation.error || "Weak password")
        return
      }
    }
    const hasFile = fd.get("profileImage") instanceof File && (fd.get("profileImage") as File).size > 0
    setSaving(true)
    let isReloading = false
    try {
      let updateResponse: Response
      if (hasFile) {
        updateResponse = await fetch("/api/customer/settings", { method: "PUT", body: fd })
      } else {
        updateResponse = await fetch("/api/customer/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: fd.get("name") || undefined,
            email: fd.get("email") !== null ? emailValue : undefined,
            image: (fd.get("image") as string) || undefined,
            phone,
            phoneCountryCode,
            password: password || undefined,
            currentPassword: (fd.get("currentPassword") as string) || undefined,
          }),
        })
      }
      if (!updateResponse.ok) {
        const payload = await updateResponse.json().catch(() => null) as { error?: string } | null
        setError(payload?.error || "Failed to update profile.")
        return
      }
      const res = await fetch("/api/customer/settings", { cache: "no-store" })
      if (res.ok) {
        const freshUser = await res.json() as UserProfile
        setUser(freshUser)
        if (update) {
          await update({
            name: freshUser.name,
            email: freshUser.email,
            phone: freshUser.phone,
            image: freshUser.image,
          }).catch(() => {})
        }
        setSuccess("Profile updated successfully! Reloading...")
        isReloading = true
        setTimeout(() => {
          window.location.reload()
        }, 1500)
      }
      setShowPassword(false)
      setShowConfirmPassword(false)
    } catch (err: any) {
      setError(err?.message || "Network error. Please try again.")
    } finally {
      if (!isReloading) {
        setSaving(false)
      }
    }
  }

  if (loading || !user) return <PageLoader message="Loading profile…" />

  return (
    <div className="container mx-auto py-8 max-w-5xl">
      <div className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold">Account Settings</h1>
      </div>

      {/* Settings Tab Navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 mb-8 pb-2">
        <button
          type="button"
          onClick={() => handleTabChange("general")}
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-2xl transition-all",
            activeTab === "general"
              ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
              : "text-slate-600 hover:text-indigo-600 hover:bg-indigo-50"
          )}
        >
          <User className="w-4 h-4" />
          <span>Profile & Security</span>
        </button>
        <button
          type="button"
          onClick={() => handleTabChange("legal")}
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-2xl transition-all",
            activeTab === "legal"
              ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
              : "text-slate-600 hover:text-indigo-600 hover:bg-indigo-50"
          )}
        >
          <Scale className="w-4 h-4 text-emerald-400" />
          <span>Legal & Policies</span>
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
        <DeleteAccountTabContent role="CUSTOMER" panelName="Customer Account" panelSlug="customer" />
      ) : activeTab === "legal" ? (
        <LegalPolicyTabContent role="CUSTOMER" />
      ) : (
        <Card className="rounded-3xl border-slate-200 shadow-sm">
        <CardHeader>
          <CardTitle>Account Information</CardTitle>
          <CardDescription>
            Update your personal information. Phone and country code are required.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveProfile} className="space-y-4">
            {error && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            )}
            {success && (
              <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
                {success}
              </div>
            )}
            <div className="space-y-2">
              <Label>Profile picture</Label>
              <ProfilePictureInput currentImage={user.image} fileInputName="profileImage" urlInputName="image" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email (Optional)</Label>
              <Input id="email" name="email" type="email" defaultValue={user.email || ""} placeholder="customer@example.com" />
              <p className="text-xs text-muted-foreground">Add your email to receive order updates, delivery tracking, and receipts via email.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input id="name" name="name" defaultValue={user.name || ""} placeholder="Your name" />
            </div>
            <div className="grid gap-4 md:grid-cols-[130px_1fr]">
              <div className="space-y-2">
                <Label htmlFor="phoneCountryCode">Country code</Label>
                <CountryCodeSelect
                  id="phoneCountryCode"
                  name="phoneCountryCode"
                  defaultValue={user.phoneCountryCode || "+232"}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Phone</Label>
                <Input
                  id="phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  defaultValue={user.phone || ""}
                  placeholder="e.g. 088994462 or 88994462"
                  pattern="^[+]?[0-9\s\-().]+$"
                  title="Enter a valid phone number."
                  required
                />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="currentPassword">Current password</Label>
                <div className="relative">
                  <Input
                    id="currentPassword"
                    name="currentPassword"
                    type={showCurrentPassword ? "text" : "password"}
                    placeholder="Enter current password"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowCurrentPassword((value) => !value)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                  >
                    {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">New password</Label>
                <div className="relative">
                  <Input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    placeholder="At least 8 characters"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-label={showPassword ? "Hide new password" : "Show new password"}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1 text-xs text-gray-500">Must contain uppercase, lowercase, a number, and a special character.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPassword">Confirm new password</Label>
                <div className="relative">
                  <Input
                    id="confirmPassword"
                    name="confirmPassword"
                    type={showConfirmPassword ? "text" : "password"}
                    placeholder="Re-enter new password"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowConfirmPassword((value) => !value)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                  >
                    {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Leave password fields empty if you do not want to change your password.
            </p>
            <Button type="submit" disabled={saving}>{saving ? "Saving..." : "Save changes"}</Button>
          </form>
        </CardContent>
      </Card>
      )}
    </div>
  )
}
