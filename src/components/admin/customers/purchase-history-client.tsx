"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { formatCurrency } from "@/lib/utils"
import { CustomerSubnav } from "./customer-subnav"
import { Search, ChevronLeft, ChevronRight, X } from "lucide-react"

interface PurchaseRow {
  id: string
  category: "PRODUCT" | "SERVICE" | "FOOD" | "HOTEL"
  reference: string
  customerId: string
  customerName: string
  customerEmail: string | null
  summary: string
  amount: number
  status: string
  paymentMethod: string
  paymentStatus: string
  createdAt: string
}

export function PurchaseHistoryClient() {
  const searchParams = useSearchParams()
  const customerIdParam = searchParams.get("customerId") || ""

  const [loading, setLoading] = useState(true)
  const [purchases, setPurchases] = useState<PurchaseRow[]>([])
  const [summary, setSummary] = useState({
    totalShown: 0,
    productServiceCount: 0,
    foodCount: 0,
    hotelCount: 0,
  })
  const [typeFilter, setTypeFilter] = useState<"ALL" | "PRODUCT_SERVICE" | "FOOD" | "HOTEL">("ALL")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)

  const loadPurchases = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        page: String(page),
        perPage: "20",
        type: typeFilter,
        ...(customerIdParam ? { customerId: customerIdParam } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      })
      const res = await fetch(`/api/admin/customers/purchase-history?${qs.toString()}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setPurchases(data.purchases || [])
        if (data.summary) setSummary(data.summary)
        setTotalPages(data.pagination?.totalPages || 1)
      }
    } finally {
      setLoading(false)
    }
  }, [page, typeFilter, customerIdParam, search])

  useEffect(() => {
    const t = setTimeout(loadPurchases, 200)
    return () => clearTimeout(t)
  }, [loadPurchases])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
          Customer Purchase History
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Every product order, service booking, restaurant meal, and hotel stay bought by customers.
        </p>
      </div>

      <CustomerSubnav />

      {customerIdParam && (
        <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900">
          <span>Showing purchase history for one selected customer.</span>
          <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
            <Link href="/admin/customers/purchase-history">
              <X className="h-3.5 w-3.5 mr-1" />
              Show All Customers
            </Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Total Purchases</CardDescription>
            <CardTitle className="text-2xl">{summary.totalShown}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Products &amp; Services</CardDescription>
            <CardTitle className="text-2xl">{summary.productServiceCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Food Orders</CardDescription>
            <CardTitle className="text-2xl">{summary.foodCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Hotel Bookings</CardDescription>
            <CardTitle className="text-2xl">{summary.hotelCount}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="relative w-full md:w-72">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(1)
                }}
                placeholder="Search order #, customer, or hotel..."
                className="pl-9 h-9"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["ALL", "All Types"],
                  ["PRODUCT_SERVICE", "Products & Services"],
                  ["FOOD", "Food Orders"],
                  ["HOTEL", "Hotels"],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={typeFilter === key ? "default" : "outline"}
                  onClick={() => {
                    setTypeFilter(key)
                    setPage(1)
                  }}
                  className="h-8 text-xs"
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-y bg-muted/40 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Order Ref</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">What They Bought</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    Loading purchase history...
                  </td>
                </tr>
              ) : purchases.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    No purchases found.
                  </td>
                </tr>
              ) : (
                purchases.map((p) => (
                  <tr key={`${p.category}-${p.id}`} className="hover:bg-muted/20">
                    <td className="px-4 py-3 font-mono text-xs font-bold">{p.reference}</td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className="text-[10px]">
                        {p.category}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/customers/details/${p.customerId}`}
                        className="font-semibold text-blue-600 hover:underline"
                      >
                        {p.customerName}
                      </Link>
                      {p.customerEmail && (
                        <div className="text-[11px] text-muted-foreground">{p.customerEmail}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground max-w-xs truncate">
                      {p.summary}
                    </td>
                    <td className="px-4 py-3 font-semibold text-xs">{formatCurrency(p.amount)}</td>
                    <td className="px-4 py-3 text-xs">
                      {p.paymentMethod} • <span className="text-muted-foreground">{p.paymentStatus}</span>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="secondary" className="text-[10px]">
                        {p.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {new Date(p.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
              <span>Page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
