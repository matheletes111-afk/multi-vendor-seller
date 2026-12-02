import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { canManagePaymentRequests, hasBackofficeAccess } from "@/lib/rbac"
import { PaymentRequestsClient } from "./payment-requests-client"

export const dynamic = "force-dynamic"

export default async function AdminPaymentRequestsPage() {
  const session = await auth()
  if (!session?.user || !hasBackofficeAccess(session.user)) {
    redirect("/admin/login")
  }

  if (!canManagePaymentRequests(session.user)) {
    redirect("/admin")
  }

  return <PaymentRequestsClient />
}
