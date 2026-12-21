import { cn } from "@/lib/utils"

interface NleIconProps {
  className?: string
  variant?: "plain" | "badge"
}

/**
 * Typographic NLe (New Leone) currency indicator used in place of `$` icons.
 */
export function NleIcon({ className, variant = "plain" }: NleIconProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex items-center justify-center font-black leading-none tracking-tighter select-none shrink-0",
        variant === "badge"
          ? "rounded-md border border-current/40 px-1 py-0.5 text-[9px]"
          : "text-[10px]",
        className
      )}
    >
      NLe
    </span>
  )
}
