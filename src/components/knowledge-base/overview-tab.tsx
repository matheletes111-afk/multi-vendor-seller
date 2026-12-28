"use client"

import { useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { cn } from "@/lib/utils"
import type { FolderMapItem, PanelGuideDoc, WorkflowDoc } from "@/data/knowledge-base/types"
import { Layers, GitBranch, FolderTree, ArrowRight, CheckCircle2 } from "lucide-react"

interface OverviewTabProps {
  panels: PanelGuideDoc[]
  workflows: WorkflowDoc[]
  folderMap: FolderMapItem[]
  searchQuery: string
}

type OverviewSection = "panels" | "workflows" | "folders"

export function OverviewTab({ panels, workflows, folderMap, searchQuery }: OverviewTabProps) {
  const [section, setSection] = useState<OverviewSection>("panels")
  const q = searchQuery.trim().toLowerCase()

  const filteredPanels = q
    ? panels.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.whatItIs.toLowerCase().includes(q) ||
          p.whoUsesIt.toLowerCase().includes(q) ||
          p.webBasePath.toLowerCase().includes(q) ||
          p.keyFeatures.some((f) => f.toLowerCase().includes(q))
      )
    : panels

  const filteredWorkflows = q
    ? workflows.filter(
        (w) =>
          w.title.toLowerCase().includes(q) ||
          w.summary.toLowerCase().includes(q) ||
          w.steps.some((s) => s.step.toLowerCase().includes(q) || s.detail.toLowerCase().includes(q))
      )
    : workflows

  const filteredFolders = q
    ? folderMap.filter(
        (f) => f.path.toLowerCase().includes(q) || f.purpose.toLowerCase().includes(q)
      )
    : folderMap

  const sidebarItems: Array<{ id: OverviewSection; label: string; count: number; icon: React.ReactNode }> = [
    { id: "panels", label: "7 Project Panels", count: filteredPanels.length, icon: <Layers className="h-4 w-4" /> },
    { id: "workflows", label: "How Everything Flows", count: filteredWorkflows.length, icon: <GitBranch className="h-4 w-4" /> },
    { id: "folders", label: "Where Code Lives", count: filteredFolders.length, icon: <FolderTree className="h-4 w-4" /> },
  ]

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Sidebar */}
      <aside className="lg:col-span-3 space-y-2">
        <div className="rounded-xl border bg-card p-3 space-y-1 sticky top-20">
          <div className="px-2 pb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Project Map
          </div>
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={cn(
                "w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                section === item.id
                  ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              <Badge variant="secondary" className="text-[11px]">
                {item.count}
              </Badge>
            </button>
          ))}
        </div>
      </aside>

      {/* Content Area */}
      <div className="lg:col-span-9 space-y-4">
        {(section === "panels" || q) && (
          <div className="space-y-4">
            <div className="rounded-xl border bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 p-4">
              <h2 className="text-lg font-bold">How This Platform Is Divided (7 Panels)</h2>
              <p className="text-sm text-muted-foreground mt-1">
                MEEEM is one Next.js app that powers 7 separate user panels plus mobile apps. Each panel has its own web pages, web APIs, and mobile APIs.
              </p>
            </div>

            {filteredPanels.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-muted-foreground">
                  No panels match &ldquo;{searchQuery}&rdquo;.
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredPanels.map((panel) => (
                  <Card key={panel.id} className="flex flex-col">
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-base">{panel.name}</CardTitle>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {panel.role}
                        </Badge>
                      </div>
                      <CardDescription className="text-xs leading-relaxed">
                        {panel.whatItIs}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs flex-1">
                      <div>
                        <span className="font-semibold text-foreground">Who uses it: </span>
                        <span className="text-muted-foreground">{panel.whoUsesIt}</span>
                      </div>

                      <div className="rounded-lg bg-muted/50 p-2.5 space-y-1 font-mono text-[11px]">
                        <div>
                          <span className="text-muted-foreground">Web URL: </span>
                          <span className="text-foreground font-semibold">{panel.webBasePath}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Web API: </span>
                          <span className="text-blue-600 dark:text-blue-400">{panel.webApiPrefix}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Mobile API: </span>
                          <span className="text-emerald-600 dark:text-emerald-400">{panel.mobileApiPrefix}</span>
                        </div>
                      </div>

                      <div>
                        <div className="font-semibold text-foreground mb-1">Main things happening here:</div>
                        <ul className="space-y-1 text-muted-foreground">
                          {panel.keyFeatures.map((feat) => (
                            <li key={feat} className="flex items-start gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="pt-1 flex flex-wrap gap-1">
                        {panel.mainPages.map((pg) => (
                          <code key={pg} className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono">
                            {pg}
                          </code>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}

        {(section === "workflows" || q) && (
          <div className="space-y-4">
            <div className="rounded-xl border bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/30 p-4">
              <h2 className="text-lg font-bold">Core Business Flows (Step by Step)</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Read these quick walkthroughs to understand what happens behind the scenes when users shop, pay, or deliver orders.
              </p>
            </div>

            {filteredWorkflows.map((wf) => (
              <Card key={wf.id}>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{wf.title}</CardTitle>
                  <CardDescription>{wf.summary}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {wf.steps.map((st, idx) => (
                    <div
                      key={st.step}
                      className="flex items-start gap-3 rounded-lg border bg-muted/20 p-3 text-xs sm:text-sm"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white text-xs font-bold">
                        {idx + 1}
                      </span>
                      <div className="space-y-0.5 min-w-0 flex-1">
                        <div className="font-semibold text-foreground flex flex-wrap items-center gap-1.5">
                          <span>{st.step}</span>
                          <ArrowRight className="h-3 w-3 text-muted-foreground" />
                          <code className="text-[11px] font-mono text-blue-600 dark:text-blue-400 break-all">
                            {st.where}
                          </code>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">{st.detail}</p>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {(section === "folders" || q) && (
          <div className="space-y-4">
            <div className="rounded-xl border bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/30 dark:to-orange-950/30 p-4">
              <h2 className="text-lg font-bold">Codebase Folder Guide</h2>
              <p className="text-sm text-muted-foreground mt-1">
                If you are a new developer opening this repo for the first time, here is where every type of file lives.
              </p>
            </div>

            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/50 text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Folder / File</th>
                      <th className="px-4 py-3 font-semibold">What Is Inside (Simple Words)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredFolders.map((item) => (
                      <tr key={item.path} className="hover:bg-muted/20">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-blue-600 dark:text-blue-400 whitespace-nowrap">
                          {item.path}
                        </td>
                        <td className="px-4 py-3 text-xs sm:text-sm text-muted-foreground">
                          {item.purpose}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </div>
  )
}
