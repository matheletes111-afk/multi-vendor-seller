import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canAccessModule, hasBackofficeAccess, isSuperAdmin } from "@/lib/rbac"
import { PaymentLogsClient } from "./payment-logs-client"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "Payment Logs | Meeem Admin",
}

export default async function AdminPaymentLogsPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string; paymentSection?: string; gateway?: string }>
}) {
  const session = await auth()
  if (!session?.user || !hasBackofficeAccess(session.user)) {
    redirect("/admin/login")
  }

  if (!canAccessModule(session.user, "payment-logs")) {
    redirect("/admin")
  }

  const sp = await searchParams

  return (
    <PaymentLogsClient
      isSuperAdmin={isSuperAdmin(session.user)}
      initialSearch={typeof sp?.search === "string" ? sp.search : ""}
      initialSection={typeof sp?.paymentSection === "string" ? sp.paymentSection : "ALL"}
      initialGateway={typeof sp?.gateway === "string" ? sp.gateway : "ALL"}
    />
  )
}
