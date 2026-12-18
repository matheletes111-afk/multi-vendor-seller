import { Suspense } from "react"
import { auth } from "@/lib/auth"
import { isSuperAdmin } from "@/lib/rbac"
import { redirect } from "next/navigation"
import { RiderMonitoringClient } from "./monitoring-client"

export const metadata = {
  title: "Rider Performance & Monitoring | Super Admin",
  description: "Monitor rider trip counts, date-wise generated revenue, order response times, deliberate non-acceptance, and trip locations.",
}

export default async function RiderMonitoringPage() {
  const session = await auth()
  if (!session?.user || !isSuperAdmin(session.user)) {
    redirect("/admin")
  }

  return (
    <Suspense fallback={<div className="p-8 text-center text-muted-foreground">Loading rider monitoring dashboard...</div>}>
      <RiderMonitoringClient />
    </Suspense>
  )
}
