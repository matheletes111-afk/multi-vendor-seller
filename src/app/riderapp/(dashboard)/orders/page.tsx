import { auth } from "@/lib/auth"
import { redirect } from "next/navigation"
import { RiderOrdersClient } from "./orders-client"

export const metadata = {
  title: "Delivery Assignments | Rider Portal",
  description: "View and manage active and completed order deliveries.",
}

export default async function RiderOrdersPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>> | Record<string, string | string[] | undefined>
}) {
  const session = await auth()
  if (!session?.user || session.user.role !== "RIDER") {
    redirect("/riderapp/login")
  }

  const sp = searchParams ? await Promise.resolve(searchParams) : {}
  const pickStr = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || ""

  return (
    <RiderOrdersClient
      initialTab={pickStr(sp.tab) || "active"}
      initialPeriod={pickStr(sp.period) || "all"}
      initialStartDate={pickStr(sp.startDate)}
      initialEndDate={pickStr(sp.endDate)}
    />
  )
}
