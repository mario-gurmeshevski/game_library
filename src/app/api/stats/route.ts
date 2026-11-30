import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const category = new URL(request.url).searchParams.get("category") ?? "Games";
  const where = category === "all" ? {} : { category };

  const [platforms, groups, sizeGroups] = await Promise.all([
    prisma.platform.findMany({
      orderBy: { name: "asc" },
      select: { id: true, slug: true, name: true },
    }),
    prisma.game.groupBy({ by: ["platformId", "status"], _count: { _all: true }, where }),
    prisma.game.groupBy({ by: ["status"], _sum: { sizeBytes: true }, where }),
  ]);

  const stats = new Map(
    platforms.map((p) => [p.id, { slug: p.slug, name: p.name, total: 0, have: 0, want: 0, delete: 0 }]),
  );

  const overall = { total: 0, have: 0, want: 0, delete: 0 };
  for (const row of groups) {
    const entry = stats.get(row.platformId);
    if (!entry) continue;
    const count = row._count._all;
    entry.total += count;
    overall.total += count;
    if (row.status === "have") {
      entry.have += count;
      overall.have += count;
    } else if (row.status === "want") {
      entry.want += count;
      overall.want += count;
    } else if (row.status === "delete") {
      entry.delete += count;
      overall.delete += count;
    }
  }

  const sizes = { have: 0, want: 0, delete: 0 };
  for (const row of sizeGroups) {
    if (row.status === "have") sizes.have = Number(row._sum.sizeBytes ?? 0);
    if (row.status === "want") sizes.want = Number(row._sum.sizeBytes ?? 0);
    if (row.status === "delete") sizes.delete = Number(row._sum.sizeBytes ?? 0);
  }

  return NextResponse.json({
    category,
    overall,
    sizes,
    // Owned-first for the dashboard platform table; name breaks ties so the order is stable between requests.
    platforms: [...stats.values()].sort((a, b) => b.have - a.have || a.name.localeCompare(b.name)),
  });
}
