import { NextRequest, NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shuffleArray, fairMarketplaceInterleave } from "@/lib/utils";
import { activeProductSellerWhere } from "@/lib/subscriptions";
import { pickRepresentativeBrowseVariant } from "@/lib/browse-variant";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** GET products for home: optional categoryId for "Best Sellers in X", else featured + latest. Dynamic per-refresh randomization across all sellers. */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const categoryId = searchParams.get("categoryId");
    const limit = Math.min(Number(searchParams.get("limit")) || 48, 60);

    const where: any = {
      isActive: true,
      isDeleted: false,
      seller: activeProductSellerWhere(),
    };
    if (categoryId) {
      where.categoryId = categoryId;
    } else {
      const session = await auth();
      if (session?.user?.id && session.user.role === UserRole.CUSTOMER) {
        const interests = await prisma.userCategoryInterest.findMany({
          where: { userId: session.user.id },
          select: { categoryId: true },
        });
        const ids = interests.map((i) => i.categoryId);
        if (ids.length > 0) {
          where.categoryId = { in: ids };
        }
      }
    }

    // Fetch candidate pool across all approved sellers (sufficiently large so every approved seller is included)
    const candidatePool = await prisma.product.findMany({
      where,
      take: 1000,
      select: {
        id: true,
        sellerId: true,
        name: true,
        slug: true,
        images: true,
        category: { select: { id: true, name: true, slug: true } },
        seller: { select: { id: true, store: { select: { name: true } } } },
        variants: {
          orderBy: { createdAt: "asc" },
          select: { price: true, discount: true, stock: true },
        },
        _count: { select: { reviews: true } },
      },
    });

    // Flipkart/Amazon Marketplace Fair-Share round-robin interleaving across all sellers
    const products = fairMarketplaceInterleave(
      candidatePool,
      (p) => p.sellerId || p.seller?.id || p.seller?.store?.name
    ).slice(0, limit);

    const productIds = products.map((p) => p.id);
    const ratingRows = productIds.length > 0
      ? await prisma.review.groupBy({
        by: ["productId"],
        where: { productId: { in: productIds } },
        _avg: { rating: true },
      })
      : [];

    const ratingByProduct = Object.fromEntries(
      ratingRows.map((r) => [r.productId, Number(r._avg.rating ?? 0)])
    ) as Record<string, number>;

    const serialized = products.map((p) => {
      const { variant: rep } = pickRepresentativeBrowseVariant(p.variants);
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        images: (p.images as string[]) || [],
        category: p.category,
        seller: p.seller,
        basePrice: rep?.price ?? 0,
        discount: rep?.discount ?? 0,
        _count: p._count,
        averageRating: ratingByProduct[p.id] ?? 0,
      };
    });

    return NextResponse.json(serialized, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      },
    });
  } catch (error) {
    console.error("Error fetching home products:", error);
    return NextResponse.json(
      { error: "Failed to fetch products", log: error },
      { status: 500 }
    );
  }
}

