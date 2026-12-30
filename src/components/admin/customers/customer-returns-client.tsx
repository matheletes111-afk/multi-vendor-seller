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
import { DirectEmailModal, type EmailTargetCustomer } from "./direct-email-modal"
import { Search, Mail, ChevronLeft, ChevronRight, X, ImageIcon } from "lucide-react"

interface ReturnRow {
  id: string
  orderId: string
  orderNumber: string
  customerId: string
  customerName: string
  customerEmail: string | null
  productName: string
  quantity: number
  amount: number
  sellerName: string
  resolutionType: "REFUND" | "EXCHANGE"
  status: string
  pickupStatus: string
  refundStatus: string
  reason: string
  returnImages: string[]
  createdAt: string
}

export function CustomerReturnsClient() {
  const searchParams = useSearchParams()
  const customerIdParam = searchParams.get("customerId") || ""

  const [loading, setLoading] = useState(true)
  const [returns, setReturns] = useState<ReturnRow[]>([])
  const [summary, setSummary] = useState({
    total: 0,
    pendingReview: 0,
    refundsCompleted: 0,
    exchanges: 0,
  })
  const [resolutionFilter, setResolutionFilter] = useState<"ALL" | "REFUND" | "EXCHANGE">("ALL")
  const [statusFilter, setStatusFilter] = useState<"ALL" | "REQUESTED" | "ACCEPTED" | "REJECTED">("ALL")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [emailTarget, setEmailTarget] = useState<EmailTargetCustomer | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)

  const loadReturns = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        page: String(page),
        perPage: "15",
        resolutionType: resolutionFilter,
        status: statusFilter,
        ...(customerIdParam ? { customerId: customerIdParam } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      })
      const res = await fetch(`/api/admin/customers/returns?${qs.toString()}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setReturns(data.returns || [])
        if (data.summary) setSummary(data.summary)
        setTotalPages(data.pagination?.totalPages || 1)
      }
    } finally {
      setLoading(false)
    }
  }, [page, resolutionFilter, statusFilter, customerIdParam, search])

  useEffect(() => {
    const t = setTimeout(loadReturns, 200)
    return () => clearTimeout(t)
  }, [loadReturns])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Customer Returns</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Track all item return and exchange requests made by customers, along with refund status.
        </p>
      </div>

      <CustomerSubnav />

      {customerIdParam && (
        <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900">
          <span>Showing return requests for one selected customer.</span>
          <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
            <Link href="/admin/customers/returns">
              <X className="h-3.5 w-3.5 mr-1" />
              Show All Customers
            </Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Total Return Requests</CardDescription>
            <CardTitle className="text-2xl">{summary.total}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Waiting for Review</CardDescription>
            <CardTitle className="text-2xl text-amber-600">{summary.pendingReview}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Refunds Completed</CardDescription>
            <CardTitle className="text-2xl text-emerald-600">{summary.refundsCompleted}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="py-3">
            <CardDescription className="text-xs">Item Exchanges</CardDescription>
            <CardTitle className="text-2xl text-blue-600">{summary.exchanges}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="relative w-full md:w-72">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(1)
                }}
                placeholder="Search order #, item, customer, or reason..."
                className="pl-9 h-9"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["ALL", "All Types"],
                  ["REFUND", "Refunds"],
                  ["EXCHANGE", "Exchanges"],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={resolutionFilter === key ? "default" : "outline"}
                  onClick={() => {
                    setResolutionFilter(key)
                    setPage(1)
                  }}
                  className="h-8 text-xs"
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground mr-1">Status:</span>
            {(
              [
                ["ALL", "All"],
                ["REQUESTED", "Requested"],
                ["ACCEPTED", "Accepted"],
                ["REJECTED", "Rejected"],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={statusFilter === key ? "secondary" : "ghost"}
                onClick={() => {
                  setStatusFilter(key)
                  setPage(1)
                }}
                className="h-7 px-2.5 text-xs"
              >
                {label}
              </Button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-y bg-muted/40 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Order #</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Product &amp; Store</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Reason &amp; Photos</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Contact</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    Loading return requests...
                  </td>
                </tr>
              ) : returns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    No customer return requests found.
                  </td>
                </tr>
              ) : (
                returns.map((r) => (
                  <tr key={r.id} className="hover:bg-muted/20">
                    <td className="px-4 py-3 font-mono text-xs font-bold">
                      {r.orderNumber}
                      <div className="text-[10px] font-normal text-muted-foreground">
                        {new Date(r.createdAt).toLocaleDateString()}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/customers/details/${r.customerId}`}
                        className="font-semibold text-blue-600 hover:underline"
                      >
                        {r.customerName}
                      </Link>
                      {r.customerEmail && (
                        <div className="text-[11px] text-muted-foreground">{r.customerEmail}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium text-foreground">
                        {r.productName} ×{r.quantity}
                      </div>
                      <div className="text-muted-foreground">Seller: {r.sellerName}</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className="text-[10px]">
                        {r.resolutionType}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground max-w-[220px]">
                      <div className="truncate" title={r.reason}>{r.reason}</div>
                      {r.returnImages.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {r.returnImages.slice(0, 3).map((img, idx) => (
                            <a
                              key={`${r.id}-img-${idx}`}
                              href={img}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-blue-600 hover:underline"
                            >
                              <ImageIcon className="h-2.5 w-2.5" />
                              Photo {idx + 1}
                            </a>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold">{formatCurrency(r.amount)}</td>
                    <td className="px-4 py-3 text-xs">
                      <Badge variant="secondary" className="text-[10px]">
                        {r.status}
                      </Badge>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        Refund: {r.refundStatus}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!r.customerEmail}
                        onClick={() => {
                          setEmailTarget({
                            id: r.customerId,
                            name: r.customerName,
                            email: r.customerEmail,
                          })
                          setEmailOpen(true)
                        }}
                        className="h-8 text-xs"
                      >
                        <Mail className="h-3.5 w-3.5 mr-1" />
                        Email
                      </Button>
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

      <DirectEmailModal customer={emailTarget} open={emailOpen} onOpenChange={setEmailOpen} />
    </div>
  )
}
