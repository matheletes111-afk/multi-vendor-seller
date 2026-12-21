import { prisma } from "@/lib/prisma"
import { calculateShippingBreakup } from "@/lib/shipping-calculator"

export interface MobileShippingConfig {
  weightRanges: any[]
  dimensionRanges: any[]
  regionCharges: any[]
}

export interface MobileShippingVariantDims {
  weight?: number | null
  height?: number | null
  width?: number | null
  depth?: number | null
}

/**
 * Loads global shipping brackets once per mobile API request.
 */
export async function loadMobileShippingConfig(): Promise<MobileShippingConfig> {
  const globalSetting = await prisma.globalSetting
    .findFirst({
      select: {
        deliveryChargeRanges: true,
        dimensionDeliveryChargeRanges: true,
        regionDeliveryCharges: true,
      },
    })
    .catch(() => null)

  return {
    weightRanges: (globalSetting?.deliveryChargeRanges as any[]) || [],
    dimensionRanges: (globalSetting?.dimensionDeliveryChargeRanges as any[]) || [],
    regionCharges: (globalSetting?.regionDeliveryCharges as any[]) || [],
  }
}

/**
 * Computes estimated shipping charge for a single representative or selected product variant.
 */
export function estimateMobileShippingCharge(
  variant: MobileShippingVariantDims | null | undefined,
  config: MobileShippingConfig
): number {
  return calculateShippingBreakup({
    items: [
      {
        weight: variant?.weight ?? 0,
        height: variant?.height ?? 0,
        width: variant?.width ?? 0,
        depth: variant?.depth ?? 0,
        quantity: 1,
        isPhysical: true,
      },
    ],
    weightRanges: config.weightRanges,
    dimensionRanges: config.dimensionRanges,
    regionCharges: config.regionCharges,
  }).totalShippingFee
}
