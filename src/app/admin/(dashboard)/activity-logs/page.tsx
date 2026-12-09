import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canAccessModule, hasBackofficeAccess, isSuperAdmin } from "@/lib/rbac"
import { ActivityLogsClient } from "./activity-logs-client"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "Activity Logs & Insights | Meeem Admin",
}

export default async function AdminActivityLogsPage() {
  const session = await auth()
  if (!session?.user || !hasBackofficeAccess(session.user)) {
    redirect("/admin/login")
  }

  if (!canAccessModule(session.user, "activity-logs")) {
    redirect("/admin")
  }

  return <ActivityLogsClient isSuperAdmin={isSuperAdmin(session.user)} />
}
