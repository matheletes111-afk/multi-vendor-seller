"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { formatCurrency } from "@/lib/utils"
import { CustomerSubnav } from "./customer-subnav"
import { DirectEmailModal, type EmailTargetCustomer } from "./direct-email-modal"
import {
  Search,
  Mail,
  MapPin,
  History,
  RotateCcw,
  FileSpreadsheet,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
} from "lucide-react"

interface CustomerSummary {
  id: string
  name: string
  email: string | null
  phone: string | null
  phoneCountryCode: string | null
  isEmailVerified: boolean
  walletBalance: number
  createdAt: string
  location: string | null
  productOrderCount: number
  foodOrderCount: number
  hotelBookingCount: number
  totalOrdersCount: number
  returnRequestCount: number
  totalSpent: number
}

export function CustomerDetailsDirectoryClient() {
  const [loading, setLoading] = useState(true)
  const [customers, setCustomers] = useState<CustomerSummary[]>([])
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [emailTarget, setEmailTarget] = useState<EmailTargetCustomer | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        page: String(page),
        perPage: "12",
        ...(search.trim() ? { search: search.trim() } : {}),
      })
      const res = await fetch(`/api/admin/customers?${qs.toString()}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setCustomers(data.customers || [])
        setTotalPages(data.pagination?.totalPages || 1)
      }
    } finally {
      setLoading(false)
    }
  }, [page, search])

  useEffect(() => {
    const t = setTimeout(loadList, 200)
    return () => clearTimeout(t)
  }, [loadList])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Customer Details</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Find any customer to see their contact info, order summary, saved location, or email them directly.
        </p>
      </div>

      <CustomerSubnav />

      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setPage(1)
          }}
          placeholder="Search customer by name, email, or phone..."
          className="pl-9"
        />
      </div>

      {loading ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            Loading customer details...
          </CardContent>
        </Card>
      ) : customers.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            No matching customers found.
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {customers.map((c) => (
            <Card key={c.id} className="flex flex-col">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-base truncate">{c.name}</CardTitle>
                    <CardDescription className="text-xs truncate">
                      {c.email || "No email"}
                    </CardDescription>
                  </div>
                  <Badge
                    variant="outline"
                    className={
                      c.isEmailVerified
                        ? "border-emerald-300 bg-emerald-50 text-emerald-700 text-[10px]"
                        : "border-amber-300 bg-amber-50 text-amber-700 text-[10px]"
                    }
                  >
                    {c.isEmailVerified ? "Verified" : "Unverified"}
                  </Badge>
                </div>
              </CardHeader>

              <CardContent className="space-y-3 text-xs flex-1 flex flex-col justify-between">
                <div className="space-y-1.5 text-muted-foreground">
                  <div>
                    <strong className="text-foreground">Phone:</strong>{" "}
                    {c.phone ? `${c.phoneCountryCode || ""} ${c.phone}`.trim() : "Not provided"}
                  </div>
                  <div className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                    <span>{c.location || "No default address yet"}</span>
                  </div>
                  <div>
                    <strong className="text-foreground">Joined:</strong>{" "}
                    {new Date(c.createdAt).toLocaleDateString()}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/40 p-2.5">
                  <div>
                    <div className="text-[11px] text-muted-foreground">Total Spent</div>
                    <div className="font-bold text-foreground">{formatCurrency(c.totalSpent)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">Wallet Balance</div>
                    <div className="font-bold text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(c.walletBalance)}
                    </div>
                  </div>
                  <div className="col-span-2 text-[11px] text-muted-foreground pt-1 border-t">
                    {c.productOrderCount} Product/Service • {c.foodOrderCount} Food • {c.hotelBookingCount} Hotel • {c.returnRequestCount} Return(s)
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button asChild size="sm" variant="default" className="h-8 text-xs bg-blue-600 hover:bg-blue-700 text-white">
                    <Link href={`/admin/customers/details/${c.id}`}>
                      <ExternalLink className="h-3.5 w-3.5 mr-1" />
                      Full Profile
                    </Link>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!c.email}
                    onClick={() => {
                      setEmailTarget({ id: c.id, name: c.name, email: c.email })
                      setEmailOpen(true)
                    }}
                    className="h-8 text-xs"
                  >
                    <Mail className="h-3.5 w-3.5 mr-1" />
                    Email
                  </Button>
                  <Button asChild size="sm" variant="ghost" className="h-8 text-xs px-2">
                    <Link href={`/admin/customers/purchase-history?customerId=${c.id}`} title="Purchase History">
                      <History className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="ghost" className="h-8 text-xs px-2">
                    <Link href={`/admin/customers/returns?customerId=${c.id}`} title="Returns">
                      <RotateCcw className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="ghost" className="h-8 text-xs px-2">
                    <Link href={`/admin/customers/statement?customerId=${c.id}`} title="Statement">
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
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

      <DirectEmailModal customer={emailTarget} open={emailOpen} onOpenChange={setEmailOpen} />
    </div>
  )
}
