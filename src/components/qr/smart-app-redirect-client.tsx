"use client"

import React, { useEffect, useState } from "react"
import Link from "next/link"
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Smartphone,
  Sparkles,
} from "lucide-react"
import { cn } from "@/lib/utils"
import {
  MEEEM_APP_CHOOSER_PATH,
  MEEEM_APP_STORE_LINKS,
  detectClientDevicePlatform,
  type DevicePlatform,
  type MeeemAppType,
} from "@/lib/app-download-links"

type DetectedDevice = "checking" | "android" | "ios" | "desktop"

function AndroidPlayIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="#34A853"
        d="M3.61 1.814L13.793 12 3.61 22.186a1.77 1.77 0 0 1-.41-1.138V2.952c0-.436.153-.836.41-1.138z"
      />
      <path
        fill="#FBBC04"
        d="M17.213 8.58L13.793 12l3.42 3.42 3.867-2.203c.72-.41.72-1.424 0-1.834L17.213 8.58z"
      />
      <path
        fill="#4285F4"
        d="M3.61 22.186L13.793 12l3.42 3.42-11.908 6.784c-.583.332-1.26.27-1.695-.018z"
      />
      <path
        fill="#EA4335"
        d="M17.213 8.58L5.305 1.796c-.435-.288-1.112-.35-1.695.018L13.793 12l3.42-3.42z"
      />
    </svg>
  )
}

function AppleLogoIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  )
}

export function SmartAppRedirectClient({
  appType,
  serverDetectedDevice = null,
}: {
  appType: MeeemAppType
  serverDetectedDevice?: DevicePlatform | null
}) {
  const app = MEEEM_APP_STORE_LINKS[appType]
  const [device, setDevice] = useState<DetectedDevice>(serverDetectedDevice || "checking")
  const [redirectTriggered, setRedirectTriggered] = useState(false)
  const [showFallbackHint, setShowFallbackHint] = useState(false)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null

    async function runDetectAndRedirect() {
      const clientDetected = await detectClientDevicePlatform()
      if (!active) return

      const resolved: DetectedDevice =
        clientDetected !== "desktop"
          ? clientDetected
          : serverDetectedDevice || "desktop"

      setDevice(resolved)

      const redirectUrl =
        resolved === "android"
          ? app.androidUrl
          : resolved === "ios"
            ? app.iosUrl
            : null

      if (redirectUrl) {
        timer = setTimeout(() => {
          if (!active) return
          setRedirectTriggered(true)
          try {
            window.location.href = redirectUrl
          } catch {
            setShowFallbackHint(true)
          }
        }, 250)

        fallbackTimer = setTimeout(() => {
          if (active) setShowFallbackHint(true)
        }, 2500)
      }
    }

    runDetectAndRedirect()

    return () => {
      active = false
      if (timer) clearTimeout(timer)
      if (fallbackTimer) clearTimeout(fallbackTimer)
    }
  }, [app.androidUrl, app.iosUrl, serverDetectedDevice])

  const primaryAutoUrl =
    device === "android" ? app.androidUrl : device === "ios" ? app.iosUrl : null

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-gradient-to-br from-slate-50 via-blue-50/70 to-indigo-100/80 text-slate-900 flex flex-col justify-between px-4 py-6 sm:px-6 sm:py-8">
      {/* Ambient Orbs */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-24 -left-24 h-80 w-80 rounded-full bg-blue-400/20 blur-3xl animate-pulse" />
        <div className="absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-amber-300/25 blur-3xl animate-pulse" />
      </div>

      {/* Top Home Logo Icon Only (No Header / No Footer) */}
      <div className="relative z-10 mx-auto w-full max-w-xl flex items-center justify-between">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 rounded-full bg-white/90 backdrop-blur-md border border-white shadow-sm px-3.5 py-2 transition-all hover:bg-white hover:shadow-md"
          title="Go to MEEEMSL Home Page"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/images/logo.png"
            alt="MEEEM"
            className="h-7 w-auto object-contain transition-transform group-hover:scale-105"
          />
          <span className="h-4 w-px bg-slate-200" />
          <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-700 group-hover:text-blue-600">
            <Globe className="h-3.5 w-3.5 text-blue-600" />
            meeemsl.com
          </span>
        </Link>

        <Link
          href={MEEEM_APP_CHOOSER_PATH}
          className="text-xs font-bold text-blue-700 hover:underline"
        >
          All Apps
        </Link>
      </div>

      {/* Main Card */}
      <main className="relative z-10 mx-auto my-auto w-full max-w-xl py-8">
        <div className="rounded-[2rem] border border-white/90 bg-white/90 backdrop-blur-xl shadow-[0_24px_80px_-20px_rgba(30,64,175,0.22)] p-6 sm:p-9 text-center space-y-6 animate-in fade-in zoom-in-95 duration-500">
          {/* App Icon */}
          <div className="flex flex-col items-center space-y-3">
            <div
              className={cn(
                "h-28 w-28 sm:h-32 sm:w-32 rounded-[1.75rem] p-1.5 bg-white shadow-xl border",
                appType === "customer" ? "border-blue-100" : "border-amber-100"
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={app.iconPath}
                alt={app.title}
                className="h-full w-full rounded-[1.35rem] object-cover"
              />
            </div>

            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider",
                appType === "customer"
                  ? "bg-blue-100 text-blue-800"
                  : "bg-amber-100 text-amber-900"
              )}
            >
              <Sparkles className="h-3 w-3" />
              {app.badge}
            </span>

            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
              MEEEM {app.title}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 max-w-md mx-auto">
              {app.subtitle}
            </p>
          </div>

          {/* Background Detection Status Banner */}
          <div className="rounded-2xl border border-slate-200/80 bg-slate-50/90 p-4 text-xs font-semibold text-slate-700 flex items-center justify-center gap-2.5">
            {device === "checking" ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-blue-600 shrink-0" />
                <span>Checking your device (Android / iPhone) in background...</span>
              </>
            ) : primaryAutoUrl ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  {device === "android" ? "Android phone detected" : "Apple iPhone / iPad detected"} —{" "}
                  {showFallbackHint
                    ? `if the ${device === "android" ? "Google Play Store" : "Apple App Store"} did not open automatically, tap the button below.`
                    : redirectTriggered
                      ? `opening ${device === "android" ? "Google Play Store" : "Apple App Store"}...`
                      : `redirecting to ${device === "android" ? "Google Play Store" : "Apple App Store"}...`}
                </span>
              </>
            ) : (
              <>
                <Smartphone className="h-4 w-4 text-blue-600 shrink-0" />
                <span>Choose your store below to install MEEEM {app.title}:</span>
              </>
            )}
          </div>

          {/* Direct Store Buttons (Always visible as instant CTA or manual fallback) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {app.androidUrl && (
              <a
                href={app.androidUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "group flex items-center justify-center gap-3 rounded-2xl border-2 p-4 font-bold text-sm transition-all hover:-translate-y-0.5 hover:shadow-lg",
                  device === "android"
                    ? "border-emerald-600 bg-emerald-600 text-white shadow-md"
                    : "border-slate-200 bg-white text-slate-900 hover:border-emerald-500"
                )}
              >
                <AndroidPlayIcon className="h-6 w-6 shrink-0" />
                <div className="text-left">
                  <div className={cn("text-[10px] uppercase tracking-wider", device === "android" ? "text-emerald-100" : "text-slate-500")}>
                    Android
                  </div>
                  <div className="text-xs sm:text-sm font-black flex items-center gap-1">
                    Google Play
                    <ExternalLink className="h-3.5 w-3.5 opacity-80" />
                  </div>
                </div>
              </a>
            )}

            {app.iosUrl && (
              <a
                href={app.iosUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "group flex items-center justify-center gap-3 rounded-2xl border-2 p-4 font-bold text-sm transition-all hover:-translate-y-0.5 hover:shadow-lg",
                  device === "ios"
                    ? "border-slate-950 bg-slate-950 text-white shadow-md"
                    : "border-slate-200 bg-white text-slate-900 hover:border-slate-800"
                )}
              >
                <AppleLogoIcon className="h-6 w-6 shrink-0" />
                <div className="text-left">
                  <div className={cn("text-[10px] uppercase tracking-wider", device === "ios" ? "text-slate-300" : "text-slate-500")}>
                    iPhone / iPad
                  </div>
                  <div className="text-xs sm:text-sm font-black flex items-center gap-1">
                    App Store
                    <ExternalLink className="h-3.5 w-3.5 opacity-80" />
                  </div>
                </div>
              </a>
            )}
          </div>
        </div>
      </main>

      <div className="relative z-10 h-2" />
    </div>
  )
}
