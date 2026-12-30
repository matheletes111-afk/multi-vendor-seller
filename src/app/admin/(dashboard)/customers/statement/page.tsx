import { Suspense } from "react"
import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canAccessModule, isAdmin } from "@/lib/rbac"
import { getFirstAllowedPath } from "@/lib/permissions"
import { CustomerStatementClient } from "@/components/admin/customers/customer-statement-client"

export const dynamic = "force-dynamic"

export default async function AdminCustomerStatementPage() {
  const session = await auth()
  if (!session?.user) redirect("/admin/login")
  if (!isAdmin(session.user)) redirect("/dashboard")
  if (!canAccessModule(session.user, "customers")) {
    redirect(getFirstAllowedPath((session.user as { permissions?: string[] }).permissions))
  }

  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading...</div>}>
      <CustomerStatementClient />
    </Suspense>
  )
}
