/**
 * Shared datfile/platform import plumbing used by both the CLI importer (src/scripts/import-dats.ts) and the /api/platforms routes.
 *
 * A "dataset" is one datfile (Redump or FinalBurn Neo) = one Platform row + its Game rows.
 * The data directory holds the raw datfiles; in Docker the entrypoint re-imports them on every start, so add/remove must keep that directory in sync
 (the filesystem side of that lives in datfileStore.ts).
 **/

import path from "node:path";
import { PrismaClient } from "../../generated/prisma/client";
import { invalidateBulkMatchIndex } from "../matching/bulkMatch";
import { inferCategory } from "../category";
import type { Datfile } from "./datfile";
import { slugifyName } from "./datfile";
import { normalizeTitle } from "../matching/gamename";
import { applyCachedLookups } from "../genres/genreFetch";
import { canonicalRegionList, findRegion, isKnownRegion, parseName, yearFromName } from "../matching/region";

export const MAX_DAT_BYTES = 128 * 1024 * 1024;

const CHUNK_SIZE = 1000;

// createMany-sized slices of `rows` - SQLite chokes on single huge multi-row inserts, so both the games and the genre joins go in in chunks.
function* chunks<T>(rows: T[], size = CHUNK_SIZE): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

/**
 * The data directory, anchored at the process cwd: <project root>/data locally, /app/data in Docker (WORKDIR /app with the ./data volume mount).
 * Deliberately not environment-overridable: an env-configurable directory cannot be statically scoped,
 * and Turbopack's build tracer would pull the whole project into the standalone output.
**/
export function dataDir(): string {
  return path.join(process.cwd(), "data");
}

export interface ImportResult {
  slug: string;
  name: string;
  status: "imported" | "updated" | "unchanged";
  gameCount: number;
  // non-none statuses carried over from the previous import of this platform
  preserved: number;
}

// The Game fields derived from a dat entry alone. Status and genre tags are user state and deliberately excluded - they must not factor into whether rows are considered up to date.
interface DerivedRow {
  name: string;
  normalizedName: string;
  category: string;
  region: string | null;
  regionGroup: string;
  sizeBytes: bigint;
  discNumber: number | null;
  // Dat-stated release year (explicit <year>, else TOSEC's name group) and manufacturer - provider-candidate scoring signals (ssScoring.ts), never user-facing metadata.
  datYear: number | null;
  manufacturer: string | null;
  // The entry's first named rom - the exact file identity ScreenScraper's jeuInfos.php matches on (romnom/romtaille/crc/md5). Null when the dat entry carries no roms at all.
  romName: string | null;
  romSize: bigint | null;
  romCrc: string | null;
  romMd5: string | null;
}

/**
 * Map one dat entry to its Game row fields.
 *
 * Display name is the description: Redump/No-Intro/TOSEC descriptions equal the game name, while FinalBurn Neo and MAME names are short set ids("1941", "005")
 * with the real title in the description. Regions come from the Redump-style name parse first;
 * FBNeo/MAME names carry none, so fall back to the description and rom names ("... (japan).pce", "(Jpn, v2.6)", "(900227 World)").
**/
function deriveRow(g: Datfile["games"][number]): DerivedRow {
  const parsed = parseName(g.name);
  /**
   * TOSEC packs the year into the first group - "Title (1996)(Pub)(US)" - so an unrecognized first group is not a region
   * (odd Redump entries like "(Demo)" slip through the same way). Scan the texts for a real region instead of storing the junk group.
  */
  const knownRegion = parsed.region != null && isKnownRegion(parsed.region);
  const fallback = knownRegion
    ? null
    : findRegion(g.name, g.description, ...g.roms.map((r) => r.name));
  /**
   * First named rom, skipping playlist files: .cue/.m3u are metadata (a Redump entry's first rom is the 100-byte cue whose hashes identify the cue, not the game),
   * while the first real rom is the binary ScreenScraper's index keys on - its own size and checksums, not the summed sizeBytes below,
   * are what jeuInfos matches a multi-track entry's rom by.
  **/
  const rom = g.roms.find((r) => !/\.(cue|m3u)$/i.test(r.name)) ?? g.roms[0];
  return {
    name: g.description,
    normalizedName: normalizeTitle(g.description),
    /**
     * FBNeo/MAME entries carry no <category>, so "Games" is the fallback; infer hack/bootleg/prototype/homebrew/demo from the description and manufacturer instead.
     * A real dat category is never overridden.
    */
    category:
      g.category !== "Games" ? g.category : (inferCategory(g.description, g.manufacturer) ?? "Games"),
    // Canonicalized ("Spa" -> "Spain") so the stored spelling matches the translation hint table; for full-name Redump groups this is a no-op.
    region: parsed.region != null && knownRegion
      ? canonicalRegionList(parsed.region)
      : (fallback?.region ?? null),
    regionGroup: knownRegion ? parsed.regionGroup : (fallback?.regionGroup ?? "Other"),
    sizeBytes: BigInt(g.roms.reduce((sum, r) => sum + r.size, 0)),
    discNumber: parsed.discNumber,
    // FBNeo/MAME state the year explicitly; TOSEC hides it in the first name group; Redump/No-Intro carry none.
    datYear: g.year ?? yearFromName(g.name),
    manufacturer: g.manufacturer ?? null,
    romName: rom?.name ?? null,
    romSize: rom != null && rom.size > 0 ? BigInt(rom.size) : null,
    romCrc: rom?.crc ?? null,
    romMd5: rom?.md5 ?? null,
  };
}

/**
 * Build the insert payload from rows derived by compareStoredRows, so the reimport that follows a row mismatch never derives them a second time.
 * `derived` is parallel to `games` (same filtered array, same order) because the status fallback key is the original dat name.
 **/
function toInserts(
  platformId: number,
  games: Datfile["games"],
  derived: DerivedRow[],
  statuses: Map<string, string>,
): (DerivedRow & { status: string; platformId: number })[] {
  return games.map((g, i) => {
    const row = derived[i];
    // Statuses may be keyed by either the dat description or the short dat name - both key shapes exist in stored data.
    const status = statuses.get(row.name) ?? statuses.get(g.name) ?? "none";
    return { ...row, status, platformId };
  });
}

/**
 * Compare the stored rows against what the current import logic derives from the dat.
 * A redeployed container would otherwise skip the import on version + count alone and keep serving rows with stale regions/categories,
 * so every startup import re-derives and compares; a platform reimports exactly once after the logic changes, then skips again.
 * The derived rows ride along so the caller can reuse them for that reimport (deriveRow is expensive: name regex parse, region scans, category inference per entry).
 **/
async function compareStoredRows(
  prisma: PrismaClient,
  platformId: number,
  games: Datfile["games"],
): Promise<{ upToDate: boolean; derived: DerivedRow[] }> {
  const derived = games.map(deriveRow);
  const stored = await prisma.game.findMany({
    where: { platformId },
    select: {
      name: true,
      normalizedName: true,
      category: true,
      region: true,
      regionGroup: true,
      sizeBytes: true,
      discNumber: true,
      datYear: true,
      manufacturer: true,
      romName: true,
      romSize: true,
      romCrc: true,
      romMd5: true,
    },
  });
  if (stored.length !== derived.length) return { upToDate: false, derived };
  const byName = new Map(stored.map((row) => [row.name, row] as const));
  const upToDate = derived.every((d) => {
    const s = byName.get(d.name);
    return (
      s != null &&
      s.normalizedName === d.normalizedName &&
      s.category === d.category &&
      s.region === d.region &&
      s.regionGroup === d.regionGroup &&
      s.sizeBytes === d.sizeBytes &&
      s.discNumber === d.discNumber &&
      s.datYear === d.datYear &&
      s.manufacturer === d.manufacturer &&
      s.romName === d.romName &&
      s.romSize === d.romSize &&
      s.romCrc === d.romCrc &&
      s.romMd5 === d.romMd5
    );
  });
  return { upToDate, derived };
}

// PrismaClient or an interactive-transaction client - both expose the same model delegates, and these helpers run inside importDatfile's transaction.
type Db = Pick<PrismaClient, "game" | "gameGenre">;

/**
 * User state to carry across a reimport: statuses and genre-join ids of the platform's current rows, keyed by name (the join key against the fresh rows).
 * `preserved` counts non-none statuses.
**/
async function collectPreservedState(
  db: Db,
  platformId: number,
): Promise<{
  statuses: Map<string, string>;
  genreIdsByName: Map<string, number[]>;
  preserved: number;
}> {
  const existingGames = await db.game.findMany({
    where: { platformId },
    select: { name: true, status: true, gameGenre: { select: { genreId: true } } },
  });
  const statuses = new Map<string, string>();
  const genreIdsByName = new Map<string, number[]>();
  for (const g of existingGames) {
    statuses.set(g.name, g.status);
    if (g.gameGenre.length > 0) genreIdsByName.set(g.name, g.gameGenre.map((j) => j.genreId));
  }
  const preserved = [...statuses.values()].filter((s) => s !== "none").length;
  return { statuses, genreIdsByName, preserved };
}

/**
 * Carry genre tags (manual and fetched) back onto the fresh rows of a just-reimported platform.
 * Saved keys may use the short dat name instead of the description, so translate them before matching inserted rows.
**/
async function restoreGenreJoins(
  tx: Db,
  platformId: number,
  games: Datfile["games"],
  genreIdsByName: Map<string, number[]>,
): Promise<void> {
  // Nothing to restore means the inserted-rows lookup can be skipped entirely.
  if (genreIdsByName.size === 0) return;
  const inserted = await tx.game.findMany({
    where: { platformId },
    select: { id: true, name: true },
  });
  const idByName = new Map(inserted.map((g) => [g.name, g.id] as const));
  const descriptionByDatName = new Map(games.map((g) => [g.name, g.description] as const));
  const gameIdFor = (key: string) =>
    idByName.get(key) ?? idByName.get(descriptionByDatName.get(key) ?? "");
  const joinRows = [...genreIdsByName.entries()].flatMap(([name, genreIds]) => {
    const gameId = gameIdFor(name);
    return gameId ? [...new Set(genreIds)].map((genreId) => ({ gameId, genreId })) : [];
  });
  for (const batch of chunks(joinRows)) {
    await tx.gameGenre.createMany({ data: batch });
  }
}

/**
 * Upsert a parsed datfile: skips when the platform row already matches the dat version + count AND the stored rows equal what the current logic derives from the dat
 * (row count verified against the actual rows, so a platform left partial by an interrupted import re-imports instead of being skipped forever).
 * Otherwise reimports every entry atomically while preserving non-none statuses for entries whose (platform, name) key still exists. `force` bypasses the skip entirely.
**/
export async function importDatfile(
  prisma: PrismaClient,
  dat: Datfile,
  options: { force?: boolean } = {},
): Promise<ImportResult> {
  const slug = slugifyName(dat.header.name);
  if (!slug) {
    /**
     * parseDatfile only defaults a MISSING <name> to "Unknown"; an empty one (<name></name>) slugs onto ""
     * and would create a nameless platform that every future nameless dat merges into - refuse the import with an actionable message instead.
    **/
    throw new Error("datfile header <name> is empty - a platform needs a name to import under");
  }
  const version = dat.header.version ?? dat.header.date ?? "unknown";
  const games = dat.games.filter((g) => !g.isBios);

  const existing = await prisma.platform.findUnique({ where: { slug } });
  let derived: DerivedRow[] | null = null;
  if (
    !options.force &&
    existing?.datVersion === version &&
    existing.gameCount === games.length &&
    (await prisma.game.count({ where: { platformId: existing.id } })) === games.length
  ) {
    const comparison = await compareStoredRows(prisma, existing.id, games);
    if (comparison.upToDate) {
      return { slug, name: dat.header.name, status: "unchanged", gameCount: games.length, preserved: 0 };
    }
    derived = comparison.derived;
  }

  const { statuses, genreIdsByName, preserved } = existing
    ? await collectPreservedState(prisma, existing.id)
    : { statuses: new Map<string, string>(), genreIdsByName: new Map<string, number[]>(), preserved: 0 };

  /**
   * The whole swap runs in one transaction: a failure at any chunk rolls back to the previous state instead of destroying statuses and leaving ahalf-populated platform behind.
   * The default 5s interactive-transaction timeout is far too tight for large dats, so allow minutes.
  **/
  await prisma.$transaction(
    async (tx) => {
      const platform = await tx.platform.upsert({
        where: { slug },
        create: {
          slug,
          name: dat.header.name,
          datVersion: version,
          datDate: dat.header.date ?? null,
          gameCount: games.length,
        },
        update: {
          name: dat.header.name,
          datVersion: version,
          datDate: dat.header.date ?? null,
          gameCount: games.length,
        },
      });

      /**
       * Delete children explicitly: gameGenre has no platformId, so reach it through Game.
       * With PRAGMA foreign_keys = ON this is what the cascades would do anyway - this way correctness does not depend on the pragma.
      **/
      await tx.gameGenre.deleteMany({ where: { game: { platformId: platform.id } } });
      await tx.game.deleteMany({ where: { platformId: platform.id } });

      const inserts = toInserts(platform.id, games, derived ?? games.map(deriveRow), statuses);
      for (const batch of chunks(inserts)) {
        await tx.game.createMany({ data: batch });
      }

      await restoreGenreJoins(tx, platform.id, games, genreIdsByName);
      // Then fill in anything still untagged from the cached IGDB lookups - no new requests.
      await applyCachedLookups(tx, platform.id, slug);
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  // The bulk-match title index is name-keyed; a rebuilt platform must not keep matching pasted lists against the old rows.
  invalidateBulkMatchIndex();

  return {
    slug,
    name: dat.header.name,
    status: existing ? "updated" : "imported",
    gameCount: games.length,
    preserved,
  };
}
