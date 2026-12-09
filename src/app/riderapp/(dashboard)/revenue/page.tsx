import { auth } from "@/lib/auth"
import { redirect } from "next/navigation"
import { RiderRevenueClient } from "./revenue-client"

export const metadata = {
  title: "My Revenue & Earnings | Rider Portal",
  description: "Track your delivery earnings, in-progress drops, and completed order payouts.",
}

export default async function RiderRevenuePage({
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
    <RiderRevenueClient
      initialPeriod={pickStr(sp.period) || "all"}
      initialStartDate={pickStr(sp.startDate)}
      initialEndDate={pickStr(sp.endDate)}
    />
  )
}
