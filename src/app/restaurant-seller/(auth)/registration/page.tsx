"use client"

import { TurnstileWidget } from "@/components/auth/turnstile-widget"

import { useState } from "react"
import { signIn, signOut } from "next-auth/react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import Image from "next/image"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Checkbox } from "@/ui/checkbox-v2"
import { Alert, AlertDescription } from "@/ui/alert"
import { AlertCircle, Eye, EyeOff } from "lucide-react"

import { validateRegistrationPhoneAndCountryCode } from "@/lib/phone-validation"
import { validatePassword } from "@/lib/password-validation"
import { CountryCodeSelect } from "@/ui/country-code-select"

export default function RestaurantSellerRegistrationPage() {
  const router = useRouter()
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [turnstileToken, setTurnstileToken] = useState("")
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError("")

    const formData = new FormData(e.currentTarget)
    const data = Object.fromEntries(formData.entries())

    const phone = data.phone as string
    const phoneCountryCode = data.phoneCountryCode as string

    if (!phone || !phoneCountryCode) {
      setError("Country code and phone are required")
      return
    }

    const phoneValidation = validateRegistrationPhoneAndCountryCode(phone, phoneCountryCode)
    if (!phoneValidation.isValid) {
      setError(phoneValidation.error || "Invalid phone number or country code")
      return
    }

    const password = data.password as string
    if (!password) {
      setError("Password is required")
      return
    }
    const passwordValidation = validatePassword(password)
    if (!passwordValidation.isValid) {
      setError(passwordValidation.error || "Weak password")
      return
    }

    // Update with cleaned values and turnstile token
    data.phone = phoneValidation.cleanedPhone!
    data.phoneCountryCode = phoneValidation.cleanedCountryCode!
    data.turnstileToken = turnstileToken

    setLoading(true)

    try {
      const res = await fetch("/api/restaurant-seller/auth/registration", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(turnstileToken ? { "x-turnstile-token": turnstileToken } : {}),
        },
        body: JSON.stringify(data),
      })

      const result = await res.json()
      if (res.ok) {
        const rawEmail = typeof data.email === "string" ? data.email.trim() : ""
        const nextQuery = rawEmail
          ? `email=${encodeURIComponent(rawEmail)}`
          : `phone=${encodeURIComponent(phoneValidation.cleanedPhone!)}&phoneCountryCode=${encodeURIComponent(phoneValidation.cleanedCountryCode!)}`
        router.push(`/restaurant-seller/verify-otp?${nextQuery}&from=registration`)
      } else {
        setTurnstileResetKey((k) => k + 1)
        setError(result.error || "Registration failed. Please try again.")
      }
    } catch {
      setTurnstileResetKey((k) => k + 1)
      setError("Something went wrong. Please check your connection.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50/90 p-4">
      <div className="w-full max-w-[500px] rounded-3xl bg-white p-8 shadow-xl">
        <div className="mb-6 flex justify-center">
          <a href="/">
            <Image src="/images/logo.png" alt="Logo" width={180} height={48} className="h-12 w-auto object-contain" />
          </a>
        </div>
        <h1 className="text-center text-2xl font-semibold text-gray-900">Restaurant Seller Registration</h1>
        <p className="mt-1 text-center text-sm text-gray-500">Create your restaurant seller account</p>

        <form onSubmit={handleSubmit} className="mt-8 space-y-4">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-2">
            <Label htmlFor="name">Full Name</Label>
            <Input id="name" name="name" placeholder="John Doe" required className="rounded-xl" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="email">Work Email <span className="text-gray-400 font-normal">(Optional)</span></Label>
            <Input id="email" name="email" type="email" placeholder="john@restaurant.com" className="rounded-xl" />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[110px_1fr]">
            <div className="space-y-2">
              <Label htmlFor="phoneCountryCode">Country Code</Label>
              <CountryCodeSelect
                id="phoneCountryCode"
                name="phoneCountryCode"
                defaultValue="+232"
                required
                className="rounded-xl"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="phone">Phone Number <span className="text-red-500">*</span></Label>
              <Input id="phone" name="phone" type="tel" placeholder="e.g. 088994462 or 9876543210" pattern="^[0-9\s\-()]+$" title="Phone number must contain only numbers." required className="rounded-xl" />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <div className="relative">
              <Input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                required
                className="rounded-xl pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <p className="mt-1 text-xs text-gray-500">Must be at least 8 characters and contain uppercase, lowercase, a number, and a special character.</p>
          </div>

          <div className="flex items-start space-x-2 pt-2">
            <Checkbox id="terms" required className="mt-1" />
            <label htmlFor="terms" className="text-xs text-gray-500 leading-tight">
              I agree to the <Link href="/terms" className="text-blue-600 hover:underline">Terms of Service</Link> and <Link href="/privacy" className="text-blue-600 hover:underline">Privacy Policy</Link>.
            </label>
          </div>

          <TurnstileWidget onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

          <Button type="submit" disabled={loading} className="w-full rounded-full py-6 mt-4 text-base font-semibold shadow-lg shadow-blue-100">
            {loading ? "Creating Account..." : "Create Account"}
          </Button>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-gray-200" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-white px-2 text-gray-500">Or continue with</span>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Button
              type="button"
              variant="outline"
              className="rounded-full flex-1"
              disabled={loading}
              onClick={async () => {
                try {
                  const callbackUrlWithRole = `/api/auth/oauth-postprocess?role=SELLER_RESTAURANT&next=/restaurant-seller/onboarding`
                  await signOut({ redirect: false })
                  await signIn("google", { callbackUrl: callbackUrlWithRole, redirect: true })
                } catch {}
              }}
            >
              Google
            </Button>
            <Button
              type="button"
              variant="outline"
              className="rounded-full flex-1"
              disabled={loading}
              onClick={async () => {
                try {
                  const callbackUrlWithRole = `/api/auth/oauth-postprocess?role=SELLER_RESTAURANT&next=/restaurant-seller/onboarding`
                  await signOut({ redirect: false })
                  await signIn("facebook", { callbackUrl: callbackUrlWithRole, redirect: true })
                } catch {}
              }}
            >
              Facebook
            </Button>
          </div>
        </form>

        <p className="mt-6 text-center text-sm text-gray-600">
          Already have an account?{" "}
          <Link href="/restaurant-seller/login" className="font-medium text-blue-600 hover:underline">Log in</Link>
        </p>
      </div>
    </div>
  )
}
