"use client"

import React, { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import {
  CheckCircle2,
  XCircle,
  Clock,
  Lock,
  Unlock,
  Search,
  RefreshCw,
  Mail,
  Phone,
  ExternalLink,
  AlertCircle,
  ShieldCheck,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { PageLoader } from "@/components/ui/page-loader"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"

type RequestRow = {
  id: string
  partnerType: string
  partnerLabel: string
  partnerId: string
  partnerName: string | null
  status: "PENDING" | "APPROVED" | "REJECTED" | "COMPLETED" | "EXPIRED"
  reason: string
  requesterEmail: string | null
  requesterPhone: string | null
  previousSummary: string
  newSummary: string | null
  currentLiveSummary: string | null
  adminNote: string | null
  reviewedAt: string | null
  unlockExpiresAt: string | null
  completedAt: string | null
  createdAt: string
  detailHref: string
  user?: {
    id: string
    name: string | null
    email: string | null
    phone: string | null
    phoneCountryCode: string | null
  }
}

const STATUS_BADGE: Record<string, string> = {
  PENDING: "bg-amber-100 text-amber-800 border-amber-300",
  APPROVED: "bg-blue-100 text-blue-800 border-blue-300",
  COMPLETED: "bg-emerald-100 text-emerald-800 border-emerald-300",
  REJECTED: "bg-red-100 text-red-800 border-red-300",
  EXPIRED: "bg-slate-100 text-slate-700 border-slate-300",
}

export function PaymentRequestsClient() {
  const [loading, setLoading] = useState(true)
  const [requests, setRequests] = useState<RequestRow[]>([])
  const [counts, setCounts] = useState({
    pending: 0,
    approved: 0,
    completed: 0,
    rejected: 0,
    expired: 0,
    all: 0,
  })
  const [statusFilter, setStatusFilter] = useState("PENDING")
  const [partnerFilter, setPartnerFilter] = useState("ALL")
  const [searchQuery, setSearchQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null)

  // Review Modal
  const [decisionModal, setDecisionModal] = useState<{
    open: boolean
    action: "approve" | "reject"
    row: RequestRow | null
  }>({ open: false, action: "approve", row: null })
  const [adminNote, setAdminNote] = useState("")
  const [unlockHours, setUnlockHours] = useState("48")
  const [modalError, setModalError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim())
    }, 300)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const fetchRequests = useCallback(async (signal?: AbortSignal) => {
    try {
      setLoading(true)
      const params = new URLSearchParams()
      params.set("status", statusFilter)
      params.set("partnerType", partnerFilter)
      if (debouncedQuery) params.set("query", debouncedQuery)

      const res = await fetch(`/api/admin/payment-change-requests?${params.toString()}`, {
        cache: "no-store",
        signal,
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.success) {
        setRequests(json.requests || [])
        setCounts(
          json.counts || {
            pending: 0,
            approved: 0,
            completed: 0,
            rejected: 0,
            expired: 0,
            all: 0,
          }
        )
      } else {
        setFeedback({ type: "error", text: json.error || "Failed to load payment change requests." })
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return
      setFeedback({ type: "error", text: err?.message || "Failed to load payment change requests." })
    } finally {
      if (!signal?.aborted) {
        setLoading(false)
      }
    }
  }, [statusFilter, partnerFilter, debouncedQuery])

  useEffect(() => {
    const controller = new AbortController()
    fetchRequests(controller.signal)
    return () => controller.abort()
  }, [fetchRequests])

  const openDecisionModal = (row: RequestRow, action: "approve" | "reject") => {
    setDecisionModal({ open: true, action, row })
    setAdminNote("")
    setUnlockHours("48")
    setModalError(null)
  }

  const handleSubmitDecision = async () => {
    if (!decisionModal.row) return
    if (decisionModal.action === "reject" && !adminNote.trim()) {
      setModalError("Please enter a rejection reason for the partner.")
      return
    }
    setSubmitting(true)
    setModalError(null)
    setFeedback(null)
    try {
      const res = await fetch(`/api/admin/payment-change-requests/${decisionModal.row.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: decisionModal.action,
          adminNote: adminNote.trim() || undefined,
          unlockHours: parseInt(unlockHours, 10) || 48,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setModalError(json.error || "Action failed.")
      } else {
        setFeedback({ type: "success", text: json.message || "Updated successfully." })
        setDecisionModal({ open: false, action: "approve", row: null })
        await fetchRequests()
      }
    } catch (err: any) {
      setModalError(err?.message || "Network error")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-blue-600" />
            Bank &amp; Wallet Change Requests
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Approve or reject partner requests to unlock and update their payout bank account, mobile wallet, or agent number.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => fetchRequests()} className="gap-2 self-start">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-xl border p-3.5 text-sm ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Summary Tabs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { key: "PENDING", label: "Pending Review", count: counts.pending, icon: <Clock className="h-4 w-4 text-amber-600" /> },
          { key: "APPROVED", label: "Unlocked (Active)", count: counts.approved, icon: <Unlock className="h-4 w-4 text-blue-600" /> },
          { key: "COMPLETED", label: "Completed & Locked", count: counts.completed, icon: <Lock className="h-4 w-4 text-emerald-600" /> },
          { key: "REJECTED", label: "Rejected", count: counts.rejected, icon: <XCircle className="h-4 w-4 text-red-600" /> },
          { key: "EXPIRED", label: "Expired", count: counts.expired, icon: <Clock className="h-4 w-4 text-slate-500" /> },
          { key: "ALL", label: "All Requests", count: counts.all, icon: <ShieldCheck className="h-4 w-4 text-slate-600" /> },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`text-left rounded-2xl border p-3.5 transition-all ${
              statusFilter === tab.key
                ? "bg-blue-50/70 border-blue-400 ring-1 ring-blue-400 dark:bg-blue-950/30"
                : "bg-card hover:bg-muted/40"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">{tab.label}</span>
              {tab.icon}
            </div>
            <div className="text-2xl font-bold mt-1">{tab.count}</div>
          </button>
        ))}
      </div>

      {/* Filters */}
      <Card className="rounded-2xl">
        <CardContent className="pt-5 pb-4 flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              placeholder="Search by partner name, email, phone, or reason..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          <select
            value={partnerFilter}
            onChange={(e) => setPartnerFilter(e.target.value)}
            className="h-10 px-3 rounded-xl border bg-background text-sm font-medium"
          >
            <option value="ALL">All Partner Types</option>
            <option value="SELLER_PRODUCT">Product Sellers</option>
            <option value="SELLER_SERVICE">Service Sellers</option>
            <option value="SELLER_HOTEL">Hotel Sellers</option>
            <option value="SELLER_RESTAURANT">Restaurant Sellers</option>
            <option value="RIDER">Delivery Riders</option>
          </select>
        </CardContent>
      </Card>

      {/* Request List */}
      {loading ? (
        <PageLoader />
      ) : requests.length === 0 ? (
        <Card className="rounded-2xl">
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            No payment change requests found for this filter.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {requests.map((row) => (
            <Card key={row.id} className="rounded-2xl overflow-hidden">
              <CardHeader className="pb-3 bg-muted/20 border-b flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-base font-bold">
                      {row.partnerName || row.user?.name || "Partner"}
                    </CardTitle>
                    <Badge variant="outline" className="text-xs">
                      {row.partnerLabel}
                    </Badge>
                    <Badge variant="outline" className={`text-xs ${STATUS_BADGE[row.status] || ""}`}>
                      {row.status}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                    {(row.requesterEmail || row.user?.email) && (
                      <span className="inline-flex items-center gap-1">
                        <Mail className="h-3.5 w-3.5" />
                        {row.requesterEmail || row.user?.email}
                      </span>
                    )}
                    {(row.requesterPhone || row.user?.phone) && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="h-3.5 w-3.5" />
                        {row.requesterPhone || row.user?.phone}
                      </span>
                    )}
                    <span>Requested: {new Date(row.createdAt).toLocaleString()}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild variant="outline" size="sm" className="gap-1 text-xs">
                    <Link href={row.detailHref}>
                      Partner Profile <ExternalLink className="h-3 w-3" />
                    </Link>
                  </Button>
                  {row.status === "PENDING" && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => openDecisionModal(row, "approve")}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1 text-xs"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve (Unlock)
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        onClick={() => openDecisionModal(row, "reject")}
                        className="gap-1 text-xs"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </CardHeader>

              <CardContent className="pt-4 grid md:grid-cols-2 gap-4 text-sm">
                <div className="space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Official Reason
                  </div>
                  <p className="rounded-xl bg-muted/40 border p-3 text-sm leading-relaxed whitespace-pre-wrap">
                    {row.reason}
                  </p>
                  {row.adminNote && (
                    <p className="text-xs text-muted-foreground">
                      <strong>Admin Note:</strong> {row.adminNote}
                    </p>
                  )}
                </div>

                <div className="space-y-2 text-xs">
                  <div className="font-semibold uppercase tracking-wider text-muted-foreground">
                    Payment Info Snapshot
                  </div>
                  <div className="rounded-xl border p-3 space-y-1.5 bg-background">
                    <div>
                      <span className="text-muted-foreground">At Request Time: </span>
                      <span className="font-medium text-foreground">{row.previousSummary}</span>
                    </div>
                    {row.newSummary && (
                      <div>
                        <span className="text-muted-foreground">Updated To: </span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {row.newSummary}
                        </span>
                      </div>
                    )}
                    {!row.newSummary && row.currentLiveSummary && (
                      <div>
                        <span className="text-muted-foreground">Current On File: </span>
                        <span className="font-medium text-foreground">{row.currentLiveSummary}</span>
                      </div>
                    )}
                    {row.status === "APPROVED" && row.unlockExpiresAt && (
                      <div className="text-blue-700 dark:text-blue-400 font-medium">
                        Unlock Window Expires: {new Date(row.unlockExpiresAt).toLocaleString()}
                      </div>
                    )}
                    {row.completedAt && (
                      <div className="text-emerald-700 dark:text-emerald-400 font-medium">
                        Updated &amp; Re-Locked: {new Date(row.completedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Decision Dialog */}
      <Dialog
        open={decisionModal.open}
        onOpenChange={(open) => !submitting && setDecisionModal((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>
              {decisionModal.action === "approve"
                ? "Approve & Unlock Payment Settings"
                : "Reject Payment Change Request"}
            </DialogTitle>
            <DialogDescription>
              {decisionModal.action === "approve"
                ? `Confirming will unlock ${decisionModal.row?.partnerName || "the partner"}'s Payment & Payout Settings for one edit and notify them via Email, SMS, and In-App Notification.`
                : `Provide a clear reason why this request is being declined. The partner will be notified via Email, SMS, and In-App Notification.`}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {modalError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}
            {decisionModal.action === "approve" && (
              <div className="space-y-1.5">
                <Label htmlFor="decisionUnlockHours">Unlock Window (Hours)</Label>
                <Input
                  id="decisionUnlockHours"
                  type="number"
                  min={1}
                  max={168}
                  value={unlockHours}
                  onChange={(e) => setUnlockHours(e.target.value)}
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="decisionNote">
                {decisionModal.action === "approve"
                  ? "Admin Note (Optional)"
                  : "Rejection Reason *"}
              </Label>
              <Textarea
                id="decisionNote"
                rows={3}
                placeholder={
                  decisionModal.action === "approve"
                    ? "e.g. Verified request. Please update your agent number once in Settings."
                    : "e.g. Official company email confirmation is required before changing payout platform."
                }
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => setDecisionModal({ open: false, action: "approve", row: null })}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submitting}
              variant={decisionModal.action === "approve" ? "default" : "destructive"}
              className={decisionModal.action === "approve" ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
              onClick={handleSubmitDecision}
            >
              {submitting
                ? "Processing..."
                : decisionModal.action === "approve"
                  ? "Confirm & Unlock"
                  : "Confirm Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
