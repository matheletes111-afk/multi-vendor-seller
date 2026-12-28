import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { isSuperAdmin } from "@/lib/rbac"
import { getFirstAllowedPath } from "@/lib/permissions"
import { KnowledgeBaseClient } from "@/components/knowledge-base/knowledge-base-client"
import {
  ALL_MOBILE_API_GROUPS,
  ALL_WEB_API_GROUPS,
  AUTH_CONCEPTS,
  CORE_WORKFLOWS,
  DB_MODELS,
  FOLDER_MAP,
  PANEL_GUIDES,
  THIRD_PARTY_SERVICES,
} from "@/data/knowledge-base"

export const dynamic = "force-dynamic"

export default async function AdminKnowledgeBasePage() {
  const session = await auth()

  if (!session?.user) {
    redirect("/admin/login")
  }

  if (!isSuperAdmin(session.user)) {
    const fallback = getFirstAllowedPath((session.user as { permissions?: string[] }).permissions)
    redirect(fallback)
  }

  return (
    <KnowledgeBaseClient
      panels={PANEL_GUIDES}
      workflows={CORE_WORKFLOWS}
      folderMap={FOLDER_MAP}
      webGroups={ALL_WEB_API_GROUPS}
      mobileGroups={ALL_MOBILE_API_GROUPS}
      thirdPartyServices={THIRD_PARTY_SERVICES}
      authConcepts={AUTH_CONCEPTS}
      dbModels={DB_MODELS}
    />
  )
}
