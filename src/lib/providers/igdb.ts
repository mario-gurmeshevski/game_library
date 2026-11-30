/**
 * Minimal IGDB (Internet Game Database) client used for genre lookups.
 *
 * IGDB is free but needs a Twitch developer app: create one at https://dev.twitch.tv/console (2FA required) and add the client id / secret on the Settings page.
 * Credentials are resolved per request, so Settings changes apply without a restart.
 * Lookups run at most 4 per second (the IGDB limit) and results are cached in the GenreLookup table, so the API is only touched for titles that have never been looked up before.
**/

import { ProviderBusyError, retryAfterMsFromHeader } from "./rateGate";
import { igdbGate } from "./providerGates";
import { IGDB_IDS } from "./consoleCatalog";
import { resolveCredentials, runCredentialTest } from "../settings";
import { cleanDescription } from "./description";
import { bestTitleMatch } from "./titleMatch";

const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const GAMES_URL = "https://api.igdb.com/v4/games";
const PLATFORMS_URL = "https://api.igdb.com/v4/platforms";

// Individual requests occasionally hang far beyond the usual sub-second latency; a generous abort keeps those from failing the lookup.
const IGDB_TIMEOUT_MS = 30_000;

/**
 * IGDB platform ids keyed by dat platform slug, derived from the central console catalog (src/lib/providers/consoleCatalog.ts) -
 * ids there are verified against the live POST /v4/platforms list (note SNES is 19, not 52 - 52 is Arcade).
 * Consoles with no IGDB platform (Sega Naomi) are absent and search unconstrained.
**/
export function igdbPlatformIdFor(platformSlug: string): number | null {
  return IGDB_IDS[platformSlug] ?? null;
}

// Release date as "YYYY-MM-DD" (UTC), from the unix-seconds timestamp.
export function igdbReleaseDate(game: IgdbGame): string | null {
  const ts = game.first_release_date;
  if (ts == null || !Number.isFinite(ts)) return null;
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

async function igdbCredentials(): Promise<{
  clientId: string;
  clientSecret: string;
}> {
  const values = await resolveCredentials([
    "IGDB_CLIENT_ID",
    "IGDB_CLIENT_SECRET",
  ]);
  return {
    clientId: values.IGDB_CLIENT_ID,
    clientSecret: values.IGDB_CLIENT_SECRET,
  };
}

export async function isIgdbConfigured(): Promise<boolean> {
  const { clientId, clientSecret } = await igdbCredentials();
  return Boolean(clientId && clientSecret);
}

// Keyed by client id: saving different credentials mints a fresh token instead of 401-ing until restart.
let tokenCache: { token: string; expiresAt: number; clientId: string } | null =
  null;
/**
 * Single-flight for concurrent mints: the genre pipeline and bulk match run 8 workers each, so a cold cache (or a mid-run 401 invalidation)
 * would otherwise fire one token POST per worker at the rate-limited Twitch endpoint.
 * Keyed by client id so a credential change mid-mint can't hand out the previous client's token.
**/
let tokenMint: { clientId: string; promise: Promise<string> } | null = null;

/**
 * POST the Twitch client-credentials token request shared by the lookup pipeline and the Settings test button.
 * Throws with the status (plus a hint for the usual bad-credentials 400) on failure; returns the token payload.
**/
async function requestTwitchToken(
  clientId: string,
  clientSecret: string,
): Promise<{ access_token: string; expires_in: number }> {
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials",
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    body: params,
    signal: AbortSignal.timeout(IGDB_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = (await res.text()).trim().slice(0, 200);
    const hint =
      res.status === 400
        ? " (check the client id / secret on the Settings page)"
        : "";
    /**
     * Phrased like the games-endpoint errors on purpose: isTransientError matches "request failed: <status>" to decide whether withTransientRetry retries,
     * so a Twitch 5xx/429 here must not be reported as a permanent auth failure.
    **/
    throw new Error(
      `IGDB request failed: ${res.status}${hint}${detail ? `: ${detail}` : ""}`,
    );
  }
  return (await res.json()) as {
    access_token: string;
    expires_in: number;
  };
}

async function getAccessToken(): Promise<{ token: string; clientId: string }> {
  const { clientId, clientSecret } = await igdbCredentials();
  if (
    tokenCache &&
    tokenCache.clientId === clientId &&
    tokenCache.expiresAt > Date.now() + 60_000
  ) {
    return { token: tokenCache.token, clientId };
  }
  if (!tokenMint || tokenMint.clientId !== clientId) {
    const mintPromise = requestTwitchToken(clientId, clientSecret)
      .then((data) => {
        tokenCache = {
          token: data.access_token,
          expiresAt: Date.now() + data.expires_in * 1000,
          clientId,
        };
        return data.access_token;
      })
      .finally(() => {
        // Only clear while the record is still ours - a newer mint for different credentials may have replaced it.
        if (tokenMint?.promise === mintPromise) tokenMint = null;
      });
    tokenMint = { clientId, promise: mintPromise };
  }
  return { token: await tokenMint.promise, clientId };
}

// One-off auth check for the Settings page's test button.
export async function testIgdbCredentials(
  clientId: string,
  clientSecret: string,
): Promise<{ ok: boolean; error?: string }> {
  return runCredentialTest(async () => {
    await requestTwitchToken(clientId, clientSecret);
  });
}

// The module-level gate lives in providerGates.ts so the provider router can read its backlog.
const throttle = igdbGate;

export interface IgdbGame {
  name: string;
  genres?: { slug?: string; name?: string }[] | null;
  themes?: { slug?: string }[] | null;
  multiplayer_modes?: {
    offlinemax?: number | null;
    offlinecoopmax?: number | null;
    onlinecoopmax?: number | null;
    onlinemax?: number | null;
  }[] | null;
  first_release_date?: number | null;
  summary?: string | null;
  /// IGDB community rating, 0-100 (player votes - NOT aggregated_rating, which blends critics).
  rating?: number | null;
}

// Max simultaneous players, offline first ("can be played with two controllers"). Online-only counts are a last resort.
export function igdbMaxPlayers(game: IgdbGame): number | null {
  const modes = game.multiplayer_modes ?? [];
  const offline = modes.map((m) =>
    Math.max(m.offlinemax ?? 0, m.offlinecoopmax ?? 0),
  );
  if (offline.some((n) => n > 0)) return Math.max(...offline);
  const online = modes.map((m) =>
    Math.max(m.onlinecoopmax ?? 0, m.onlinemax ?? 0),
  );
  if (online.some((n) => n > 0)) return Math.max(...online);
  return null;
}

// Summary for the Game.description column: IGDB text is usually single-paragraph but occasionally multi-line, and the AI prompt only needs clean prose.
export function igdbSummary(game: IgdbGame): string | null {
  return cleanDescription(game.summary);
}

// IGDB's 0-100 community rating, rounded and clamped; 0 means "no votes", not a real rating.
export function igdbRating(game: IgdbGame): number | null {
  const value = game.rating;
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(Math.min(value, 100));
}

/**
 * Only the fields the pipeline reads: canonical name, genre/theme mapping, player count, release date, summary, rating.
 * GenreLookup is the durable per-title cache, so there is no second cache layer to feed and nothing else gets requested.
**/
const GAME_FIELDS = [
  "name",
  "first_release_date",
  "genres.slug",
  "genres.name",
  "themes.slug",
  "multiplayer_modes.offlinemax",
  "multiplayer_modes.offlinecoopmax",
  "multiplayer_modes.onlinemax",
  "multiplayer_modes.onlinecoopmax",
  "summary",
  "rating",
].join(", ");

// Query an IGDB Apicalypse endpoint with a raw body; throws on transport/auth errors.
export async function igdbRequest(
  query: string,
  endpoint = GAMES_URL,
  retryWithFreshToken = true,
): Promise<IgdbGame[]> {
  await throttle();
  const { token, clientId } = await getAccessToken();
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Client-ID": clientId,
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
      Accept: "application/json",
    },
    body: query,
    signal: AbortSignal.timeout(IGDB_TIMEOUT_MS),
  });
  if (!res.ok) {
    /**
     * A cached token can be revoked server-side (rotated secret, app re-created) long before its recorded expiry,
     * drop it and retry once with a freshly fetched one instead of 401ing until restart.
    **/
    if (res.status === 401 && retryWithFreshToken && tokenCache) {
      tokenCache = null;
      return igdbRequest(query, endpoint, false);
    }
    if (res.status === 429) {
      throw new ProviderBusyError(
        `IGDB request failed: 429 (rate limited - routing around IGDB until it recovers)`,
        retryAfterMsFromHeader(res.headers.get("retry-after")),
      );
    }
    const hint = res.status === 401 ? " (invalid IGDB credentials?)" : "";
    throw new Error(`IGDB request failed: ${res.status}${hint}`);
  }
  const body = await res.text();
  return JSON.parse(body) as IgdbGame[];
}

function apicalypseEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Raw candidate list for a title: the queries searchIgdbGame selects from.
 * bestTitleMatch can only pick the real game if the search returned it, and
 * IGDB's fuzzy ranking can push that game several entries down for names with a leading article ("a way out")- so fetch a deep result list.
 * IGDB's fulltext search returns zero rows for long dat subtitles even when the game exists ("cosmic fantasy 2 bouken shounen ban"),
 * so the constrained attempts retry once with the last word dropped - the same trick the ScreenScraper client uses for its prefix-style search.
**/
async function searchIgdbCandidates(
  title: string,
  igdbPlatformId: number | null,
): Promise<IgdbGame[]> {
  const attempts: string[] = [title];
  const lastSpace = title.lastIndexOf(" ");
  if (lastSpace > 0) attempts.push(title.slice(0, lastSpace));

  // Platform-constrained attempts first: a match from the right platform beats a broader one.
  if (igdbPlatformId != null) {
    for (const attempt of attempts) {
      const results = await igdbRequest(
        `search "${apicalypseEscape(attempt)}"; fields ${GAME_FIELDS}; limit 10; where platforms = (${igdbPlatformId});`,
      );
      if (results.length > 0) return results;
    }
  }
  // Unconstrained fallback: the full title always; the truncated form only when there is no platform to constrain by (with a platform, the constrained attempts above already covered it).
  const unconstrained = igdbPlatformId != null ? [attempts[0]] : attempts;
  for (const attempt of unconstrained) {
    const results = await igdbRequest(
      `search "${apicalypseEscape(attempt)}"; fields ${GAME_FIELDS}; limit 10;`,
    );
    if (results.length > 0) return results;
  }
  return [];
}

/**
 * Search IGDB for a title and return the best match. When the platform is known the first attempts constrain results to it;
 * if that finds nothing the search retries without the constraint. Unknown platforms (no entry in IGDB_PLATFORM_IDS)
 *  search unconstrained right away - skipping the query entirely would cache a false "no match".
 * Candidates are picked with bestTitleMatch (full query-token coverage, then token similarity) - IGDB's fuzzy ranking alone is not trustworthy for dat-style names,
 * and a wrong match poisons genres, players, release date and description at once.
**/
export async function searchIgdbGame(
  title: string,
  igdbPlatformId: number | null,
): Promise<IgdbGame | null> {
  const results = await searchIgdbCandidates(title, igdbPlatformId);
  return bestTitleMatch(title, results, (result) => result.name ?? "");
}

export interface IgdbPlatformEntry {
  id: number;
  name: string;
  slug?: string;
  abbreviation?: string | null;
}

// IGDB caps a single page at 500 results; 20 pages (10,000 platforms) is a sanity bound against a misbehaving cursor, ~50x the real list size.
const IGDB_PLATFORM_PAGE = 500;
const IGDB_PLATFORM_MAX_PAGES = 20;

/**
 * IGDB's full platform list (id, name, slug, abbreviation), used by the catalog sync to resolve live platform ids for every console.
 * Paginates with offset in 500-row pages (sorted by id so the offsets are stable) until a page comes back short - the list holds ~220 entries today,
 * but the loop keeps the sync correct if it ever crosses the page size.
**/
export async function fetchIgdbPlatforms(): Promise<IgdbPlatformEntry[]> {
  const out: IgdbPlatformEntry[] = [];
  for (let page = 0; page < IGDB_PLATFORM_MAX_PAGES; page += 1) {
    const rows = (await igdbRequest(
      `fields id, name, slug, abbreviation; limit ${IGDB_PLATFORM_PAGE}; offset ${page * IGDB_PLATFORM_PAGE}; sort id asc;`,
      PLATFORMS_URL,
    )) as unknown as IgdbPlatformEntry[];
    out.push(...rows);
    if (rows.length < IGDB_PLATFORM_PAGE) return out;
  }
  return out;
}
