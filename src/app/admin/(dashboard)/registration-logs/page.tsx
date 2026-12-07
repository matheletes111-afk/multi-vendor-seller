import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canAccessModule, hasBackofficeAccess, isSuperAdmin } from "@/lib/rbac"
import { RegistrationLogsClient } from "./registration-logs-client"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "Registration & Bot Logs | Meeem Admin",
}

export default async function AdminRegistrationLogsPage() {
  const session = await auth()
  if (!session?.user || !hasBackofficeAccess(session.user)) {
    redirect("/admin/login")
  }

  if (!canAccessModule(session.user, "registration-logs")) {
    redirect("/admin")
  }

  return <RegistrationLogsClient isSuperAdmin={isSuperAdmin(session.user)} />
}
