"use client"

import { useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"

interface AdminAccordionSectionProps {
  title: string
  subtitle?: string
  icon?: ReactNode
  badge?: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  headerClassName?: string
  contentClassName?: string
  children: ReactNode
}

/**
 * Clean, responsive accordion container for admin order/booking detail sections.
 */
export function AdminAccordionSection({
  title,
  subtitle,
  icon,
  badge,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  className,
  headerClassName,
  contentClassName,
  children,
}: AdminAccordionSectionProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen
  const handleToggle = () => {
    const next = !open
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div
      className={cn(
        "rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-background/80 shadow-sm overflow-hidden transition-all",
        className
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={handleToggle}
        className={cn(
          "w-full flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5 text-left hover:bg-muted/30 transition-colors",
          headerClassName
        )}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {icon ? (
            <span className="p-1.5 rounded-xl bg-primary/10 text-primary shrink-0">{icon}</span>
          ) : null}
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-sm font-bold text-foreground truncate">{title}</p>
            {subtitle ? (
              <p className="text-[11px] text-muted-foreground truncate mt-0.5">{subtitle}</p>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {badge}
          <ChevronDown
            className={cn(
              "h-4 w-4 text-muted-foreground transition-transform duration-200",
              open && "rotate-180"
            )}
            aria-hidden
          />
        </div>
      </button>

      {open ? (
        <div
          className={cn(
            "px-4 pb-4 pt-1 sm:px-5 sm:pb-5 border-t border-slate-100 dark:border-slate-800/80",
            contentClassName
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}
