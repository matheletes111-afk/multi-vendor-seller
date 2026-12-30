"use client"

import { useState } from "react"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { cn } from "@/lib/utils"
import type { ApiEndpointDoc, HttpMethod } from "@/data/knowledge-base/types"
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Terminal,
  Lock,
  Globe,
  FileCode2,
} from "lucide-react"

const METHOD_BADGE_STYLES: Record<HttpMethod, string> = {
  GET: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  POST: "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800",
  PUT: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  PATCH: "bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800",
  DELETE: "bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
}

const METHOD_BORDER_ACCENT: Record<HttpMethod, string> = {
  GET: "border-l-emerald-500",
  POST: "border-l-blue-500",
  PUT: "border-l-amber-500",
  PATCH: "border-l-orange-500",
  DELETE: "border-l-rose-500",
}

function buildCurlCommand(endpoint: ApiEndpointDoc, method: HttpMethod): string {
  const samplePath = endpoint.path.replace(/\[([^\]]+)\]/g, "<$1>")
  const lines = [`curl -X ${method} "https://your-domain.com${samplePath}"`]

  if (endpoint.auth.includes("JWT")) {
    lines.push(`  -H "Authorization: Bearer <ACCESS_TOKEN>"`)
  } else if (endpoint.auth === "Cron / Internal Secret") {
    lines.push(`  -H "x-internal-secret: <INTERNAL_API_SECRET>"`)
  } else if (endpoint.auth === "Webhook Signature / Secret") {
    lines.push(`  -H "Content-Type: application/json"`)
  } else if (endpoint.auth !== "Public") {
    lines.push(`  -H "Cookie: next-auth.session-token=<SESSION>"`)
  }

  if (method !== "GET" && endpoint.requestBody) {
    if (endpoint.requestBody.startsWith("multipart/form-data")) {
      lines.push(`  -F "file=@example.png"`)
    } else {
      lines.push(`  -H "Content-Type: application/json"`)
      const compactBody = endpoint.requestBody.replace(/\n\s*/g, " ")
      lines.push(`  -d '${compactBody}'`)
    }
  }

  return lines.join(" \\\n")
}

export function EndpointCard({ endpoint }: { endpoint: ApiEndpointDoc }) {
  const [expanded, setExpanded] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const primaryMethod = endpoint.methods[0] || "GET"

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1600)
  }

  const isPublic = endpoint.auth === "Public"

  return (
    <div
      className={cn(
        "rounded-xl border border-l-4 bg-card transition-all shadow-sm hover:shadow-md",
        METHOD_BORDER_ACCENT[primaryMethod]
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full text-left px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-muted-foreground shrink-0">
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </span>
          <div className="flex flex-wrap items-center gap-1 shrink-0">
            {endpoint.methods.map((method) => (
              <span
                key={method}
                className={cn(
                  "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-bold tracking-wide",
                  METHOD_BADGE_STYLES[method]
                )}
              >
                {method}
              </span>
            ))}
          </div>
          <code className="text-xs sm:text-sm font-mono font-semibold text-foreground break-all">
            {endpoint.path}
          </code>
        </div>

        <div className="flex items-center gap-2 pl-6 sm:pl-2 shrink-0">
          <Badge
            variant="outline"
            className={cn(
              "text-[11px] font-medium gap-1",
              isPublic
                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-900 dark:text-slate-300"
            )}
          >
            {isPublic ? <Globe className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
            {endpoint.auth}
          </Badge>
        </div>
      </button>

      <div className="px-4 pb-3 pl-10 -mt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs sm:text-sm text-muted-foreground">{endpoint.summary}</p>
        {endpoint.tags && endpoint.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {endpoint.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {expanded && (
        <div className="border-t bg-muted/20 px-4 py-4 space-y-4 text-sm">
          {/* Plain English Explanation */}
          <div className="rounded-lg border bg-background p-3 space-y-1.5">
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              What this API does (Simple English)
            </div>
            <p className="text-sm text-foreground leading-relaxed">{endpoint.description}</p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <FileCode2 className="h-3.5 w-3.5" />
                File: <code className="font-mono text-foreground">{endpoint.sourceFile}</code>
              </span>
              <span>•</span>
              <span>Panel: <strong className="text-foreground">{endpoint.panel}</strong></span>
            </div>
          </div>

          {/* Quick Actions: Copy Path + Copy cURL */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => copyText("url", endpoint.path)}
            >
              {copiedKey === "url" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === "url" ? "Path Copied" : "Copy Path"}
            </Button>
            {endpoint.methods.map((m) => (
              <Button
                key={m}
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs gap-1.5"
                onClick={() => copyText(`curl-${m}`, buildCurlCommand(endpoint, m))}
              >
                {copiedKey === `curl-${m}` ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Terminal className="h-3.5 w-3.5" />
                )}
                {copiedKey === `curl-${m}` ? `Copied ${m} cURL` : `Copy ${m} cURL`}
              </Button>
            ))}
          </div>

          {/* Parameters */}
          {endpoint.params && endpoint.params.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Parameters & Headers
              </div>
              <div className="overflow-x-auto rounded-lg border bg-background">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-muted/50 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Name</th>
                      <th className="px-3 py-2 font-semibold">Where</th>
                      <th className="px-3 py-2 font-semibold">Type</th>
                      <th className="px-3 py-2 font-semibold">Required</th>
                      <th className="px-3 py-2 font-semibold">Meaning</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {endpoint.params.map((p) => (
                      <tr key={`${p.location}-${p.name}`}>
                        <td className="px-3 py-2 font-mono font-semibold text-foreground">{p.name}</td>
                        <td className="px-3 py-2 uppercase text-[10px] font-bold text-muted-foreground">{p.location}</td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">{p.type}</td>
                        <td className="px-3 py-2">
                          {p.required ? (
                            <span className="text-rose-600 dark:text-rose-400 font-semibold">Yes</span>
                          ) : (
                            <span className="text-muted-foreground">Optional</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">{p.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Request & Response Examples */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {endpoint.requestBody && (
              <div className="rounded-lg border bg-slate-950 text-slate-100 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-blue-300">
                    Request Body (JSON)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText("req", endpoint.requestBody || "")}
                    className="text-[11px] text-slate-300 hover:text-white inline-flex items-center gap-1"
                  >
                    {copiedKey === "req" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === "req" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="text-xs font-mono overflow-x-auto leading-relaxed whitespace-pre-wrap">
                  {endpoint.requestBody}
                </pre>
              </div>
            )}

            {endpoint.responseExample && (
              <div
                className={cn(
                  "rounded-lg border bg-slate-950 text-slate-100 p-3 space-y-2",
                  !endpoint.requestBody && "lg:col-span-2"
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    Success Response (200 / 201)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText("res", endpoint.responseExample || "")}
                    className="text-[11px] text-slate-300 hover:text-white inline-flex items-center gap-1"
                  >
                    {copiedKey === "res" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === "res" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="text-xs font-mono overflow-x-auto leading-relaxed whitespace-pre-wrap">
                  {endpoint.responseExample}
                </pre>
              </div>
            )}
          </div>

          {/* Error Codes */}
          {endpoint.errorResponses && endpoint.errorResponses.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Possible Error Responses
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {endpoint.errorResponses.map((err) => (
                  <div
                    key={err.code}
                    className="flex items-start gap-2 rounded-lg border bg-background px-3 py-2 text-xs"
                  >
                    <span className="font-mono font-bold text-rose-600 dark:text-rose-400 shrink-0">
                      {err.code}
                    </span>
                    <span className="text-muted-foreground">{err.meaning}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
