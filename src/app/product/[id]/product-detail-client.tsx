"use client"

import { useState, useEffect } from "react"
import { notFound, useRouter } from "next/navigation"
import Link from "next/link"
import { useSession } from "next-auth/react"
import { Button } from "@/ui/button"
import { formatCurrency } from "@/lib/utils"
import { getYoutubeEmbedUrl, getYoutubeThumbnailUrl } from "@/lib/youtube"
import { PublicLayout } from "@/components/site-layout"
import { useCart } from "@/app/cart/cart-context"
import { WishlistButton } from "@/components/product/WishlistButton"
import { ShareButton } from "@/components/share-button"
import { PublicReviewsSection, StarRow, type PublicReviewItem } from "@/components/reviews/public-reviews-section"
import { UserRole } from "@prisma/client"
import { PageLoader } from "@/components/ui/page-loader"
import { AddToCartButton } from "@/components/product/AddToCartButton"
import { Card, CardContent } from "@/ui/card"
import { ChevronRight, ShoppingCart, ShoppingBag, Store, Truck, Clock } from "lucide-react"

type Variant = {
  id: string
  name: string
  price: number
  discount: number
  stock: number
  weight?: number | null
  height?: number | null
  width?: number | null
  depth?: number | null
  images?: unknown
  attributes?: Record<string, string> | null
  details?: string | null
  returnType: "NON_RETURNABLE" | "RETURNABLE"
  returnDays?: number | null
  deliveryDays?: number | null
  estimatedDeliveryCharge?: number
}
type RelatedProduct = {
  id: string
  name: string
  images: unknown
  basePrice: number
  discount: number
  finalPrice: number
  defaultVariantId?: string | null
  category: { id: string; name: string; slug: string }
  seller: { store: { name: string } | null } | null
  _count: { reviews: number }
}

type Product = {
  id: string
  name: string
  description: string | null
  images: unknown
  category: { id: string; name: string; slug: string }
  seller: { store: { name: string } | null }
  _count: { reviews: number }
  averageRating: number
  reviews: PublicReviewItem[]
  variants: Variant[]
  estimatedDeliveryCharge?: number
  brand?: string | null
  relatedProducts?: RelatedProduct[]
}

type ProductAd = {
  id: string
  title: string
  creativeType: string
  creativeUrl: string
}

const colorMap: Record<string, string> = {
  red: "#EF4444",
  blue: "#3B82F6",
  black: "#000000",
  green: "#22C55E",
  white: "#FFFFFF",
  yellow: "#EAB308",
  gray: "#94A3B8",
  grey: "#94A3B8",
  orange: "#F97316",
  pink: "#EC4899",
  purple: "#A855F7",
  brown: "#78350F",
  navy: "#1E3A8A",
  maroon: "#800000",
  burgundy: "#800020",
  gold: "#D4AF37",
  silver: "#C0C0C0",
}

const isColorKey = (key: string) => {
  const k = key.toLowerCase().trim();
  return /^(color|colour|colr|colore|clr|colors|colours|colrs|clrs)$/i.test(k);
}

const getColorHex = (colorName: string): string => {
  const cleaned = colorName.toLowerCase().trim();
  if (colorMap[cleaned]) return colorMap[cleaned];
  for (const [key, hex] of Object.entries(colorMap)) {
    if (cleaned.includes(key)) return hex;
  }
  return colorName; // fallback
}

export function ProductDetailClient({ productId }: { productId: string }) {
  const router = useRouter()
  const { data: session, status } = useSession()
  const { addItem } = useCart()
  const canUseCart = status !== "authenticated" || session?.user?.role === UserRole.CUSTOMER
  const [product, setProduct] = useState<Product | null>(null)
  const [productAd, setProductAd] = useState<ProductAd | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedImageIndex, setSelectedImageIndex] = useState(0)
  const [addedToCart, setAddedToCart] = useState(false)
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null)
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({})
  const [showAllDetails, setShowAllDetails] = useState(false)

  useEffect(() => {
    fetch(`/api/products/${productId}`)
      .then((r) => {
        if (r.status === 404) return null
        if (!r.ok) throw new Error("Failed to load")
        return r.json()
      })
      .then(setProduct)
      .catch(() => setProduct(null))
      .finally(() => setLoading(false))
  }, [productId])

  useEffect(() => {
    fetch(`/api/ads/product/${productId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setProductAd(data && data.id ? data : null))
      .catch(() => setProductAd(null))
  }, [productId])

  // Record recent view in localStorage (for guests/all) and on server (for logged-in customers)
  useEffect(() => {
    if (!productId) return

    // 1. Always record locally in localStorage so guest users also have dynamic recent views
    try {
      const STORAGE_KEY = "marketplace_recent_views_v1"
      const existingRaw = localStorage.getItem(STORAGE_KEY)
      let items: { productId: string; viewedAt: string }[] = existingRaw ? JSON.parse(existingRaw) : []
      if (!Array.isArray(items)) items = []
      // Remove previous entry of this product if present, prepend newest
      items = items.filter((it) => it.productId !== productId)
      items.unshift({ productId, viewedAt: new Date().toISOString() })
      if (items.length > 10) items = items.slice(0, 10)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
    } catch (_) {}

    // 2. If customer is authenticated, persist to database
    if (status === "authenticated" && session?.user?.role === UserRole.CUSTOMER) {
      fetch("/api/customer/recent-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId }),
      }).catch(() => {})
    }
  }, [productId, status, session?.user?.role])


  if (loading) {
    return (
      <PublicLayout>
        <PageLoader variant="detail" message="Loading product…" />
      </PublicLayout>
    )
  }
  if (!product) notFound()

  const variants = product.variants ?? []

  // Build attribute options (Amazon/Flipkart style): e.g. Size: [S, M, L], Color: [Red, Blue] (excludes brand)
  const attributeKeys = (() => {
    const keys = new Set<string>()
    variants.forEach((v) => {
      const attrs = v.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes) ? (v.attributes as Record<string, string>) : {}
      Object.keys(attrs).forEach((k) => {
        if (k.toLowerCase() !== "brand") keys.add(k)
      })
    })
    return Array.from(keys)
  })()
  const attributeOptions = attributeKeys.map((key) => {
    const values = new Set<string>()
    variants.forEach((v) => {
      const attrs = v.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes) ? (v.attributes as Record<string, string>) : {}
      const val = attrs[key]
      if (val != null && String(val).trim()) values.add(String(val).trim())
    })
    return { key, label: key.charAt(0).toUpperCase() + key.slice(1), values: Array.from(values) }
  })

  // Resolve selected variant only when user has explicitly selected (no auto-select)
  const selectedVariant = (() => {
    if (selectedVariantId) {
      const byId = variants.find((v) => v.id === selectedVariantId)
      if (byId) return byId
    }
    if (attributeKeys.length > 0 && attributeKeys.every((k) => selectedOptions[k])) {
      return variants.find((v) => {
        const attrs = (v.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes) ? v.attributes : {}) as Record<string, string>
        return attributeKeys.every((k) => attrs[k] === selectedOptions[k])
      }) ?? null
    }
    return null
  })()

  const activePriceVariant = selectedVariant || variants[0] || null
  const displayPrice = activePriceVariant ? Math.max(0, activePriceVariant.price - (activePriceVariant.discount ?? 0)) : 0
  const displayDiscountPercent =
    activePriceVariant && activePriceVariant.price > 0 && (activePriceVariant.discount ?? 0) > 0
      ? Math.round(((activePriceVariant.discount ?? 0) / activePriceVariant.price) * 100)
      : 0

  // Combine master product images (ALWAYS FIRST) with all variant images (deduplicated)
  const productImages = (Array.isArray(product.images) ? (product.images as string[]) : []).filter((s): s is string => typeof s === "string" && s.trim().length > 0)
  const allVariantImages = variants.flatMap((v) => Array.isArray(v.images) ? (v.images as string[]) : []).filter((s): s is string => typeof s === "string" && s.trim().length > 0)
  const images = Array.from(new Set([...productImages, ...allVariantImages]))

  const handleOptionSelect = (key: string, val: string) => {
    const nextOptions = { ...selectedOptions, [key]: val }
    setSelectedOptions(nextOptions)
    setSelectedVariantId(null)

    const matched = variants.find((v) => {
      const attrs = (v.attributes && typeof v.attributes === "object" && !Array.isArray(v.attributes) ? v.attributes : {}) as Record<string, string>
      return attributeKeys.every((k) => attrs[k] === nextOptions[k])
    })

    if (matched && Array.isArray(matched.images)) {
      const varImgs = (matched.images as string[]).filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      if (varImgs.length > 0) {
        const idx = images.indexOf(varImgs[0])
        if (idx !== -1) {
          setSelectedImageIndex(idx)
          return
        }
      }
    }
  }

  const handleVariantSelect = (variantId: string) => {
    setSelectedVariantId(variantId)
    setSelectedOptions({})
    const matched = variants.find((v) => v.id === variantId)
    if (matched && Array.isArray(matched.images)) {
      const varImgs = (matched.images as string[]).filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      if (varImgs.length > 0) {
        const idx = images.indexOf(varImgs[0])
        if (idx !== -1) {
          setSelectedImageIndex(idx)
          return
        }
      }
    }
  }

  const mainImage = images[selectedImageIndex] || images[0]
  const adIsVideo = productAd?.creativeType === "VIDEO"
  const adEmbedUrl = adIsVideo && productAd ? getYoutubeEmbedUrl(productAd.creativeUrl) : null

  const canAddToCart = selectedVariant != null && selectedVariant.stock >= 1
  const missingAttribute = attributeKeys.length > 0 && attributeKeys.some((k) => !selectedOptions[k])
  const mustSelectVariant = variants.length >= 1 && !selectedVariant
  const firstMissingKey = attributeKeys.find((k) => !selectedOptions[k])
  const firstMissingLabel = firstMissingKey ? (firstMissingKey.charAt(0).toUpperCase() + firstMissingKey.slice(1)) : ""
  const validationMessage =
    variants.length === 0
      ? "This product has no variants and cannot be added to cart."
      : mustSelectVariant
        ? missingAttribute && attributeKeys.length > 0
          ? `Please select ${firstMissingLabel} to add to cart.`
          : "Please select a variant to add to cart."
        : null

  // Variant-level return policy (from dedicated fields)
  const returnPolicy = selectedVariant
    ? {
        type: selectedVariant.returnType ?? "NON_RETURNABLE",
        days: selectedVariant.returnDays ?? undefined,
      }
    : null

  // Product details (key/value) shown per selected variant (or default first variant): use its attributes + physical specs.
  const targetVariant = selectedVariant || variants[0] || null
  const detailPairs: { label: string; value: string }[] = (() => {
    if (!targetVariant) return []
    const attrs =
      targetVariant.attributes &&
      typeof targetVariant.attributes === "object" &&
      !Array.isArray(targetVariant.attributes)
        ? (targetVariant.attributes as Record<string, string>)
        : {}
    const list = Object.entries(attrs)
      .filter(([k]) => k.toLowerCase() !== "brand")
      .map(([k, v]) => ({ label: k, value: String(v ?? "") }))
      .filter((x) => x.label.trim() && x.value.trim())

    if (targetVariant.weight != null && targetVariant.weight > 0) {
      list.push({ label: "Weight", value: `${targetVariant.weight} kg` })
    }
    const h = targetVariant.height
    const w = targetVariant.width
    const d = targetVariant.depth
    if ((h != null && Number(h) >= 0) || (w != null && Number(w) >= 0) || (d != null && Number(d) >= 0)) {
      if (Number(h) > 0 || Number(w) > 0 || Number(d) > 0) {
        list.push({ label: "Dimensions (H × W × D)", value: `${h ?? 0} × ${w ?? 0} × ${d ?? 0} cm` })
      }
    }
    return list
  })()
  const variantDetailsText = targetVariant?.details?.trim() || ""
  const hasVariantDetails = detailPairs.length > 0 || variantDetailsText.length > 0

  return (
    <PublicLayout>
      <div className="min-h-screen bg-white text-slate-900 pb-16">
        <div className="mx-auto max-w-6xl px-3 py-4 sm:px-4 sm:py-6">
        {/* Breadcrumb - scroll on small screens */}
        <nav className="mb-3 sm:mb-4 flex items-center gap-1 overflow-x-auto text-xs text-slate-600 sm:text-sm pb-1 scrollbar-none [scrollbar-width:none] [-ms-overflow-style:none]">
          <Link href="/" className="shrink-0 hover:text-amber-600 hover:underline">Home</Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
          <Link href="/browse" className="shrink-0 hover:text-amber-600 hover:underline">Browse</Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
          <Link href={`/browse?categoryId=${product.category.id}`} className="shrink-0 hover:text-amber-600 hover:underline">{product.category.name}</Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
          <span className="min-w-0 truncate text-slate-900 font-medium">{product.name}</span>
        </nav>

        {/* Main content: image + details */}
        <div className="rounded-xl bg-white p-4 shadow-lg sm:p-6 md:p-8">
          <div className="flex flex-col gap-6 sm:gap-8 lg:flex-row">
            {/* Left: Image gallery */}
            <div className="flex w-full shrink-0 flex-col gap-3 lg:w-[380px]">
              <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-slate-100">
                {mainImage ? (
                  <img
                    src={mainImage}
                    alt={product.name}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-slate-400">No image</div>
                )}
              </div>
              {images.length > 1 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {images.map((src, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setSelectedImageIndex(i)}
                      className={`h-16 w-16 shrink-0 overflow-hidden rounded-md border-2 bg-slate-50 ${
                        selectedImageIndex === i ? "border-amber-500" : "border-transparent"
                      }`}
                    >
                      <img src={src} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Right: Title, price, actions */}
            <div className="min-w-0 flex-1">
              <p className="text-xs text-slate-500 sm:text-sm">{product.category.name}</p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h1 className="text-xl font-bold text-slate-900 sm:text-2xl md:text-3xl">{product.name}</h1>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    {product.brand && (
                      <span className="inline-flex items-center font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200 text-xs shadow-2xs">
                        Brand: {product.brand}
                      </span>
                    )}
                    {product.seller?.store?.name && (
                      <div className="flex items-center gap-1.5">
                        <span>By</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-900 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200/80 text-xs shadow-2xs">
                          <Store className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                          {product.seller.store.name}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                <ShareButton title={product.name} className="shrink-0" />
              </div>
              {product._count.reviews > 0 && (
                <div className="mt-2 flex items-center gap-2">
                  <StarRow rating={product.averageRating} size="h-4 w-4" />
                  <span className="text-sm font-medium text-slate-700">{product.averageRating.toFixed(1)}</span>
                  <span className="text-sm text-slate-500">({product._count.reviews} review{product._count.reviews === 1 ? "" : "s"})</span>
                </div>
              )}

              {/* Amazon/Flipkart style: choose options (Size, Color, etc.) then Add to Cart */}
              {attributeOptions.length > 0 && (
                <div className="mt-4 space-y-4">
                  {attributeOptions.map(({ key, label, values }) => (
                    <div key={key}>
                      <p className="text-sm font-medium text-slate-700 mb-1.5">
                        {label}: {selectedOptions[key] ? <span className="font-semibold text-slate-900">{selectedOptions[key]}</span> : <span className="text-slate-500">Select {label}</span>}
                      </p>
                      <div className="flex flex-wrap gap-2.5 items-center">
                        {isColorKey(key) ? (
                          values.map((val) => {
                            const hexColor = getColorHex(val);
                            const isSelected = selectedOptions[key] === val;
                            const isWhite = val.toLowerCase().trim() === "white";
                            return (
                              <button
                                key={val}
                                type="button"
                                title={val}
                                onClick={() => handleOptionSelect(key, val)}
                                className={`h-8 w-8 rounded-full border transition-all ${
                                  isSelected 
                                    ? "ring-2 ring-offset-2 ring-amber-500 border-transparent scale-110 shadow-md" 
                                    : isWhite 
                                      ? "border-slate-300 hover:scale-110 hover:shadow-sm" 
                                      : "border-transparent hover:scale-110 hover:shadow-sm"
                                }`}
                                style={{ backgroundColor: hexColor }}
                              >
                                <span className="sr-only">{val}</span>
                              </button>
                            );
                          })
                        ) : (
                          values.map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => handleOptionSelect(key, val)}
                              className={`min-w-[3rem] rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
                                selectedOptions[key] === val
                                  ? "border-amber-500 bg-amber-50 text-amber-800 ring-1 ring-amber-500"
                                  : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                              }`}
                            >
                              {val}
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {attributeOptions.length === 0 && variants.length >= 1 && (
                <div className="mt-3">
                  <p className="text-sm font-medium text-slate-700 mb-2">Variant</p>
                  <div className="flex flex-wrap gap-2">
                    {variants.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handleVariantSelect(v.id)}
                        className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
                          selectedVariantId === v.id
                            ? "border-amber-500 bg-amber-50 text-amber-800"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        {v.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-4 flex flex-wrap items-baseline gap-2.5">
                <span className="text-xl font-bold text-slate-900 sm:text-2xl md:text-3xl">{formatCurrency(displayPrice)}</span>
                {activePriceVariant && (activePriceVariant.discount ?? 0) > 0 && activePriceVariant.price > displayPrice && (
                  <>
                    <span className="text-sm text-slate-500 line-through">{formatCurrency(activePriceVariant.price)}</span>
                    {displayDiscountPercent > 0 && (
                      <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-bold text-red-600">
                        {displayDiscountPercent}% OFF
                      </span>
                    )}
                  </>
                )}
              </div>
              {selectedVariant && (
                <p className="mt-1 text-sm text-slate-600">In stock: {selectedVariant.stock}</p>
              )}
              {validationMessage && (
                <p className="mt-1 text-sm font-medium text-amber-700" role="alert">
                  {validationMessage}
                </p>
              )}

              <div className="mt-3 flex flex-col gap-2 text-sm text-slate-600">
                <div className="flex items-center gap-2 font-medium text-slate-700">
                  <Truck className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>Estimated Delivery Charge: <strong className="text-slate-900">{formatCurrency(targetVariant?.estimatedDeliveryCharge ?? product.estimatedDeliveryCharge ?? 50)}</strong></span>
                </div>
                <div className="flex items-center gap-2 font-medium text-slate-700">
                  <Clock className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>Expected Delivery: <strong className="text-slate-900">{targetVariant?.deliveryDays ?? 7} {(targetVariant?.deliveryDays ?? 7) === 1 ? "day" : "days"}</strong></span>
                </div>
                {selectedVariant && returnPolicy && (
                  <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 ring-1 ring-slate-200">
                    <p className="font-semibold mb-1">Return &amp; Exchange</p>
                    {returnPolicy.type === "RETURNABLE" ? (
                      <p>
                        {returnPolicy.days
                          ? `${returnPolicy.days}-day return & exchange policy`
                          : "Return & exchange available within the specified period."}
                      </p>
                    ) : (
                      <p>Non-returnable item.</p>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-6 flex flex-col gap-3">
                {!canUseCart && (
                  <p className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm text-slate-700 ring-1 ring-slate-200">
                    Only guests and customers can add to cart. Sign in as a customer or sign out to shop.
                  </p>
                )}
                {canUseCart && addedToCart && (
                  <p className="flex items-center gap-2 rounded-lg bg-green-100 px-4 py-2.5 text-sm font-medium text-green-800 ring-1 ring-green-200">
                    <span className="inline-flex h-2 w-2 rounded-full bg-green-500" aria-hidden />
                    Added to cart
                  </p>
                )}
                {canUseCart && (
                  <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                    <div className="sm:order-3">
                      <WishlistButton
                        productId={product.id}
                        name={product.name}
                        image={mainImage}
                        price={displayPrice}
                        className="h-11 w-11 border border-slate-200"
                      />
                    </div>
                    <Button
                      size="lg"
                      className="w-full bg-amber-400 text-black hover:bg-amber-500 sm:w-auto"
                      disabled={!canAddToCart}
                      onClick={() => {
                        if (!selectedVariant) return
                        addItem({
                          productId: product.id,
                          productVariantId: selectedVariant.id,
                          name: product.name + (variants.length > 1 ? ` (${selectedVariant.name})` : ""),
                          price: displayPrice,
                          image: mainImage || null,
                        })
                        setAddedToCart(true)
                        setTimeout(() => setAddedToCart(false), 3000)
                      }}
                    >
                      <ShoppingCart className="mr-2 h-5 w-5" />
                      {addedToCart ? "Added to Cart" : mustSelectVariant ? (firstMissingLabel ? `Select ${firstMissingLabel}` : "Select variant") : "Add to Cart"}
                    </Button>
                    <Button
                      size="lg"
                      variant="outline"
                      className="w-full border-amber-500 text-amber-700 hover:bg-amber-50 sm:w-auto"
                      disabled={!canAddToCart}
                      onClick={() => {
                        if (!selectedVariant) return
                        addItem({
                          productId: product.id,
                          productVariantId: selectedVariant.id,
                          name: product.name + (variants.length > 1 ? ` (${selectedVariant.name})` : ""),
                          price: displayPrice,
                          image: mainImage || null,
                        })
                        router.push("/cart")
                      }}
                    >
                      Buy Now
                    </Button>
                  </div>
                )}
              </div>

              <div className="mt-6 border-t border-slate-200 pt-4">
                <p className="text-sm text-slate-600">
                  Sold by{" "}
                  <span className="font-medium text-slate-900">{product.seller?.store?.name ?? "Store"}</span>
                </p>
                <Link
                  href={`/browse?categoryId=${product.category.id}`}
                  className="mt-1 inline-block text-sm text-blue-600 hover:underline"
                >
                  More from {product.category.name}
                </Link>
              </div>
            </div>
          </div>

          {/* Product description / details */}
          <div className="mt-8 border-t border-slate-200 pt-6 sm:mt-10 sm:pt-8 space-y-6">
            <div>
              <h2 className="text-base font-bold text-slate-900 sm:text-lg">About this item</h2>
              {product.description ? (
                <div className="mt-3 whitespace-pre-wrap text-slate-700">{product.description}</div>
              ) : (
                <p className="mt-3 text-slate-500">No description provided.</p>
              )}
            </div>

            {hasVariantDetails && (
              <div>
                <h3 className="text-sm font-semibold text-slate-900 sm:text-base">
                  Product details
                </h3>
                {detailPairs.length > 0 && (
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:text-sm text-slate-700">
                    {detailPairs.map(({ label, value }) => (
                      <div key={label} className="flex flex-col">
                        <dt className="font-medium text-slate-500">{label}</dt>
                        <dd className="text-slate-900">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {hasVariantDetails && (
                  <button
                    type="button"
                    onClick={() => setShowAllDetails((v) => !v)}
                    className="mt-3 text-sm font-medium text-blue-600 hover:underline"
                  >
                    {showAllDetails ? "See less" : "See more"}
                  </button>
                )}
                {showAllDetails && variantDetailsText && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-700 whitespace-pre-wrap">
                    {variantDetailsText}
                  </div>
                )}
              </div>
            )}
          </div>

          <PublicReviewsSection
            averageRating={product.averageRating}
            totalReviews={product._count.reviews}
            reviews={product.reviews}
          />

          {/* Related Products Section */}
          {Array.isArray(product.relatedProducts) && product.relatedProducts.length > 0 && (
            <div className="mt-8 border-t border-slate-200 pt-6 sm:mt-10 sm:pt-8">
              <div className="flex items-center justify-between mb-4 sm:mb-6">
                <div>
                  <h2 className="text-base font-bold text-slate-900 sm:text-xl">Related Products</h2>
                  <p className="text-xs text-slate-500 mt-0.5 sm:text-sm">More items from {product.category.name}</p>
                </div>
                <Link
                  href={`/browse?categoryId=${product.category.id}`}
                  className="text-xs font-semibold text-blue-600 hover:underline sm:text-sm"
                >
                  View All →
                </Link>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 sm:gap-4">
                {product.relatedProducts.map((relItem) => {
                  const relImages = Array.isArray(relItem.images)
                    ? relItem.images
                    : typeof relItem.images === "string"
                      ? (() => {
                          try {
                            return JSON.parse(relItem.images as string) as string[]
                          } catch {
                            return []
                          }
                        })()
                      : []
                  const relFirstImg = relImages.length > 0 ? (relImages[0] as string) : null

                  return (
                    <Card
                      key={relItem.id}
                      className="group flex h-full flex-col overflow-hidden border border-slate-200 bg-white shadow-sm transition-all hover:shadow-md"
                    >
                      <div className="relative aspect-square w-full overflow-hidden bg-slate-100 flex items-center justify-center">
                        <WishlistButton
                          productId={relItem.id}
                          name={relItem.name}
                          image={relFirstImg}
                          price={relItem.finalPrice}
                          className="absolute top-2 right-2 z-10"
                        />
                        <Link href={`/product/${relItem.id}`} className="h-full w-full">
                          {relFirstImg ? (
                            <img
                              src={relFirstImg}
                              alt={relItem.name}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                              loading="lazy"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-slate-400">
                              <ShoppingBag className="h-8 w-8" />
                            </div>
                          )}
                        </Link>
                      </div>

                      <CardContent className="flex flex-1 flex-col justify-between p-3">
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider truncate">
                            {relItem.seller?.store?.name ?? "Store"}
                          </p>
                          <Link href={`/product/${relItem.id}`}>
                            <p className="line-clamp-2 text-xs font-semibold text-slate-900 group-hover:text-amber-600 sm:text-sm mt-0.5">
                              {relItem.name}
                            </p>
                          </Link>
                        </div>

                        <div className="mt-3">
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-bold text-slate-900 text-sm sm:text-base">
                              {formatCurrency(relItem.finalPrice)}
                            </span>
                            {relItem.discount > 0 && relItem.basePrice > 0 && (
                              <span className="text-[10px] sm:text-xs text-slate-400 line-through">
                                {formatCurrency(relItem.basePrice)}
                              </span>
                            )}
                          </div>
                          <div className="mt-2">
                            <AddToCartButton
                              productId={relItem.id}
                              productVariantId={relItem.defaultVariantId ?? undefined}
                              name={relItem.name}
                              price={relItem.finalPrice}
                              image={relFirstImg}
                              size="sm"
                              className="w-full justify-center text-xs"
                            />
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )
                })}
              </div>
            </div>
          )}

          {/* Sponsored banner for this product */}
          {productAd && (
            <div className="mt-8 border-t border-slate-200 pt-6 sm:mt-10 sm:pt-8">
              <h2 className="text-base font-bold text-slate-900 sm:text-lg">Sponsored for this product</h2>
              <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 sm:rounded-xl">
                <div className="relative aspect-video w-full bg-slate-100 sm:aspect-[16/5]">
                  {adIsVideo ? (
                    adEmbedUrl ? (
                      <iframe
                        src={adEmbedUrl}
                        title={productAd.title}
                        className="h-full w-full object-cover"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                      />
                    ) : (
                      <video
                        src={productAd.creativeUrl}
                        className="h-full w-full object-cover"
                        controls
                        muted
                        playsInline
                        preload="metadata"
                      >
                        Your browser does not support the video tag.
                      </video>
                    )
                  ) : (
                    <img
                      src={getYoutubeThumbnailUrl(productAd.creativeUrl) || productAd.creativeUrl}
                      alt={productAd.title}
                      className="h-full w-full object-cover"
                    />
                  )}
                  <div className="absolute bottom-2 left-2">
                    <span className="rounded bg-slate-900/80 px-2 py-0.5 text-xs font-medium text-white">
                      Sponsored
                    </span>
                  </div>
                </div>
                <div className="p-4">
                  <p className="line-clamp-2 font-semibold text-slate-900">{productAd.title}</p>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 text-center sm:mt-6">
          <Button asChild variant="outline" className="w-full sm:w-auto">
            <Link href="/browse">Continue shopping</Link>
          </Button>
        </div>
      </div>
    </div>
    </PublicLayout>
  )
}

