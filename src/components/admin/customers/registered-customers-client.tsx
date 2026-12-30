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
  Users,
  CheckCircle2,
  ShoppingBag,
  UserPlus,
  Search,
  Mail,
  Eye,
  Megaphone,
  ChevronLeft,
  ChevronRight,
} from "lucide-react"

interface CustomerRow {
  id: string
  name: string
  email: string | null
  phone: string | null
  phoneCountryCode: string | null
  isEmailVerified: boolean
  walletBalance: number
  createdAt: string
  location: string | null
  totalOrdersCount: number
  returnRequestCount: number
  totalSpent: number
}

interface CustomersStats {
  totalRegistered: number
  verifiedEmailCount: number
  withEmailCount: number
  newLast7Days: number
  newLast30Days: number
  activeBuyersCount: number
  totalWalletBalance: number
}

export function RegisteredCustomersClient() {
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<CustomersStats | null>(null)
  const [growth, setGrowth] = useState<Array<{ label: string; count: number }>>([])
  const [customers, setCustomers] = useState<CustomerRow[]>([])
  const [search, setSearch] = useState("")
  const [verified, setVerified] = useState<"ALL" | "VERIFIED" | "UNVERIFIED">("ALL")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalCount, setTotalCount] = useState(0)
  const [emailTarget, setEmailTarget] = useState<EmailTargetCustomer | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)

  const fetchCustomers = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        page: String(page),
        perPage: "12",
        verified,
        ...(search.trim() ? { search: search.trim() } : {}),
      })
      const res = await fetch(`/api/admin/customers?${qs.toString()}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setStats(data.stats)
        setGrowth(data.growthByMonth || [])
        setCustomers(data.customers || [])
        setTotalPages(data.pagination?.totalPages || 1)
        setTotalCount(data.pagination?.totalCount || 0)
      }
    } catch (err) {
      console.error("Failed to fetch customers:", err)
    } finally {
      setLoading(false)
    }
  }, [page, verified, search])

  useEffect(() => {
    const t = setTimeout(fetchCustomers, 200)
    return () => clearTimeout(t)
  }, [fetchCustomers])

  const maxGrowth = Math.max(1, ...growth.map((g) => g.count))

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Customer Overview &amp; Registered Count
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            See how many customers have joined, check their activity, or send an email directly.
          </p>
        </div>
        <Button asChild className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl">
          <Link href="/admin/customers/email-boost">
            <Megaphone className="h-4 w-4 mr-2" />
            Send Email Boost to All
          </Link>
        </Button>
      </div>

      <CustomerSubnav />

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase">
              <span>No. of Registered Customers</span>
              <Users className="h-4 w-4 text-blue-600" />
            </CardDescription>
            <CardTitle className="text-3xl font-black">
              {stats ? stats.totalRegistered.toLocaleString() : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {stats ? `${stats.withEmailCount.toLocaleString()} have an email address` : "Loading..."}
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-emerald-600">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase">
              <span>Verified Email Accounts</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </CardDescription>
            <CardTitle className="text-3xl font-black">
              {stats ? stats.verifiedEmailCount.toLocaleString() : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Customers who confirmed their email address
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-violet-600">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase">
              <span>Active Shoppers</span>
              <ShoppingBag className="h-4 w-4 text-violet-600" />
            </CardDescription>
            <CardTitle className="text-3xl font-black">
              {stats ? stats.activeBuyersCount.toLocaleString() : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Placed at least 1 product, food, or hotel order
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-amber-500">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase">
              <span>New Customers (30 Days)</span>
              <UserPlus className="h-4 w-4 text-amber-600" />
            </CardDescription>
            <CardTitle className="text-3xl font-black">
              {stats ? stats.newLast30Days.toLocaleString() : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {stats ? `${stats.newLast7Days.toLocaleString()} joined in the last 7 days` : "Loading..."}
          </CardContent>
        </Card>
      </div>

      {/* 6-Month Registration Trend */}
      {growth.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Monthly New Customer Sign-Ups (Last 6 Months)</CardTitle>
            <CardDescription className="text-xs">
              Quick look at how many new customers registered each month.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-6 gap-3 items-end h-32 pt-4">
              {growth.map((item) => {
                const heightPct = Math.max(8, Math.round((item.count / maxGrowth) * 100))
                return (
                  <div key={item.label} className="flex flex-col items-center gap-1.5 h-full justify-end">
                    <span className="text-xs font-bold text-foreground">{item.count}</span>
                    <div
                      className="w-full max-w-[44px] rounded-t-lg bg-gradient-to-t from-blue-600 to-cyan-500 transition-all"
                      style={{ height: `${heightPct}%` }}
                    />
                    <span className="text-[11px] text-muted-foreground text-center truncate w-full">
                      {item.label}
                    </span>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Search & Customer Table */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <CardTitle className="text-base">All Registered Customers ({totalCount})</CardTitle>
              <CardDescription className="text-xs">
                Click View Details to inspect full profile, or Email to message any customer directly.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value)
                    setPage(1)
                  }}
                  placeholder="Search name, email, or phone..."
                  className="pl-9 h-9"
                />
              </div>
              {(["ALL", "VERIFIED", "UNVERIFIED"] as const).map((v) => (
                <Button
                  key={v}
                  type="button"
                  size="sm"
                  variant={verified === v ? "default" : "outline"}
                  onClick={() => {
                    setVerified(v)
                    setPage(1)
                  }}
                  className="h-9 text-xs"
                >
                  {v === "ALL" ? "All" : v === "VERIFIED" ? "Verified" : "Unverified"}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-y bg-muted/40 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 font-semibold">Contact</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Orders</th>
                <th className="px-4 py-3 font-semibold">Total Spent</th>
                <th className="px-4 py-3 font-semibold">Wallet</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                    Loading customers...
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                    No customers found matching your filter.
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/20">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-foreground">{c.name}</div>
                      <div className="text-xs text-muted-foreground">
                        Joined {new Date(c.createdAt).toLocaleDateString()}
                        {c.location ? ` • ${c.location}` : ""}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="text-foreground">{c.email || "No email"}</div>
                      <div className="text-muted-foreground">
                        {c.phone ? `${c.phoneCountryCode || ""} ${c.phone}`.trim() : "No phone"}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant="outline"
                        className={
                          c.isEmailVerified
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                            : "border-amber-300 bg-amber-50 text-amber-700"
                        }
                      >
                        {c.isEmailVerified ? "Verified" : "Unverified"}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium">
                      {c.totalOrdersCount} order{c.totalOrdersCount === 1 ? "" : "s"}
                      {c.returnRequestCount > 0 && (
                        <div className="text-rose-600">{c.returnRequestCount} return(s)</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold">
                      {formatCurrency(c.totalSpent)}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium">
                      {formatCurrency(c.walletBalance)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                          <Link href={`/admin/customers/details/${c.id}`}>
                            <Eye className="h-3.5 w-3.5 mr-1" />
                            Details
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
                          className="h-8 text-xs text-blue-700 border-blue-200 hover:bg-blue-50"
                        >
                          <Mail className="h-3.5 w-3.5 mr-1" />
                          Email
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
              <span>
                Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <DirectEmailModal
        customer={emailTarget}
        open={emailOpen}
        onOpenChange={setEmailOpen}
      />
    </div>
  )
}
