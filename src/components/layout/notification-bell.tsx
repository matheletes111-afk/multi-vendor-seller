"use client"

import React, { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Bell, CheckCheck, ExternalLink, RefreshCw } from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { cn } from "@/lib/utils"

interface InAppNotificationItem {
  id: string
  title: string
  body: string
  type: string
  link: string | null
  isRead: boolean
  createdAt: string
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return "Just now"
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}

export function NotificationBell({ className }: { className?: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [notifications, setNotifications] = useState<InAppNotificationItem[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const lastFetchedAtRef = useRef<number>(0)

  const fetchNotifications = useCallback(async (silent = true, force = false) => {
    const now = Date.now()
    if (!force && now - lastFetchedAtRef.current < 15000) {
      return
    }
    if (silent && typeof document !== "undefined" && document.hidden) {
      return
    }
    lastFetchedAtRef.current = now
    try {
      if (!silent) setLoading(true)
      const res = await fetch("/api/notifications?limit=20", { cache: "no-store" })
      if (!res.ok) return
      const json = await res.json()
      if (json.success) {
        setNotifications(Array.isArray(json.notifications) ? json.notifications : [])
        setUnreadCount(Number(json.unreadCount || 0))
      }
    } catch {
      // ignore transient network errors during background polling
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchNotifications(true, true)
    const interval = setInterval(() => fetchNotifications(true), 30000)
    const onFocus = () => fetchNotifications(true)
    window.addEventListener("focus", onFocus)
    return () => {
      clearInterval(interval)
      window.removeEventListener("focus", onFocus)
    }
  }, [fetchNotifications])

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (nextOpen) {
      fetchNotifications(false, true)
    }
  }

  const handleItemClick = async (item: InAppNotificationItem) => {
    if (!item.isRead) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
      )
      setUnreadCount((c) => Math.max(0, c - 1))
      fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      }).catch(() => {})
    }
    setOpen(false)
    if (item.link) {
      router.push(item.link)
    }
  }

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })))
    setUnreadCount(0)
    await fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markAll: true }),
    }).catch(() => {})
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="In-app notifications"
          className={cn(
            "relative h-9 w-9 rounded-full bg-white/60 hover:bg-white/80 dark:bg-slate-900/60 dark:hover:bg-slate-900/80 border border-white/40 shadow-xs",
            className
          )}
        >
          <Bell className="h-4 w-4 text-slate-700 dark:text-slate-200" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white shadow">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 sm:w-96 p-0 rounded-2xl shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-muted/40 border-b">
          <div className="flex items-center gap-2">
            <DropdownMenuLabel className="p-0 text-sm font-bold">Notifications</DropdownMenuLabel>
            {unreadCount > 0 && (
              <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-5">
                {unreadCount} new
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1">
            {unreadCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleMarkAllRead}
                className="h-7 px-2 text-xs text-blue-600 hover:text-blue-700"
              >
                <CheckCheck className="h-3.5 w-3.5 mr-1" />
                Mark all read
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => fetchNotifications(false, true)}
              className="h-7 w-7"
              title="Refresh"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            </Button>
          </div>
        </div>
        <DropdownMenuSeparator className="m-0" />
        <div className="max-h-96 overflow-y-auto divide-y">
          {notifications.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-muted-foreground">
              No notifications yet.
            </div>
          ) : (
            notifications.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleItemClick(item)}
                className={cn(
                  "w-full text-left px-4 py-3 transition-colors hover:bg-accent/60 flex items-start gap-2.5",
                  !item.isRead && "bg-blue-50/70 dark:bg-blue-950/25"
                )}
              >
                <span
                  className={cn(
                    "mt-1.5 h-2 w-2 rounded-full shrink-0",
                    !item.isRead ? "bg-blue-600" : "bg-transparent"
                  )}
                />
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className={cn("text-xs truncate", !item.isRead ? "font-bold text-foreground" : "font-medium text-foreground/90")}>
                      {item.title}
                    </p>
                    <span className="text-[10px] text-muted-foreground shrink-0">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground line-clamp-3 leading-relaxed">
                    {item.body}
                  </p>
                  {item.link && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                      Open <ExternalLink className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
