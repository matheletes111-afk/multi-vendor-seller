import { Suspense } from "react"
import { auth } from "@/lib/auth"
import { isSuperAdmin } from "@/lib/rbac"
import { redirect } from "next/navigation"
import { RiderMonitoringDetailClient } from "./rider-monitoring-detail-client"

export const metadata = {
  title: "Rider Trips, Response Time & Locations | Super Admin",
  description: "Detailed monitoring for an individual rider including trip locations, response SLA, and generated value.",
}

export default async function SingleRiderMonitoringPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await auth()
  if (!session?.user || !isSuperAdmin(session.user)) {
    redirect("/admin")
  }

  const { id } = await params

  return (
    <Suspense fallback={<div className="p-8 text-center text-muted-foreground">Loading rider monitoring details...</div>}>
      <RiderMonitoringDetailClient riderId={id} />
    </Suspense>
  )
}
