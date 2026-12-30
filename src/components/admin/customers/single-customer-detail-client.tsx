"use client"

import { useState, useEffect } from "react"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { formatCurrency } from "@/lib/utils"
import { CustomerSubnav } from "./customer-subnav"
import { DirectEmailModal } from "./direct-email-modal"
import { ArrowLeft, Mail, MapPin, History, RotateCcw, FileSpreadsheet } from "lucide-react"

export function SingleCustomerDetailClient({ customerId }: { customerId: string }) {
  const [loading, setLoading] = useState(true)
  const [customer, setCustomer] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)

  useEffect(() => {
    let active = true
    ;(async () => {
      setLoading(true)
      try {
        const res = await fetch(`/api/admin/customers/${customerId}`)
        const data = await res.json()
        if (!active) return
        if (!res.ok) {
          setError(data?.error || "Customer not found.")
        } else {
          setCustomer(data.customer)
        }
      } catch (err: any) {
        if (active) setError(err?.message || "Failed to load customer.")
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [customerId])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/customers/details">
              <ArrowLeft className="h-4 w-4 mr-1" />
              Back
            </Link>
          </Button>
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold">
              {customer?.name || "Customer Profile"}
            </h1>
            <p className="text-xs text-muted-foreground">
              Complete customer record, saved addresses, orders, returns, and wallet activity.
            </p>
          </div>
        </div>

        {customer && (
          <Button
            type="button"
            disabled={!customer.email}
            onClick={() => setEmailOpen(true)}
            className="bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Mail className="h-4 w-4 mr-2" />
            Email Customer Directly
          </Button>
        )}
      </div>

      <CustomerSubnav />

      {loading ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            Loading customer profile...
          </CardContent>
        </Card>
      ) : error || !customer ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-rose-600">
            {error || "Customer not found."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {/* Profile Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="md:col-span-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Contact &amp; Account Info</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div>
                  <div className="text-xs text-muted-foreground">Full Name</div>
                  <div className="font-semibold">{customer.name || "Unnamed"}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Email Address</div>
                  <div className="font-semibold flex items-center gap-2">
                    <span>{customer.email || "Not set"}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {customer.isEmailVerified ? "Verified" : "Unverified"}
                    </Badge>
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Phone Number</div>
                  <div className="font-semibold">
                    {customer.phone ? `${customer.phoneCountryCode || ""} ${customer.phone}`.trim() : "Not set"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Member Since</div>
                  <div className="font-semibold">
                    {new Date(customer.createdAt).toLocaleDateString()}
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Wallet &amp; Quick Links</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <div className="text-xs text-muted-foreground">Current Wallet Balance</div>
                  <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400">
                    {formatCurrency(customer.walletBalance || 0)}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href={`/admin/customers/purchase-history?customerId=${customer.id}`}>
                      <History className="h-3.5 w-3.5 mr-1" />
                      Purchases
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href={`/admin/customers/returns?customerId=${customer.id}`}>
                      <RotateCcw className="h-3.5 w-3.5 mr-1" />
                      Returns
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href={`/admin/customers/statement?customerId=${customer.id}`}>
                      <FileSpreadsheet className="h-3.5 w-3.5 mr-1" />
                      Statement
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Saved Delivery Addresses */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <MapPin className="h-4 w-4 text-blue-600" />
                Saved Delivery Addresses ({customer.addresses?.length || 0})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {!customer.addresses?.length ? (
                <p className="text-xs text-muted-foreground">No saved delivery addresses.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {customer.addresses.map((addr: any) => (
                    <div key={addr.id} className="rounded-lg border p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">{addr.fullName}</span>
                        <div className="flex gap-1">
                          <Badge variant="secondary" className="text-[10px]">{addr.addressType}</Badge>
                          {addr.isDefault && <Badge className="text-[10px] bg-blue-600 text-white">Default</Badge>}
                        </div>
                      </div>
                      <div className="text-muted-foreground">
                        {addr.addressLine1}{addr.addressLine2 ? `, ${addr.addressLine2}` : ""}
                      </div>
                      <div className="text-muted-foreground">
                        {[addr.city, addr.state, addr.country].filter(Boolean).join(", ")}
                      </div>
                      <div className="text-muted-foreground">Phone: {addr.phone}</div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Product & Service Orders */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                Product &amp; Service Orders ({customer.orders?.length || 0})
              </CardTitle>
              <CardDescription className="text-xs">
                Latest product and service orders placed by this customer.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-y bg-muted/40 text-muted-foreground uppercase">
                  <tr>
                    <th className="px-4 py-2.5">Order #</th>
                    <th className="px-4 py-2.5">Items</th>
                    <th className="px-4 py-2.5">Total</th>
                    <th className="px-4 py-2.5">Payment</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {!customer.orders?.length ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">
                        No product or service orders yet.
                      </td>
                    </tr>
                  ) : (
                    customer.orders.map((o: any) => (
                      <tr key={o.id}>
                        <td className="px-4 py-2.5 font-mono font-semibold">{o.orderNumber}</td>
                        <td className="px-4 py-2.5">{o._count?.items || 1} item(s)</td>
                        <td className="px-4 py-2.5 font-semibold">{formatCurrency(o.totalAmount)}</td>
                        <td className="px-4 py-2.5">{o.paymentMethod} ({o.paymentStatus})</td>
                        <td className="px-4 py-2.5"><Badge variant="outline">{o.status}</Badge></td>
                        <td className="px-4 py-2.5 text-muted-foreground">{new Date(o.createdAt).toLocaleDateString()}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {/* Food Orders & Hotel Bookings */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Restaurant Food Orders ({customer.foodOrders?.length || 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-y bg-muted/40 text-muted-foreground uppercase">
                    <tr>
                      <th className="px-4 py-2">Order #</th>
                      <th className="px-4 py-2">Restaurant</th>
                      <th className="px-4 py-2">Total</th>
                      <th className="px-4 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {!customer.foodOrders?.length ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-5 text-center text-muted-foreground">
                          No food orders yet.
                        </td>
                      </tr>
                    ) : (
                      customer.foodOrders.map((f: any) => (
                        <tr key={f.id}>
                          <td className="px-4 py-2 font-mono font-semibold">{f.orderNumber}</td>
                          <td className="px-4 py-2">{f.restaurantSeller?.businessInfo?.businessName || "Restaurant"}</td>
                          <td className="px-4 py-2 font-semibold">{formatCurrency(f.totalAmount)}</td>
                          <td className="px-4 py-2"><Badge variant="outline">{f.status}</Badge></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Hotel Bookings ({customer.hotelBookings?.length || 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-y bg-muted/40 text-muted-foreground uppercase">
                    <tr>
                      <th className="px-4 py-2">Hotel</th>
                      <th className="px-4 py-2">Check-In</th>
                      <th className="px-4 py-2">Total</th>
                      <th className="px-4 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {!customer.hotelBookings?.length ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-5 text-center text-muted-foreground">
                          No hotel bookings yet.
                        </td>
                      </tr>
                    ) : (
                      customer.hotelBookings.map((h: any) => (
                        <tr key={h.id}>
                          <td className="px-4 py-2 font-semibold">{h.hotel?.name || "Hotel"}</td>
                          <td className="px-4 py-2 text-muted-foreground">{new Date(h.checkIn).toLocaleDateString()}</td>
                          <td className="px-4 py-2 font-semibold">{formatCurrency(h.totalPrice)}</td>
                          <td className="px-4 py-2"><Badge variant="outline">{h.status}</Badge></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>

          {/* Returns & Wallet Transactions */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Return Requests ({customer.returns?.length || 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-y bg-muted/40 text-muted-foreground uppercase">
                    <tr>
                      <th className="px-4 py-2">Order #</th>
                      <th className="px-4 py-2">Item</th>
                      <th className="px-4 py-2">Type</th>
                      <th className="px-4 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {!customer.returns?.length ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-5 text-center text-muted-foreground">
                          No return requests.
                        </td>
                      </tr>
                    ) : (
                      customer.returns.map((r: any) => (
                        <tr key={r.id}>
                          <td className="px-4 py-2 font-mono">{r.orderItem?.order?.orderNumber || r.orderId}</td>
                          <td className="px-4 py-2">{r.orderItem?.productNameSnapshot || "Item"}</td>
                          <td className="px-4 py-2"><Badge variant="outline">{r.resolutionType}</Badge></td>
                          <td className="px-4 py-2"><Badge variant="secondary">{r.status}</Badge></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Wallet Credits &amp; Refunds ({customer.walletTransactions?.length || 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-y bg-muted/40 text-muted-foreground uppercase">
                    <tr>
                      <th className="px-4 py-2">Date</th>
                      <th className="px-4 py-2">Reason</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {!customer.walletTransactions?.length ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-5 text-center text-muted-foreground">
                          No wallet transactions yet.
                        </td>
                      </tr>
                    ) : (
                      customer.walletTransactions.map((w: any) => (
                        <tr key={w.id}>
                          <td className="px-4 py-2 text-muted-foreground">{new Date(w.createdAt).toLocaleDateString()}</td>
                          <td className="px-4 py-2">{w.note || w.reason}</td>
                          <td className="px-4 py-2 text-right font-semibold text-emerald-700">
                            +{formatCurrency(Number(w.amount))}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>

          <DirectEmailModal
            customer={{ id: customer.id, name: customer.name, email: customer.email }}
            open={emailOpen}
            onOpenChange={setEmailOpen}
          />
        </div>
      )}
    </div>
  )
}
