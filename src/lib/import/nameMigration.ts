/**
 * Rewrites Game.normalizedName values and GenreLookup cache keys into the canonical form: normalizeTitle restores suffixed articles ("way out, a" -> "a way out"),
 * and rows carrying the suffixed-article form silently orphan cached lookups (the pending scan prefers the column) and miss bulk-match pastes typed in natural order,
 * so both are rewritten in place.
 * Idempotent and wired into the import script so every deployment converges. Display names are deliberately untouched - only the internal key changes.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { restoreLeadingArticle } from "../matching/gamename";

// PrismaClient or an import-script client - both expose the same model delegates, and the CLI importer runs this inside its own connection.
type Db = Pick<PrismaClient, "game" | "genreLookup">;

// Cheap pre-filter: the column is lowercase, and the real regex filter runs in JS on the fetched rows. Anything matching none of these contains no candidate for restoreLeadingArticle.
const MAYBE_SUFFIXED = [
  { normalizedName: { contains: ", a" } },
  { normalizedName: { contains: ", an" } },
  { normalizedName: { contains: ", the" } },
] as const;

export interface NameFixupResult {
  games: number;
  lookups: number;
  // Lookup rows whose rekeyed (platformSlug, normalizedName) already exists - kept as-is rather than merged blindly.
  skippedLookups: number;
}

export async function canonicalizeNormalizedNames(prisma: Db): Promise<NameFixupResult> {
  // Distinct old->new pairs only: one updateMany per distinct title, not per row.
  const gameNames = await prisma.game.findMany({
    where: { OR: [...MAYBE_SUFFIXED] },
    select: { normalizedName: true },
    distinct: ["normalizedName"],
  });
  let games = 0;
  for (const old of gameNames.map((g) => g.normalizedName)) {
    const canonical = restoreLeadingArticle(old);
    if (canonical === old) continue;
    const result = await prisma.game.updateMany({
      where: { normalizedName: old },
      data: { normalizedName: canonical },
    });
    games += result.count;
  }

  const lookupRows = await prisma.genreLookup.findMany({
    where: { OR: [...MAYBE_SUFFIXED] },
    select: { platformSlug: true, normalizedName: true },
  });
  /**
  * A rename is blocked when a row already sits at the target key - merging cached rows blindly could lose the newer data.
  * Claimed targets cover both pre-existing canonical rows and two suffixed rows collapsing onto one key.
  */
  const claimedTargets = new Set(
    lookupRows.length > 0
      ? (
        await prisma.genreLookup.findMany({
          where: {
            OR: lookupRows.map((row) => ({
              platformSlug: row.platformSlug,
              normalizedName: restoreLeadingArticle(row.normalizedName),
            })),
          },
          select: { platformSlug: true, normalizedName: true },
        })
      ).map((row) => `${row.platformSlug}\u0000${row.normalizedName}`)
      : [],
  );
  let lookups = 0;
  let skippedLookups = 0;
  for (const row of lookupRows) {
    const canonical = restoreLeadingArticle(row.normalizedName);
    if (canonical === row.normalizedName) continue;
    const targetKey = `${row.platformSlug}\u0000${canonical}`;
    if (claimedTargets.has(targetKey)) {
      skippedLookups += 1;
      continue;
    }
    claimedTargets.add(targetKey);
    await prisma.genreLookup.updateMany({
      where: {
        platformSlug: row.platformSlug,
        normalizedName: row.normalizedName,
      },
      data: { normalizedName: canonical },
    });
    lookups += 1;
  }
  return { games, lookups, skippedLookups };
}
