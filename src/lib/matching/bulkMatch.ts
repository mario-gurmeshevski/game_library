/**
 * Bulk matching: mark games from a pasted list against one console's imported set, or against every console at once (platformSlug "all").
 *
 * Lines are matched case-insensitively with parenthesised metadata stripped - "crash bandicoot (usa)" finds "Crash Bandicoot (USA)".
 * A line that already spells out a row's full name, metadata included, is taken directly before any stripping - stripping only loses information there:
 * rows that differ solely in parenthesised qualifiers collapse onto one ambiguous key. Without a region on the line, every regional variant of the title counts as a match
 * (the same one-title-many-variants view the genre backfill uses). A line that loosely matches several different games stays ambiguous.
 * Titles with no local match get one IGDB lookup when credentials are set - "Final Fantasy 7" -> "Final Fantasy VII" - before the local match is retried.
 * The lookup is constrained to the console's IGDB platform when one is known (the live catalog id, else the static map) and unconstrained otherwise, including in all-consoles mode.
 *
 * Titles that resolve to exactly one game row are marked immediately.
 * Anything with a choice to make - several regional variants, several candidate games,
 * or the same title on several consoles comes back as a `needs_pick` result whose options carry their console,
 * so the end-of-run review popup can split them into one tab per console.
 * Nothing is ever created: rows only get their status flipped.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { normalizeTitle, restoreLeadingArticle, stripMetadata } from "./gamename";
import { igdbPlatformIdFor, isIgdbConfigured, searchIgdbGame } from "../providers/igdb";
import { withTransientRetry } from "../providers/rateGate";
import { discNumberOf, isKnownRegion, regionGroupFor, splitParentheses } from "./region";
import type { BulkMatchOption, BulkMatchResult, Status } from "../types";

// Containment lookups shorter than this are skipped - near-certain ambiguity.
const MIN_CONTAINMENT_LENGTH = 4;

interface BulkMatchInput {
  // Platform slug, or "all" to match against every imported console.
  platformSlug: string;
  titles: string[];
  status: Status;
}

interface ConsoleGame {
  id: number;
  name: string;
  // Persisted by every write path (imports, bulk-add) so the title index below doesn't re-normalize every row; rows missing the column fall back to deriving it from `name`.
  normalizedName: string;
  regionGroup: string;
  discNumber: number | null;
  platform: { slug: string; name: string };
}

interface TitleQuery {
  // The pasted line, for result display.
  raw: string;
  // Metadata-stripped line, for the IGDB fallback search.
  base: string;
  normalizedName: string;
  regionGroup: string | null;
  discNumber: number | null;
}

function parseTitle(raw: string): TitleQuery | null {
  /**
   * Article-restored like normalizeTitle, so a line pasted in either order ("A Way Out" from a store list, "Way Out, A" copied from a Redump set)
   *  keys onto the same index bucket and searches IGDB in natural order.
   */
  const base = restoreLeadingArticle(stripMetadata(raw));
  const normalizedName = base.toLowerCase();
  if (!normalizedName) return null;
  const regionParen = splitParentheses(raw).find((group) => isKnownRegion(group));
  return {
    raw,
    base,
    normalizedName,
    regionGroup: regionParen ? regionGroupFor(regionParen) : null,
    discNumber: discNumberOf(raw),
  };
}

/**
 * Region/disc hints narrow the variants when they match something; 
 * a hint that lines up with no variant (e.g. "(Europe)" for a USA-only title) is dropped rather than reported as a miss.
**/
function scopeToHint(variants: ConsoleGame[], q: TitleQuery): ConsoleGame[] {
  let scoped = variants;
  if (q.regionGroup) {
    const byRegion = variants.filter((v) => v.regionGroup === q.regionGroup);
    if (byRegion.length > 0) scoped = byRegion;
  }
  if (q.discNumber != null) {
    const byDisc = scoped.filter((v) => v.discNumber === q.discNumber);
    if (byDisc.length > 0) scoped = byDisc;
  }
  return scoped;
}

// Shared stateless regex (no /g flag, so no lastIndex to reset between uses).
const LEADING_DIGIT = /^\s*\d/;

/**
 * True when every occurrence of the query in the key runs straight into a number ("the last blade 2") - a numbered sequel, 
 * a different game, not a candidate for the line that was pasted. 
 * An occurrence at the end of the  key or followed by anything else marks the key as the same game.
**/
function sequelOnly(key: string, normalizedName: string): boolean {
  let at = key.indexOf(normalizedName);
  while (at !== -1) {
    if (!LEADING_DIGIT.test(key.slice(at + normalizedName.length))) return false;
    at = key.indexOf(normalizedName, at + 1);
  }
  return true;
}

type LocalMatch =
  | { kind: "matched"; games: ConsoleGame[] }
  | { kind: "ambiguous"; titles: ConsoleGame[][] }
  | { kind: "none" };

/**
 * Two indexes over the same rows: normalized-title buckets, where regional variants (and, in all-consoles mode, the same title on several consoles) share one bucket,
 * and exact full names (lowercased). Names are unique per platform, so a full-name hit is precisely the row the line spelled out.
**/
interface TitleIndex {
  byNormalized: Map<string, ConsoleGame[]>;
  byName: Map<string, ConsoleGame[]>;
}

function buildTitleIndex(games: ConsoleGame[]): TitleIndex {
  const byNormalized = new Map<string, ConsoleGame[]>();
  const byName = new Map<string, ConsoleGame[]>();
  for (const game of games) {
    const key = game.normalizedName || normalizeTitle(game.name);
    const bucket = byNormalized.get(key);
    if (bucket) bucket.push(game);
    else byNormalized.set(key, [game]);
    const nameKey = game.name.toLowerCase();
    const named = byName.get(nameKey);
    if (named) named.push(game);
    else byName.set(nameKey, [game]);
  }
  return { byNormalized, byName };
}

function matchLocally(index: TitleIndex, q: TitleQuery): LocalMatch {
  /**
   * A full-name hit identifies its rows exactly, parens included, so it must run before the stripped-title logic below:
   * stripping cannot distinguish rows that differ only in qualifiers the region/disc hints don't recognize, and would present them as variant choices.
   * Hints don't apply here - the name already says which rows are meant.
  **/
  const byFullName = index.byName.get(q.raw.trim().toLowerCase());
  if (byFullName) return { kind: "matched", games: byFullName };

  const exact = index.byNormalized.get(q.normalizedName);
  if (exact) return { kind: "matched", games: scopeToHint(exact, q) };

  /**
   * Redump names carry subtitles the pasted line may omit ("Crash Bandicoot 2" vs "Crash Bandicoot 2 - Cortex Strikes Back"),
   * so one distinct containment hit counts as a match and several distinct titles stay ambiguous.
   * Numbered sequels ("the last blade" vs "the last blade 2") are skipped - the line names the first game, not its numbered follow-ups.
  **/
  if (q.normalizedName.length >= MIN_CONTAINMENT_LENGTH) {
    const keys: string[] = [];
    for (const key of index.byNormalized.keys()) {
      if (key.includes(q.normalizedName) && !sequelOnly(key, q.normalizedName)) keys.push(key);
    }
    if (keys.length === 1) {
      return { kind: "matched", games: scopeToHint(index.byNormalized.get(keys[0]) ?? [], q) };
    }
    if (keys.length > 1) {
      return { kind: "ambiguous", titles: keys.map((key) => index.byNormalized.get(key) ?? []) };
    }
  }
  return { kind: "none" };
}

interface PickOptions {
  options: BulkMatchOption[];
  preselect: boolean;
}

/**
 * Review-popup choices for a match: an exact hit yields one option per row (preselected - the user drops the regions/consoles they don't want),
 * an ambiguous hit yields one option per candidate title on each console it exists on (unchecked).
 * With a single console loaded, the latter is exactly one option per title.
**/
function optionsFor(match: LocalMatch): PickOptions | null {
  if (match.kind === "matched") {
    return {
      options: match.games.map((game) => ({ gameIds: [game.id], label: game.name, platform: game.platform })),
      preselect: true,
    };
  }
  if (match.kind === "ambiguous") {
    const options: BulkMatchOption[] = [];
    for (const rows of match.titles) {
      const byPlatform = new Map<string, ConsoleGame[]>();
      for (const row of rows) {
        const bucket = byPlatform.get(row.platform.slug);
        if (bucket) bucket.push(row);
        else byPlatform.set(row.platform.slug, [row]);
      }
      for (const platformRows of byPlatform.values()) {
        const first = platformRows[0];
        if (!first) continue;
        options.push({
          gameIds: platformRows.map((r) => r.id),
          label: first.name,
          platform: first.platform,
        });
      }
    }
    return { options, preselect: false };
  }
  return null;
}

/**
 * In-memory title index per platform scope ("all" or a slug).
 * The panel chunks a pasted list into small POSTs, so the index is cached between chunks (the title keys come from the stored normalizedName column, so no per-row re-normalization).
 * Matching keys off names only, so status flips never invalidate it; platform imports/deletes call invalidateBulkMatchIndex() and a TTL backstops anything that slips past those hooks.
**/
const INDEX_TTL_MS = 60_000;
let indexCache: {
  key: string;
  index: TitleIndex;
  expiresAt: number;
} | null = null;

// Drop the cached title index (call after any platform import/delete).
export function invalidateBulkMatchIndex(): void {
  indexCache = null;
}

// IGDB canonicalises the pasted title; the result is re-matched locally. `igdbPlatformId` null = search unconstrained (all-consoles mode, or a console with no known IGDB platform id).
async function igdbFallback(
  index: TitleIndex,
  q: TitleQuery,
  igdbPlatformId: number | null,
): Promise<LocalMatch> {
  const retried = await withTransientRetry(
    async () => (await searchIgdbGame(q.base, igdbPlatformId))?.name ?? null,
  );
  // A second transient failure aborts the run to the client - same policy the genre backfill applies via its own skip handling.
  if (!retried.ok) throw retried.error;
  if (!retried.value) return { kind: "none" };
  return matchLocally(index, { ...q, normalizedName: normalizeTitle(retried.value) });
}

export async function bulkMatch(prisma: PrismaClient, input: BulkMatchInput): Promise<BulkMatchResult[]> {
  const allConsoles = input.platformSlug === "all";

  /**
   * Fetched even on cache hits so the IGDB fallback sees the live igdbId: the catalog sync keeps it
   * fresher than the static map (and some consoles have no static id at all - see matchWithIndex).
  **/
  let platform: { id: number; igdbId: number | null } | null = null;
  if (!allConsoles) {
    platform = await prisma.platform.findUnique({
      where: { slug: input.platformSlug },
      select: { id: true, igdbId: true },
    });
    if (!platform) throw new Error(`unknown platform: ${input.platformSlug}`);
  }

  if (indexCache && indexCache.key === input.platformSlug && indexCache.expiresAt > Date.now()) {
    return matchWithIndex(prisma, indexCache.index, input, allConsoles, platform);
  }

  const games = await prisma.game.findMany({
    where: platform ? { platformId: platform.id } : undefined,
    select: {
      id: true,
      name: true,
      normalizedName: true,
      regionGroup: true,
      discNumber: true,
      platform: { select: { slug: true, name: true } },
    },
  });
  const index = buildTitleIndex(games);
  indexCache = { key: input.platformSlug, index, expiresAt: Date.now() + INDEX_TTL_MS };

  return matchWithIndex(prisma, index, input, allConsoles, platform);
}

// Concurrent IGDB fallback lookups per chunk; sized against the same shared rate gates the genre fetch's provider pipelines use.
const IGDB_FALLBACK_CONCURRENCY = 8;

async function matchWithIndex(
  prisma: PrismaClient,
  index: TitleIndex,
  input: BulkMatchInput,
  allConsoles: boolean,
  platform: { id: number; igdbId: number | null } | null,
): Promise<BulkMatchResult[]> {
  /**
   * One entry per distinct pasted title; first occurrence wins. Lines that spell out a full row name dedupe by that name -
   * two revisions of one game are two rows, and each line is its own unambiguous match.
  **/
  const seen = new Set<string>();
  const queries: TitleQuery[] = [];
  for (const title of input.titles) {
    const q = parseTitle(title);
    if (!q) continue;
    const fullName = q.raw.trim().toLowerCase();
    const seenKey = index.byName.has(fullName)
      ? `name:${fullName}`
      : `norm:${q.normalizedName}`;
    if (seen.has(seenKey)) continue;
    seen.add(seenKey);
    queries.push(q);
  }

  /**
   * Live catalog id first - static ids drift and several consoles have no static entry - falling back to the static map,
   * then null (unconstrained search; skipping the query entirely would cache a false "no match").
  **/
  const igdbPlatformId = platform?.igdbId ?? (allConsoles ? null : igdbPlatformIdFor(input.platformSlug));
  const useIgdb = await isIgdbConfigured();
  const results: BulkMatchResult[] = [];
  // Rows whose status the chunk will flip, written once after the loop as a single bulk write.
  const markedIds = new Set<number>();

  // Resolves one pasted title and writes by index, so the pool below returns results in pasted order.
  const matchOne = async (q: TitleQuery, i: number): Promise<void> => {
    let match = matchLocally(index, q);
    if (match.kind === "none" && useIgdb) {
      match = await igdbFallback(index, q, igdbPlatformId);
    }

    if (match.kind === "matched" && match.games.length === 1) {
      const game = match.games[0];
      markedIds.add(game.id);
      results[i] = {
        query: q.raw,
        outcome: "matched",
        matchedName: game.name,
        platformName: game.platform.name,
        // The single-game match came from the index, so the batch write below marks it (the only way this misses is the row vanishing mid-run).
        marked: 1,
      };
    } else {
      const pick = optionsFor(match);
      if (pick) {
        results[i] = { query: q.raw, outcome: "needs_pick", ...pick };
      } else {
        results[i] = { query: q.raw, outcome: "not_found" };
      }
    }
  };

  /**
   * Fallback lookups run through a small worker pool instead of strictly sequentially: each request already pays the full 4 req/s gate spacing,
   * so awaiting every round-trip on top nearly doubles the wall clock of IGDB-heavy chunks.
   * A failure stops new dispatch, lets in-flight lookups finish, then propagates - the batch write below only runs once the pool has drained.
  **/
  let nextQuery = 0;
  const failures: unknown[] = [];
  const worker = async (): Promise<void> => {
    while (failures.length === 0) {
      const i = nextQuery;
      if (i >= queries.length) return;
      // Read-and-increment has no await between, so claims stay race-free and in query order.
      nextQuery += 1;
      try {
        await matchOne(queries[i], i);
      } catch (err) {
        if (failures.length === 0) failures.push(err);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(IGDB_FALLBACK_CONCURRENCY, queries.length) }, () => worker()),
  );
  if (failures.length > 0) throw failures[0];

  if (markedIds.size > 0) {
    await prisma.game.updateMany({
      where: { id: { in: [...markedIds] } },
      data: { status: input.status },
    });
  }

  return results;
}

// Apply the review popup's picks: set one status on the chosen rows.
export async function bulkApplyStatus(prisma: PrismaClient, gameIds: number[], status: Status): Promise<number> {
  const applied = await prisma.game.updateMany({ where: { id: { in: gameIds } }, data: { status } });
  return applied.count;
}
