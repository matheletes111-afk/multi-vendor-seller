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
import { Search, ChevronLeft, ChevronRight, X, ArrowDownLeft, ArrowUpRight } from "lucide-react"

interface StatementEntry {
  id: string
  kind: "CREDIT" | "DEBIT" | "PURCHASE"
  source: string
  reference: string
  customerId: string
  customerName: string
  customerEmail: string | null
  description: string
  method: string
  status: string
  amount: number
  createdAt: string
}

export function CustomerStatementClient() {
  const searchParams = useSearchParams()
  const customerIdParam = searchParams.get("customerId") || ""

  const [loading, setLoading] = useState(true)
  const [selectedCustomer, setSelectedCustomer] = useState<{
    id: string
    name: string
    email: string | null
    walletBalance: number
  } | null>(null)
  const [summary, setSummary] = useState({
    totalSpent: 0,
    totalWalletCredits: 0,
    currentWalletBalance: 0,
    totalEntries: 0,
  })
  const [entries, setEntries] = useState<StatementEntry[]>([])
  const [entryType, setEntryType] = useState<"ALL" | "CREDITS" | "PURCHASES">("ALL")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)

  const loadStatement = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        page: String(page),
        perPage: "25",
        entryType,
        ...(customerIdParam ? { customerId: customerIdParam } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      })
      const res = await fetch(`/api/admin/customers/statement?${qs.toString()}`)
      const data = await res.json()
      if (res.ok && data.success) {
        setSelectedCustomer(data.selectedCustomer || null)
        if (data.summary) setSummary(data.summary)
        setEntries(data.entries || [])
        setTotalPages(data.pagination?.totalPages || 1)
      }
    } finally {
      setLoading(false)
    }
  }, [page, entryType, customerIdParam, search])

  useEffect(() => {
    const t = setTimeout(loadStatement, 200)
    return () => clearTimeout(t)
  }, [loadStatement])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Customer Statement</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Simple money statement showing how much customers spent, refunds added to wallet, and current wallet balance.
        </p>
      </div>

      <CustomerSubnav />

      {selectedCustomer && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900">
          <span>
            Showing statement for <strong>{selectedCustomer.name}</strong> ({selectedCustomer.email || "No email"})
          </span>
          <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
            <Link href="/admin/customers/statement">
              <X className="h-3.5 w-3.5 mr-1" />
              Show All Customers
            </Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="py-3">
            <CardDescription className="text-xs font-semibold uppercase">Money Spent on Orders</CardDescription>
            <CardTitle className="text-2xl font-black">{formatCurrency(summary.totalSpent)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground pb-3">
            Total across product, food, and hotel payments shown
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-emerald-600">
          <CardHeader className="py-3">
            <CardDescription className="text-xs font-semibold uppercase">Refunds &amp; Wallet Credits</CardDescription>
            <CardTitle className="text-2xl font-black text-emerald-700 dark:text-emerald-400">
              {formatCurrency(summary.totalWalletCredits)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground pb-3">
            Money added back to customer wallets
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-violet-600">
          <CardHeader className="py-3">
            <CardDescription className="text-xs font-semibold uppercase">Current Wallet Balance</CardDescription>
            <CardTitle className="text-2xl font-black">{formatCurrency(summary.currentWalletBalance)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground pb-3">
            Available balance ready to spend on MEEEM
          </CardContent>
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
                placeholder="Search customer, order #, or wallet note..."
                className="pl-9 h-9"
              />
            </div>

            <div className="flex gap-1.5">
              {(
                [
                  ["ALL", "All Entries"],
                  ["PURCHASES", "Money Spent"],
                  ["CREDITS", "Wallet Credits & Refunds"],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={entryType === key ? "default" : "outline"}
                  onClick={() => {
                    setEntryType(key)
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
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Reference</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">What Happened</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    Loading statement...
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    No statement entries found.
                  </td>
                </tr>
              ) : (
                entries.map((e) => {
                  const isCredit = e.amount >= 0
                  return (
                    <tr key={e.id} className="hover:bg-muted/20">
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(e.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">
                        {e.reference}
                        <div className="text-[10px] font-sans font-normal text-muted-foreground">
                          {e.source}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/customers/statement?customerId=${e.customerId}`}
                          className="font-semibold text-blue-600 hover:underline text-xs"
                        >
                          {e.customerName}
                        </Link>
                        {e.customerEmail && (
                          <div className="text-[11px] text-muted-foreground">{e.customerEmail}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-foreground">{e.description}</td>
                      <td className="px-4 py-3 text-xs">
                        <Badge variant="outline" className="text-[10px]">
                          {e.method}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs font-bold whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 ${
                            isCredit
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-slate-700 dark:text-slate-300"
                          }`}
                        >
                          {isCredit ? (
                            <ArrowDownLeft className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowUpRight className="h-3.5 w-3.5 text-rose-500" />
                          )}
                          {isCredit ? "+" : "-"}
                          {formatCurrency(Math.abs(e.amount))}
                        </span>
                      </td>
                    </tr>
                  )
                })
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
