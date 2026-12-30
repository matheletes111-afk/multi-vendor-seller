"use client"

import { useState, useEffect } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Label } from "@/ui/label"
import { Textarea } from "@/ui/textarea"
import { Mail, Send, CheckCircle2, AlertCircle, Bell } from "lucide-react"

export interface EmailTargetCustomer {
  id: string
  name: string | null
  email: string | null
}

interface DirectEmailModalProps {
  customer: EmailTargetCustomer | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DirectEmailModal({
  customer,
  open,
  onOpenChange,
}: DirectEmailModalProps) {
  const [subject, setSubject] = useState("")
  const [message, setMessage] = useState("")
  const [sendInAppNotification, setSendInAppNotification] = useState(true)
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState<{ type: "success" | "error"; text: string } | null>(null)

  useEffect(() => {
    if (open) {
      setSubject("")
      setMessage("")
      setSendInAppNotification(true)
      setStatus(null)
    }
  }, [open, customer?.id])

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customer?.id) return
    if (!subject.trim() || !message.trim()) {
      setStatus({ type: "error", text: "Please fill in both subject and message." })
      return
    }

    setSending(true)
    setStatus(null)
    try {
      const res = await fetch(`/api/admin/customers/${customer.id}/send-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: subject.trim(),
          message: message.trim(),
          sendInAppNotification,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setStatus({ type: "error", text: data?.error || "Could not send email." })
      } else {
        setStatus({
          type: "success",
          text: `Email sent to ${data.sentTo || customer.email}${
            data.inAppNotified ? " + In-App Notification delivered!" : "!"
          }`,
        })
        setTimeout(() => {
          onOpenChange(false)
        }, 1200)
      }
    } catch (err: any) {
      setStatus({ type: "error", text: err?.message || "Network error while sending email." })
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-blue-600" />
            Email Customer Directly
          </DialogTitle>
          <DialogDescription>
            Send a direct personal message to{" "}
            <strong className="text-foreground">{customer?.name || "this customer"}</strong>{" "}
            {customer?.email ? `(${customer.email})` : "(No email on file)"}.
          </DialogDescription>
        </DialogHeader>

        {!customer?.email ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            This customer does not have an email address saved on their account.
          </div>
        ) : (
          <form onSubmit={handleSend} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="direct-email-subject">Email Subject</Label>
              <Input
                id="direct-email-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Example: Quick update about your recent order"
                disabled={sending}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="direct-email-message">Your Message (Simple &amp; Friendly)</Label>
              <Textarea
                id="direct-email-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                placeholder="Write a clear message here..."
                disabled={sending}
              />
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border bg-muted/30 p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={sendInAppNotification}
                onChange={(e) => setSendInAppNotification(e.target.checked)}
                disabled={sending}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span className="space-y-0.5">
                <span className="font-semibold text-foreground flex items-center gap-1.5">
                  <Bell className="h-3.5 w-3.5 text-blue-600" />
                  Also send In-App Notification &amp; Phone Alert
                </span>
                <span className="block text-muted-foreground">
                  The customer will see this message inside their MEEEM notification bell and mobile app as well.
                </span>
              </span>
            </label>

            {status && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                  status.type === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-rose-200 bg-rose-50 text-rose-800"
                }`}
              >
                {status.type === "success" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{status.text}</span>
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={sending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={sending} className="bg-blue-600 hover:bg-blue-700 text-white">
                <Send className="h-4 w-4 mr-2" />
                {sending ? "Sending..." : "Send Email"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
