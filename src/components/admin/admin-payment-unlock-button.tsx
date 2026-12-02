"use client"

import React, { useState } from "react"
import { KeyRound, CheckCircle2, AlertCircle } from "lucide-react"
import { Button } from "@/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { Input } from "@/ui/input"

export type UnlockPartnerType =
  | "SELLER_PRODUCT"
  | "SELLER_SERVICE"
  | "SELLER_HOTEL"
  | "SELLER_RESTAURANT"
  | "RIDER"

export function AdminPaymentUnlockButton({
  partnerType,
  partnerId,
  partnerName,
  isAccepted,
  className,
}: {
  partnerType: UnlockPartnerType
  partnerId: string
  partnerName?: string
  isAccepted: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")
  const [hours, setHours] = useState("48")
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)

  if (!isAccepted) return null

  const handleUnlock = async () => {
    setLoading(true)
    setMessage(null)
    try {
      const res = await fetch("/api/admin/payment-change-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partnerType,
          partnerId,
          adminNote: note.trim() || "Official email verified by Admin",
          unlockHours: parseInt(hours, 10) || 48,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMessage({ type: "error", text: json.error || "Failed to unlock payment settings." })
      } else {
        setMessage({
          type: "success",
          text: json.message || "Payment settings unlocked and partner notified.",
        })
        setTimeout(() => {
          setOpen(false)
          setNote("")
        }, 1200)
      }
    } catch (err: any) {
      setMessage({ type: "error", text: err?.message || "Network error" })
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setMessage(null)
          setOpen(true)
        }}
        className={className}
      >
        <KeyRound className="h-4 w-4 mr-1.5 text-amber-600" />
        Unlock Payment Info
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Unlock Payment &amp; Agent Details</DialogTitle>
            <DialogDescription>
              Grant {partnerName || "this partner"} one-time permission to change their bank / mobile wallet / agent number from Settings. They will be notified via Email, SMS, and In-App Notification, and it will automatically lock again after saving.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {message && (
              <div
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                  message.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-red-50 border-red-200 text-red-800"
                }`}
              >
                {message.type === "success" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <span>{message.text}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="unlockHours">Unlock Duration (Hours)</Label>
              <Input
                id="unlockHours"
                type="number"
                min={1}
                max={168}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="unlockNote">Admin Note / Reference (Optional)</Label>
              <Textarea
                id="unlockNote"
                rows={3}
                placeholder="e.g. Verified official email received from partner on ..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={loading}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleUnlock}
              disabled={loading}
              className="bg-blue-600 hover:bg-blue-700 text-white"
            >
              {loading ? "Unlocking..." : "Confirm & Unlock"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
