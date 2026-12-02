"use client"

import { SellerSubscriptionBanner } from "@/components/subscription/seller-subscription-banner"
import Link from "next/link"
import Image from "next/image"
import { usePathname, useRouter } from "next/navigation"
import { ReactNode, useState, useEffect } from "react"
import { cn } from "@/lib/utils"
import { signOut } from "next-auth/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/avatar"
import { Button } from "@/ui/button"
import { Sheet, SheetContent, SheetTrigger } from "@/ui/sheet"
import { LogOut, User, LayoutDashboard, Package, ShoppingCart, CreditCard, Settings, Menu, Megaphone, Star, Wallet, HelpCircle, FileText, Lock } from "lucide-react"
import { DashboardFooter } from "@/components/layout/dashboard-footer"
import { ApprovalLiveSync } from "@/components/auth/approval-live-sync"
import { NotificationBell } from "@/components/layout/notification-bell"

function NavItem({
  href,
  label,
  icon,
  locked = false,
}: {
  href: string
  label: string
  icon?: ReactNode
  locked?: boolean
}) {
  const pathname = usePathname()
  const isActive = pathname === href || pathname?.startsWith(`${href}/`)

  if (locked) {
    return (
      <Link
        href="/product-seller/settings?error=AccountPendingApproval"
        prefetch={false}
        title="Pending Admin Approval"
        className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors text-muted-foreground/60 hover:bg-muted/50 cursor-pointer"
      >
        {icon && <span className="h-4 w-4 opacity-50">{icon}</span>}
        <span className="flex-1 truncate">{label}</span>
        <Lock className="h-3 w-3 text-amber-500 shrink-0" />
      </Link>
    )
  }

  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
        isActive
          ? "bg-blue-50 text-blue-700 hover:bg-blue-50 dark:bg-blue-950 dark:text-blue-300"
          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      )}
    >
      {icon && <span className="h-4 w-4">{icon}</span>}
      <span className="flex-1">{label}</span>
    </Link>
  )
}

function Sidebar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <aside className={cn("fixed left-0 top-0 z-40 h-screen w-64 border-r bg-background transition-transform", className)}>
      <div className="flex h-full flex-col">{children}</div>
    </aside>
  )
}

function NavLinks({ isApproved }: { isApproved: boolean }) {
  return (
    <>
      <NavItem href="/product-seller" label="Overview" icon={<LayoutDashboard className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/products" label="Products" icon={<Package className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/admanagement" label="Ads" icon={<Megaphone className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/orders" label="Orders" icon={<ShoppingCart className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/balance" label="My Revenue" icon={<Wallet className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/reviews" label="Reviews" icon={<Star className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/subscription" label="Subscription" icon={<CreditCard className="h-4 w-4" />} locked={!isApproved} />
      <NavItem href="/product-seller/settings" label="Settings" icon={<Settings className="h-4 w-4" />} locked={false} />
      <NavItem href="/product-seller/support" label="Support Desk" icon={<HelpCircle className="h-4 w-4" />} locked={false} />
      <NavItem href="/terms" label="All Terms" icon={<FileText className="h-4 w-4" />} locked={false} />
    </>
  )
}

export function ProductSellerLayoutClient({
  children,
  user,
}: {
  children: ReactNode
  user: { name?: string | null; email?: string | null; phone?: string | null; image?: string | null; isApproved?: boolean }
}) {
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  const [isApproved, setIsApproved] = useState<boolean>(Boolean(user?.isApproved))

  useEffect(() => setMounted(true), [])

  useEffect(() => {
    if (!mounted) return
    fetch("/api/product-seller/me")
      .then((res) => {
        if (res.status === 404) router.replace("/product-seller/registration")
        else if (res.status === 400) router.replace("/service-seller")
        else if (res.ok) {
          res.json().then((seller) => {
            if (seller?.isApproved !== undefined) {
              setIsApproved(Boolean(seller.isApproved))
            }
          }).catch(() => {})
        }
      })
      .catch(() => { })
  }, [mounted, router])

  const userInitials = user?.name?.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2) || user?.email?.[0].toUpperCase() || user?.phone?.slice(-2) || "U"
  return (
    <div className="flex min-h-screen">
      <Sidebar className="hidden md:block">
        <div className="flex items-center justify-center border-b px-6 py-4">
          <a href="/" className="flex w-full flex-col items-center gap-1.5 text-center">
            <Image src="/images/logo.png" alt="Logo" width={200} height={56} className="h-14 w-auto object-contain shrink-0" />
            <span className="text-xs font-medium text-muted-foreground tracking-wide">Product Seller</span>
          </a>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          <NavLinks isApproved={isApproved} />
        </nav>
        <div className="border-t p-4">
          <Button type="button" variant="outline" className="w-full" onClick={() => signOut({ redirect: false }).then(() => { window.location.href = "/" })}>Logout</Button>
        </div>
      </Sidebar>
      <div className="flex flex-1 flex-col md:pl-64 min-w-0 max-w-full overflow-x-hidden">
        <ApprovalLiveSync
          role="SELLER_PRODUCT"
          initialApproved={isApproved}
          settingsPath="/product-seller/settings"
          dashboardPath="/product-seller"
          onStatusChange={(data) => {
            setIsApproved(data.isApproved)
          }}
        />
        <header className="sticky top-0 z-30 flex h-16 items-center gap-4 border-b border-blue-900/20 bg-gradient-to-r from-blue-50 via-blue-200 to-cyan-600 px-6 shadow-md">
          <div className="flex flex-1 items-center gap-4">
            {mounted ? (
              <Sheet>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="md:hidden">
                    <Menu className="h-5 w-5" />
                    <span className="sr-only">Toggle menu</span>
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="w-64 p-0">
                  <div className="flex h-full flex-col pt-4">
                    <NavLinks isApproved={isApproved} />
                  </div>
                </SheetContent>
              </Sheet>
            ) : (
              <div className="h-10 w-10 md:hidden" />
            )}
          </div>
          <div className="flex items-center gap-2">
            {mounted && user && <NotificationBell />}
            {mounted && user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="relative h-8 w-8 rounded-full">
                    <Avatar className="h-8 w-8">
                      <AvatarImage src={user.image || undefined} alt={user.name || ""} />
                      <AvatarFallback>{userInitials}</AvatarFallback>
                    </Avatar>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56" align="end" forceMount>
                  <DropdownMenuLabel className="font-normal">
                    <div className="flex flex-col space-y-1">
                      {user.name && <p className="text-sm font-medium leading-none">{user.name}</p>}
                      {(user.email || user.phone) && <p className="text-xs leading-none text-muted-foreground">{user.email || user.phone}</p>}
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link href="/product-seller/settings"><User className="mr-2 h-4 w-4" /><span>Profile</span></Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => signOut({ redirect: false }).then(() => { window.location.href = "/" })}>
                    <LogOut className="mr-2 h-4 w-4" /><span>Log out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <div className="h-8 w-8 rounded-full bg-muted" />
            )}
          </div>
        </header>
        <SellerSubscriptionBanner sellerType="product-seller" />
        <main className="flex-1 min-w-0">{children}</main>
        <DashboardFooter panelName="Product Seller Panel" />
      </div>
    </div>
  )
}
