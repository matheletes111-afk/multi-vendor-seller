import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canAccessModule, isAdmin } from "@/lib/rbac"
import { getFirstAllowedPath } from "@/lib/permissions"
import { RegisteredCustomersClient } from "@/components/admin/customers/registered-customers-client"

export const dynamic = "force-dynamic"

export default async function AdminCustomersPage() {
  const session = await auth()
  if (!session?.user) redirect("/admin/login")
  if (!isAdmin(session.user)) redirect("/dashboard")
  if (!canAccessModule(session.user, "customers")) {
    redirect(getFirstAllowedPath((session.user as { permissions?: string[] }).permissions))
  }

  return <RegisteredCustomersClient />
}
