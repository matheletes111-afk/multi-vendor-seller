"use client"

import { useState, useMemo } from "react"
import { Badge } from "@/ui/badge"
import { Card, CardContent } from "@/ui/card"
import { cn } from "@/lib/utils"
import type { ApiGroupDoc, HttpMethod } from "@/data/knowledge-base/types"
import { EndpointCard } from "./endpoint-card"
import { FolderOpen, Info } from "lucide-react"

interface ApiExplorerTabProps {
  title: string
  subtitle: string
  groups: ApiGroupDoc[]
  searchQuery: string
  methodFilter: HttpMethod | "ALL"
  authNote: string
}

export function ApiExplorerTab({
  title,
  subtitle,
  groups,
  searchQuery,
  methodFilter,
  authNote,
}: ApiExplorerTabProps) {
  const [selectedGroupId, setSelectedGroupId] = useState<string>("ALL")
  const q = searchQuery.trim().toLowerCase()

  const filteredGroups = useMemo(() => {
    return groups
      .map((group) => {
        const endpoints = group.endpoints.filter((ep) => {
          const matchesMethod =
            methodFilter === "ALL" || ep.methods.includes(methodFilter)
          if (!matchesMethod) return false
          if (!q) return true
          return (
            ep.path.toLowerCase().includes(q) ||
            ep.summary.toLowerCase().includes(q) ||
            ep.description.toLowerCase().includes(q) ||
            ep.panel.toLowerCase().includes(q) ||
            ep.auth.toLowerCase().includes(q) ||
            (ep.tags || []).some((t) => t.toLowerCase().includes(q))
          )
        })
        return { ...group, endpoints }
      })
      .filter((g) => g.endpoints.length > 0 || (!q && methodFilter === "ALL"))
  }, [groups, q, methodFilter])

  const totalMatchingEndpoints = useMemo(
    () => filteredGroups.reduce((acc, g) => acc + g.endpoints.length, 0),
    [filteredGroups]
  )

  const visibleGroups = useMemo(() => {
    if (selectedGroupId === "ALL") return filteredGroups
    const found = filteredGroups.filter((g) => g.id === selectedGroupId)
    return found.length > 0 ? found : filteredGroups
  }, [filteredGroups, selectedGroupId])

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Sidebar */}
      <aside className="lg:col-span-3 space-y-3">
        <div className="rounded-xl border bg-card p-3 space-y-1 sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
          <div className="px-2 pb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Panels & Modules
          </div>

          <button
            type="button"
            onClick={() => setSelectedGroupId("ALL")}
            className={cn(
              "w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs sm:text-sm font-medium transition-colors text-left",
              selectedGroupId === "ALL"
                ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <FolderOpen className="h-4 w-4 shrink-0" />
              <span className="truncate">All Groups</span>
            </span>
            <Badge variant="secondary" className="text-[11px] shrink-0">
              {totalMatchingEndpoints}
            </Badge>
          </button>

          {filteredGroups.map((group) => (
            <button
              key={group.id}
              type="button"
              onClick={() => setSelectedGroupId(group.id)}
              className={cn(
                "w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs sm:text-sm font-medium transition-colors text-left",
                selectedGroupId === group.id
                  ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <span className="truncate pr-2">{group.title}</span>
              <Badge variant="secondary" className="text-[11px] shrink-0">
                {group.endpoints.length}
              </Badge>
            </button>
          ))}
        </div>
      </aside>

      {/* Main Endpoint List */}
      <div className="lg:col-span-9 space-y-5">
        <div className="rounded-xl border bg-gradient-to-r from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950/30 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">{title}</h2>
            <Badge variant="outline" className="font-mono text-xs">
              {totalMatchingEndpoints} endpoints shown
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{subtitle}</p>
          <div className="flex items-start gap-2 rounded-lg bg-background/80 border px-3 py-2 text-xs text-muted-foreground">
            <Info className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
            <span>{authNote}</span>
          </div>
        </div>

        {visibleGroups.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-sm text-muted-foreground">
              No endpoints match your current search or HTTP method filter.
            </CardContent>
          </Card>
        ) : (
          visibleGroups.map((group) => (
            <section key={group.id} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                <div>
                  <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                    {group.title}
                    {group.badge && (
                      <Badge variant="outline" className="text-[10px] font-mono">
                        {group.badge}
                      </Badge>
                    )}
                  </h3>
                  <p className="text-xs text-muted-foreground">{group.subtitle}</p>
                </div>
                <Badge variant="secondary" className="text-xs">
                  {group.endpoints.length} routes
                </Badge>
              </div>

              <div className="space-y-2.5">
                {group.endpoints.map((ep) => (
                  <EndpointCard key={ep.id} endpoint={ep} />
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  )
}
