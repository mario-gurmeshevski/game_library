/**
 * RAWG (https://rawg.io) game data source - third in the chain after IGDB and ScreenScraper miss. Free key at https://rawg.io/apidocs (register, then copy the key onto the Settings page).
 * The free plan allows ~20,000 requests per month with an undocumented-but-real throttle of roughly 1,000 requests per hour, so this client paces one request per ~3.7s.
 * There is deliberately no client-side monthly counter: the API exposes no remaining-allowance value, and keys can be swapped on the Settings page
 * (or several deployments can share different keys), so any local count is a guess that outlives the key it was counting for.
 * RAWG's own 429 is the authoritative quota signal and surfaces as ProviderBusyError - the fetch router benches RAWG for the advertised delay and
 * sends titles to their other available providers instead of halting the run.
 *
 * Platform ids are NOT hardcoded: RAWG's public id table isn't documented anywhere official,
 * so the platform list is fetched once per process and ids  resolved by matching platform names/slugs against the candidate table below.
 * When several RAWG platforms match one console's candidates (RAWG splits consoles across region-named entries - "Sega Genesis" and "Sega Mega Drive" both exist),
 * the entry with the fewest games wins: the smaller listing is the one that search should be constrained to.
 * Slugs with no candidate match (MSX, arcade, …) search unconstrained, exactly like the IGDB client treats unknown platforms.
**/

import { mapRawgGenres } from "../genres/genres";
import { RAWG_NAMES } from "./consoleCatalog";
import { rawgGate } from "./providerGates";
import { ProviderBusyError, retryAfterMsFromHeader } from "./rateGate";
import { resolveCredentials, runCredentialTest } from "../settings";
import { cleanDescription } from "./description";
import { bestTitleMatch } from "./titleMatch";

const PLATFORMS_URL = "https://api.rawg.io/api/platforms";
const GAMES_URL = "https://api.rawg.io/api/games";
const RAWG_TIMEOUT_MS = 30_000;
// 20 pages of 250 (5,000 platforms) is a sanity bound against a misbehaving cursor, ~50x the real list size.
const RAWG_PLATFORM_MAX_PAGES = 20;
const throttle = rawgGate;

/**
 * Platform name candidates keyed by dat platform slug, derived from the central console catalog (src/lib/providers/consoleCatalog.ts).
 * RAWG only carries modern platforms - most retro catalog entries have no `rawg` field, and those slugs (MSX, arcade, ...) search unconstrained,
 * exactly like the IGDB client treats unknown platforms.
**/

export async function isRawgConfigured(): Promise<boolean> {
  return Boolean(await rawgApiKey());
}

async function rawgApiKey(): Promise<string | null> {
  const values = await resolveCredentials(["RAWG_API_KEY"]);
  return values.RAWG_API_KEY || null;
}

interface RawgPlatform {
  id: number;
  name: string;
  slug?: string;
  /// How many games RAWG lists for the platform - the ambiguity tie-breaker below.
  games_count?: number;
}

export interface RawgPlatformEntry {
  id: number;
  name: string;
  slug: string | null;
  /// RAWG's games_count for the platform; null when the response omitted it.
  gamesCount: number | null;
}

/**
 * Platform list cache - resolved once per process (one or two requests). The search path's name/slug index derives from it;
 * the catalog sync calls fetchRawgPlatformList directly because it wants live data, not a possibly stale page.
**/
let platformCache: Promise<RawgPlatformEntry[]> | null = null;

function cachedRawgPlatformList(): Promise<RawgPlatformEntry[]> {
  platformCache ??= fetchRawgPlatformList().catch((err) => {
    platformCache = null; // a failed fetch must not poison the cache
    throw err;
  });
  return platformCache;
}

/**
 * RAWG's full platform list, one page of 250 at a time following the response's `next` cursor (RAWG paginates by opaque URL, not page numbers).
 * Shared by the search-path index and the catalog sync.
**/
export async function fetchRawgPlatformList(): Promise<RawgPlatformEntry[]> {
  const key = await rawgApiKey();
  if (!key) return [];
  const out: RawgPlatformEntry[] = [];
  let url: string | null =
    `${PLATFORMS_URL}?key=${encodeURIComponent(key)}&page_size=250`;
  for (let page = 0; page < RAWG_PLATFORM_MAX_PAGES && url; page += 1) {
    await throttle();
    const res = await fetch(url, {
      signal: AbortSignal.timeout(RAWG_TIMEOUT_MS),
    });
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? " - check the API key on the Settings page"
          : "";
      throw new Error(
        `RAWG request failed: ${res.status} (fetching platform list)${hint}`,
      );
    }
    const data = (await res.json()) as {
      next: string | null;
      results: RawgPlatform[];
    };
    for (const p of data.results ?? []) {
      out.push({
        id: p.id,
        name: p.name,
        slug: p.slug ?? null,
        gamesCount: p.games_count ?? null,
      });
    }
    url = data.next;
  }
  return out;
}

/**
 * Name/slug (lowercased) → entry index over the cached platform list, rebuilt only when the list refetches.
 * Carries the whole entry (not just the id) so the ambiguity pick below can see games_count.
**/
let platformIndexCache: Promise<Map<string, RawgPlatformEntry>> | null = null;

async function fetchPlatformIndex(): Promise<Map<string, RawgPlatformEntry>> {
  const index = new Map<string, RawgPlatformEntry>();
  for (const p of await cachedRawgPlatformList()) {
    index.set(p.name.toLowerCase(), p);
    if (p.slug) index.set(p.slug.toLowerCase(), p);
  }
  return index;
}

/**
 * Resolve the RAWG platform id for a dat platform slug via the catalog's name candidates against the live platform index.
 * Exported for providerCatalog.ts, whose availability map needs concrete ids for every platform the router may send here.
 * Candidates matching several distinct RAWG platforms (region splits like "Sega Genesis" / "Sega Mega Drive")
 * resolve to the entry with the fewest games - the deliberate pick over failing the console as ambiguous, which would leave it searching RAWG unconstrained.
 * Entries without a games_count lose to any counted one; ties break to the lowest id. Returns null for unmapped slugs or when RAWG is not configured.
**/
export async function rawgPlatformIdFor(
  platformSlug: string,
): Promise<number | null> {
  const candidates = RAWG_NAMES[platformSlug];
  if (!candidates) return null;
  const key = await rawgApiKey();
  if (!key) return null;
  platformIndexCache ??= fetchPlatformIndex().catch((err) => {
    platformIndexCache = null; // a failed index build must not poison the cache
    throw err;
  });
  const index = await platformIndexCache;
  const hits = new Map<number, RawgPlatformEntry>();
  for (const candidate of candidates) {
    const entry = index.get(candidate.toLowerCase());
    if (entry) hits.set(entry.id, entry);
  }
  if (hits.size === 0) return null;
  if (hits.size === 1) return [...hits.keys()][0];
  return [...hits.values()].sort((a, b) => {
    const aCount = a.gamesCount ?? Number.POSITIVE_INFINITY;
    const bCount = b.gamesCount ?? Number.POSITIVE_INFINITY;
    return aCount - bCount || a.id - b.id;
  })[0].id;
}

interface RawgMatch {
  name: string;
  slugs: string[];
  releaseDate: string | null;
  /// Community rating normalized to 0-100 (RAWG's 0-5 score x20); null when nobody voted (RAWG reports 0.0 for unrated).
  rating: number | null;
  /**
   * Plain-text description from the detail endpoint ("description_raw" - the "description" field is HTML).
   * Null when no detail fetch happened (caller did not want one) or RAWG has no text.
  **/
  description: string | null;
}

interface RawgGame {
  id?: number;
  name?: string;
  genres?: { slug?: string; name?: string }[];
  // "YYYY-MM-DD" or null when unknown.
  released?: string | null;
  /// RAWG community rating, 0-5 (player votes - NOT Metacritic).
  rating?: number | null;
}

// Keep the ISO date (or a leading YYYY[-MM] prefix); null when absent.
function normalizeRawgDate(released: string | null | undefined): string | null {
  if (!released) return null;
  return released.match(/^\d{4}(-\d{2})?(-\d{2})?/)?.[0] ?? null;
}

// RAWG's 0-5 community score on the stored 0-100 scale; 0.0 is RAWG's "no votes yet", not a real rating.
function normalizeRawgRating(rating: number | null | undefined): number | null {
  if (rating == null || !Number.isFinite(rating) || rating <= 0) return null;
  return Math.round(Math.min(rating, 5) * 20);
}

// Plain-text description off the detail endpoint. RAWG's "description" field is HTML ("description_raw" is not), so only the raw variant is read here.
function rawgDescription(detail: { description_raw?: string | null }): string | null {
  return cleanDescription(detail.description_raw);
}

/**
 * Shared error policy of the game-data endpoints (search + detail fetch): 429 benches RAWG via ProviderBusyError so the fetch router can route around it,
 * 401/403 point at the Settings key. The platform-list fetch deliberately keeps its simpler throw instead - it runs from the catalog sync, where busy-routing does not apply.
**/
function assertRawgOk(res: Response): void {
  if (res.ok) return;
  if (res.status === 429) {
    throw new ProviderBusyError(
      `RAWG request failed: 429 (rate limited - routing around RAWG until it recovers)`,
      retryAfterMsFromHeader(res.headers.get("retry-after")),
    );
  }
  const hint =
    res.status === 401 || res.status === 403
      ? " (check the API key on the Settings page)"
      : "";
  throw new Error(`RAWG request failed: ${res.status}${hint}`);
}

// One /games/{id} detail fetch for the matched game's "description_raw"; throws on transport/auth/quota errors like the search does.
async function rawgDescriptionFetch(
  id: number,
  key: string,
): Promise<string | null> {
  await throttle();
  const res = await fetch(`${GAMES_URL}/${id}?key=${encodeURIComponent(key)}`, {
    signal: AbortSignal.timeout(RAWG_TIMEOUT_MS),
  });
  assertRawgOk(res);
  return rawgDescription((await res.json()) as { description_raw?: string | null });
}

// One /games search; throws on transport/auth/quota errors.
async function rawgSearch(
  title: string,
  key: string,
  platformId: number | null,
): Promise<RawgGame[]> {
  await throttle();
  const params = new URLSearchParams({
    key,
    search: title,
    // A match can only be picked from what the search returns, so keep the list deep enough to survive noisy rankings.
    page_size: "10",
    ...(platformId != null ? { platforms: String(platformId) } : {}),
  });
  const res = await fetch(`${GAMES_URL}?${params}`, {
    signal: AbortSignal.timeout(RAWG_TIMEOUT_MS),
  });
  assertRawgOk(res);
  return (JSON.parse(await res.text()) as { results?: RawgGame[] }).results ?? [];
}

// Raw candidate list for a title: the platform-constrained-then-unconstrained queries searchRawgGame selects from. A null/absent platformId searches unconstrained right away.
async function searchRawgCandidates(
  title: string,
  platformId: number | null = null,
): Promise<RawgGame[]> {
  const key = await rawgApiKey();
  if (!key) return [];
  let results = await rawgSearch(title, key, platformId);
  if (results.length === 0 && platformId != null) {
    results = await rawgSearch(title, key, null);
  }
  return results;
}

/**
 * Search RAWG for a title and return the best match with mapped genre slugs.
 * The platform id comes from the caller's resolved platform mapping (providerCatalog): when one is present the first attempt constrains results to it,
 * and an empty constrained result retries unconstrained. A null/absent id (platforms no provider maps to) searches unconstrained right away.
 * Candidates are picked with bestTitleMatch (full query-token coverage, then token similarity) - RAWG's own ranking is relevance-based and
 * its first result is not always the same game as the query, which would poison genres and release date.
 * `wantsDescription` spends one extra throttled detail request on the accepted match to fetch its plain-text "description_raw"
 * (the search endpoint carries no description text) - only worth paying when the entry still needs one.
**/
export async function searchRawgGame(
  title: string,
  options: { wantsDescription?: boolean; platformId?: number | null } = {},
): Promise<RawgMatch | null> {
  const platformId = options.platformId ?? null;
  const results = await searchRawgCandidates(title, platformId);
  const game = bestTitleMatch(title, results, (result) => result.name ?? "");
  if (!game) return null;
  const key = await rawgApiKey();
  const description =
    options.wantsDescription && game.id != null && key
      ? await rawgDescriptionFetch(game.id, key)
      : null;
  return {
    name: game.name ?? title,
    slugs: mapRawgGenres(game.genres ?? []),
    releaseDate: normalizeRawgDate(game.released),
    rating: normalizeRawgRating(game.rating),
    description,
  };
}

// One-off key check for the Settings page's test button.
export async function testRawgKey(
  key: string,
): Promise<{ ok: boolean; error?: string }> {
  return runCredentialTest(async () => {
    const res = await fetch(
      `${PLATFORMS_URL}?key=${encodeURIComponent(key)}&page_size=1`,
      {
        signal: AbortSignal.timeout(RAWG_TIMEOUT_MS),
      },
    );
    if (res.ok) return;
    const hint =
      res.status === 401 || res.status === 403 ? " (check the API key)" : "";
    throw new Error(`RAWG rejected the request: ${res.status}${hint}`);
  });
}
