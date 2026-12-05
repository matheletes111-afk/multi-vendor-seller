"use client"

import React, { useState } from "react"
import { TurnstileWidget } from "@/components/auth/turnstile-widget"
import Link from "next/link"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { Bike, Mail, ArrowRight, AlertCircle, RefreshCw, ArrowLeft } from "lucide-react"
import { Input } from "@/ui/input"
import { Button } from "@/ui/button"
import { Label } from "@/ui/label"
import { CountryCodeSelect } from "@/ui/country-code-select"
import { formatInputPhoneToE164 } from "@/lib/phone-validation"

export function RiderForgotPasswordClient() {
  const router = useRouter()
  const [identifier, setIdentifier] = useState("")
  const [phoneCountryCode, setPhoneCountryCode] = useState("+232")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const [turnstileToken, setTurnstileToken] = useState("")
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)

  const trimmedIdentifier = identifier.trim()
  const showCountryCode = Boolean(trimmedIdentifier && !trimmedIdentifier.includes("@") && !trimmedIdentifier.startsWith("+") && /\d/.test(trimmedIdentifier) && !/[a-zA-Z]/.test(trimmedIdentifier))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSuccessMsg(null)
    setLoading(true)

    const raw = identifier.trim()
    const isEmail = raw.includes("@")
    const targetPhone = !isEmail ? formatInputPhoneToE164(raw, phoneCountryCode) : ""

    try {
      const res = await fetch("/api/riderapp/auth/forgot-password/send-otp", {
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

      const data = await res.json()

      if (!res.ok) {
        setTurnstileResetKey((k) => k + 1)
        throw new Error(data.error || "Failed to send reset OTP.")
      }

      setSuccessMsg(data.message || "OTP sent successfully! Redirecting...")
      setTimeout(() => {
        const queryParam = isEmail
          ? `email=${encodeURIComponent(raw.toLowerCase())}`
          : `phone=${encodeURIComponent(targetPhone)}`
        router.push(`/riderapp/reset-password?${queryParam}`)
      }, 1200)
    } catch (err: any) {
      setTurnstileResetKey((k) => k + 1)
      setError(err.message || "An unexpected error occurred.")
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center mb-4">
          <Link href="/" className="inline-block">
            <Image
              src="/images/logo.png"
              alt="MEEEM"
              width={140}
              height={42}
              className="h-10 w-auto object-contain dark:brightness-200"
            />
          </Link>
        </div>

        <div className="text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-xs font-bold uppercase tracking-wider mb-2">
            <Bike className="w-4 h-4" />
            Rider Password Recovery
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Forgot your password?
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Enter your registered rider email or phone number to receive a 6-digit verification code.
          </p>
        </div>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white dark:bg-slate-900 py-8 px-6 sm:px-10 shadow-sm border border-slate-200 dark:border-slate-800 rounded-3xl space-y-6">
          {error && (
            <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs border border-red-200 dark:border-red-900/50 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3.5 rounded-2xl bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-300 text-xs border border-green-200 dark:border-green-900/50 flex items-start gap-2.5">
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Registered Email Address or Phone Number
              </Label>
              <div className={showCountryCode ? "flex gap-2" : ""}>
                {showCountryCode && (
                  <div className="w-[115px] shrink-0">
                    <CountryCodeSelect
                      value={phoneCountryCode}
                      onChange={setPhoneCountryCode}
                      disabled={loading}
                      className="h-11 rounded-xl bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-xs"
                    />
                  </div>
                )}
                <div className="relative flex-1">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <Input
                    type="text"
                    placeholder="rider@example.com or 76123456 / 9876543210"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    required
                    disabled={loading}
                    className="pl-10 h-11 rounded-xl text-xs bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700"
                  />
                </div>
              </div>
            </div>

            <TurnstileWidget onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs shadow-sm transition-all flex items-center justify-center gap-2 mt-2"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Sending Verification Code...
                </>
              ) : (
                <>
                  Send 6-Digit OTP
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </Button>
          </form>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 text-center">
            <Link
              href="/riderapp/login"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Rider Login
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
