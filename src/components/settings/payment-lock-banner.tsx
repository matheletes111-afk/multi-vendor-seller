"use client"

import React, { useState } from "react"
import { Lock, Unlock, Clock, Send, AlertCircle, CheckCircle2, Mail } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"

export interface PartnerPaymentLockInfo {
  isAccepted: boolean
  isLocked: boolean
  lockStatus: "EDITABLE" | "LOCKED" | "PENDING_REQUEST" | "UNLOCKED"
  activeRequestId: string | null
  unlockExpiresAt: string | null
  pendingRequest: {
    id: string
    reason: string
    createdAt: string
  } | null
  lastRejectedRequest: {
    id: string
    adminNote: string | null
    reviewedAt: string | null
  } | null
  officialSupportEmail: string
}

export function PaymentLockBanner({
  paymentLock,
  userEmail,
  onLockUpdated,
}: {
  paymentLock?: PartnerPaymentLockInfo | null
  userEmail?: string | null
  onLockUpdated?: (nextLock: PartnerPaymentLockInfo) => void
}) {
  const [modalOpen, setModalOpen] = useState(false)
  const [reason, setReason] = useState("")
  const [requesterEmail, setRequesterEmail] = useState(userEmail || "")
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null)

  if (!paymentLock || !paymentLock.isAccepted) return null

  const openModal = () => {
    setRequesterEmail((prev) => prev || userEmail || "")
    setFeedback(null)
    setModalOpen(true)
  }

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (reason.trim().length < 5) {
      setFeedback({
        type: "error",
        text: "Please provide a clear reason (at least 5 characters).",
      })
      return
    }
    setSubmitting(true)
    setFeedback(null)
    try {
      const res = await fetch("/api/partner/payment-change-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: reason.trim(),
          requesterEmail: requesterEmail.trim() || undefined,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFeedback({ type: "error", text: json.error || "Failed to submit request." })
      } else {
        setFeedback({
          type: "success",
          text: json.message || "Official change request submitted to Admin.",
        })
        if (json.paymentLock && onLockUpdated) {
          onLockUpdated(json.paymentLock)
        }
        setTimeout(() => {
          setModalOpen(false)
          setReason("")
        }, 1200)
      }
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Network error" })
    } finally {
      setSubmitting(false)
    }
  }

  if (paymentLock.lockStatus === "UNLOCKED") {
    return (
      <div className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50/80 dark:bg-emerald-950/30 dark:border-emerald-800 p-4 flex items-start gap-3">
        <Unlock className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
        <div className="text-xs sm:text-sm space-y-1">
          <p className="font-bold text-emerald-900 dark:text-emerald-200">
            Payment Editing Unlocked by Admin (One-Time Update)
          </p>
          <p className="text-emerald-800/90 dark:text-emerald-300">
            You can update your payment platform, bank details, mobile money number, or agent number below and save.
            {paymentLock.unlockExpiresAt
              ? ` This unlock window expires on ${new Date(paymentLock.unlockExpiresAt).toLocaleString()}.`
              : ""}
            {" "}Once you save, these fields will automatically lock again.
          </p>
        </div>
      </div>
    )
  }

  if (paymentLock.lockStatus === "PENDING_REQUEST") {
    return (
      <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50/80 dark:bg-amber-950/30 dark:border-amber-800 p-4 flex items-start gap-3">
        <Clock className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="text-xs sm:text-sm space-y-1">
          <p className="font-bold text-amber-900 dark:text-amber-200">
            Payment Change Request Pending Admin Confirmation
          </p>
          <p className="text-amber-800/90 dark:text-amber-300">
            Submitted on{" "}
            {paymentLock.pendingRequest?.createdAt
              ? new Date(paymentLock.pendingRequest.createdAt).toLocaleString()
              : "recently"}
            . You will receive an Email, SMS, and In-App Notification once Admin approves unlocking your payment settings.
          </p>
          {paymentLock.pendingRequest?.reason && (
            <p className="text-xs text-amber-900/80 dark:text-amber-200/80 italic">
              Reason: &ldquo;{paymentLock.pendingRequest.reason}&rdquo;
            </p>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="mb-4 rounded-xl border border-slate-300 bg-slate-50 dark:bg-slate-900/60 dark:border-slate-700 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <Lock className="h-5 w-5 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm space-y-1">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                Payment &amp; Agent Details Locked
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                Because your partner account is approved, payment platforms, bank info, and agent numbers cannot be changed freely. Submit an official request for Admin confirmation to unlock editing.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={openModal}
            className="bg-blue-600 hover:bg-blue-700 text-white shrink-0 gap-1.5 rounded-xl"
          >
            <Send className="h-3.5 w-3.5" />
            Request Change
          </Button>
        </div>

        <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 pl-8">
          <Mail className="h-3.5 w-3.5" />
          <span>
            Official email contact:{" "}
            <a
              href={`mailto:${paymentLock.officialSupportEmail}?subject=${encodeURIComponent("Official Request to Change Payment / Agent Details")}`}
              className="underline font-medium text-blue-600 dark:text-blue-400"
            >
              {paymentLock.officialSupportEmail}
            </a>
          </span>
        </div>

        {paymentLock.lastRejectedRequest && (
          <div className="ml-8 rounded-lg border border-red-200 bg-red-50/70 dark:bg-red-950/30 dark:border-red-900 px-3 py-2 text-xs text-red-800 dark:text-red-300">
            <strong>Last Request Declined:</strong>{" "}
            {paymentLock.lastRejectedRequest.adminNote || "No reason specified."}
          </div>
        )}
      </div>

      <Dialog open={modalOpen} onOpenChange={(v) => !submitting && setModalOpen(v)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Request Payment Details Change</DialogTitle>
            <DialogDescription>
              This sends an official request email, SMS, and dashboard alert to Admin. Once Admin confirms, your Settings payment section will unlock for one update.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitRequest} className="space-y-4">
            {feedback && (
              <div
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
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

            <div className="space-y-1.5">
              <Label htmlFor="reqContactEmail">Official Contact Email</Label>
              <Input
                id="reqContactEmail"
                type="email"
                value={requesterEmail}
                onChange={(e) => setRequesterEmail(e.target.value)}
                placeholder="your-official-email@example.com"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reqReason">Reason for Changing Payment / Bank / Agent Info *</Label>
              <Textarea
                id="reqReason"
                rows={4}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain what needs to be changed (e.g. updating Orange Money agent number or switching to a new commercial bank account) and why..."
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => setModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="bg-blue-600 hover:bg-blue-700 text-white"
              >
                {submitting ? "Sending Official Request..." : "Submit Official Request"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
