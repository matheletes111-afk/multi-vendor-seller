"use client"

import React, { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import QRCode from "qrcode"
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Globe,
  Image as ImageIcon,
  Layers,
  Printer,
  QrCode,
  Sparkles,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  MEEEM_APP_CHOOSER_PATH,
  MEEEM_APP_QR_PATH,
  MEEEM_CUSTOMER_QR_PATH,
  MEEEM_CUSTOMER_SCAN_PATH,
  MEEEM_SELLER_QR_PATH,
  MEEEM_SELLER_SCAN_PATH,
} from "@/lib/app-download-links"

export type QrStudioVariant = "combined" | "customer" | "seller"
type TemplateStyle = "poster" | "sticker"

interface VariantConfig {
  id: QrStudioVariant
  tabLabel: string
  studioHref: string
  scanPath: string
  badgeText: string
  pageTitle: string
  posterTitle: string
  posterSubtitle: string
  filePrefix: string
  gradStops: [string, string, string]
  cssGradient: string
  accentTextClass: string
  taglineColor: string
  footerTagline: string
  showCustomerIcon: boolean
  showSellerIcon: boolean
}

const VARIANT_CONFIGS: Record<QrStudioVariant, VariantConfig> = {
  combined: {
    id: "combined",
    tabLabel: "All Apps QR",
    studioHref: MEEEM_APP_QR_PATH,
    scanPath: MEEEM_APP_CHOOSER_PATH,
    badgeText: "Combined Customer + Partner QR",
    pageTitle: "MEEEM All-in-One App QR & Posters",
    posterTitle: "SCAN TO DOWNLOAD",
    posterSubtitle: "Customer App  •  Partner / Seller App",
    filePrefix: "meeem-app",
    gradStops: ["#0f172a", "#1e3a8a", "#0284c7"],
    cssGradient: "from-slate-950 via-blue-900 to-sky-600",
    accentTextClass: "text-yellow-300",
    taglineColor: "#bae6fd",
    footerTagline: "Shop Products • Book Services • Sell & Grow on MEEEM",
    showCustomerIcon: true,
    showSellerIcon: true,
  },
  customer: {
    id: "customer",
    tabLabel: "Customer QR",
    studioHref: MEEEM_CUSTOMER_QR_PATH,
    scanPath: MEEEM_CUSTOMER_SCAN_PATH,
    badgeText: "Customer App Auto-Redirect QR",
    pageTitle: "MEEEM Customer App QR & Posters",
    posterTitle: "GET MEEEM CUSTOMER APP",
    posterSubtitle: "Shop Products • Services • Hotels • Food",
    filePrefix: "meeem-customer-app",
    gradStops: ["#0c1e3e", "#1d4ed8", "#0ea5e9"],
    cssGradient: "from-slate-950 via-blue-700 to-sky-500",
    accentTextClass: "text-yellow-300",
    taglineColor: "#bae6fd",
    footerTagline: "Auto-opens Google Play (Android) or App Store (iPhone)",
    showCustomerIcon: true,
    showSellerIcon: false,
  },
  seller: {
    id: "seller",
    tabLabel: "Seller / Partner QR",
    studioHref: MEEEM_SELLER_QR_PATH,
    scanPath: MEEEM_SELLER_SCAN_PATH,
    badgeText: "Partner / Seller App Auto-Redirect QR",
    pageTitle: "MEEEM Seller / Partner QR & Posters",
    posterTitle: "GET MEEEM SELLER APP",
    posterSubtitle: "Sell Products • Services • Manage Orders",
    filePrefix: "meeem-seller-app",
    gradStops: ["#1f1209", "#9a3412", "#f59e0b"],
    cssGradient: "from-stone-950 via-orange-800 to-amber-500",
    accentTextClass: "text-amber-200",
    taglineColor: "#fde68a",
    footerTagline: "Auto-opens Google Play (Android) or App Store (iPhone)",
    showCustomerIcon: false,
    showSellerIcon: true,
  },
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new window.Image()
    img.crossOrigin = "anonymous"
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawRoundedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  size: number,
  radius: number
) {
  ctx.save()
  drawRoundedRect(ctx, x, y, size, size, radius)
  ctx.clip()
  ctx.drawImage(img, x, y, size, size)
  ctx.restore()
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function buildQrSvgString(text: string): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: "H" })
  const count = qr.modules.size
  const margin = 4
  const total = count + margin * 2
  const parts: string[] = []

  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.modules.get(r, c)) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`)
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">`,
    `<rect width="${total}" height="${total}" fill="#ffffff"/>`,
    `<path d="${parts.join("")}" fill="#0f172a"/>`,
    `</svg>`,
  ].join("")
}

function buildPosterSvgString(
  text: string,
  template: TemplateStyle,
  cfg: VariantConfig
): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: "H" })
  const count = qr.modules.size
  const margin = 2
  const total = count + margin * 2
  const qrParts: string[] = []

  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.modules.get(r, c)) {
        qrParts.push(`M${c + margin},${r + margin}h1v1h-1z`)
      }
    }
  }

  const isPoster = template === "poster"
  const width = 1200
  const height = isPoster ? 1560 : 1200
  const qrBoxSize = isPoster ? 720 : 620
  const qrX = (width - qrBoxSize) / 2
  const qrY = isPoster ? 390 : 285
  const qrPadding = 32
  const innerQrSize = qrBoxSize - qrPadding * 2
  const scale = innerQrSize / total
  const qrTranslateX = qrX + qrPadding
  const qrTranslateY = qrY + qrPadding

  const safeDisplayUrl = escapeXml(text.replace(/^https?:\/\//i, ""))
  const safeTitle = escapeXml(cfg.posterTitle)
  const safeSub = escapeXml(cfg.posterSubtitle)
  const safeTagline = escapeXml(cfg.footerTagline)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<defs>`,
    `  <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `    <stop offset="0%" stop-color="${cfg.gradStops[0]}"/>`,
    `    <stop offset="55%" stop-color="${cfg.gradStops[1]}"/>`,
    `    <stop offset="100%" stop-color="${cfg.gradStops[2]}"/>`,
    `  </linearGradient>`,
    `</defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="64" fill="url(#bgGrad)"/>`,
    `<rect x="28" y="28" width="${width - 56}" height="${height - 56}" rx="48" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="3"/>`,
    `<text x="${width / 2}" y="${isPoster ? 130 : 110}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="60" font-weight="900" fill="#ffffff" letter-spacing="4">MEEEM</text>`,
    `<text x="${width / 2}" y="${isPoster ? 215 : 180}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="48" font-weight="800" fill="#fde047">${safeTitle}</text>`,
    `<text x="${width / 2}" y="${isPoster ? 275 : 230}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="600" fill="#e2e8f0">${safeSub}</text>`,
    ...(isPoster
      ? [
          `<text x="${width / 2}" y="325" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="500" fill="#cbd5e1">Point your phone camera at the QR code below</text>`,
        ]
      : []),
    `<rect x="${qrX}" y="${qrY}" width="${qrBoxSize}" height="${qrBoxSize}" rx="44" fill="#ffffff"/>`,
    `<g transform="translate(${qrTranslateX}, ${qrTranslateY}) scale(${scale})" shape-rendering="crispEdges">`,
    `  <rect width="${total}" height="${total}" fill="#ffffff"/>`,
    `  <path d="${qrParts.join("")}" fill="#0f172a"/>`,
    `</g>`,
    `<rect x="190" y="${isPoster ? 1175 : 955}" width="380" height="84" rx="22" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>`,
    `<text x="380" y="${isPoster ? 1228 : 1008}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="700" fill="#ffffff">Android Play Store</text>`,
    `<rect x="630" y="${isPoster ? 1175 : 955}" width="380" height="84" rx="22" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>`,
    `<text x="820" y="${isPoster ? 1228 : 1008}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="700" fill="#ffffff">Apple App Store</text>`,
    `<text x="${width / 2}" y="${isPoster ? 1360 : 1105}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700" fill="#ffffff">${safeDisplayUrl}</text>`,
    ...(isPoster
      ? [
          `<text x="${width / 2}" y="1430" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="23" font-weight="500" fill="${cfg.taglineColor}">${safeTagline}</text>`,
        ]
      : []),
    `</svg>`,
  ].join("\n")
}

export function AppQrStudioClient({
  variant = "combined",
}: {
  variant?: QrStudioVariant
}) {
  const cfg = VARIANT_CONFIGS[variant]
  const [targetUrl, setTargetUrl] = useState<string>(`https://meeemsl.com${cfg.scanPath}`)
  const [currentOriginUrl, setCurrentOriginUrl] = useState<string>("")
  const [template, setTemplate] = useState<TemplateStyle>("poster")
  const [copied, setCopied] = useState(false)
  const [downloading, setDownloading] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window !== "undefined") {
      const url = `${window.location.origin}${cfg.scanPath}`
      setCurrentOriginUrl(url)
      setTargetUrl(url)
    }
  }, [cfg.scanPath])

  const effectiveUrl = useMemo(() => {
    const trimmed = targetUrl.trim()
    return trimmed || `https://meeemsl.com${cfg.scanPath}`
  }, [targetUrl, cfg.scanPath])

  const qrSvg = useMemo(() => {
    try {
      return buildQrSvgString(effectiveUrl)
    } catch {
      return ""
    }
  }, [effectiveUrl])

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(effectiveUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failure
    }
  }

  const handleDownloadQrSvg = () => {
    setDownloading("qr-svg")
    try {
      const svg = buildQrSvgString(effectiveUrl)
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" })
      triggerBlobDownload(blob, `${cfg.filePrefix}-qr-vector.svg`)
    } finally {
      setDownloading(null)
    }
  }

  const handleDownloadPosterSvg = () => {
    setDownloading("poster-svg")
    try {
      const svg = buildPosterSvgString(effectiveUrl, template, cfg)
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" })
      triggerBlobDownload(
        blob,
        `${cfg.filePrefix}-${template}-vector.svg`
      )
    } finally {
      setDownloading(null)
    }
  }

  const handleDownloadQrPng = async () => {
    setDownloading("qr-png")
    try {
      const dataUrl = await QRCode.toDataURL(effectiveUrl, {
        width: 2400,
        margin: 2,
        errorCorrectionLevel: "H",
        color: {
          dark: "#0f172a",
          light: "#ffffff",
        },
      })
      const res = await fetch(dataUrl)
      const blob = await res.blob()
      triggerBlobDownload(blob, `${cfg.filePrefix}-qr-2400px.png`)
    } finally {
      setDownloading(null)
    }
  }

  const handleDownloadPosterPng = async () => {
    setDownloading("poster-png")
    try {
      const isPoster = template === "poster"
      const width = 1600
      const height = isPoster ? 2100 : 1600

      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext("2d")
      if (!ctx) return

      const grad = ctx.createLinearGradient(0, 0, width, height)
      grad.addColorStop(0, cfg.gradStops[0])
      grad.addColorStop(0.55, cfg.gradStops[1])
      grad.addColorStop(1, cfg.gradStops[2])
      ctx.fillStyle = "#ffffff"
      ctx.fillRect(0, 0, width, height)

      drawRoundedRect(ctx, 0, 0, width, height, 84)
      ctx.fillStyle = grad
      ctx.fill()

      drawRoundedRect(ctx, 36, 36, width - 72, height - 72, 64)
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)"
      ctx.lineWidth = 4
      ctx.stroke()

      const [logoImg, customerImg, sellerImg] = await Promise.all([
        loadImage("/images/logo.png"),
        cfg.showCustomerIcon ? loadImage("/icons/customer-icon.jpeg") : Promise.resolve(null),
        cfg.showSellerIcon ? loadImage("/icons/seller-icon.jpeg") : Promise.resolve(null),
      ])

      if (logoImg) {
        const logoH = isPoster ? 110 : 86
        const ratio = logoImg.width > 0 ? logoImg.width / logoImg.height : 3
        const logoW = Math.min(logoH * ratio, width - 320)
        drawRoundedRect(
          ctx,
          (width - logoW - 64) / 2,
          isPoster ? 72 : 52,
          logoW + 64,
          logoH + 28,
          28
        )
        ctx.fillStyle = "rgba(255,255,255,0.96)"
        ctx.fill()
        ctx.drawImage(logoImg, (width - logoW) / 2, isPoster ? 86 : 66, logoW, logoH)
      } else {
        ctx.fillStyle = "#ffffff"
        ctx.font = "900 72px Arial, Helvetica, sans-serif"
        ctx.textAlign = "center"
        ctx.fillText("MEEEM", width / 2, isPoster ? 145 : 115, width - 160)
      }

      ctx.textAlign = "center"
      ctx.fillStyle = "#fde047"
      ctx.font = `900 ${isPoster ? 62 : 52}px Arial, Helvetica, sans-serif`
      ctx.fillText(cfg.posterTitle, width / 2, isPoster ? 295 : 230, width - 140)

      ctx.fillStyle = "#f8fafc"
      ctx.font = `700 ${isPoster ? 34 : 28}px Arial, Helvetica, sans-serif`
      ctx.fillText(cfg.posterSubtitle, width / 2, isPoster ? 355 : 280, width - 140)

      // QR Card
      const qrBoxSize = isPoster ? 920 : 760
      const qrX = (width - qrBoxSize) / 2
      const qrY = isPoster ? 430 : 335
      drawRoundedRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 56)
      ctx.fillStyle = "#ffffff"
      ctx.fill()

      const qr = QRCode.create(effectiveUrl, { errorCorrectionLevel: "H" })
      const modCount = qr.modules.size
      const qrPad = 56
      const qrArea = qrBoxSize - qrPad * 2
      const cellSize = Math.floor(qrArea / modCount)
      const actualQrSize = cellSize * modCount
      const startX = Math.floor(qrX + (qrBoxSize - actualQrSize) / 2)
      const startY = Math.floor(qrY + (qrBoxSize - actualQrSize) / 2)

      ctx.fillStyle = "#0f172a"
      for (let r = 0; r < modCount; r += 1) {
        for (let c = 0; c < modCount; c += 1) {
          if (qr.modules.get(r, c)) {
            ctx.fillRect(startX + c * cellSize, startY + r * cellSize, cellSize, cellSize)
          }
        }
      }

      // App Icon Badges in Poster Mode
      if (isPoster) {
        const badgeY = 1420
        const cardH = 165

        if (cfg.showCustomerIcon && cfg.showSellerIcon) {
          const cardW = 540
          drawRoundedRect(ctx, 220, badgeY, cardW, cardH, 32)
          ctx.fillStyle = "rgba(255,255,255,0.12)"
          ctx.fill()
          ctx.strokeStyle = "rgba(255,255,255,0.28)"
          ctx.lineWidth = 3
          ctx.stroke()

          if (customerImg) {
            drawRoundedImage(ctx, customerImg, 250, badgeY + 27, 110, 24)
          }
          ctx.textAlign = "left"
          ctx.fillStyle = "#ffffff"
          ctx.font = "800 32px Arial, Helvetica, sans-serif"
          ctx.fillText("Customer App", 385, badgeY + 76)
          ctx.fillStyle = "#bae6fd"
          ctx.font = "600 24px Arial, Helvetica, sans-serif"
          ctx.fillText("Shop • Services • Hotels", 385, badgeY + 118)

          drawRoundedRect(ctx, 840, badgeY, cardW, cardH, 32)
          ctx.fillStyle = "rgba(255,255,255,0.12)"
          ctx.fill()
          ctx.strokeStyle = "rgba(255,255,255,0.28)"
          ctx.lineWidth = 3
          ctx.stroke()

          if (sellerImg) {
            drawRoundedImage(ctx, sellerImg, 870, badgeY + 27, 110, 24)
          }
          ctx.fillStyle = "#ffffff"
          ctx.font = "800 32px Arial, Helvetica, sans-serif"
          ctx.fillText("Partner App", 1005, badgeY + 76)
          ctx.fillStyle = "#fde68a"
          ctx.font = "600 24px Arial, Helvetica, sans-serif"
          ctx.fillText("Sell & Manage Orders", 1005, badgeY + 118)
        } else {
          // Single-app centered badge
          const singleCardW = 740
          const singleX = (width - singleCardW) / 2
          drawRoundedRect(ctx, singleX, badgeY, singleCardW, cardH, 36)
          ctx.fillStyle = "rgba(255,255,255,0.14)"
          ctx.fill()
          ctx.strokeStyle = "rgba(255,255,255,0.32)"
          ctx.lineWidth = 3
          ctx.stroke()

          const iconToUse = cfg.showCustomerIcon ? customerImg : sellerImg
          if (iconToUse) {
            drawRoundedImage(ctx, iconToUse, singleX + 36, badgeY + 27, 110, 24)
          }
          ctx.textAlign = "left"
          ctx.fillStyle = "#ffffff"
          ctx.font = "800 36px Arial, Helvetica, sans-serif"
          ctx.fillText(
            cfg.showCustomerIcon ? "MEEEM Customer App" : "MEEEM Partner / Seller App",
            singleX + 178,
            badgeY + 76
          )
          ctx.fillStyle = cfg.showCustomerIcon ? "#bae6fd" : "#fde68a"
          ctx.font = "600 25px Arial, Helvetica, sans-serif"
          ctx.fillText(
            cfg.showCustomerIcon
              ? "Auto-detects Android & iPhone"
              : "Manage Store, Orders & Payouts",
            singleX + 178,
            badgeY + 122
          )
        }
      }

      const storeY = isPoster ? 1650 : 1155
      ctx.textAlign = "center"
      drawRoundedRect(ctx, 250, storeY, 500, 104, 28)
      ctx.fillStyle = "rgba(255,255,255,0.16)"
      ctx.fill()
      ctx.fillStyle = "#ffffff"
      ctx.font = "800 32px Arial, Helvetica, sans-serif"
      ctx.fillText("Android • Google Play", 500, storeY + 63)

      drawRoundedRect(ctx, 850, storeY, 500, 104, 28)
      ctx.fillStyle = "rgba(255,255,255,0.16)"
      ctx.fill()
      ctx.fillStyle = "#ffffff"
      ctx.font = "800 32px Arial, Helvetica, sans-serif"
      ctx.fillText("Apple • App Store", 1100, storeY + 63)

      ctx.fillStyle = "#ffffff"
      ctx.font = `700 ${isPoster ? 34 : 30}px Arial, Helvetica, sans-serif`
      ctx.fillText(
        effectiveUrl.replace(/^https?:\/\//i, ""),
        width / 2,
        isPoster ? 1860 : 1365,
        width - 140
      )

      ctx.fillStyle = cfg.taglineColor
      ctx.font = `500 ${isPoster ? 27 : 23}px Arial, Helvetica, sans-serif`
      ctx.fillText(
        cfg.footerTagline,
        width / 2,
        isPoster ? 1930 : 1440,
        width - 140
      )

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/png", 1)
      )
      if (blob) {
        triggerBlobDownload(blob, `${cfg.filePrefix}-${template}-hd.png`)
      }
    } finally {
      setDownloading(null)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50/70 to-indigo-100/70 text-slate-900 p-4 sm:p-6 lg:p-10">
      <style jsx global>{`
        @media print {
          .no-print {
            display: none !important;
          }
          body {
            background: #ffffff !important;
          }
          .print-poster-wrap {
            box-shadow: none !important;
            margin: 0 auto !important;
            break-inside: avoid;
          }
        }
      `}</style>

      <div className="mx-auto max-w-6xl space-y-6">
        {/* Minimal Top Bar + QR Studio Variant Switcher (hidden on print) */}
        <div className="no-print flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-wrap">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 rounded-full bg-white border border-slate-200 px-4 py-2 shadow-xs hover:shadow-md transition-all w-fit"
              title="Go to MEEEMSL Home Page"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/logo.png" alt="MEEEM" className="h-7 w-auto object-contain" />
              <span className="h-4 w-px bg-slate-200" />
              <span className="text-xs font-bold text-slate-700 flex items-center gap-1">
                <Globe className="h-3.5 w-3.5 text-blue-600" />
                meeemsl.com
              </span>
            </Link>

            <div className="inline-flex items-center gap-1 rounded-full bg-white/90 border border-slate-200 p-1 shadow-xs">
              {(["combined", "customer", "seller"] as QrStudioVariant[]).map((v) => {
                const vCfg = VARIANT_CONFIGS[v]
                const isActive = variant === v
                return (
                  <Link
                    key={v}
                    href={vCfg.studioHref}
                    className={cn(
                      "rounded-full px-3 py-1.5 text-xs font-bold transition-all",
                      isActive
                        ? "bg-slate-900 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                    )}
                  >
                    {vCfg.tabLabel}
                  </Link>
                )
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Link href={cfg.scanPath}>
              <Button variant="outline" size="sm" className="rounded-xl gap-1.5 text-xs font-bold bg-white">
                <ExternalLink className="h-3.5 w-3.5 text-blue-600" />
                Test Scan Target ({cfg.scanPath})
              </Button>
            </Link>
            <Button
              size="sm"
              onClick={() => window.print()}
              className="rounded-xl gap-1.5 text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Directly
            </Button>
          </div>
        </div>

        {/* Main Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: Live Printable Poster / Sticker Preview */}
          <div className="lg:col-span-6 flex justify-center">
            <div
              className={cn(
                "print-poster-wrap relative w-full overflow-hidden rounded-[2.25rem] bg-gradient-to-br p-6 sm:p-8 text-white shadow-2xl border border-white/20 flex flex-col items-center text-center justify-between transition-all duration-300",
                cfg.cssGradient,
                template === "poster" ? "max-w-[460px] min-h-[600px]" : "max-w-[440px] aspect-square"
              )}
            >
              <div className="pointer-events-none absolute inset-3 rounded-[1.75rem] border border-white/15" />

              {/* Top Brand */}
              <div className="relative z-10 flex flex-col items-center space-y-2.5">
                <div className="rounded-2xl bg-white px-4 py-2 shadow-md">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/images/logo.png" alt="MEEEM" className="h-8 w-auto object-contain" />
                </div>
                <div className="space-y-1">
                  <h2 className={cn("text-xl sm:text-2xl font-black tracking-tight uppercase", cfg.accentTextClass)}>
                    {cfg.posterTitle}
                  </h2>
                  <p className="text-xs sm:text-sm font-semibold text-blue-100">
                    {cfg.posterSubtitle}
                  </p>
                </div>
              </div>

              {/* Crisp Scalable Vector SVG QR Box */}
              <div className="relative z-10 my-4 rounded-3xl bg-white p-4 sm:p-5 shadow-2xl ring-4 ring-white/20">
                {qrSvg ? (
                  <div
                    className={cn(
                      "aspect-square mx-auto",
                      template === "poster" ? "w-52 sm:w-60" : "w-44 sm:w-52"
                    )}
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <div className="w-52 h-52 flex items-center justify-center text-rose-500 text-xs font-semibold px-4">
                    URL is too long for QR matrix. Please shorten it.
                  </div>
                )}
              </div>

              {/* App Icons (Poster Mode) */}
              {template === "poster" && (
                <div
                  className={cn(
                    "relative z-10 w-full mb-3 gap-3",
                    cfg.showCustomerIcon && cfg.showSellerIcon
                      ? "grid grid-cols-2"
                      : "flex justify-center"
                  )}
                >
                  {cfg.showCustomerIcon && (
                    <div
                      className={cn(
                        "flex items-center gap-2.5 rounded-2xl bg-white/10 border border-white/20 p-2.5 text-left backdrop-blur-xs",
                        !cfg.showSellerIcon && "w-full max-w-[280px]"
                      )}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/icons/customer-icon.jpeg"
                        alt="Customer App"
                        className="h-10 w-10 rounded-xl object-cover shrink-0 border border-white/40"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-white truncate">Customer App</div>
                        <div className="text-[10px] text-sky-200 truncate">Shop • Book • Pay</div>
                      </div>
                    </div>
                  )}
                  {cfg.showSellerIcon && (
                    <div
                      className={cn(
                        "flex items-center gap-2.5 rounded-2xl bg-white/10 border border-white/20 p-2.5 text-left backdrop-blur-xs",
                        !cfg.showCustomerIcon && "w-full max-w-[280px]"
                      )}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/icons/seller-icon.jpeg"
                        alt="Partner App"
                        className="h-10 w-10 rounded-xl object-cover shrink-0 border border-white/40"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-white truncate">Partner / Seller App</div>
                        <div className="text-[10px] text-amber-200 truncate">Sell &amp; Manage</div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Bottom Store Badges & URL */}
              <div className="relative z-10 w-full space-y-2">
                <div className="grid grid-cols-2 gap-2 text-[11px] font-bold">
                  <div className="rounded-xl bg-white/15 border border-white/20 py-2 px-3">
                    Android • Play Store
                  </div>
                  <div className="rounded-xl bg-white/15 border border-white/20 py-2 px-3">
                    Apple • App Store
                  </div>
                </div>
                <p className="text-[11px] font-mono font-semibold text-blue-100 truncate">
                  {effectiveUrl.replace(/^https?:\/\//i, "")}
                </p>
              </div>
            </div>
          </div>

          {/* Right: Controls & Scalable Print Download Studio (hidden on print) */}
          <div className="no-print lg:col-span-6 space-y-6">
            <div className="rounded-3xl bg-white border border-slate-200/80 shadow-xl p-6 sm:p-8 space-y-6">
              <div className="space-y-2">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-200 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-blue-700">
                  <QrCode className="h-3.5 w-3.5" />
                  {cfg.badgeText}
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
                  {cfg.pageTitle}
                </h1>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {variant === "combined"
                    ? "Scanning opens the animated app chooser where users pick Customer or Partner App, then Android or Apple."
                    : `Scanning automatically detects whether the user is on an Android phone or Apple iPhone and redirects straight to the MEEEM ${variant === "customer" ? "Customer" : "Seller / Partner"} Google Play or App Store listing.`}
                </p>
              </div>

              {/* Template Toggle */}
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-blue-600" />
                  Poster / Sticker Layout
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { id: "poster" as const, title: "Portrait Poster", desc: "A4 / Flyers / Standees" },
                    { id: "sticker" as const, title: "Square Sticker", desc: "Parcels / Boxes / Doors" },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTemplate(item.id)}
                      className={cn(
                        "rounded-2xl border-2 p-3 text-left transition-all cursor-pointer",
                        template === item.id
                          ? "border-blue-600 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-slate-300"
                      )}
                    >
                      <div className="text-xs font-black text-slate-900">{item.title}</div>
                      <div className="text-[11px] text-slate-500">{item.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Target Destination URL Control */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    QR Scan Target URL
                  </label>
                  <div className="flex items-center gap-1.5">
                    {currentOriginUrl && (
                      <button
                        type="button"
                        onClick={() => setTargetUrl(currentOriginUrl)}
                        className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                      >
                        Current Site
                      </button>
                    )}
                    <span className="text-slate-300">•</span>
                    <button
                      type="button"
                      onClick={() => setTargetUrl(`https://meeemsl.com${cfg.scanPath}`)}
                      className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                    >
                      meeemsl.com
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder={`https://meeemsl.com${cfg.scanPath}`}
                    className="h-10 rounded-xl text-xs font-mono bg-slate-50"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopyUrl}
                    className="h-10 rounded-xl px-3 text-xs font-bold shrink-0 gap-1.5"
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>

              {/* Print & Scalable Downloads */}
              <div className="space-y-3 pt-1">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                  Download Print Formats (Error Correction H)
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Button
                    type="button"
                    onClick={handleDownloadPosterSvg}
                    disabled={!qrSvg || Boolean(downloading)}
                    className="h-12 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-bold text-xs shadow-md gap-2"
                  >
                    <FileCode2 className="h-4 w-4" />
                    Download {template === "poster" ? "Poster" : "Sticker"} SVG (Vector)
                  </Button>

                  <Button
                    type="button"
                    onClick={handleDownloadPosterPng}
                    disabled={!qrSvg || Boolean(downloading)}
                    className="h-12 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-md gap-2"
                  >
                    <ImageIcon className="h-4 w-4" />
                    Download {template === "poster" ? "Poster" : "Sticker"} HD PNG
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleDownloadQrSvg}
                    disabled={!qrSvg || Boolean(downloading)}
                    className="h-11 rounded-2xl font-bold text-xs gap-2 border-slate-300"
                  >
                    <Download className="h-4 w-4 text-blue-600" />
                    QR Only — Vector SVG
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleDownloadQrPng}
                    disabled={!qrSvg || Boolean(downloading)}
                    className="h-11 rounded-2xl font-bold text-xs gap-2 border-slate-300"
                  >
                    <Download className="h-4 w-4 text-emerald-600" />
                    QR Only — 2400px PNG
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
