"use client"

import { useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { cn } from "@/lib/utils"
import type { AuthConceptDoc, DbModelDoc } from "@/data/knowledge-base/types"
import { Shield, Database, KeyRound, CheckCircle2, FileCode2 } from "lucide-react"

interface AuthDbTabProps {
  authConcepts: AuthConceptDoc[]
  dbModels: DbModelDoc[]
  searchQuery: string
}

export function AuthDbTab({ authConcepts, dbModels, searchQuery }: AuthDbTabProps) {
  const [section, setSection] = useState<"auth" | "db">("auth")
  const q = searchQuery.trim().toLowerCase()

  const filteredAuth = q
    ? authConcepts.filter(
        (a) =>
          a.title.toLowerCase().includes(q) ||
          a.howItWorks.toLowerCase().includes(q) ||
          a.forWho.toLowerCase().includes(q) ||
          a.details.some((d) => d.toLowerCase().includes(q))
      )
    : authConcepts

  const filteredDb = q
    ? dbModels.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.purpose.toLowerCase().includes(q) ||
          m.keyRelations.toLowerCase().includes(q)
      )
    : dbModels

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <aside className="lg:col-span-3">
        <div className="rounded-xl border bg-card p-3 space-y-1 sticky top-20">
          <div className="px-2 pb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Auth & Data
          </div>
          <button
            type="button"
            onClick={() => setSection("auth")}
            className={cn(
              "w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
              section === "auth"
                ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <span className="flex items-center gap-2">
              <Shield className="h-4 w-4" />
              Login, JWT & Roles
            </span>
            <Badge variant="secondary" className="text-[11px]">
              {filteredAuth.length}
            </Badge>
          </button>

          <button
            type="button"
            onClick={() => setSection("db")}
            className={cn(
              "w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
              section === "db"
                ? "bg-blue-50 text-blue-700 font-bold dark:bg-blue-950/50 dark:text-blue-300"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <span className="flex items-center gap-2">
              <Database className="h-4 w-4" />
              Database Tables
            </span>
            <Badge variant="secondary" className="text-[11px]">
              {filteredDb.length}
            </Badge>
          </button>
        </div>
      </aside>

      <div className="lg:col-span-9 space-y-4">
        {(section === "auth" || q) && (
          <div className="space-y-4">
            <div className="rounded-xl border bg-gradient-to-r from-sky-50 to-indigo-50 dark:from-sky-950/30 dark:to-indigo-950/30 p-4">
              <h2 className="text-lg font-bold">How Login, Security & Permissions Work</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Web users use NextAuth cookies, while Mobile apps use JWT Bearer tokens. Here is the simple breakdown.
              </p>
            </div>

            {filteredAuth.map((item) => (
              <Card key={item.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <KeyRound className="h-4 w-4 text-blue-600" />
                      {item.title}
                    </CardTitle>
                    <Badge variant="outline" className="text-xs">
                      {item.forWho}
                    </Badge>
                  </div>
                  <CardDescription className="text-sm text-foreground/80 pt-1">
                    {item.howItWorks}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-xs sm:text-sm">
                  <ul className="space-y-1.5 text-muted-foreground">
                    {item.details.map((d) => (
                      <li key={d} className="flex items-start gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{d}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {item.keyFiles.map((f) => (
                      <span
                        key={f}
                        className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-[11px] font-mono text-foreground"
                      >
                        <FileCode2 className="h-3 w-3 text-blue-600" />
                        {f}
                      </span>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {(section === "db" || q) && (
          <div className="space-y-4">
            <div className="rounded-xl border bg-gradient-to-r from-emerald-50 to-cyan-50 dark:from-emerald-950/30 dark:to-cyan-950/30 p-4">
              <h2 className="text-lg font-bold">Core Database Models (PostgreSQL + Prisma)</h2>
              <p className="text-sm text-muted-foreground mt-1">
                All tables are defined in <code className="font-mono text-xs">prisma/schema.prisma</code>. These are the main ones every developer should know first.
              </p>
            </div>

            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/50 text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Model Name</th>
                      <th className="px-4 py-3 font-semibold">What It Stores (Simple English)</th>
                      <th className="px-4 py-3 font-semibold">Connected To</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredDb.map((m) => (
                      <tr key={m.name} className="hover:bg-muted/20">
                        <td className="px-4 py-3 font-mono text-xs font-bold text-blue-600 dark:text-blue-400 whitespace-nowrap">
                          {m.name}
                        </td>
                        <td className="px-4 py-3 text-xs sm:text-sm text-foreground">{m.purpose}</td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">{m.keyRelations}</td>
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
