"use client"

import { useState, useMemo } from "react"
import { Input } from "@/ui/input"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs"
import { cn } from "@/lib/utils"
import type {
  ApiGroupDoc,
  AuthConceptDoc,
  DbModelDoc,
  FolderMapItem,
  HttpMethod,
  PanelGuideDoc,
  ThirdPartyServiceDoc,
  WorkflowDoc,
} from "@/data/knowledge-base/types"
import { OverviewTab } from "./overview-tab"
import { ApiExplorerTab } from "./api-explorer-tab"
import { ThirdPartyTab } from "./third-party-tab"
import { AuthDbTab } from "./auth-db-tab"
import {
  BookOpen,
  Search,
  Globe,
  Smartphone,
  Cpu,
  Shield,
  Map,
  X,
  Lock,
} from "lucide-react"

interface KnowledgeBaseClientProps {
  panels: PanelGuideDoc[]
  workflows: WorkflowDoc[]
  folderMap: FolderMapItem[]
  webGroups: ApiGroupDoc[]
  mobileGroups: ApiGroupDoc[]
  thirdPartyServices: ThirdPartyServiceDoc[]
  authConcepts: AuthConceptDoc[]
  dbModels: DbModelDoc[]
}

const METHOD_FILTERS: Array<HttpMethod | "ALL"> = ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE"]

export function KnowledgeBaseClient({
  panels,
  workflows,
  folderMap,
  webGroups,
  mobileGroups,
  thirdPartyServices,
  authConcepts,
  dbModels,
}: KnowledgeBaseClientProps) {
  const [activeTab, setActiveTab] = useState("overview")
  const [searchQuery, setSearchQuery] = useState("")
  const [methodFilter, setMethodFilter] = useState<HttpMethod | "ALL">("ALL")

  const totalWebCount = useMemo(
    () => webGroups.reduce((sum, g) => sum + g.endpoints.length, 0),
    [webGroups]
  )
  const totalMobileCount = useMemo(
    () => mobileGroups.reduce((sum, g) => sum + g.endpoints.length, 0),
    [mobileGroups]
  )

  const q = searchQuery.trim().toLowerCase()

  const matchingCounts = useMemo(() => {
    const countEndpoints = (groups: ApiGroupDoc[]) =>
      groups.reduce(
        (sum, g) =>
          sum +
          g.endpoints.filter((ep) => {
            const mOk = methodFilter === "ALL" || ep.methods.includes(methodFilter)
            if (!mOk) return false
            if (!q) return true
            return (
              ep.path.toLowerCase().includes(q) ||
              ep.summary.toLowerCase().includes(q) ||
              ep.description.toLowerCase().includes(q) ||
              ep.panel.toLowerCase().includes(q) ||
              ep.auth.toLowerCase().includes(q) ||
              (ep.tags || []).some((t) => t.toLowerCase().includes(q))
            )
          }).length,
        0
      )

    const thirdPartyCount = q
      ? thirdPartyServices.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.tagline.toLowerCase().includes(q) ||
            s.howItWorksSimple.toLowerCase().includes(q) ||
            s.usedFor.some((u) => u.toLowerCase().includes(q))
        ).length
      : thirdPartyServices.length

    return {
      web: countEndpoints(webGroups),
      mobile: countEndpoints(mobileGroups),
      thirdParty: thirdPartyCount,
    }
  }, [webGroups, mobileGroups, thirdPartyServices, q, methodFilter])

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Top Hero Header */}
      <div className="rounded-2xl border bg-gradient-to-br from-slate-900 via-blue-950 to-cyan-950 text-white p-5 sm:p-6 shadow-lg">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/20 border border-cyan-400/30 px-3 py-1 text-xs font-bold text-cyan-200">
                <BookOpen className="h-3.5 w-3.5" />
                Developer Knowledge Base
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-400/30 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                <Lock className="h-3 w-3" />
                Super Admin Only
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              MEEEM Platform Architecture &amp; API Swagger Docs
            </h1>
            <p className="text-xs sm:text-sm text-slate-200 max-w-3xl leading-relaxed">
              Everything in simple English: where each panel lives, how orders and riders work, every Web &amp; Mobile API (method, request, response), and every 3rd-party Payment and AI service.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div className="rounded-xl bg-white/10 backdrop-blur-sm border border-white/15 px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-black">{panels.length}</div>
              <div className="text-[11px] text-slate-200">Panels</div>
            </div>
            <div className="rounded-xl bg-white/10 backdrop-blur-sm border border-white/15 px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-black">{totalWebCount}</div>
              <div className="text-[11px] text-slate-200">Web APIs</div>
            </div>
            <div className="rounded-xl bg-white/10 backdrop-blur-sm border border-white/15 px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-black">{totalMobileCount}</div>
              <div className="text-[11px] text-slate-200">Mobile APIs</div>
            </div>
            <div className="rounded-xl bg-white/10 backdrop-blur-sm border border-white/15 px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-black">{thirdPartyServices.length}</div>
              <div className="text-[11px] text-slate-200">3rd-Party APIs</div>
            </div>
          </div>
        </div>
      </div>

      {/* Global Search & HTTP Method Filters */}
      <div className="rounded-xl border bg-card p-3 sm:p-4 shadow-sm space-y-3">
        <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any URL, panel, payment (Stripe, AfriMoney, Orange, Float, Apple), or AI (Gemini)..."
              className="pl-9 pr-9"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {METHOD_FILTERS.map((m) => (
              <Button
                key={m}
                type="button"
                size="sm"
                variant={methodFilter === m ? "default" : "outline"}
                onClick={() => setMethodFilter(m)}
                className={cn(
                  "h-8 px-2.5 text-xs font-bold",
                  methodFilter === m && "bg-blue-600 hover:bg-blue-700 text-white"
                )}
              >
                {m}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="w-full h-auto flex flex-wrap justify-start gap-1.5 bg-muted/60 p-1.5 rounded-xl border">
          <TabsTrigger value="overview" className="gap-1.5 text-xs sm:text-sm rounded-lg px-3 py-2">
            <Map className="h-4 w-4" />
            <span>Where What Happens</span>
          </TabsTrigger>
          <TabsTrigger value="web" className="gap-1.5 text-xs sm:text-sm rounded-lg px-3 py-2">
            <Globe className="h-4 w-4" />
            <span>Web APIs</span>
            <Badge variant="secondary" className="ml-1 text-[10px] px-1.5">
              {matchingCounts.web}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="mobile" className="gap-1.5 text-xs sm:text-sm rounded-lg px-3 py-2">
            <Smartphone className="h-4 w-4" />
            <span>Mobile APIs</span>
            <Badge variant="secondary" className="ml-1 text-[10px] px-1.5">
              {matchingCounts.mobile}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="third-party" className="gap-1.5 text-xs sm:text-sm rounded-lg px-3 py-2">
            <Cpu className="h-4 w-4" />
            <span>3rd-Party APIs (Pay &amp; AI)</span>
            <Badge variant="secondary" className="ml-1 text-[10px] px-1.5">
              {matchingCounts.thirdParty}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="auth-db" className="gap-1.5 text-xs sm:text-sm rounded-lg px-3 py-2">
            <Shield className="h-4 w-4" />
            <span>Auth &amp; Database</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-0">
          <OverviewTab
            panels={panels}
            workflows={workflows}
            folderMap={folderMap}
            searchQuery={searchQuery}
          />
        </TabsContent>

        <TabsContent value="web" className="mt-0">
          <ApiExplorerTab
            title="Web & Shared APIs (/api/*)"
            subtitle="APIs used by the Next.js website panels, payment webhooks, scheduled cron jobs, and internal Socket.IO sync."
            groups={webGroups}
            searchQuery={searchQuery}
            methodFilter={methodFilter}
            authNote="Web APIs mostly check your NextAuth login cookie automatically. Cron routes require x-cron-secret or Bearer token, and webhooks verify gateway signatures."
          />
        </TabsContent>

        <TabsContent value="mobile" className="mt-0">
          <ApiExplorerTab
            title="Mobile App APIs (/mobileapi/* & /api/mobile/*)"
            subtitle="APIs built specifically for the Customer, Seller, and Rider mobile apps (Flutter / iOS / Android)."
            groups={mobileGroups}
            searchQuery={searchQuery}
            methodFilter={methodFilter}
            authNote="Protected mobile endpoints expect Header: Authorization: Bearer <accessToken> (and x-mobile-app-secret if ENFORCE_MOBILE_APP_SECRET=true)."
          />
        </TabsContent>

        <TabsContent value="third-party" className="mt-0">
          <ThirdPartyTab services={thirdPartyServices} searchQuery={searchQuery} />
        </TabsContent>

        <TabsContent value="auth-db" className="mt-0">
          <AuthDbTab
            authConcepts={authConcepts}
            dbModels={dbModels}
            searchQuery={searchQuery}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
