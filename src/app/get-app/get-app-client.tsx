"use client"

import React, { useEffect, useState } from "react"
import Link from "next/link"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  ShoppingBag,
  Sparkles,
  Store,
} from "lucide-react"
import { cn } from "@/lib/utils"
import {
  MEEEM_APP_STORE_LINKS,
  type DevicePlatform,
  type MeeemAppType,
} from "@/lib/app-download-links"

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

export function GetAppClient() {
  const [step, setStep] = useState<1 | 2>(1)
  const [appType, setAppType] = useState<MeeemAppType | null>(null)
  const [platform, setPlatform] = useState<DevicePlatform | null>(null)
  const [detectedPlatform, setDetectedPlatform] = useState<DevicePlatform | null>(null)
  const [promptShake, setPromptShake] = useState(false)

  useEffect(() => {
    if (typeof window === "undefined") return
    const ua = navigator.userAgent.toLowerCase()
    const isIpadOsDesktopMode =
      /macintosh/.test(ua) && typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1
    if (/iphone|ipad|ipod/.test(ua) || isIpadOsDesktopMode) {
      setDetectedPlatform("ios")
    } else if (/android/.test(ua)) {
      setDetectedPlatform("android")
    }
  }, [])

  const selectedApp = appType ? MEEEM_APP_STORE_LINKS[appType] : null
  const resolvedStoreUrl =
    selectedApp && platform
      ? platform === "android"
        ? selectedApp.androidUrl
        : selectedApp.iosUrl
      : null

  const handleNextToDevice = () => {
    if (!appType) {
      setPromptShake(true)
      setTimeout(() => setPromptShake(false), 500)
      return
    }
    if (!platform && detectedPlatform) {
      setPlatform(detectedPlatform)
    }
    setStep(2)
  }

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-gradient-to-br from-slate-50 via-blue-50/70 to-indigo-100/80 text-slate-900 flex flex-col justify-between px-4 py-6 sm:px-6 sm:py-8">
      <style jsx global>{`
        @keyframes meeemFloatSlow {
          0%, 100% { transform: translateY(0px) scale(1); }
          50% { transform: translateY(-10px) scale(1.03); }
        }
        @keyframes meeemBlobDrift {
          0%, 100% { transform: translate(0px, 0px) scale(1); }
          50% { transform: translate(18px, -16px) scale(1.08); }
        }
        @keyframes meeemShake {
          0%, 100% { transform: translateX(0); }
          20%, 60% { transform: translateX(-6px); }
          40%, 80% { transform: translateX(6px); }
        }
        .animate-meeem-float {
          animation: meeemFloatSlow 4.5s ease-in-out infinite;
        }
        .animate-meeem-blob {
          animation: meeemBlobDrift 9s ease-in-out infinite;
        }
        .animate-meeem-shake {
          animation: meeemShake 0.42s ease-in-out;
        }
      `}</style>

      {/* Ambient animated background orbs */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="animate-meeem-blob absolute -top-28 -left-24 h-80 w-80 rounded-full bg-blue-400/20 blur-3xl" />
        <div
          className="animate-meeem-blob absolute top-1/3 -right-24 h-96 w-96 rounded-full bg-amber-300/25 blur-3xl"
          style={{ animationDelay: "2.5s" }}
        />
        <div
          className="animate-meeem-blob absolute -bottom-28 left-1/3 h-80 w-80 rounded-full bg-cyan-400/20 blur-3xl"
          style={{ animationDelay: "4.5s" }}
        />
      </div>

      {/* Top Home Icon Only (No Header / No Footer) */}
      <div className="relative z-10 mx-auto w-full max-w-3xl flex items-center justify-between">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 rounded-full bg-white/85 backdrop-blur-md border border-white shadow-sm px-3.5 py-2 transition-all duration-300 hover:bg-white hover:shadow-md hover:-translate-y-0.5"
          title="Go to MEEEMSL Home Page"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/images/logo.png"
            alt="MEEEM"
            className="h-7 w-auto object-contain transition-transform duration-300 group-hover:scale-105"
          />
          <span className="h-4 w-px bg-slate-200" />
          <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-700 group-hover:text-blue-600 transition-colors">
            <Globe className="h-3.5 w-3.5 text-blue-600" />
            meeemsl.com
          </span>
        </Link>

        <div className="inline-flex items-center gap-1.5 rounded-full bg-white/80 backdrop-blur-md border border-white/90 px-3 py-1.5 text-[11px] font-bold text-slate-600 shadow-xs">
          <Sparkles className="h-3.5 w-3.5 text-amber-500 animate-pulse" />
          <span>Step {step} of 2</span>
        </div>
      </div>

      {/* Center Interactive Wizard Card */}
      <main className="relative z-10 mx-auto my-auto w-full max-w-3xl py-6 sm:py-8">
        <div className="rounded-[2rem] border border-white/90 bg-white/85 backdrop-blur-xl shadow-[0_24px_80px_-20px_rgba(30,64,175,0.22)] p-5 sm:p-8 md:p-10 transition-all duration-500">
          {/* Progress Bar */}
          <div className="mb-6 sm:mb-8 flex items-center gap-2">
            <div className="h-2 flex-1 rounded-full bg-blue-600 transition-all duration-500" />
            <div
              className={cn(
                "h-2 flex-1 rounded-full transition-all duration-500",
                step === 2 ? "bg-blue-600" : "bg-slate-200"
              )}
            />
          </div>

          {step === 1 ? (
            <div
              key="step-1"
              className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6 sm:space-y-7"
            >
              <div className="text-center space-y-2">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-200/70 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-blue-700">
                  <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                  Get the Official MEEEM App
                </div>
                <h1 className="text-2xl sm:text-4xl font-black tracking-tight text-slate-900">
                  What are you looking for?
                </h1>
                <p className="text-xs sm:text-sm text-slate-600 max-w-lg mx-auto">
                  Select whether you want to shop &amp; book as a Customer or grow your business with the Partner / Seller App.
                </p>
              </div>

              {/* Radio Cards for Customer vs Partner */}
              <div
                role="radiogroup"
                aria-label="Choose MEEEM app type"
                className={cn(
                  "grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5",
                  promptShake && "animate-meeem-shake"
                )}
              >
                {(["customer", "partner"] as MeeemAppType[]).map((key, idx) => {
                  const item = MEEEM_APP_STORE_LINKS[key]
                  const isSelected = appType === key
                  const IconBadge = key === "customer" ? ShoppingBag : Store

                  return (
                    <label
                      key={key}
                      className={cn(
                        "group relative flex flex-col justify-between rounded-3xl border-2 p-5 sm:p-6 cursor-pointer transition-all duration-300 select-none",
                        "hover:-translate-y-1 hover:shadow-xl",
                        isSelected
                          ? key === "customer"
                            ? "border-blue-600 bg-gradient-to-b from-blue-50/90 to-white shadow-lg shadow-blue-500/15 ring-4 ring-blue-500/15 scale-[1.01]"
                            : "border-orange-500 bg-gradient-to-b from-amber-50/90 to-white shadow-lg shadow-orange-500/15 ring-4 ring-orange-500/15 scale-[1.01]"
                          : "border-slate-200/80 bg-white/90 hover:border-slate-300"
                      )}
                    >
                      <input
                        type="radio"
                        name="meeemAppType"
                        value={key}
                        checked={isSelected}
                        onChange={() => setAppType(key)}
                        className="sr-only"
                      />

                      {/* Top row: Badge + Custom Radio Circle */}
                      <div className="flex items-center justify-between gap-2 mb-4">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider",
                            key === "customer"
                              ? "bg-blue-100 text-blue-800"
                              : "bg-amber-100 text-amber-900"
                          )}
                        >
                          <IconBadge className="h-3 w-3" />
                          {item.badge}
                        </span>

                        <span
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded-full border-2 transition-all duration-300",
                            isSelected
                              ? key === "customer"
                                ? "border-blue-600 bg-blue-600 text-white scale-110"
                                : "border-orange-500 bg-orange-500 text-white scale-110"
                              : "border-slate-300 bg-white group-hover:border-slate-400"
                          )}
                        >
                          {isSelected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                        </span>
                      </div>

                      {/* App Icon Image */}
                      <div className="flex flex-col items-center text-center space-y-3.5">
                        <div
                          className={cn(
                            "relative h-28 w-28 sm:h-32 sm:w-32 rounded-[1.75rem] p-1.5 bg-white shadow-md border transition-transform duration-500 group-hover:scale-105",
                            isSelected && "animate-meeem-float shadow-xl",
                            key === "customer" ? "border-blue-100" : "border-amber-100"
                          )}
                          style={{ animationDelay: `${idx * 0.6}s` }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={item.iconPath}
                            alt={item.title}
                            className="h-full w-full rounded-[1.35rem] object-cover"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <h2 className="text-lg sm:text-xl font-black text-slate-900">
                            {item.title}
                          </h2>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {item.subtitle}
                          </p>
                        </div>
                      </div>

                      {/* Feature Chips */}
                      <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-center gap-1.5">
                        {item.highlights.map((chip) => (
                          <span
                            key={chip}
                            className="rounded-full bg-slate-100/90 px-2.5 py-0.5 text-[10px] font-semibold text-slate-700"
                          >
                            {chip}
                          </span>
                        ))}
                      </div>
                    </label>
                  )
                })}
              </div>

              {promptShake && !appType && (
                <p className="text-center text-xs font-bold text-rose-600 animate-in fade-in">
                  Please select Customer App or Partner / Seller App to continue.
                </p>
              )}

              {/* Next Button */}
              <div className="flex flex-col items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleNextToDevice}
                  className={cn(
                    "group w-full sm:w-auto min-w-[240px] inline-flex items-center justify-center gap-2.5 rounded-2xl px-8 py-4 text-sm sm:text-base font-black text-white shadow-lg transition-all duration-300 cursor-pointer",
                    appType
                      ? "bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:shadow-xl hover:shadow-blue-500/30 hover:scale-[1.02] active:scale-[0.98]"
                      : "bg-slate-400 hover:bg-slate-500"
                  )}
                >
                  <span>Next</span>
                  <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                </button>
              </div>
            </div>
          ) : (
            <div
              key="step-2"
              className="animate-in fade-in slide-in-from-right-6 duration-500 space-y-6"
            >
              {/* Selected App Banner & Back Button */}
              {selectedApp && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/90 p-3 sm:p-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={selectedApp.iconPath}
                      alt={selectedApp.title}
                      className="h-11 w-11 rounded-xl object-cover shadow-xs shrink-0 border border-white"
                    />
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-blue-600">
                        Selected App
                      </div>
                      <div className="text-sm font-black text-slate-900 truncate">
                        {selectedApp.title}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Change
                  </button>
                </div>
              )}

              <div className="text-center space-y-1.5">
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
                  Choose your device
                </h1>
                <p className="text-xs sm:text-sm text-slate-600">
                  Are you using an Android phone or an Apple iPhone / iPad?
                </p>
              </div>

              {/* Radio Cards for Android vs Apple */}
              <div
                role="radiogroup"
                aria-label="Choose device operating system"
                className="grid grid-cols-1 sm:grid-cols-2 gap-4"
              >
                {/* Android */}
                <label
                  className={cn(
                    "group relative flex flex-col items-center text-center rounded-3xl border-2 p-6 cursor-pointer transition-all duration-300 select-none hover:-translate-y-1 hover:shadow-lg",
                    platform === "android"
                      ? "border-emerald-600 bg-gradient-to-b from-emerald-50/90 to-white ring-4 ring-emerald-500/15 shadow-lg scale-[1.01]"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  )}
                >
                  <input
                    type="radio"
                    name="devicePlatform"
                    value="android"
                    checked={platform === "android"}
                    onChange={() => setPlatform("android")}
                    className="sr-only"
                  />

                  <span
                    className={cn(
                      "absolute right-4 top-4 flex h-6 w-6 items-center justify-center rounded-full border-2 transition-all",
                      platform === "android"
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-slate-300 bg-white"
                    )}
                  >
                    {platform === "android" && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                  </span>

                  {detectedPlatform === "android" && (
                    <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                      <CheckCircle2 className="h-3 w-3" /> Detected Device
                    </span>
                  )}

                  <div className="my-2 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-50 border border-slate-100 shadow-sm transition-transform duration-300 group-hover:scale-110">
                    <AndroidPlayIcon className="h-9 w-9" />
                  </div>
                  <div className="text-lg font-black text-slate-900">Android</div>
                  <div className="text-xs font-medium text-slate-500 mt-0.5">
                    Google Play Store
                  </div>
                </label>

                {/* Apple */}
                <label
                  className={cn(
                    "group relative flex flex-col items-center text-center rounded-3xl border-2 p-6 cursor-pointer transition-all duration-300 select-none hover:-translate-y-1 hover:shadow-lg",
                    platform === "ios"
                      ? "border-slate-900 bg-gradient-to-b from-slate-100/90 to-white ring-4 ring-slate-900/10 shadow-lg scale-[1.01]"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  )}
                >
                  <input
                    type="radio"
                    name="devicePlatform"
                    value="ios"
                    checked={platform === "ios"}
                    onChange={() => setPlatform("ios")}
                    className="sr-only"
                  />

                  <span
                    className={cn(
                      "absolute right-4 top-4 flex h-6 w-6 items-center justify-center rounded-full border-2 transition-all",
                      platform === "ios"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white"
                    )}
                  >
                    {platform === "ios" && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                  </span>

                  {detectedPlatform === "ios" && (
                    <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-[10px] font-bold text-slate-800">
                      <CheckCircle2 className="h-3 w-3" /> Detected Device
                    </span>
                  )}

                  <div className="my-2 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-900 text-white shadow-sm transition-transform duration-300 group-hover:scale-110">
                    <AppleLogoIcon className="h-8 w-8" />
                  </div>
                  <div className="text-lg font-black text-slate-900">Apple (iOS)</div>
                  <div className="text-xs font-medium text-slate-500 mt-0.5">
                    Apple App Store
                  </div>
                </label>
              </div>

              {/* Dynamic Store Result Area */}
              {platform && selectedApp && (
                <div className="animate-in fade-in slide-in-from-bottom-3 duration-300 pt-2">
                  {resolvedStoreUrl ? (
                    <div className="rounded-3xl border border-blue-200/80 bg-gradient-to-r from-blue-50 via-indigo-50/80 to-violet-50 p-5 text-center space-y-4">
                      <div className="space-y-1">
                        <p className="text-xs font-bold uppercase tracking-wider text-blue-700">
                          Ready to Download
                        </p>
                        <p className="text-sm font-bold text-slate-800">
                          {selectedApp.title} for{" "}
                          {platform === "android" ? "Android (Play Store)" : "Apple iOS (App Store)"}
                        </p>
                      </div>

                      <a
                        href={resolvedStoreUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group inline-flex w-full sm:w-auto min-w-[260px] items-center justify-center gap-3 rounded-2xl bg-slate-950 px-7 py-4 text-sm sm:text-base font-black text-white shadow-xl hover:bg-blue-700 transition-all duration-300 hover:scale-[1.02] active:scale-[0.98]"
                      >
                        {platform === "android" ? (
                          <AndroidPlayIcon className="h-5 w-5 shrink-0" />
                        ) : (
                          <AppleLogoIcon className="h-5 w-5 shrink-0" />
                        )}
                        <span>
                          {platform === "android"
                            ? "Open Google Play Store"
                            : "Open Apple App Store"}
                        </span>
                        <ExternalLink className="h-4 w-4 opacity-80 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                      </a>
                    </div>
                  ) : (
                    <div className="rounded-3xl border border-amber-200 bg-gradient-to-r from-amber-50 to-orange-50/70 p-5 text-center space-y-3">
                      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                        <Clock className="h-5 w-5 animate-pulse" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="text-base font-black text-slate-900">
                          Customer iOS App Coming Soon
                        </h3>
                        <p className="text-xs text-slate-600 max-w-md mx-auto">
                          Our Customer App for iPhone &amp; iPad is currently being prepared for the Apple App Store. Meanwhile, you can shop right away on our web store!
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                        <Link
                          href="/"
                          className="inline-flex items-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-blue-700 transition-colors"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          Continue on MEEEM Website
                        </Link>
                        {selectedApp.androidUrl && (
                          <button
                            type="button"
                            onClick={() => setPlatform("android")}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                          >
                            <AndroidPlayIcon className="h-3.5 w-3.5" />
                            Switch to Android
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Intentionally NO Footer — only minimal subtle home shortcut spacer at bottom */}
      <div className="relative z-10 h-2" />
    </div>
  )
}
