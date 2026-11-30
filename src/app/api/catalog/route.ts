import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { catalogStatus, syncProviderCatalog } from "@/lib/providers/providerCatalog";

/**
 * Platform catalog report: which provider each library platform maps to.
 *
 * GET returns the stored state (platform rows + summary counts) - no provider traffic, so it is cheap enough for the panel's mount poll.
 * POST re-syncs against the live provider platform lists and returns the full report of what the sync found and changed.
 * Both answer HTTP 200 with per-provider outcomes, mirroring /api/settings/test - a misconfigured provider is data, not a transport failure.
**/

export async function GET() {
  const [rows, status] = await Promise.all([
    prisma.platform.findMany({
      select: {
        slug: true,
        name: true,
        igdbId: true,
        ssId: true,
        rawgId: true,
        catalogNote: true,
        catalogSyncedAt: true,
      },
      orderBy: { slug: "asc" },
    }),
    catalogStatus(prisma),
  ]);
  return NextResponse.json({
    ...status,
    platforms: rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      igdbId: row.igdbId,
      ssId: row.ssId,
      rawgId: row.rawgId,
      note: row.catalogNote,
      syncedAt: row.catalogSyncedAt?.toISOString() ?? null,
    })),
  });
}

export async function POST() {
  const report = await syncProviderCatalog(prisma);
  return NextResponse.json(report);
}
