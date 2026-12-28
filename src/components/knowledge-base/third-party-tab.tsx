"use client"

import { useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { cn } from "@/lib/utils"
import type { ThirdPartyServiceDoc } from "@/data/knowledge-base/types"
import {
  CreditCard,
  Sparkles,
  Bell,
  ShieldCheck,
  Radio,
  FileCode2,
  KeyRound,
  AlertCircle,
} from "lucide-react"

interface ThirdPartyTabProps {
  services: ThirdPartyServiceDoc[]
  searchQuery: string
}

const CATEGORIES: Array<ThirdPartyServiceDoc["category"] | "ALL"> = [
  "ALL",
  "Payment",
  "AI (Gemini)",
  "Messaging & Push",
  "Real-Time",
  "Storage, Maps & Security",
]

function categoryIcon(cat: ThirdPartyServiceDoc["category"] | "ALL") {
  switch (cat) {
    case "Payment":
      return <CreditCard className="h-4 w-4 text-emerald-600" />
    case "AI (Gemini)":
      return <Sparkles className="h-4 w-4 text-violet-600" />
    case "Messaging & Push":
      return <Bell className="h-4 w-4 text-blue-600" />
    case "Real-Time":
      return <Radio className="h-4 w-4 text-rose-600" />
    case "Storage, Maps & Security":
      return <ShieldCheck className="h-4 w-4 text-amber-600" />
    default:
      return <Sparkles className="h-4 w-4" />
  }
}

export function ThirdPartyTab({ services, searchQuery }: ThirdPartyTabProps) {
  const [selectedCategory, setSelectedCategory] = useState<ThirdPartyServiceDoc["category"] | "ALL">("ALL")
  const q = searchQuery.trim().toLowerCase()

  const filtered = services.filter((s) => {
    const matchesCat = selectedCategory === "ALL" || s.category === selectedCategory
    if (!matchesCat) return false
    if (!q) return true
    return (
      s.name.toLowerCase().includes(q) ||
      s.tagline.toLowerCase().includes(q) ||
      s.howItWorksSimple.toLowerCase().includes(q) ||
      s.usedFor.some((u) => u.toLowerCase().includes(q)) ||
      s.keyFiles.some((f) => f.toLowerCase().includes(q)) ||
      s.envVars.some((e) => e.toLowerCase().includes(q))
    )
  })

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Sidebar */}
      <aside className="lg:col-span-3">
        <div className="rounded-xl border bg-card p-3 space-y-1 sticky top-20">
          <div className="px-2 pb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            External Services
          </div>
          {CATEGORIES.map((cat) => {
            const count =
              cat === "ALL"
                ? services.length
                : services.filter((s) => s.category === cat).length
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={cn(
                  "w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-left",
                  selectedCategory === cat
                    ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                <span className="flex items-center gap-2 truncate">
                  {categoryIcon(cat)}
                  <span className="truncate">{cat === "ALL" ? "All 3rd-Party APIs" : cat}</span>
                </span>
                <Badge variant="secondary" className="text-[11px] shrink-0">
                  {count}
                </Badge>
              </button>
            )
          })}
        </div>
      </aside>

      {/* Main List */}
      <div className="lg:col-span-9 space-y-4">
        <div className="rounded-xl border bg-gradient-to-r from-violet-50 to-blue-50 dark:from-violet-950/30 dark:to-blue-950/30 p-4">
          <h2 className="text-lg font-bold">3rd-Party APIs Used in This Project</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Every external payment gateway, AI feature, SMS/email provider, push notification service, and cloud tool used in MEEEM — explained in plain English.
          </p>
        </div>

        {filtered.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground">
              No 3rd-party services match &ldquo;{searchQuery}&rdquo;.
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {filtered.map((svc) => (
              <Card key={svc.id} className="overflow-hidden">
                <CardHeader className="pb-3 border-b bg-muted/20">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      {categoryIcon(svc.category)}
                      <CardTitle className="text-base sm:text-lg">{svc.name}</CardTitle>
                    </div>
                    <Badge variant="outline" className="text-xs">
                      {svc.category}
                    </Badge>
                  </div>
                  <CardDescription className="text-xs sm:text-sm text-foreground/80 pt-1">
                    {svc.tagline}
                  </CardDescription>
                </CardHeader>

                <CardContent className="pt-4 space-y-4 text-xs sm:text-sm">
                  {/* How it works simply */}
                  <div className="rounded-lg border bg-background p-3 space-y-1">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                      How It Works (Simple English)
                    </div>
                    <p className="text-muted-foreground leading-relaxed">{svc.howItWorksSimple}</p>
                  </div>

                  {/* Used For + Routes */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-lg border p-3 space-y-1.5">
                      <div className="text-xs font-bold text-foreground">Where we use it</div>
                      <ul className="list-disc pl-4 space-y-1 text-xs text-muted-foreground">
                        {svc.usedFor.map((u) => (
                          <li key={u}>{u}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-lg border p-3 space-y-1.5">
                      <div className="text-xs font-bold text-foreground">Main APIs & Files</div>
                      <div className="space-y-1">
                        {svc.keyFiles.map((f) => (
                          <div key={f} className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground break-all">
                            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                            <span>{f}</span>
                          </div>
                        ))}
                        {svc.relatedEndpoints.map((epPath) => (
                          <div key={epPath} className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 break-all">
                            • {epPath}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Env Vars */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                      <KeyRound className="h-3.5 w-3.5 text-amber-600" />
                      Required Environment Variables (.env names only)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {svc.envVars.map((envName) => (
                        <code
                          key={envName}
                          className="rounded-md border bg-muted px-2 py-0.5 text-[11px] font-mono text-foreground"
                        >
                          {envName}
                        </code>
                      ))}
                    </div>
                  </div>

                  {/* Fallback / Safety note */}
                  <div className="flex items-start gap-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3 text-xs text-amber-900 dark:text-amber-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold">Important Note / Fallback: </span>
                      {svc.fallbackOrNotes}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
