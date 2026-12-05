"use client"

import { TurnstileWidget } from "@/components/auth/turnstile-widget"

import { useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import Image from "next/image"
import { AlertCircle } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Alert, AlertDescription } from "@/ui/alert"
import { CountryCodeSelect } from "@/ui/country-code-select"
import { formatInputPhoneToE164 } from "@/lib/phone-validation"

export default function CustomerForgotPasswordPage() {
  const router = useRouter()
  const [identifier, setIdentifier] = useState("")
  const [phoneCountryCode, setPhoneCountryCode] = useState("+232")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState("")
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)

  const trimmedIdentifier = identifier.trim()
  const showCountryCode = Boolean(trimmedIdentifier && !trimmedIdentifier.includes("@") && !trimmedIdentifier.startsWith("+") && /\d/.test(trimmedIdentifier) && !/[a-zA-Z]/.test(trimmedIdentifier))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    const raw = identifier.trim()
    if (!raw) return
    const isEmail = raw.includes("@")
    const targetPhone = !isEmail ? formatInputPhoneToE164(raw, phoneCountryCode) : ""

    setLoading(true)
    try {
      const res = await fetch("/api/customer/auth/forgot-password/send-otp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(turnstileToken ? { "x-turnstile-token": turnstileToken } : {}),
        },
        body: JSON.stringify(
          isEmail
            ? { email: raw.toLowerCase(), turnstileToken }
            : { phone: targetPhone, phoneCountryCode, turnstileToken }
        ),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTurnstileResetKey((k) => k + 1)
        setError(data.error || "Failed to send OTP.")
        return
      }
      const queryParam = isEmail
        ? `email=${encodeURIComponent(raw.toLowerCase())}`
        : `phone=${encodeURIComponent(targetPhone)}`
      router.push(`/customer/reset-password?${queryParam}`)
    } catch {
      setTurnstileResetKey((k) => k + 1)
      setError("Something went wrong. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen min-w-0 items-center justify-center overflow-x-hidden bg-gray-50/90 px-4 py-5 sm:p-4">
      <div className="w-full max-w-[440px] min-w-0 rounded-2xl bg-white p-5 shadow-xl sm:rounded-3xl sm:p-6 md:p-8">
        <div className="mb-5 flex justify-center sm:mb-6">
          <a href="/">
            <Image src="/images/logo.png" alt="Logo" width={180} height={48} className="h-12 w-auto object-contain sm:h-14 sm:max-h-[70px]" />
          </a>
        </div>
        <div className="mb-6 sm:mb-8">
          <h1 className="text-left text-xl font-semibold text-gray-900 sm:text-2xl">Forgot password</h1>
          <p className="mt-1 text-left text-sm text-gray-500">Enter your registered email or mobile number to receive an OTP.</p>
        </div>
        <form onSubmit={handleSubmit}>
          {error && (
            <Alert variant="destructive" className="mb-5">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-5">
            <div>
              <Label htmlFor="identifier" className="mb-1.5 block text-sm font-medium text-gray-700">Email or Mobile Number</Label>
              <div className={showCountryCode ? "flex gap-2" : ""}>
                {showCountryCode && (
                  <div className="w-[110px] shrink-0">
                    <CountryCodeSelect value={phoneCountryCode} onChange={setPhoneCountryCode} disabled={loading} className="rounded-xl border-gray-200" />
                  </div>
                )}
                <Input
                  id="identifier"
                  type="text"
                  placeholder="example@gmail.com or mobile number"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  disabled={loading}
                  className="rounded-xl border-gray-200 flex-1"
                />
              </div>
            </div>
            <TurnstileWidget onVerify={setTurnstileToken} resetKey={turnstileResetKey} />
            <div className="text-center">
              <Button type="submit" disabled={loading} className="mx-auto w-full rounded-full sm:max-w-[220px]">
                {loading ? "Sending OTP..." : "Send OTP"}
              </Button>
            </div>
          </div>
          <p className="mt-6 text-center text-sm text-gray-600">
            <Link href="/customer/login" className="font-medium text-blue-600 hover:underline">Back to login</Link>
          </p>
        </form>
      </div>
    </div>
  )
}
