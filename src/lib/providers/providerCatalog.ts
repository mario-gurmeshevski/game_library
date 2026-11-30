/**
 * Provider platform catalog: the bridge between the providers' live platform lists and the library's datfile platforms.
 *
 * syncProviderCatalog() pulls IGDB's /v4/platforms (500-row pages by offset), ScreenScraper's systemesListe.php and RAWG's /platforms (250-row pages by cursor) in parallel,
 * matches every library platform to each list, and writes the resolved ids onto the Platform rows (igdbId/ssId/rawgId + catalogSyncedAt/catalogNote).
 * That makes per-console provider availability runtime data: the fetch router queries only the providers a platform actually maps to -
 * a console with no mapping for a provider never queries it (strict availability).
 *
 * Matching is deliberately exact: a console's candidate names (catalog name, brand + name, slash-separated name parts, RAWG aliases, dat slugs)
 * are normalized (case-folded, diacritics stripped, non-alphanumerics dropped) and compared for equality against every name the provider list carries.
 * Anything short of a clean unique hit leaves the id null with a catalogNote saying why ("ambiguous: ...", "not found in live list")
 * a wrong id silently poisons every lookup on that platform, which costs far more than a missing one.
 * RAWG is the one exception: its list splits one console across region-named entries ("Sega Genesis" and "Sega Mega Drive" both exist),
 * so an ambiguous multi-id match there resolves to the entry with the fewest games, with the note recording the choice -
 * failing those consoles outright would leave them searching RAWG unconstrained instead.
 *
 * The static console catalog (consoleCatalog.ts) remains the fallback for platforms without synced ids (fresh install, provider unconfigured, no clean match):
 * availability resolution prefers the DB value and falls back to the static one, so a sync can only improve routing, never break it.
 * A platform with no ids anywhere (the manual "pc" platform, unrecognized dats) searches every configured provider unconstrained.
 *
 * Platforms outside the static catalog still get a live match attempt: their dat header name is decomposed into provider-name candidates
 * (catalogNames.ts) - "Commodore Amiga - Games - Diskimages" carries "Commodore Amiga" - and those go through the same exact-match rules.
 * That is what lets TOSEC computer dats (deliberately absent from the console-only static table) resolve a ScreenScraper/IGDB id and stop searching unconstrained.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { errMessage } from "../errors";
import { datNameCandidates } from "./catalogNames";
import {
  CONSOLES,
  IGDB_IDS,
  RAWG_NAMES,
  SS_IDS,
  type ConsoleEntry,
} from "./consoleCatalog";
import {
  fetchIgdbPlatforms,
  isIgdbConfigured,
  type IgdbPlatformEntry,
} from "./igdb";
import {
  fetchSsSystemList,
  isScreenscraperDevConfigured,
  type SsSystemEntry,
} from "./screenscraper";
import {
  fetchRawgPlatformList,
  isRawgConfigured,
  rawgPlatformIdFor,
  type RawgPlatformEntry,
} from "./rawg";
import type { SourceKey } from "../genres/lookupState";

// PrismaClient or an interactive-transaction client - both expose the platform delegate.
type Db = Pick<PrismaClient, "platform">;

// Raw provider lists; a provider absent from the set is "not part of this sync" and left untouched.
interface ProviderListSet {
  igdb?: IgdbPlatformEntry[];
  ss?: SsSystemEntry[];
  rawg?: RawgPlatformEntry[];
}

// Normalized-name → provider-entry ids (several entries can share a normalized name - that is the ambiguity case).
type NameIndex = Map<string, number[]>;

export interface ProviderIndex {
  index: NameIndex;
  // First-known display name per id, for human-readable ambiguity notes.
  names: Map<number, string>;
  /**
   * id → provider game count, when the provider's list reports one (RAWG's `games_count`).
   * Lets an ambiguous multi-id match resolve by size (fewest games) instead of failing.
   * Absent for providers that carry no counts (IGDB, ScreenScraper) - those keep strict ambiguity → null.
  **/
  counts?: Map<number, number>;
}

export interface ProviderIndexes {
  igdb?: ProviderIndex;
  ss?: ProviderIndex;
  rawg?: ProviderIndex;
}

function normalizeKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function buildIndex(entries: [name: string, id: number][]): ProviderIndex {
  const index: NameIndex = new Map();
  const names = new Map<number, string>();
  for (const [name, id] of entries) {
    const key = normalizeKey(name);
    if (!key) continue;
    if (!names.has(id)) names.set(id, name);
    const ids = index.get(key);
    if (ids) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      index.set(key, [id]);
    }
  }
  return { index, names };
}

// Search indexes over the fetched lists - build once per sync, reuse for every platform.
function buildProviderIndexes(lists: ProviderListSet): ProviderIndexes {
  const indexes: ProviderIndexes = {};
  if (lists.igdb != null) {
    indexes.igdb = buildIndex(
      lists.igdb.flatMap((p) => [
        [p.name, p.id] as [string, number],
        ...(p.slug ? ([[p.slug, p.id]] as [string, number][]) : []),
        ...(p.abbreviation
          ? ([[p.abbreviation, p.id]] as [string, number][])
          : []),
      ]),
    );
  }
  if (lists.ss != null) {
    indexes.ss = buildIndex(
      lists.ss.flatMap((s) => s.names.map((name) => [name, s.id] as [string, number])),
    );
  }
  if (lists.rawg != null) {
    const counts = new Map<number, number>();
    for (const p of lists.rawg) {
      if (p.gamesCount != null) counts.set(p.id, p.gamesCount);
    }
    indexes.rawg = {
      ...buildIndex(
        lists.rawg.flatMap((p) => [
          [p.name, p.id] as [string, number],
          ...(p.slug ? ([[p.slug, p.id]] as [string, number][]) : []),
        ]),
      ),
      counts,
    };
  }
  return indexes;
}

const CONSOLE_BY_SLUG = new Map<string, ConsoleEntry>();
for (const entry of CONSOLES) {
  for (const slug of entry.slugs) CONSOLE_BY_SLUG.set(slug, entry);
}

/**
 * Every name a console may be known by to a provider: the catalog name, brand-prefixed forms, each slash-separated part of compound names ("Mega Drive / Genesis"),
 * the name with parenthesised qualifiers stripped ("Arcade (FinalBurn Neo / MAME)" → "Arcade" - IGDB just calls it "Arcade"),
 * the RAWG alias table, and the dat slugs themselves (IGDB slugs like "playstation5" collide with slug-derived candidates only through exact normalized equality,
 * so junk candidates are harmless).
**/
function candidateNames(entry: ConsoleEntry): string[] {
  const out = new Set<string>();
  out.add(entry.name);
  out.add(`${entry.brand} ${entry.name}`);
  const parenStripped = entry.name
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (parenStripped && parenStripped !== entry.name) {
    out.add(parenStripped);
    out.add(`${entry.brand} ${parenStripped}`);
  }
  for (const part of entry.name.split("/")) {
    const trimmed = part.trim();
    if (trimmed) {
      out.add(trimmed);
      out.add(`${entry.brand} ${trimmed}`);
    }
  }
  for (const alias of entry.rawg ?? []) out.add(alias);
  for (const slug of entry.slugs) out.add(slug);
  return [...out];
}

/**
 * Match one console's candidate names against a provider index. Several distinct matching ids are ambiguous - null with a note listing the collisions ("Xbox, Xbox 360") -
 * unless `byFewestGames` is set (RAWG only) and the provider's counts cover every matched id: then the entry with the fewest games is chosen and the note records the pick,
 * because RAWG's region-named duplicates ("Sega Genesis" / "Sega Mega Drive") are one console, and failing them all would leave those consoles searching unconstrained.
**/
function matchProvider(
  candidates: string[],
  provider: ProviderIndex,
  label: string,
  byFewestGames = false,
): { id: number | null; note: string | null } {
  const ids = new Set<number>();
  for (const candidate of candidates) {
    for (const id of provider.index.get(normalizeKey(candidate)) ?? []) {
      ids.add(id);
    }
  }
  if (ids.size === 0) return { id: null, note: null };
  if (ids.size > 1) {
    // Cap the list: a loose name like "Mame" can collide with dozens of ScreenScraper arcade boards.
    const names = [...ids]
      .map((id) => provider.names.get(id) ?? `#${id}`)
      .sort();
    const shown = names.slice(0, 3).join(", ");
    const extra = names.length > 3 ? ` (+${names.length - 3} more)` : "";
    const counts = byFewestGames ? provider.counts : undefined;
    if (counts && [...ids].every((id) => counts.has(id))) {
      const chosen = [...ids].sort((a, b) => {
        // Every matched id has a count here (checked above); Infinity only backstops.
        const aCount = counts.get(a) ?? Number.POSITIVE_INFINITY;
        const bCount = counts.get(b) ?? Number.POSITIVE_INFINITY;
        return aCount - bCount || a - b;
      })[0];
      return {
        id: chosen,
        note: `${label} ambiguous: ${shown}${extra} - chose ${provider.names.get(chosen) ?? `#${chosen}`} (fewest games)`,
      };
    }
    return { id: null, note: `${label} ambiguous: ${shown}${extra}` };
  }
  return { id: [...ids][0], note: null };
}

export interface CatalogMatchResult {
  // Resolved id per provider. null = considered and unmatched; undefined = provider not part of this sync.
  igdb?: number | null;
  ss?: number | null;
  rawg?: number | null;
  // Human note explaining anything less than a clean match; null when everything matched.
  note: string | null;
}

/**
 * Match one dat platform against the provider indexes. Pure - the sync loops it over the platform table.
 * Catalog platforms match through their curated candidate names; everything else (the manual pc platform, TOSEC computer dats, renamed dat variants)
 * falls back to candidates derived from the dat header name (catalogNames.ts) - no static ids exist for those slugs,
 * so the live name match is their only resolution path and a miss simply leaves them unconstrained.
 * The note also records disagreements with the static catalog ("changed from N") so a live correction is visible in the sync report.
**/
function matchProviderIdsForSlug(
  platformSlug: string,
  platformName: string,
  indexes: ProviderIndexes,
): CatalogMatchResult {
  const entry = CONSOLE_BY_SLUG.get(platformSlug);
  const candidates = entry ? candidateNames(entry) : datNameCandidates(platformName);
  if (candidates.length === 0) {
    // Not a catalog console and the dat name is pure metadata - no provider ids, lookups stay unconstrained.
    return { note: "not in the console catalog" };
  }
  const result: CatalogMatchResult = { note: null };
  const notes: string[] = [];

  /**
   * Resolve one provider against the live index. The hand-verified static id is a candidate of last resort:
   * when name matching finds nothing but the static id IS present in the live list (verified via the index's id set),
   * it is stored as the synced value - the live list simply names the platform differently than any candidate
   * ("Turbografx-16/PC Engine CD" vs the catalog's "PC Engine CD / TurboGrafx CD").
   * Only a static id that vanished from the live list too produces the "not found" note, which then really means stale.
  **/
  const resolveProvider = (
    live: { id: number | null; note: string | null },
    provider: ProviderIndex,
    staticId: number | null,
    label: string,
  ): number | null => {
    if (live.note) {
      // Ambiguous candidates: keep the note for visibility, but a verified static id still beats null.
      notes.push(live.note);
      return staticId != null && provider.names.has(staticId) ? staticId : null;
    }
    if (live.id != null) {
      if (staticId != null && staticId !== live.id) {
        notes.push(`${label} changed from ${staticId}`);
      }
      return live.id;
    }
    if (staticId != null) {
      if (provider.names.has(staticId)) return staticId;
      notes.push(`${label} not found in live list (static id ${staticId} kept)`);
    }
    return null;
  };

  if (indexes.igdb) {
    const live = matchProvider(candidates, indexes.igdb, "IGDB");
    result.igdb = resolveProvider(live, indexes.igdb, IGDB_IDS[platformSlug] ?? null, "IGDB");
  }
  if (indexes.ss) {
    const live = matchProvider(candidates, indexes.ss, "ScreenScraper");
    result.ss = resolveProvider(live, indexes.ss, SS_IDS[platformSlug] ?? null, "ScreenScraper");
  }
  if (indexes.rawg) {
    /**
     * The static catalog stores RAWG name candidates, not ids, so there is no "changed from"/verified-static comparison.
     * Ambiguities resolve to the fewest-games entry instead of failing (region splits like Genesis/Mega Drive).
    **/
    const live = matchProvider(candidates, indexes.rawg, "RAWG", true);
    result.rawg = live.id;
    if (live.note) notes.push(live.note);
    else if (live.id == null && RAWG_NAMES[platformSlug]) {
      notes.push("RAWG not found in live list (static name candidates kept)");
    }
  }
  if (notes.length > 0) result.note = notes.join("; ");
  /**
   * A non-catalog platform whose dat-name candidates matched nothing anywhere: record it so the sync report shows why the platform still searches unconstrained
   * (a catalog platform matching nothing keeps silence - its static fallback already covers routing).
  **/
  if (
    entry == null &&
    result.note == null &&
    (result.igdb ?? null) == null &&
    (result.ss ?? null) == null &&
    (result.rawg ?? null) == null
  ) {
    result.note = "not in the console catalog; no live provider name matched the dat name";
  }
  return result;
}

export interface CatalogProviderOutcome {
  status: "ok" | "skipped" | "error";
  // Platforms/systems fetched from the provider (status "ok" only).
  fetched?: number;
  // Why a configured provider failed (status "error" only).
  error?: string;
}

export interface CatalogPlatformRow {
  slug: string;
  name: string;
  igdbId: number | null;
  ssId: number | null;
  rawgId: number | null;
  note: string | null;
}

export interface CatalogSyncReport {
  syncedAt: string;
  providers: {
    igdb: CatalogProviderOutcome;
    ss: CatalogProviderOutcome;
    rawg: CatalogProviderOutcome;
  };
  platforms: CatalogPlatformRow[];
  updatedPlatforms: number;
}

/**
 * Fetch every configured provider's platform list and resolve library platforms against them.
 * Providers run in parallel; each failure is reported per provider and simply leaves that provider's ids untouched (the static catalog keeps covering them).
 * When no provider answered, nothing is written - stamping catalogSyncedAt would make stale-detection believe a sync happened.
**/
export async function syncProviderCatalog(prisma: Db): Promise<CatalogSyncReport> {
  const [igdbOn, ssOn, rawgOn] = await Promise.all([
    isIgdbConfigured(),
    isScreenscraperDevConfigured(),
    isRawgConfigured(),
  ]);
  const providers: CatalogSyncReport["providers"] = {
    igdb: igdbOn ? { status: "error" } : { status: "skipped" },
    ss: ssOn ? { status: "error" } : { status: "skipped" },
    rawg: rawgOn ? { status: "error" } : { status: "skipped" },
  };
  const lists: ProviderListSet = {};
  await Promise.all([
    igdbOn
      ? fetchIgdbPlatforms().then(
        (list) => {
          lists.igdb = list;
          providers.igdb = { status: "ok", fetched: list.length };
        },
        (err) => {
          providers.igdb = { status: "error", error: errMessage(err) };
        },
      )
      : null,
    ssOn
      ? fetchSsSystemList().then(
        (list) => {
          lists.ss = list;
          providers.ss = { status: "ok", fetched: list.length };
        },
        (err) => {
          providers.ss = { status: "error", error: errMessage(err) };
        },
      )
      : null,
    rawgOn
      ? fetchRawgPlatformList().then(
        (list) => {
          lists.rawg = list;
          providers.rawg = { status: "ok", fetched: list.length };
        },
        (err) => {
          providers.rawg = { status: "error", error: errMessage(err) };
        },
      )
      : null,
  ]);

  const anyOk = Object.values(providers).some((p) => p.status === "ok");
  const platforms = await prisma.platform.findMany({
    select: {
      slug: true,
      name: true,
      igdbId: true,
      ssId: true,
      rawgId: true,
      // Needed by the changed check below: a match that became clean must be able to clear a stale note.
      catalogNote: true,
      catalogSyncedAt: true,
    },
    orderBy: { slug: "asc" },
  });
  const indexes = buildProviderIndexes(lists);
  const syncedAt = new Date();
  const rows: CatalogPlatformRow[] = [];
  let updated = 0;
  for (const platform of platforms) {
    const match = matchProviderIdsForSlug(platform.slug, platform.name, indexes);
    // Providers that did not answer keep their stored id; answered ones replace it (null = genuinely unmatched).
    const row: CatalogPlatformRow = {
      slug: platform.slug,
      name: platform.name,
      igdbId: match.igdb !== undefined ? match.igdb : platform.igdbId,
      ssId: match.ss !== undefined ? match.ss : platform.ssId,
      rawgId: match.rawg !== undefined ? match.rawg : platform.rawgId,
      note: match.note,
    };
    rows.push(row);
    if (!anyOk) continue;
    const changed =
      row.igdbId !== platform.igdbId ||
      row.ssId !== platform.ssId ||
      row.rawgId !== platform.rawgId ||
      row.note !== platform.catalogNote ||
      platform.catalogSyncedAt == null;
    if (!changed) continue;
    await prisma.platform.update({
      where: { slug: platform.slug },
      data: {
        igdbId: row.igdbId,
        ssId: row.ssId,
        rawgId: row.rawgId,
        catalogNote: row.note,
        catalogSyncedAt: syncedAt,
      },
    });
    updated += 1;
  }
  if (anyOk && updated === 0) {
    /**
     * Every platform matched its stored row, so the loop wrote nothing - but stale-detection (ensureCatalogFresh/catalogStatus)
     * keys off the newest catalogSyncedAt with a 7-day window, so an unchanged catalog must still be stamped as verified or every fetch run re-syncs it.
    **/
    await prisma.platform.updateMany({ data: { catalogSyncedAt: syncedAt } });
  }
  if (anyOk) invalidatePlatformAvailability();
  return {
    syncedAt: syncedAt.toISOString(),
    providers,
    platforms: rows,
    updatedPlatforms: updated,
  };
}

export interface PlatformProviderIds {
  igdb: number | null;
  ss: number | null;
  rawg: number | null;
}

/**
 * slug → resolved ids, cached with a short TTL: the DB read is cheap, and a rebuild also retries any provider that was unreachable when the map was built
 * (a failed RAWG index read resolves to null - without the TTL, one network blip would bench RAWG until a restart).
**/
let availabilityCache: Map<string, PlatformProviderIds> | null = null;
let availabilityCacheAt = 0;
const AVAILABILITY_TTL_MS = 5 * 60_000;

function invalidatePlatformAvailability(): void {
  availabilityCache = null;
  availabilityCacheAt = 0;
}

/**
 * Provider ids per platform as the router uses them: the synced DB value first, the static catalog's as fallback.
 * RAWG's static "id" is name-based, so unsynced platforms resolve theirs against RAWG's live index here (one cached platform-list fetch per process)
 * - after this, every available source carries a concrete id and strict routing is uniform.
 * A failing RAWG index read resolves to null instead of throwing: the status poll and pending scans run through here,
 * and an unreachable provider must degrade to "RAWG unavailable this scan", not a 500 (the TTL above retries it on the next rebuild).
**/
export async function platformProviderIds(prisma: Db): Promise<Map<string, PlatformProviderIds>> {
  if (availabilityCache && Date.now() - availabilityCacheAt < AVAILABILITY_TTL_MS) {
    return availabilityCache;
  }
  const rows = await prisma.platform.findMany({
    select: { slug: true, igdbId: true, ssId: true, rawgId: true },
  });
  /**
   * Every platform of a rebuild shares one platform-index fetch, and the resolvers run concurrently, so the rejection lands in every resolver's catch at once - only the first logs,
   * and the flag keeps any later resolver from re-attempting a fetch that already failed this rebuild.
  **/
  let rawgIndexUnavailable = false;
  const resolveRawg = async (slug: string, synced: number | null) => {
    if (synced != null || !RAWG_NAMES[slug]) return synced;
    if (rawgIndexUnavailable) return null;
    try {
      return await rawgPlatformIdFor(slug);
    } catch (err) {
      if (!rawgIndexUnavailable) {
        rawgIndexUnavailable = true;
        console.warn(
          "RAWG platform index unavailable - treating RAWG as unmapped this scan",
          err,
        );
      }
      return null;
    }
  };
  const entries = await Promise.all(
    rows.map(async (row) => {
      const ids: PlatformProviderIds = {
        igdb: row.igdbId ?? IGDB_IDS[row.slug] ?? null,
        ss: row.ssId ?? SS_IDS[row.slug] ?? null,
        rawg: await resolveRawg(row.slug, row.rawgId),
      };
      return [row.slug, ids] as const;
    }),
  );
  availabilityCache = new Map(entries);
  availabilityCacheAt = Date.now();
  return availabilityCache;
}

/**
 * Strict per-platform source list for the fetch router: only the providers the platform maps to, intersected with the currently configured ones.
 * A platform with no mapping at all (the manual pc platform, unrecognized dats) returns every configured source instead - those lookups stay unconstrained.
 * The result can be empty (a console whose only mapped provider is unconfigured); such titles park on the bus until the provider is configured.
**/
export function availableSources(
  slug: string,
  ids: Map<string, PlatformProviderIds>,
  configured: SourceKey[],
): SourceKey[] {
  const entry = ids.get(slug);
  if (!entry || (entry.igdb == null && entry.ss == null && entry.rawg == null)) {
    return [...configured];
  }
  return configured.filter((source) =>
    source === "igdb"
      ? entry.igdb != null
      : source === "ss"
        ? entry.ss != null
        : entry.rawg != null,
  );
}

export interface CatalogStatus {
  // Newest catalogSyncedAt across platforms; null when no sync has ever written mappings.
  syncedAt: string | null;
  total: number;
  // Platforms with a resolved id per provider (synced value, else static fallback) - what the router can use.
  mapped: { igdb: number; ss: number; rawg: number };
}

// Summary for the status panel and GET /api/catalog: how many platforms each provider covers.
export async function catalogStatus(prisma: Db): Promise<CatalogStatus> {
  const [newestRow, ids] = await Promise.all([
    // One row instead of every platform row - the same newest-sync pattern as ensureCatalogFresh.
    prisma.platform.findFirst({
      orderBy: { catalogSyncedAt: "desc" },
      select: { catalogSyncedAt: true },
    }),
    platformProviderIds(prisma),
  ]);
  const newest = newestRow?.catalogSyncedAt ?? null;
  let igdb = 0;
  let ss = 0;
  let rawg = 0;
  for (const platformIds of ids.values()) {
    if (platformIds.igdb != null) igdb += 1;
    if (platformIds.ss != null) ss += 1;
    if (platformIds.rawg != null) rawg += 1;
  }
  return {
    syncedAt: newest ? newest.toISOString() : null,
    total: ids.size,
    mapped: { igdb, ss, rawg },
  };
}

// A stored catalog older than this triggers a best-effort re-sync at the start of a fetch run.
const CATALOG_STALE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Re-sync the provider catalog when it is missing or stale (provider lists gain platforms over time - yesterday's unmatched console may resolve today),
 * or when any platform has never been synced at all (a freshly imported dat must not wait out the 7-day window for its first mapping).
 * Best-effort by design: any failure logs and the run continues on the stored/static mappings.
**/
export async function ensureCatalogFresh(prisma: Db): Promise<void> {
  try {
    const [newest, neverSynced] = await Promise.all([
      prisma.platform.findFirst({
        orderBy: { catalogSyncedAt: "desc" },
        select: { catalogSyncedAt: true },
      }),
      prisma.platform.count({ where: { catalogSyncedAt: null } }),
    ]);
    if (
      neverSynced === 0 &&
      newest?.catalogSyncedAt &&
      Date.now() - newest.catalogSyncedAt.getTime() < CATALOG_STALE_MS
    ) {
      return;
    }
    await syncProviderCatalog(prisma);
  } catch (err) {
    console.warn(
      "Provider catalog auto-sync failed - continuing with stored/static mappings",
      err,
    );
  }
}
