"use client"

import { useState } from "react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, Trash2, X } from "lucide-react"

export function DeleteResultAlert({
  result,
  onDismiss,
}: {
  result: TwoStepDeleteResult | null
  onDismiss: () => void
}) {
  if (!result) return null
  const hasSkipped = result.skippedCount > 0
  return (
    <div
      className={`mb-4 rounded-2xl border p-4 flex items-start justify-between gap-3 ${
        hasSkipped
          ? "border-amber-300 bg-amber-50 text-amber-950 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-100"
          : "border-emerald-300 bg-emerald-50 text-emerald-950 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-100"
      }`}
    >
      <div className="space-y-1.5 text-sm">
        <div className="flex items-center gap-2 font-semibold">
          {hasSkipped ? (
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          )}
          <span>{result.message}</span>
        </div>
        {hasSkipped && result.skippedItems.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {result.skippedItems.map((item) => (
              <Badge
                key={item.id}
                variant="outline"
                className="text-[11px] border-amber-400 bg-white/80 text-amber-900 dark:bg-black/30 dark:text-amber-200"
              >
                {item.name} ({item.reason || `${item.orderCount} order(s)`})
              </Badge>
            ))}
          </div>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onDismiss}
        className="h-7 w-7 p-0 shrink-0"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" />
      </Button>
    </div>
  )
}

export interface CatalogDeletePreviewItem {
  id: string
  name: string
  orderCount: number
  reason?: string
}

export interface TwoStepDeleteResult {
  success: boolean
  message: string
  deletedCount: number
  skippedCount: number
  deletedItems: CatalogDeletePreviewItem[]
  skippedItems: CatalogDeletePreviewItem[]
}

interface TwoStepDeleteButtonProps {
  endpoint: string
  ids: string[]
  entityLabel: string
  entityLabelPlural: string
  extraNote?: string
  disabled?: boolean
  triggerText?: string
  triggerClassName?: string
  triggerSize?: "sm" | "default"
  onSuccess: (result: TwoStepDeleteResult) => void | Promise<void>
}

type ModalStage = "closed" | "confirm1" | "confirm2"

export function TwoStepDeleteButton({
  endpoint,
  ids,
  entityLabel,
  entityLabelPlural,
  extraNote,
  disabled = false,
  triggerText,
  triggerClassName,
  triggerSize = "sm",
  onSuccess,
}: TwoStepDeleteButtonProps) {
  const [stage, setStage] = useState<ModalStage>("closed")
  const [previewLoading, setPreviewLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [ackChecked, setAckChecked] = useState(false)

  const [confirmationToken, setConfirmationToken] = useState<string | null>(null)
  const [deletableItems, setDeletableItems] = useState<CatalogDeletePreviewItem[]>([])
  const [blockedItems, setBlockedItems] = useState<CatalogDeletePreviewItem[]>([])
  const [previewMessage, setPreviewMessage] = useState<string>("")
  const [modalError, setModalError] = useState<string | null>(null)

  const isSingle = ids.length === 1
  const nounLower = (isSingle ? entityLabel : entityLabelPlural).toLowerCase()

  const resetState = () => {
    setStage("closed")
    setPreviewLoading(false)
    setSubmitting(false)
    setAckChecked(false)
    setConfirmationToken(null)
    setDeletableItems([])
    setBlockedItems([])
    setPreviewMessage("")
    setModalError(null)
  }

  const runStep1Preview = async () => {
    if (ids.length === 0) return
    setStage("confirm1")
    setPreviewLoading(true)
    setAckChecked(false)
    setConfirmationToken(null)
    setDeletableItems([])
    setBlockedItems([])
    setPreviewMessage("")
    setModalError(null)

    try {
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, confirmStep: 1 }),
      })
      const json = await res.json().catch(() => ({}))

      setDeletableItems(Array.isArray(json.deletableItems) ? json.deletableItems : [])
      setBlockedItems(Array.isArray(json.blockedItems) ? json.blockedItems : [])
      setPreviewMessage(json.message || json.error || "")
      setConfirmationToken(typeof json.confirmationToken === "string" ? json.confirmationToken : null)

      if (!res.ok) {
        setModalError(json.error || json.message || "Unable to verify selected items for deletion.")
      }
    } catch {
      setModalError("Network error while checking customer orders. Please try again.")
    } finally {
      setPreviewLoading(false)
    }
  }

  const goToStep2 = () => {
    if (!confirmationToken || deletableItems.length === 0) return
    setAckChecked(false)
    setModalError(null)
    setStage("confirm2")
  }

  const handleConfirmDeleteStep2 = async () => {
    if (!confirmationToken || !ackChecked || submitting) return
    setSubmitting(true)
    setModalError(null)

    try {
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids,
          confirmStep: 2,
          confirmationToken,
        }),
      })
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.success) {
        if (Array.isArray(json.blockedItems)) setBlockedItems(json.blockedItems)
        if (Array.isArray(json.deletableItems)) setDeletableItems(json.deletableItems)
        if (json.requiresSecondConfirmation === false || json.deletableItems?.length === 0) {
          setDeletableItems([])
          setConfirmationToken(null)
        }
        setAckChecked(false)
        setModalError(json.error || json.message || "Delete failed.")
        return
      }

      const result: TwoStepDeleteResult = {
        success: true,
        message: json.message || `Deleted ${json.deletedCount ?? deletableItems.length} ${nounLower}.`,
        deletedCount: Number(json.deletedCount ?? json.count ?? deletableItems.length),
        skippedCount: Number(json.skippedCount ?? blockedItems.length),
        deletedItems: Array.isArray(json.deletedItems) ? json.deletedItems : deletableItems,
        skippedItems: Array.isArray(json.skippedItems) ? json.skippedItems : blockedItems,
      }

      resetState()
      await onSuccess(result)
    } catch {
      setModalError("Network error during final delete. Please try again.")
    } finally {
      setSubmitting(false)
    }
  }

  const deletableNoun =
    deletableItems.length === 1 ? entityLabel.toLowerCase() : entityLabelPlural.toLowerCase()

  return (
    <>
      <Button
        type="button"
        variant="destructive"
        size={triggerSize}
        disabled={disabled || ids.length === 0}
        onClick={runStep1Preview}
        className={triggerClassName}
      >
        <Trash2 className="mr-1.5 h-4 w-4 shrink-0" />
        {triggerText || (isSingle ? "Delete" : `Delete Selected (${ids.length})`)}
      </Button>

      {/* CONFIRMATION MODAL 1: Customer Order Safety Check & Selection Review */}
      <Dialog open={stage === "confirm1"} onOpenChange={(open) => !open && resetState()}>
        <DialogContent className="rounded-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0" />
              Confirm Delete — Step 1 of 2
            </DialogTitle>
            <DialogDescription>
              Review which {entityLabelPlural.toLowerCase()} can be soft-deleted and which are protected due to customer orders.
            </DialogDescription>
          </DialogHeader>

          {previewLoading ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span>Checking customer orders before deleting...</span>
            </div>
          ) : (
            <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
              {modalError && deletableItems.length === 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-900 p-3.5 text-sm text-rose-800 dark:text-rose-200 flex items-start gap-2.5">
                  <ShieldAlert className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">Delete Blocked</p>
                    <p className="text-xs leading-relaxed">{modalError}</p>
                  </div>
                </div>
              )}

              {deletableItems.length > 0 && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:bg-emerald-950/20 dark:border-emerald-900 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4" />
                      Ready to Soft-Delete
                    </span>
                    <Badge className="bg-emerald-600 text-white text-[10px]">
                      {deletableItems.length} {deletableNoun}
                    </Badge>
                  </div>
                  <ul className="text-xs text-emerald-900 dark:text-emerald-200 space-y-1 list-disc pl-4">
                    {deletableItems.slice(0, 8).map((item) => (
                      <li key={item.id} className="truncate font-medium">
                        {item.name}
                      </li>
                    ))}
                    {deletableItems.length > 8 && (
                      <li className="text-emerald-700 dark:text-emerald-300">
                        ...and {deletableItems.length - 8} more {entityLabelPlural.toLowerCase()}
                      </li>
                    )}
                  </ul>
                  {extraNote && (
                    <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 pt-1">
                      {extraNote}
                    </p>
                  )}
                </div>
              )}

              {blockedItems.length > 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/25 dark:border-amber-800 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
                      Protected — Will NOT Be Deleted ({blockedItems.length})
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300">
                    The following {blockedItems.length === 1 ? entityLabel.toLowerCase() : entityLabelPlural.toLowerCase()} already have customer orders/bookings, so they will be skipped automatically:
                  </p>
                  <ul className="text-xs text-amber-950 dark:text-amber-200 space-y-1 max-h-36 overflow-y-auto pr-1">
                    {blockedItems.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 bg-white/70 dark:bg-black/20 rounded-lg px-2.5 py-1.5 border border-amber-200/70"
                      >
                        <span className="truncate font-medium">{item.name}</span>
                        <Badge variant="outline" className="text-[10px] shrink-0 border-amber-400 text-amber-800">
                          {item.reason || `${item.orderCount} order(s)`}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!modalError && previewMessage && (
                <p className="text-xs text-muted-foreground leading-relaxed">{previewMessage}</p>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2 pt-2">
            <Button type="button" variant="outline" onClick={resetState} className="rounded-xl">
              {deletableItems.length === 0 ? "Close" : "Cancel"}
            </Button>
            {deletableItems.length > 0 && confirmationToken && (
              <Button
                type="button"
                variant="destructive"
                onClick={goToStep2}
                disabled={previewLoading}
                className="rounded-xl"
              >
                Continue to Step 2 Confirm ({deletableItems.length})
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CONFIRMATION MODAL 2: Final Explicit Soft-Delete Confirmation */}
      <Dialog open={stage === "confirm2"} onOpenChange={(open) => !open && !submitting && resetState()}>
        <DialogContent className="rounded-2xl sm:max-w-md border-rose-200 dark:border-rose-900">
          <DialogHeader>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 dark:bg-rose-950/60 mb-1">
              <Trash2 className="h-6 w-6 text-rose-600" />
            </div>
            <DialogTitle className="text-center text-lg font-bold">
              Final Confirmation — Step 2 of 2
            </DialogTitle>
            <DialogDescription className="text-center pt-1">
              You are about to soft-delete{" "}
              <span className="font-bold text-foreground">
                {deletableItems.length} {deletableNoun}
              </span>
              . Deleted items will be immediately removed from active storefront listings.
              {blockedItems.length > 0 && (
                <>
                  {" "}
                  ({blockedItems.length} ordered item{blockedItems.length === 1 ? "" : "s"} will remain safe and untouched.)
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          {modalError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
              {modalError}
            </div>
          )}

          {deletableItems.length > 0 && confirmationToken && (
            <label className="flex items-start gap-2.5 rounded-xl border bg-muted/40 p-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={ackChecked}
                onChange={(e) => setAckChecked(e.target.checked)}
                disabled={submitting}
                className="mt-0.5 h-4 w-4 rounded border-muted-foreground accent-rose-600 cursor-pointer"
              />
              <span className="text-xs leading-relaxed text-foreground">
                Yes, I have double-checked my selection and confirm soft-deleting{" "}
                <strong>
                  {deletableItems.length} {deletableNoun}
                </strong>
                .
              </span>
            </label>
          )}

          <DialogFooter className="gap-2 sm:gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => (deletableItems.length === 0 ? resetState() : setStage("confirm1"))}
              disabled={submitting}
              className="rounded-xl"
            >
              {deletableItems.length === 0 ? "Close" : "Back"}
            </Button>
            {deletableItems.length > 0 && confirmationToken ? (
              <Button
                type="button"
                variant="destructive"
                onClick={handleConfirmDeleteStep2}
                disabled={!ackChecked || submitting}
                className="rounded-xl font-semibold"
              >
                {submitting ? (
                  <>
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  `Confirm Soft Delete (${deletableItems.length})`
                )}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={runStep1Preview}
                disabled={submitting}
                className="rounded-xl"
              >
                Re-check Items
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
