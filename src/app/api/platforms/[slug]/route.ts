import { NextResponse } from "next/server";
import { invalidateBulkMatchIndex } from "@/lib/matching/bulkMatch";
import { prisma } from "@/lib/prisma";
import { datfilePathsForSlug, removeDatfiles } from "@/lib/import/datfileStore";
import { dataDir } from "@/lib/import/platformImport";

export async function DELETE(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  try {
    /**
     * Delete children explicitly inside one transaction: gameGenre has no platformId (reach it through Game),
     * and SQLite cascade enforcement depends on a per-connection pragma - this way it can't leave orphans even if that pragma is ever off.
    **/
    const platform = await prisma.$transaction(async (tx) => {
      const existing = await tx.platform.findUnique({
        where: { slug },
        select: { id: true, slug: true, name: true, gameCount: true },
      });
      if (!existing) return null;
      await tx.gameGenre.deleteMany({ where: { game: { platformId: existing.id } } });
      await tx.game.deleteMany({ where: { platformId: existing.id } });
      await tx.platform.delete({ where: { id: existing.id } });
      return existing;
    });

    if (!platform) {
      return NextResponse.json({ error: "Console not found" }, { status: 404 });
    }

    // Keep the data directory in sync so the Docker entrypoint re-import doesn't resurrect the platform on the next container start.
    const dir = dataDir();
    await removeDatfiles(await datfilePathsForSlug(dir, slug));
    // The deleted rows may still be referenced by the cached bulk-match index.
    invalidateBulkMatchIndex();

    return NextResponse.json(platform);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2025") {
      return NextResponse.json({ error: "Console not found" }, { status: 404 });
    }
    throw err;
  }
}
