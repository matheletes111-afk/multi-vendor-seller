"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"
import {
  Users,
  Contact,
  History,
  RotateCcw,
  FileSpreadsheet,
  Megaphone,
} from "lucide-react"

const NAV_ITEMS = [
  { href: "/admin/customers", label: "Registered Customers", icon: Users, exact: true },
  { href: "/admin/customers/details", label: "Customer Details", icon: Contact },
  { href: "/admin/customers/purchase-history", label: "Purchase History", icon: History },
  { href: "/admin/customers/returns", label: "Customer Returns", icon: RotateCcw },
  { href: "/admin/customers/statement", label: "Customer Statement", icon: FileSpreadsheet },
  { href: "/admin/customers/email-boost", label: "General Email Boost", icon: Megaphone },
]

export function CustomerSubnav() {
  const pathname = usePathname()

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 shadow-sm">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon
        const isActive = item.exact
          ? pathname === item.href
          : pathname === item.href || pathname?.startsWith(`${item.href}/`)
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors",
              isActive
                ? "bg-blue-600 text-white shadow-sm"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{item.label}</span>
          </Link>
        )
      })}
    </div>
  )
}
