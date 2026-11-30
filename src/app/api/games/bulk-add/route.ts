import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { invalidateBulkMatchIndex } from "@/lib/matching/bulkMatch";
import { normalizeTitle } from "@/lib/matching/gamename";
import {
  PC_PLATFORM_NAME,
  PC_SLUG,
  STOREFRONTS,
  isStorefront,
} from "@/lib/pc";
import { isStatus, STATUSES, type BulkAddResponse, type BulkAddResult } from "@/lib/types";

const MAX_NAMES = 1000;
const MAX_GAME_NAME_LENGTH = 300;
const CHUNK_SIZE = 1000;

/**
 * Add a pasted list of titles (one game per line, e.g. copied from a Steam library export) to the dat-less PC platform. 
 * Per-line results report duplicates against the library and against earlier lines of the same paste; everything else lands in one transaction.
**/
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { names, storefront, status } = (body ?? {}) as {
    names?: unknown;
    storefront?: unknown;
    status?: unknown;
  };

  if (!Array.isArray(names) || names.length === 0) {
    return NextResponse.json(
      { error: "names must be a non-empty array of game titles" },
      { status: 400 },
    );
  }
  if (names.length > MAX_NAMES) {
    return NextResponse.json(
      { error: `Too many titles - at most ${MAX_NAMES} per request` },
      { status: 400 },
    );
  }
  if (!names.every((n): n is string => typeof n === "string")) {
    return NextResponse.json(
      { error: "names must be an array of strings" },
      { status: 400 },
    );
  }
  if (storefront != null && !isStorefront(storefront)) {
    return NextResponse.json(
      { error: `storefront must be one of: ${STOREFRONTS.join(", ")}` },
      { status: 400 },
    );
  }
  const initialStatus = status == null ? "have" : status;
  if (!isStatus(initialStatus)) {
    return NextResponse.json(
      { error: `status must be one of: ${STATUSES.join(", ")}` },
      { status: 400 },
    );
  }

  // Preserve the paste order for the results; blank lines simply vanish.
  const trimmedNames = names
    .map((n) => n.trim().slice(0, MAX_GAME_NAME_LENGTH))
    .filter((n) => n.length > 0);

  try {
    const { added, results } = await prisma.$transaction(async (tx) => {
      const platform = await tx.platform.upsert({
        where: { slug: PC_SLUG },
        create: { slug: PC_SLUG, name: PC_PLATFORM_NAME },
        update: {},
      });

      // One indexed query beats 1000 per-name creates with duplicate try/catch.
      const existing = await tx.game.findMany({
        where: { platformId: platform.id, name: { in: trimmedNames } },
        select: { name: true },
      });
      const inLibrary = new Set(existing.map((g) => g.name));

      const seen = new Set<string>();
      const inserts: {
        name: string;
        normalizedName: string;
        category: string;
        region: string | null;
        regionGroup: string;
        status: string;
        platformId: number;
      }[] = [];
      const lineResults: BulkAddResult[] = [];
      for (const name of trimmedNames) {
        if (inLibrary.has(name)) {
          lineResults.push({ name, ok: false, error: "Already in the PC library" });
        } else if (seen.has(name)) {
          lineResults.push({ name, ok: false, error: "Duplicate of an earlier line" });
        } else {
          seen.add(name);
          inserts.push({
            name,
            normalizedName: normalizeTitle(name),
            category: "Games",
            region: storefront ?? null,
            regionGroup: storefront ?? "Other",
            status: initialStatus,
            platformId: platform.id,
          });
          lineResults.push({ name, ok: true });
        }
      }

      for (let i = 0; i < inserts.length; i += CHUNK_SIZE) {
        await tx.game.createMany({ data: inserts.slice(i, i + CHUNK_SIZE) });
      }
      if (inserts.length > 0) {
        await tx.platform.update({
          where: { id: platform.id },
          data: { gameCount: { increment: inserts.length } },
        });
      }
      return { added: inserts.length, results: lineResults };
    });

    if (added > 0) {
      // The bulk-match title index is name-keyed; new rows must be findable.
      invalidateBulkMatchIndex();
    }

    const response: BulkAddResponse = { added, results };
    return NextResponse.json(response, { status: 201 });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2002") {
      // Only reachable when a concurrent request added one of the names between the existence check and the insert - a retry settles it.
      return NextResponse.json(
        { error: "A title was added concurrently - retry the paste" },
        { status: 409 },
      );
    }
    throw err;
  }
}
