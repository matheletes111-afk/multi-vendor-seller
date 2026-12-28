import { AUTH_CONCEPTS, CORE_WORKFLOWS, DB_MODELS, FOLDER_MAP, PANEL_GUIDES } from "./overview-data"
import { THIRD_PARTY_SERVICES } from "./third-party-data"
import { WEB_ADMIN_GROUPS } from "./web-admin"
import { WEB_CUSTOMER_PUBLIC_GROUPS } from "./web-customer-public"
import { WEB_SELLERS_RIDER_GROUPS } from "./web-sellers-rider"
import { MOBILE_CUSTOMER_V1_GROUPS } from "./mobile-customer-v1"
import { MOBILE_SELLERS_RIDER_GROUPS } from "./mobile-sellers-rider"

export const ALL_WEB_API_GROUPS = [
  ...WEB_ADMIN_GROUPS,
  ...WEB_CUSTOMER_PUBLIC_GROUPS,
  ...WEB_SELLERS_RIDER_GROUPS,
]

export const ALL_MOBILE_API_GROUPS = [
  ...MOBILE_CUSTOMER_V1_GROUPS,
  ...MOBILE_SELLERS_RIDER_GROUPS,
]

export {
  AUTH_CONCEPTS,
  CORE_WORKFLOWS,
  DB_MODELS,
  FOLDER_MAP,
  PANEL_GUIDES,
  THIRD_PARTY_SERVICES,
}
