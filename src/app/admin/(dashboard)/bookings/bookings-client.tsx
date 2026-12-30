"use client"

import { useState, useEffect, useCallback } from "react"
import { useSearchParams, useRouter } from "next/navigation"
import { Search, Calendar, MapPin, Eye, RefreshCw, X, ShoppingCart, User, Phone, Users, FileSpreadsheet, Banknote, History, Building2 } from "lucide-react"
import { Input } from "@/ui/input"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { formatCurrency } from "@/lib/utils"
import { buildAdminPageUrl } from "@/lib/admin-pagination"
import { AdminPagination } from "@/components/admin/admin-pagination"
import { exportBookingsToExcel } from "@/lib/admin-module-export"
import { AdminDisburseModal } from "@/components/admin/admin-disburse-modal"
import { PaymentLogsTimeline } from "@/components/admin/payments/payment-logs-timeline"
import { AdminAccordionSection } from "@/components/admin/orders/admin-accordion-section"
import { AdminPaymentSettlementCard } from "@/components/admin/orders/admin-payment-settlement-card"

type Booking = {
  id: string
  guestName: string
  guestPhone: string
  checkIn: string
  checkOut: string
  numberOfRooms: number
  adults: number
  children: number
  totalPrice: number
  status: string
  createdAt: string
  couponCode?: string | null
  couponDiscount?: number | null
  subtotal?: number
  commissionRate?: number
  commissionAmount?: number
  sellerNetPayout?: number
  settlementStatus?: string
  payoutDisbursedAt?: string | null
  payoutReference?: string | null
  paymentMethod?: string | null
  paymentStatus?: string
  afriTxnId?: string | null
  flotOrderId?: string | null
  omOrderId?: string | null
  omTxnId?: string | null
  paidAt?: string | null
  room: {
    id: string
    name: string
  }
  hotel: {
    id: string
    name: string
    city: string | null
    hotelSellerId?: string
    hotelSeller?: {
      id: string
      netBalance?: number | string
      bankDetails?: any
      businessInfo?: any
      user?: { name: string | null; email: string; phone?: string | null }
    }
  }
  user: {
    name: string | null
    email: string
    phone?: string | null
  }
}

type HotelOption = {
  id: string
  name: string
}

export function AdminBookingsClient() {
  const searchParams = useSearchParams()
  const router = useRouter()

  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1)
  const perPage = 10

  const qParam = searchParams.get("q") ?? ""
  const hotelIdParam = searchParams.get("hotelId") ?? ""
  const hotelSellerIdParam = searchParams.get("hotelSellerId") ?? ""
  const statusParam = searchParams.get("status") ?? ""
  const checkInParam = searchParams.get("checkIn") ?? ""
  const checkOutParam = searchParams.get("checkOut") ?? ""

  const [bookings, setBookings] = useState<Booking[]>([])
  const [totalPages, setTotalPages] = useState(1)
  const [totalCount, setTotalCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [hotelsList, setHotelsList] = useState<HotelOption[]>([])
  const [sellersList, setSellersList] = useState<any[]>([])

  const [searchQuery, setSearchQuery] = useState(qParam)
  const [selectedHotel, setSelectedHotel] = useState(hotelIdParam)
  const [selectedSeller, setSelectedSeller] = useState(hotelSellerIdParam)
  const [selectedStatus, setSelectedStatus] = useState(statusParam)
  const [checkInDate, setCheckInDate] = useState(checkInParam)
  const [checkOutDate, setCheckOutDate] = useState(checkOutParam)
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null)
  const [disburseModalBooking, setDisburseModalBooking] = useState<Booking | null>(null)
  const [isExporting, setIsExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)

  const handleExportExcel = async () => {
    try {
      setIsExporting(true)
      setExportMessage(null)
      let url = `/api/admin/bookings?export=true&`
      if (qParam) url += `q=${encodeURIComponent(qParam)}&`
      if (hotelIdParam) url += `hotelId=${hotelIdParam}&`
      if (hotelSellerIdParam) url += `hotelSellerId=${hotelSellerIdParam}&`
      if (statusParam) url += `status=${statusParam}&`
      if (checkInParam) url += `checkIn=${checkInParam}&`
      if (checkOutParam) url += `checkOut=${checkOutParam}&`

      const res = await fetch(url)
      const json = await res.json()

      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to fetch bookings for export")
      }

      const bookingsToExport = Array.isArray(json.data) ? json.data : []
      if (bookingsToExport.length === 0) {
        setExportMessage({ type: "error", text: "No bookings found matching current filters to export." })
        return
      }

      await exportBookingsToExcel(bookingsToExport)
      setExportMessage({
        type: "success",
        text: `Successfully exported ${bookingsToExport.length} booking(s) matching your active filter.`
      })
    } catch (err: any) {
      setExportMessage({
        type: "error",
        text: err.message || "Failed to export bookings."
      })
    } finally {
      setIsExporting(false)
    }
  }

  // Sync state with url params when url updates
  useEffect(() => {
    setSearchQuery(qParam)
    setSelectedHotel(hotelIdParam)
    setSelectedSeller(hotelSellerIdParam)
    setSelectedStatus(statusParam)
    setCheckInDate(checkInParam)
    setCheckOutDate(checkOutParam)
  }, [qParam, hotelIdParam, hotelSellerIdParam, statusParam, checkInParam, checkOutParam])

  // Load hotels for the dropdown list
  useEffect(() => {
    fetch("/api/admin/hotels?perPage=50")
      .then((res) => res.json())
      .then((json) => {
        if (json?.hotels) {
          setHotelsList(json.hotels.map((h: any) => ({ id: h.id, name: h.name })))
        }
      })
      .catch((err) => console.error("Failed to load hotels list:", err))
  }, [])

  // Load hotel sellers for the dropdown list
  useEffect(() => {
    fetch("/api/admin/hotel-sellers?perPage=100")
      .then((res) => res.json())
      .then((json) => {
        if (json?.sellers) {
          setSellersList(json.sellers)
        }
      })
      .catch((err) => console.error("Failed to load sellers list:", err))
  }, [])

  const fetchBookings = useCallback(async () => {
    setLoading(true)
    try {
      let url = `/api/admin/bookings?page=${page}&perPage=${perPage}&`
      if (qParam) url += `q=${encodeURIComponent(qParam)}&`
      if (hotelIdParam) url += `hotelId=${hotelIdParam}&`
      if (hotelSellerIdParam) url += `hotelSellerId=${hotelSellerIdParam}&`
      if (statusParam) url += `status=${statusParam}&`
      if (checkInParam) url += `checkIn=${checkInParam}&`
      if (checkOutParam) url += `checkOut=${checkOutParam}&`
      
      const res = await fetch(url)
      const data = await res.json()
      if (data.success) {
        setBookings(data.data)
        setTotalPages(data.totalPages || 1)
        setTotalCount(data.totalCount || 0)
      }
    } catch (error) {
      console.error("Failed to load admin bookings:", error)
    } finally {
      setLoading(false)
    }
  }, [page, perPage, qParam, hotelIdParam, hotelSellerIdParam, statusParam, checkInParam, checkOutParam])

  useEffect(() => {
    fetchBookings()
  }, [fetchBookings])

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const params = {
      q: searchQuery || undefined,
      hotelId: selectedHotel || undefined,
      hotelSellerId: selectedSeller || undefined,
      status: selectedStatus || undefined,
      checkIn: checkInDate || undefined,
      checkOut: checkOutDate || undefined,
    }
    router.push(buildAdminPageUrl("/admin/bookings", 1, params))
  }

  const getStatusBadgeClass = (status: string) => {
    switch (status.toUpperCase()) {
      case "CONFIRMED":
        return "bg-emerald-50 text-emerald-700 border-emerald-100"
      case "PENDING":
        return "bg-amber-50 text-amber-700 border-amber-100"
      case "CANCELLED":
        return "bg-rose-50 text-rose-700 border-rose-100"
      default:
        return "bg-slate-50 text-slate-700 border-slate-100"
    }
  }

  const clearFilters = () => {
    setSearchQuery("")
    setSelectedHotel("")
    setSelectedSeller("")
    setSelectedStatus("")
    setCheckInDate("")
    setCheckOutDate("")
    router.push("/admin/bookings")
  }

  return (
    <div className="container mx-auto p-6 space-y-6 max-w-7xl animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <ShoppingCart className="h-6 w-6 text-blue-600" /> Admin Hotel Bookings
          </h1>
          <p className="text-slate-500 text-sm font-medium mt-1">Monitor, filter, and inspect all hotel room bookings across the entire platform.</p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            onClick={handleExportExcel}
            disabled={isExporting}
            className="rounded-xl font-bold text-xs uppercase tracking-wider h-10 px-4 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex items-center gap-2"
          >
            {isExporting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
            <span>{isExporting ? "Exporting..." : "Export Excel"}</span>
          </Button>
          {(qParam || hotelIdParam || hotelSellerIdParam || statusParam || checkInParam || checkOutParam) && (
            <Button variant="outline" size="sm" onClick={clearFilters} className="rounded-xl font-bold text-xs uppercase tracking-wider h-10 px-4">
              Reset Filters
            </Button>
          )}
        </div>
      </div>

      {exportMessage && (
        <div
          className={`p-4 rounded-2xl flex items-center justify-between text-sm font-medium ${
            exportMessage.type === "success"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-red-50 text-red-800 border border-red-200"
          }`}
        >
          <span>{exportMessage.text}</span>
          <button
            onClick={() => setExportMessage(null)}
            className="text-xs uppercase font-bold hover:underline opacity-80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm">
        <form onSubmit={handleSearchSubmit} className="space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
              <Input
                type="text"
                placeholder="Search guest, phone, hotel, or suite..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 h-10 rounded-xl border-slate-200 bg-slate-50/50 text-slate-800 placeholder-slate-400 text-sm focus-visible:ring-emerald-500/20"
              />
            </div>

            <div className="flex flex-wrap md:flex-nowrap gap-3">
              <select
                value={selectedSeller}
                onChange={(e) => setSelectedSeller(e.target.value)}
                className="h-10 border border-slate-200 rounded-xl px-3 text-slate-700 bg-slate-50/50 text-xs font-semibold focus:outline-none min-w-[150px]"
              >
                <option value="">All Hotel Sellers</option>
                {sellersList.map((s) => {
                  const name = s.businessInfo?.businessName || s.user?.name || "Seller"
                  return (
                    <option key={s.id} value={s.id}>{name}</option>
                  )
                })}
              </select>

              <select
                value={selectedHotel}
                onChange={(e) => setSelectedHotel(e.target.value)}
                className="h-10 border border-slate-200 rounded-xl px-3 text-slate-700 bg-slate-50/50 text-xs font-semibold focus:outline-none min-w-[150px]"
              >
                <option value="">All Hotels</option>
                {hotelsList.map((h) => (
                  <option key={h.id} value={h.id}>{h.name}</option>
                ))}
              </select>

              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="h-10 border border-slate-200 rounded-xl px-3 text-slate-700 bg-slate-50/50 text-xs font-semibold focus:outline-none min-w-[130px]"
              >
                <option value="">All Statuses</option>
                <option value="CONFIRMED">Confirmed</option>
                <option value="PENDING">Pending</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 items-center pt-2 border-t border-slate-50">
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <span className="text-xs font-bold text-slate-400 uppercase tracking-wider shrink-0">Check-in After:</span>
              <Input
                type="date"
                value={checkInDate}
                onChange={(e) => setCheckInDate(e.target.value)}
                className="h-9 rounded-xl border-slate-200 text-xs font-semibold bg-slate-50/50 text-slate-800"
              />
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <span className="text-xs font-bold text-slate-400 uppercase tracking-wider shrink-0">Check-out Before:</span>
              <Input
                type="date"
                value={checkOutDate}
                onChange={(e) => setCheckOutDate(e.target.value)}
                className="h-9 rounded-xl border-slate-200 text-xs font-semibold bg-slate-50/50 text-slate-800"
              />
            </div>
            <div className="sm:ml-auto w-full sm:w-auto text-right">
              <Button type="submit" size="sm" className="bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs uppercase tracking-wider h-10 px-6 w-full sm:w-auto">
                Search
              </Button>
            </div>
          </div>
        </form>
      </div>

      {/* Bookings Table */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 space-y-3">
          <RefreshCw className="h-7 w-7 text-blue-600 animate-spin" />
          <p className="text-slate-400 font-semibold text-xs">Fetching bookings...</p>
        </div>
      ) : bookings.length === 0 ? (
        <div className="text-center py-16 bg-white border border-slate-100 rounded-3xl shadow-sm p-6">
          <ShoppingCart className="h-10 w-10 text-slate-300 mx-auto mb-3" />
          <h3 className="text-base font-bold text-slate-800">No Bookings Found</h3>
          <p className="text-slate-500 text-xs font-semibold mt-1">There are no check-ins matching your current filters.</p>
        </div>
      ) : (
        <div className="bg-white border border-slate-100 rounded-3xl shadow-sm overflow-hidden animate-in fade-in duration-300">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-50 bg-slate-50/50 text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  <th className="px-6 py-4">Guest Info</th>
                  <th className="px-6 py-4">Hotel / Suite</th>
                  <th className="px-6 py-4">Stay Dates</th>
                  <th className="px-6 py-4 text-center">Rooms</th>
                  <th className="px-6 py-4 text-center">Occupants</th>
                  <th className="px-6 py-4">Revenue</th>
                  <th className="px-6 py-4 text-center">Status</th>
                  <th className="px-6 py-4 text-center">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 text-slate-700 text-sm font-semibold">
                {bookings.map((booking) => (
                  <tr key={booking.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-6 py-4">
                      <div>
                        <p className="text-slate-900 font-bold">{booking.guestName}</p>
                        <p className="text-slate-400 text-xs font-semibold mt-0.5">{booking.guestPhone}</p>
                        <p className="text-slate-400 text-[10px] font-mono mt-0.5">{booking.user.email}</p>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div>
                        <p className="text-slate-900 font-bold leading-tight">{booking.hotel.name}</p>
                        <p className="text-slate-400 text-[10px] leading-none mt-0.5">{booking.hotel.city || ""}</p>
                        <p className="text-emerald-600 text-xs font-bold mt-1">{booking.room.name}</p>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-xs space-y-0.5 font-bold">
                        <div className="flex items-center gap-1.5 text-slate-700">
                          <span className="text-[9px] bg-slate-100 text-slate-500 rounded px-1 py-0.2">IN</span>
                          <span>{new Date(booking.checkIn).toLocaleDateString()}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-slate-700">
                          <span className="text-[9px] bg-slate-100 text-slate-500 rounded px-1 py-0.2">OUT</span>
                          <span>{new Date(booking.checkOut).toLocaleDateString()}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center font-bold text-slate-800">
                      {booking.numberOfRooms}
                    </td>
                    <td className="px-6 py-4 text-center text-slate-600 text-xs">
                      {booking.adults} Ad / {booking.children} Ch
                    </td>
                    <td className="px-6 py-4">
                      <p className="text-slate-900 font-black">{formatCurrency(booking.totalPrice)}</p>
                      <div className="mt-1">
                        {booking.paymentMethod === "FLOAT" || booking.flotOrderId ? (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                            💳 Float
                          </span>
                        ) : booking.paymentMethod === "ORANGE_MONEY" || booking.omTxnId || booking.omOrderId ? (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-200">
                            🟠 Orange Money
                          </span>
                        ) : booking.paymentMethod === "AFRIMONEY" || booking.afriTxnId ? (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            📱 AfriMoney
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            💵 Pay at Hotel
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center space-y-1">
                      <span className={`inline-flex items-center border rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${getStatusBadgeClass(booking.status)}`}>
                        {booking.status}
                      </span>
                      <div>
                        {booking.settlementStatus === "PAID_OUT" ? (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            PAID OUT
                          </span>
                        ) : booking.settlementStatus === "YET_TO_PAY" ? (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-amber-50 text-amber-700 border border-amber-200">
                            YET TO PAY
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-slate-100 text-slate-600">
                            ESCROW HELD
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center">
                      <Button
                        size="sm"
                        onClick={() => setSelectedBooking(booking)}
                        className="bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg h-8 w-8 p-0"
                        title="View Details"
                      >
                        <Eye className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="p-8 border-t border-slate-50 bg-slate-50/50">
            <AdminPagination 
              basePath="/admin/bookings" 
              currentPage={page} 
              totalPages={totalPages} 
              totalCount={totalCount} 
              pageSize={perPage} 
              params={searchParams}
            />
          </div>
        </div>
      )}

      {/* Details Modal */}
      {selectedBooking && (() => {
        const discountAmt =
          selectedBooking.couponDiscount && selectedBooking.couponDiscount > 0
            ? selectedBooking.couponDiscount
            : 0
        const baseFare =
          selectedBooking.subtotal && selectedBooking.subtotal > 0
            ? selectedBooking.subtotal
            : selectedBooking.totalPrice + discountAmt
        const hotelCommissionRate = selectedBooking.commissionRate ?? 10
        const hotelCommissionAmt =
          selectedBooking.commissionAmount ??
          selectedBooking.totalPrice * (hotelCommissionRate / 100)
        const hotelNetPayout =
          selectedBooking.sellerNetPayout ??
          Math.max(0, selectedBooking.totalPrice - hotelCommissionAmt)
        const canDisburseHotel =
          selectedBooking.settlementStatus === "YET_TO_PAY" &&
          Boolean(selectedBooking.hotel.hotelSeller?.id || selectedBooking.hotel.hotelSellerId)

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-3 sm:p-4 animate-in fade-in duration-300">
            <div className="bg-white dark:bg-slate-950 rounded-3xl border border-slate-100 dark:border-slate-800 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl p-5 sm:p-7 space-y-5 relative">
              <button
                type="button"
                onClick={() => setSelectedBooking(null)}
                className="absolute top-5 right-5 h-8 w-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-700 transition-colors"
                aria-label="Close booking details"
              >
                <X className="h-4 w-4" />
              </button>

              <div className="pr-10">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg sm:text-xl font-black text-slate-900 dark:text-slate-100">
                    Hotel Booking Details
                  </h3>
                  <Badge variant="outline" className="text-[10px] font-bold uppercase tracking-wider">
                    Hotel
                  </Badge>
                  <span className={`inline-flex items-center border rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${getStatusBadgeClass(selectedBooking.status)}`}>
                    {selectedBooking.status}
                  </span>
                </div>
                <p className="text-slate-500 text-xs font-medium mt-1">
                  {selectedBooking.hotel.name} • {selectedBooking.room.name}
                </p>
              </div>

              {/* Payment & Hotel Settlement Card (Plain English + Accordions) */}
              <AdminPaymentSettlementCard
                sector="HOTEL"
                recipientLabel="Hotel"
                paymentMethod={selectedBooking.paymentMethod}
                paymentStatus={
                  selectedBooking.paymentStatus ||
                  (selectedBooking.paidAt
                    ? "PAID"
                    : !selectedBooking.paymentMethod ||
                      selectedBooking.paymentMethod === "COD" ||
                      selectedBooking.paymentMethod === "PAY_AT_HOTEL"
                    ? "PENDING"
                    : "PAID")
                }
                paidAt={selectedBooking.paidAt}
                omTxnId={selectedBooking.omTxnId}
                omOrderId={selectedBooking.omOrderId}
                afriTxnId={selectedBooking.afriTxnId}
                flotOrderId={selectedBooking.flotOrderId}
                subtotalLabel="Room Fare"
                subtotal={baseFare}
                tax={0}
                deliveryFee={0}
                couponCode={selectedBooking.couponCode}
                couponDiscount={discountAmt}
                customerTotal={selectedBooking.totalPrice}
                commissionBase={selectedBooking.totalPrice}
                commissionRate={hotelCommissionRate}
                commissionAmount={hotelCommissionAmt}
                deliveryHandling="NONE"
                netPayout={hotelNetPayout}
                settlementStatus={selectedBooking.settlementStatus}
                payoutReference={selectedBooking.payoutReference}
                payoutDisbursedAt={selectedBooking.payoutDisbursedAt}
                disburseAction={
                  canDisburseHotel ? (
                    <Button
                      onClick={() => {
                        const b = selectedBooking
                        setSelectedBooking(null)
                        setDisburseModalBooking(b)
                      }}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl h-10 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <Banknote className="w-4 h-4" /> Mark Payout Disbursed
                    </Button>
                  ) : null
                }
              />

              {/* Guest & Stay Details Accordion */}
              <AdminAccordionSection
                title="Guest &amp; Stay Details"
                subtitle={`${selectedBooking.guestName} • ${new Date(selectedBooking.checkIn).toLocaleDateString()} → ${new Date(selectedBooking.checkOut).toLocaleDateString()}`}
                icon={<User className="h-4 w-4" />}
                defaultOpen={true}
              >
                <div className="space-y-2.5 pt-2 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">
                  <div className="flex justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span>Guest Name</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 text-right">
                      {selectedBooking.guestName}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span>Phone Number</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1">
                      <Phone className="h-3.5 w-3.5 text-slate-400" /> {selectedBooking.guestPhone}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span>Registered Email</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 text-xs font-mono break-all text-right">
                      {selectedBooking.user.email}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span>Hotel / Property</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 text-right">
                      {selectedBooking.hotel.name}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span>Suite Category</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 text-right">
                      {selectedBooking.room.name} ({selectedBooking.numberOfRooms} Room{selectedBooking.numberOfRooms > 1 ? "s" : ""})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-4 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Check-in</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 text-xs sm:text-sm mt-0.5 block">
                        {new Date(selectedBooking.checkIn).toLocaleDateString()}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Check-out</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 text-xs sm:text-sm mt-0.5 block">
                        {new Date(selectedBooking.checkOut).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Occupants</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1">
                      <Users className="h-3.5 w-3.5 text-slate-400" />
                      {selectedBooking.adults} Adults{selectedBooking.children > 0 ? `, ${selectedBooking.children} Children` : ""}
                    </span>
                  </div>
                </div>
              </AdminAccordionSection>

              {/* Hotel Bank / Payout Account Accordion */}
              {selectedBooking.hotel.hotelSeller?.bankDetails && (
                <AdminAccordionSection
                  title="Hotel Payout Account"
                  subtitle={selectedBooking.hotel.hotelSeller.bankDetails.paymentOption || "Registered bank / wallet"}
                  icon={<Building2 className="h-4 w-4" />}
                  defaultOpen={false}
                >
                  <div className="pt-2 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    {selectedBooking.hotel.hotelSeller.bankDetails.paymentOption && (
                      <p><strong>Method:</strong> {selectedBooking.hotel.hotelSeller.bankDetails.paymentOption}</p>
                    )}
                    {selectedBooking.hotel.hotelSeller.bankDetails.bankName && (
                      <p><strong>Bank:</strong> {selectedBooking.hotel.hotelSeller.bankDetails.bankName}</p>
                    )}
                    {selectedBooking.hotel.hotelSeller.bankDetails.accountHolderName && (
                      <p><strong>Account Holder:</strong> {selectedBooking.hotel.hotelSeller.bankDetails.accountHolderName}</p>
                    )}
                    {selectedBooking.hotel.hotelSeller.bankDetails.accountNumber && (
                      <p><strong>Account No:</strong> {selectedBooking.hotel.hotelSeller.bankDetails.accountNumber}</p>
                    )}
                    {selectedBooking.hotel.hotelSeller.bankDetails.mobileNumber && (
                      <p><strong>Mobile:</strong> {selectedBooking.hotel.hotelSeller.bankDetails.mobileNumber}</p>
                    )}
                  </div>
                </AdminAccordionSection>
              )}

              {/* Payment Lifecycle Logs Accordion */}
              <AdminAccordionSection
                title="Payment Lifecycle Logs"
                subtitle="Gateway webhooks &amp; audit trail"
                icon={<History className="h-4 w-4" />}
                defaultOpen={false}
              >
                <div className="pt-2">
                  <PaymentLogsTimeline
                    paymentSection="HOTEL_BOOKING"
                    entityId={selectedBooking.id}
                    gatewayTxnId={selectedBooking.afriTxnId || null}
                    gatewayFtxnId={(selectedBooking as any).afriFtxnId || null}
                    flotOrderId={selectedBooking.flotOrderId || null}
                    searchFallback={selectedBooking.id}
                    title="Payment Lifecycle Logs"
                    compact
                  />
                </div>
              </AdminAccordionSection>

              <div className="pt-1 flex justify-end">
                <Button onClick={() => setSelectedBooking(null)} className="bg-slate-950 hover:bg-slate-900 text-white rounded-xl h-10 px-5">
                  Close Details
                </Button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Disburse Modal */}
      {disburseModalBooking && (
        <AdminDisburseModal
          isOpen={!!disburseModalBooking}
          onClose={() => setDisburseModalBooking(null)}
          onSuccess={() => {
            fetchBookings()
            setDisburseModalBooking(null)
          }}
          sellerSector="HOTEL"
          sellerId={disburseModalBooking.hotel.hotelSeller?.id || disburseModalBooking.hotel.hotelSellerId || ""}
          sellerName={disburseModalBooking.hotel.name}
          suggestedAmount={(() => {
            const bookingNet =
              disburseModalBooking.sellerNetPayout ?? disburseModalBooking.totalPrice * 0.9
            const sellerBal = Number(disburseModalBooking.hotel.hotelSeller?.netBalance ?? 0)
            return sellerBal > 0 ? Math.min(bookingNet, sellerBal) : bookingNet
          })()}
          maxRemainingBalance={(() => {
            const sellerBal = Number(disburseModalBooking.hotel.hotelSeller?.netBalance ?? 0)
            return sellerBal > 0 ? sellerBal : undefined
          })()}
          defaultPayoutMethod={
            [
              disburseModalBooking.hotel.hotelSeller?.bankDetails?.preferredPayoutMethod,
              disburseModalBooking.hotel.hotelSeller?.bankDetails?.mobileMoneyOption,
              disburseModalBooking.hotel.hotelSeller?.bankDetails?.paymentOption,
            ]
              .filter(Boolean)
              .join(" ") || "AfriMoney"
          }
          defaultAccountSnapshot={
            disburseModalBooking.hotel.hotelSeller?.bankDetails
              ? [
                  disburseModalBooking.hotel.hotelSeller.bankDetails.paymentOption && `Method: ${disburseModalBooking.hotel.hotelSeller.bankDetails.paymentOption}`,
                  disburseModalBooking.hotel.hotelSeller.bankDetails.bankName && `Bank: ${disburseModalBooking.hotel.hotelSeller.bankDetails.bankName}`,
                  disburseModalBooking.hotel.hotelSeller.bankDetails.accountHolderName && `Holder: ${disburseModalBooking.hotel.hotelSeller.bankDetails.accountHolderName}`,
                  disburseModalBooking.hotel.hotelSeller.bankDetails.accountNumber && `Acc: ${disburseModalBooking.hotel.hotelSeller.bankDetails.accountNumber}`,
                  disburseModalBooking.hotel.hotelSeller.bankDetails.mobileNumber && `Mobile: ${disburseModalBooking.hotel.hotelSeller.bankDetails.mobileNumber}`,
                ]
                  .filter(Boolean)
                  .join(" • ")
              : undefined
          }
          bookingId={disburseModalBooking.id}
        />
      )}
    </div>
  )
}
