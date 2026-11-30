import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { GENRES } from "@/lib/genres/genres";
import { REGION_FILTER_GROUPS } from "@/lib/pc";
import { APP_VERSION } from "@/lib/version";

export async function GET() {
  const [platforms, categoryRows] = await Promise.all([
    prisma.platform.findMany({
      orderBy: { name: "asc" },
      select: { slug: true, name: true, gameCount: true, datVersion: true, datDate: true },
    }),
    prisma.game.groupBy({ by: ["category"], _count: { _all: true }, orderBy: { category: "asc" } }),
  ]);

  return NextResponse.json({
    // Deployed build identifier (package.json version via src/lib/version.ts) - lets a curl tell which build a server runs.
    version: APP_VERSION,
    platforms,
    categories: categoryRows.map((row) => row.category),
    // Real region groups plus the PC storefronts so the Region filter can slice manually added games by store (src/lib/pc.ts).
    regionGroups: REGION_FILTER_GROUPS,
    genres: GENRES,
  });
}
