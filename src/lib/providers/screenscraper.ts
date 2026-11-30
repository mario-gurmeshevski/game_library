/**
 * ScreenScraper fallback for genre lookups.
 *
 * ScreenScraper (https://www.screenscraper.fr) is a free, community-run (Creative Commons)
 * database focused on retro games - exactly the titles IGDB tends to miss (Japanese and pre-2000 releases).
 * When an IGDB lookup comes back empty, the title gets one ScreenScraper query here; results feed the same GenreLookup cache, so each title is queried at most once.
 *
 * Needs FOUR credentials: SCREENSCRAPER_USER / SCREENSCRAPER_PASSWORD (free account) and SCREENSCRAPER_DEVID / SCREENSCRAPER_DEV_PASSWORD
 * (developer registration - the API rejects requests without them even when the user credentials are valid).
 * Add them on the Settings page; register at https://www.screenscraper.fr/membreinscription.php and request developer credentials from their team.
 *
 * Quotas are per-account (ssuserInfos.php reports maxthreads, maxrequestspermin/day and today's usage) and the API expects clients to enforce them:
 * request starts are spaced to 80% of the account's per-minute allowance (clamped to 250ms-1.2s; 1.2s is the pre-quota default)
 * and concurrency is capped to maxthreads (genreFetch's worker depth). HTTP 429/430/431 (rate/daily/KO limits) and plain-text "maximum threads" answers become ProviderBusyError,
 * so the fetch router benches ScreenScraper for the advertised delay and sends titles to their other providers instead of halting the run.
 *
 * The primary lookup is jeuInfos.php - the indexed rom endpoint every frontend scraper (EmulationStation, Skraper) uses:
 * the dat entry's own rom identity (file name, byte size, checksums) pins the game in one ~1s request.
 * The fuzzy jeuRecherche.php search is only the fallback for titles whose rom facts miss.
**/

import { isGenreSlug, normalizeGenreText, sortGenreSlugs } from "../genres/genres";
import { SS_GENRES } from "../genres/genrePool";
import { ssGate } from "./providerGates";
import {
  ProviderBusyError,
  retryAfterMsFromHeader,
} from "./rateGate";
import { resolveCredentials, runCredentialTest } from "../settings";
import { cleanDescription } from "./description";
import { bestTitleMatch } from "./titleMatch";
import { orderSsCandidates, ssReleaseDateOf, type SsMatchContext } from "./ssScoring";
import { parseSsUserQuota, ssPacingIntervalMs, type SsUserQuota } from "./ssQuota";

const SEARCH_URL = "https://www.screenscraper.fr/api2/jeuRecherche.php";
const INFOS_URL = "https://www.screenscraper.fr/api2/jeuInfos.php";
const SYSTEMS_URL = "https://www.screenscraper.fr/api2/systemesListe.php";
const USER_URL = "https://www.screenscraper.fr/api2/ssuserInfos.php";
const SOFT_NAME = "gamelist";

/**
 * The community-run API has uneven latency under load; jeuInfos and system-scoped jeuRecherche both answer in ~1-2s,
 * so this only needs to cover slow-but-successful moments - while staying short enough that a wedged call cannot hold a worker (and a gate slot)
 * for minutes and stall the whole ScreenScraper pipeline behind it.
**/
const SS_TIMEOUT_MS = 30_000;

// Exported so callers of testScreenscraperCredentials (the /api/settings/test route) can name the shape instead of reconstructing it structurally.
export interface SsCredentials {
  ssid: string;
  sspassword: string;
  devid: string;
  devpassword: string;
}

// Values come from the Settings page storage; all four must be non-empty.
async function ssCredentials(): Promise<SsCredentials | null> {
  const values = await resolveCredentials([
    "SCREENSCRAPER_USER",
    "SCREENSCRAPER_PASSWORD",
    "SCREENSCRAPER_DEVID",
    "SCREENSCRAPER_DEV_PASSWORD",
  ]);
  const creds: SsCredentials = {
    ssid: values.SCREENSCRAPER_USER,
    sspassword: values.SCREENSCRAPER_PASSWORD,
    devid: values.SCREENSCRAPER_DEVID,
    devpassword: values.SCREENSCRAPER_DEV_PASSWORD,
  };
  return Object.values(creds).every(Boolean) ? creds : null;
}

export async function isScreenscraperConfigured(): Promise<boolean> {
  return (await ssCredentials()) !== null;
}

// The module-level gate lives in providerGates.ts so the provider router can read its backlog.
const throttle = ssGate;

export interface SsMatch {
  name: string;
  slugs: string[];
  // Max simultaneous players when the response carries it, else null.
  players: number | null;
  // Release date ("YYYY[-MM[-DD]]") when the response carries it, else null.
  releaseDate: string | null;
  // Community "note" normalized to 0-100 (ScreenScraper grades out of 20); null when nobody voted.
  rating: number | null;
  // Localized synopsis text (English preferred) when the response carries one, else null.
  description: string | null;
}

interface SsLocalized {
  langue?: string;
  region?: string;
  text?: string;
}

interface SsGameRaw {
  id?: string;
  nom?: string;
  noms?: SsLocalized[];
  genres?: { noms?: SsLocalized[] }[];
  // Player counts arrive as localized text ("1-4") or localized objects ({"text": "1-4"}).
  joueur_max?: SsLocalized | string | number;
  joueurs?: SsLocalized | string | number;
  // Release dates, one entry per region the community filled in ({region: "wor"|"ss"|"us"|"eu"|"jp"|<country>, text: "1990-02-01"}).
  dates?: { region?: string; text?: string }[];
  // Localized description text, one entry per language the community filled in.
  synopsis?: SsLocalized[];
  // Community rating on ScreenScraper's 0-20 scale - a localized object in practice ({"text": "16"}).
  note?: SsLocalized | string | number;
  // Publisher/developer text (jeuRecherche carries both) - read by ssScoring's maker comparison.
  editeur?: SsLocalized[];
  developpeur?: SsLocalized[];
}

// Any list ScreenScraper can flip to a single value, wrapped back into list form.
function asList<T = unknown>(value: unknown): T[] {
  if (value == null) return [];
  return (Array.isArray(value) ? value : [value]) as T[];
}

/**
 * ScreenScraper serves localized lists as arrays but flips to a single object - or a bare string - whenever a game carries exactly one value;
 * joueur_max and note document the same flip above. Every localized-list field passes through here at the response boundary so downstream readers
 * (localizedText, ssScoring's maker/year scoring) only ever meet arrays.
**/
function asLocalizedList(value: unknown): SsLocalized[] | undefined {
  if (value == null) return undefined;
  if (Array.isArray(value)) return value as SsLocalized[];
  if (typeof value === "string") return value ? [{ text: value }] : undefined;
  if (typeof value === "object") return [value as SsLocalized];
  return undefined;
}

/**
 * One raw jeu JSON value coerced into the SsGameRaw shape every reader trusts: localized lists and genres become arrays whatever form they arrived in,
 * and a value that is not an object at all collapses to null. Scalar fields keep their own union handling (ssRating, parsePlayerCount) and pass through untouched.
 * Exported for tests, like ssRomLookupParams.
**/
export function normalizeSsGame(raw: unknown): SsGameRaw | null {
  if (raw == null || typeof raw !== "object") return null;
  const game = raw as Record<string, unknown>;
  // Fields that arrived get their coerced form; fields that were absent stay absent.
  const out: Record<string, unknown> = { ...game };
  for (const field of ["noms", "dates", "synopsis", "editeur", "developpeur"]) {
    if (out[field] !== undefined) out[field] = asLocalizedList(out[field]);
  }
  const genreFacts = (fact: unknown): unknown => {
    if (fact == null || typeof fact !== "object") return fact;
    const withNoms = fact as Record<string, unknown>;
    return withNoms.noms === undefined
      ? fact
      : { ...withNoms, noms: asLocalizedList(withNoms.noms) };
  };
  if (out.genres !== undefined) out.genres = asList(out.genres).map(genreFacts);
  return out as SsGameRaw;
}

// ScreenScraper's 0-20 community "note" on the stored 0-100 scale; null when absent or unvoted (0).
function ssRating(game: SsGameRaw): number | null {
  const raw = game.note;
  const text =
    typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : (raw?.text ?? "");
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(Math.min(value, 20) * 5);
}

// Prefer English text, then US/UK, then whatever is present.
function localizedText(entries: SsLocalized[] | undefined): string | null {
  if (!entries) return null;
  for (const lang of ["en", "us", "uk"]) {
    const hit = entries.find((e) => (e.langue ?? e.region) === lang && e.text);
    if (hit?.text) return hit.text;
  }
  return entries.find((e) => e.text)?.text ?? null;
}

/**
 * Normalizes a ScreenScraper genre segment to a pool slug, or null.
 * Shares genres.ts#normalizeGenreText but keeps its own collapse rule:
 * unlike genreNameKey (which keeps "&" for the RAWG alias table) the SS_GENRES keys are &-free, so "&" must collapse to a space here.
*/
function mapSegment(segment: string): string | null {
  const key = normalizeGenreText(segment)
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (SS_GENRES[key]) return SS_GENRES[key];
  // Fall back to a direct pool match - hyphenated slugs ("visual-novel") surface as spaced keys ("visual novel") after normalization.
  const slug = key.replace(/ /g, "-");
  return isGenreSlug(slug) ? slug : null;
}

// Genre names are often compounds ("Sports / Football (American)", "Racing, Driving"): try the whole name first, then each comma/slash separated part, so the primary genre still maps.
function mapGenreName(name: string): string | null {
  const direct = mapSegment(name);
  if (direct) return direct;
  for (const part of name.split(/[,/]/)) {
    const slug = mapSegment(part);
    if (slug) return slug;
  }
  return null;
}

// Map a ScreenScraper game's genre names to pool slugs, deduped and sorted - the SS counterpart of genres.ts#mapIgdbGenres/mapRawgGenres.
function mapSsGenres(game: SsGameRaw): string[] {
  const out = new Set<string>();
  for (const genre of game.genres ?? []) {
    const name = localizedText(genre.noms);
    if (!name) continue;
    const slug = mapGenreName(name);
    if (slug) out.add(slug);
  }
  return sortGenreSlugs([...out]);
}

// Every ScreenScraper response shares this envelope; the endpoints differ only in the response payload.
interface SsEnvelope {
  header?: { success?: string; error?: string };
}

interface SsSearchResponse extends SsEnvelope {
  response?: { jeux?: SsGameRaw[] };
}

// Player counts arrive as localized objects ({"text": "1-2"}), plain  strings, or bare JSON numbers depending on the endpoint - take the upper  bound; null when unparseable.
function parsePlayerCount(
  value: SsLocalized | string | number | undefined | null,
): number | null {
  if (value == null) return null;
  if (typeof value === "number") return value > 0 ? value : null;
  const text = typeof value === "string" ? value : (value.text ?? "");
  if (!text) return null;
  const match = text.match(/(\d+)\s*$/);
  const n = match ? Number(match[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Region preference and date normalization live in ssScoring.ts alongside the candidate* selection rules that share them.

/**
 * Description text for the game, or null. The community synopsis is a localized list with no guaranteed language order -
 * localizedText prefers English and falls back to whatever language exists, mirroring how the genre names are read.
**/
function ssSynopsis(game: SsGameRaw): string | null {
  return cleanDescription(localizedText(game.synopsis));
}

// Search term echoed into error messages, truncated so long titles don't flood the UI - just enough to identify the lookup that failed.
function termForError(recherche: string): string {
  return `"${recherche.slice(0, 80)}"`;
}

// Detail text echoed into error messages, truncated so long plain-text error pages don't flood the UI.
function ssDetail(text: string): string {
  return text.toString().trim().slice(0, 200);
}

/**
 * Message for a failed response: status, a credential hint read off the community error text, truncated detail.
 * Single source because rateGate.isTransientError matches on these substrings - "request failed: <status>" must survive verbatim.
**/
function ssRequestFailed(status: number, detailText: string): string {
  const detail = ssDetail(detailText);
  let hint = "";
  if (/developpeur|developer/i.test(detail))
    hint = " (check the dev id / dev password on the Settings page)";
  else if (/utilisateur|user|mot de passe|password/i.test(detail))
    hint = " (check the user / password)";
  return `ScreenScraper request failed: ${status}${hint}${detail ? `: ${detail}` : ""}`;
}

/**
 * Response-level failure (plain-text error body, HTTP error, or the API's success:"false") - ssSearch appends the recherche context to these,
 * while transport errors (timeout, socket) pass through untouched for rateGate.ts's transient classification.
 * Carries the HTTP status so callers can tell endpoint answers apart (isRomNotFound: jeuInfos's 404 rom-not-found) from other failures.
 * Exported for tests, like ProviderBusyError in rateGate.ts.
**/
export class SsRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "SsRequestError";
  }
}

/**
 * jeuInfos.php answers "rom not in the database" as HTTP 404 with a plain-text body - the same miss a 200 answer with no jeu carries, not a provider failure.
 * Status-based on purpose: the message text is localized, and ssSearch's plain-Error re-wrap must never parse as one.
 * Exported for tests, alongside the class it inspects.
**/
export function isRomNotFound(err: unknown): boolean {
  return err instanceof SsRequestError && err.status === 404;
}

/**
 * One ScreenScraper HTTP call: shared timeout and body parse, plus the error conventions every endpoint must share - plain-text bodies and header.success:"false"
 * become request errors, 429/430/431 (rate/daily/KO limits) and "maximum threads" answers (thread overrun arrives as plain text or a header error,
 * the string EmulationStation checks for the same purpose) bench the provider via ProviderBusyError instead of capping the run.
 * Keeping this in one place matters: the messages must stay in sync with rateGate.isTransientError, which matches their substrings.
 * Throttling deliberately stays with the callers (see ssSearch).
**/
async function ssRequest<T extends SsEnvelope>(
  url: string,
  params: URLSearchParams,
  busyContext: string,
): Promise<T> {
  const res = await fetch(`${url}?${params}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(SS_TIMEOUT_MS),
  });
  const body = await res.text();

  const busy = (detailText: string): ProviderBusyError =>
    new ProviderBusyError(
      `ScreenScraper rate/thread limit reached (HTTP ${res.status}${busyContext}) - routing around ScreenScraper until it recovers: ${ssDetail(detailText)}`,
      retryAfterMsFromHeader(res.headers.get("retry-after")),
    );

  // Errors come back as plain text (not JSON), e.g. bad credentials.
  let data: T;
  try {
    data = JSON.parse(body) as T;
  } catch {
    if (
      res.status === 429 ||
      res.status === 430 ||
      res.status === 431 ||
      /maximum threads/i.test(body)
    ) {
      throw busy(body);
    }
    throw new SsRequestError(ssRequestFailed(res.status, body), res.status);
  }
  if (!res.ok || data.header?.success === "false") {
    const detailText = data.header?.error || body;
    if (res.status === 429 || res.status === 430 || res.status === 431 || /maximum threads/i.test(detailText)) {
      throw busy(detailText);
    }
    throw new SsRequestError(ssRequestFailed(res.status, detailText), res.status);
  }
  return data;
}

// One jeuRecherche HTTP call: shared params, generous timeout, body parse. Deliberately unthrottled - see ssSearch.
async function ssFetch(
  recherche: string,
  systemId: number | null,
  creds: SsCredentials,
): Promise<SsGameRaw[]> {
  const params = new URLSearchParams({
    recherche,
    devid: creds.devid,
    devpassword: creds.devpassword,
    ssid: creds.ssid,
    sspassword: creds.sspassword,
    softname: SOFT_NAME,
    output: "json",
    ...(systemId != null ? { systemeid: String(systemId) } : {}),
  });
  const data = await ssRequest<SsSearchResponse>(SEARCH_URL, params, "");
  // The jeux list itself can flip to a single game object; entries that are not objects drop out.
  return asList(data.response?.jeux)
    .map(normalizeSsGame)
    .filter((game): game is SsGameRaw => game != null);
}

/**
 * One throttled jeuRecherche lookup; throws on transport/auth/limit errors.
 * The throttle lives here rather than in ssFetch because ssFetch is the raw transport call - every API-hitting path applies the gate itself
 * (this search, the rom lookup, the account info, and the system list),
 * so the Settings credential test queues on the same pacing as a running genre fetch and can never outpace the account's allowance.
 * Returns the raw candidate list: selection against the query title happens in searchScreenscraperGame, which knows the full title even when this attempt searched a truncated term.
**/
async function ssSearch(
  recherche: string,
  systemId: number | null,
  creds: SsCredentials,
): Promise<SsGameRaw[]> {
  await throttle();
  try {
    return await ssFetch(recherche, systemId, creds);
  } catch (err) {
    if (err instanceof SsRequestError)
      throw new Error(`${err.message} (recherche: ${termForError(recherche)})`);
    throw err;
  }
}

/**
 * The API's recherche validation refusal ("informations obligatoires manquantes" over HTTP 200 - the rule ssSearchableTerm encodes).
 * Deterministic per-term trouble: retrying can never succeed, and counting it as a transient failure would let a run of short-named
 * titles trip genreFetch's five-in-a-row breaker and abort the whole batch - so searchScreenscraperGame treats it as a miss.
 * Matches on the message (never thrown as the class) because ssSearch re-wraps SsRequestError into a plain Error.
**/
function isSsTermRejection(err: unknown): boolean {
  return err instanceof Error && err.message.includes("obligatoires manquantes");
}

/**
 * ScreenScraper validates recherche server-side by counting letters/digits: terms with fewer than 4 draw the plain-text "informations obligatoires manquantes"
 * error over HTTP 200 (the docs document no minimum) - and raw length doesn't matter, so "vs.", "f-x" or "a.e." (2 letters) are rejected too.
 * Any script counts, so CJK titles stay searchable.
**/
function ssSearchableTerm(term: string): boolean {
  const real = term.match(/[\p{L}\p{N}]/gu);
  return real != null && real.length >= 4;
}

// Best display name for a candidate: the French "nom" field, else the first localized name, else "".
function ssNameOf(game: SsGameRaw): string {
  return game.nom ?? localizedText(game.noms) ?? "";
}

/**
 * The cheap search attempts one title variant gets: the full title constrained to the system, then a last-word-dropped prefix retry
 * (their search is prefix-style: "resident evil" finds "Resident Evil Code : Veronica" but the full subtitle does not).
 * The unconstrained attempt is deliberately NOT part of the plan: it is latency-catastrophic (~57s and megabytes vs ~1s constrained),
 * and jeuInfos.php rom lookups cover unmapped platforms by rom identity alone.
 * This whole fuzzy path only runs after the rom lookup missed (see searchSource in genreFetch.ts, which owns the pass ordering).
**/
function ssAttemptPlan(
  title: string,
  systemId: number | null,
): { recherche: string; systemId: number | null }[] {
  const attempts: { recherche: string; systemId: number | null }[] = [
    { recherche: title, systemId },
  ];
  const lastSpace = title.lastIndexOf(" ");
  if (lastSpace > 0)
    attempts.push({ recherche: title.slice(0, lastSpace), systemId });
  /**
   * The API answers recherche it considers too short (see ssSearchableTerm) with a plain-text error over HTTP 200 - treat those attempts,
   * e.g. "40 winks" truncated to "40" or a bare "vs.", as misses.
  **/
  return attempts.filter((a) => ssSearchableTerm(a.recherche));
}

// A matched SsGameRaw as the pipeline-wide SsMatch: genres mapped to pool slugs, players/date/rating/synopsis read best-effort.
function ssMatchOf(game: SsGameRaw, fallbackTitle: string): SsMatch {
  return {
    name: ssNameOf(game) || fallbackTitle,
    slugs: mapSsGenres(game),
    players:
      parsePlayerCount(game.joueur_max) ?? parsePlayerCount(game.joueurs),
    releaseDate: ssReleaseDateOf(game),
    rating: ssRating(game),
    description: ssSynopsis(game),
  };
}

/**
 * Run one search attempt and match its candidates against the queried title with bestTitleMatch - not the attempted recherche -
 * so the truncated prefix retry can't accept a shorter sibling title ("Resident Evil" for "Resident Evil Code: Veronica");
 * nameless entries (no-match responses return jeux: [{}]) never cover the query tokens and drop out.
 * orderSsCandidates first applies the dat's own facts (year gate, maker preference) so the token match only ever scores candidates the dat does not contradict.
 * The deterministic term rejection degrades to "no candidates" - defense in depth for ssSearchableTerm: if ScreenScraper tightens its recherche rule,
 * attempts fail soft instead of failing the entry; every other error (auth, limits, network) propagates.
**/
async function ssAttemptMatch(
  title: string,
  attempt: { recherche: string; systemId: number | null },
  creds: SsCredentials,
  ctx: SsMatchContext,
): Promise<SsMatch | null> {
  let jeux: SsGameRaw[];
  try {
    jeux = await ssSearch(attempt.recherche, attempt.systemId, creds);
  } catch (err) {
    if (isSsTermRejection(err)) {
      console.warn(
        `ScreenScraper rejected recherche ${termForError(attempt.recherche)} as too short - treating as no match`,
      );
      return null;
    }
    throw err;
  }
  const game = bestTitleMatch(title, orderSsCandidates(jeux, ctx), ssNameOf);
  return game ? ssMatchOf(game, title) : null;
}

/**
 * Cheap ScreenScraper pass: search one title variant constrained to its system (full title, then the prefix retry).
 * The system id comes from the caller's resolved platform mapping (providerCatalog) - null means the platform maps to no ScreenScraper system,
 * in which case this fuzzy path only runs after the jeuInfos rom lookup (which needs no systemeid) already missed.
 * The ctx carries the dat entry's own year/manufacturer for candidate scoring (ssScoring.ts); both null on dats that state neither.
 * Callers reach this only as the fallback - see searchSource in genreFetch.ts, which owns the pass ordering.
**/
export async function searchScreenscraperGame(
  title: string,
  systemId: number | null,
  ctx: SsMatchContext,
): Promise<SsMatch | null> {
  const creds = await ssCredentials();
  if (!creds) return null;

  for (const attempt of ssAttemptPlan(title, systemId)) {
    const match = await ssAttemptMatch(title, attempt, creds, ctx);
    if (match) return match;
  }
  return null;
}

/**
 * The rom identity one lookup carries into jeuInfos.php: the dat entry's first named rom.
 * Checksums are the strong form - ScreenScraper's rom index keys on them - while name+size alone still matches the way EmulationStation scrapes a file whose hash it skipped.
**/
export interface SsRomFacts {
  name: string;
  size: number | null;
  crc?: string | null;
  md5?: string | null;
}

// jeuInfos answers with a single jeu object (the rom it matched), not jeuRecherche's candidate list.
interface SsInfosResponse extends SsEnvelope {
  response?: { jeu?: SsGameRaw };
}

/**
 * The jeuInfos.php query for one rom identity: romnom + romtype always, romtaille/crc/md5 when the dat stated them, systemeid when the platform maps.
 * Pure (no credentials lookups, no network) so the request shape can be inspected in isolation.
**/
export function ssRomLookupParams(
  rom: SsRomFacts,
  systemId: number | null,
  creds: SsCredentials,
): URLSearchParams {
  return new URLSearchParams({
    romnom: rom.name,
    romtype: "rom",
    devid: creds.devid,
    devpassword: creds.devpassword,
    ssid: creds.ssid,
    sspassword: creds.sspassword,
    softname: SOFT_NAME,
    output: "json",
    ...(rom.size != null && rom.size > 0 ? { romtaille: String(rom.size) } : {}),
    ...(rom.crc ? { crc: rom.crc } : {}),
    ...(rom.md5 ? { md5: rom.md5 } : {}),
    ...(systemId != null ? { systemeid: String(systemId) } : {}),
  });
}

/**
 * The primary ScreenScraper lookup: jeuInfos.php, the indexed rom endpoint every frontend scraper (EmulationStation, Skraper) is built on.
 * The dat entry's own rom facts pin the game in one ~1s request - no fuzzy candidates, no variant retries - so this runs before any jeuRecherche search.
 * systemeid scopes the rom index when the platform maps; null (unmapped platform) is exactly how EmulationStation scrapes unknown systems: the rom facts carry the lookup alone.
 * "Rom not in the database" is an answer, not a failure, and it arrives in two forms - a 200 response with no jeu,
 * and the HTTP 404 plain-text "Rom/Iso/Dossier non trouvée" answer (isRomNotFound) - both settle as the same miss.
 *
 * A hit backed by a checksum the dat stated is trusted outright (ScreenScraper matched THAT rom, whatever regional naming it files it under -
 * rejecting it over title tokens would throw away correct hash matches on translated names).
 * A name-only hit still passes the same bestTitleMatch guard the recherche path applies, so a name collision can't pin a wrong game;
 * the guard matches against `title`, the entry's queried title.
**/
export async function searchScreenscraperGameByRom(
  rom: SsRomFacts,
  title: string,
  systemId: number | null,
  ctx: SsMatchContext,
): Promise<SsMatch | null> {
  const creds = await ssCredentials();
  if (!creds) return null;

  await throttle();
  let data: SsInfosResponse;
  try {
    data = await ssRequest<SsInfosResponse>(
      INFOS_URL,
      ssRomLookupParams(rom, systemId, creds),
      ", rom lookup",
    );
  } catch (err) {
    // The 404 form of the miss (isRomNotFound) falls through to the caller's fuzzy-name pass; every other failure (auth, limits, network) stays an error.
    if (isRomNotFound(err)) return null;
    throw err;
  }
  const game = normalizeSsGame(data.response?.jeu);
  if (game == null) return null;
  /**
   * Truthiness matches the params above: an empty checksum attribute is not sent,
   * so it must not count as a stated checksum either - the hit then falls to the title guard like any name-only hit.
  **/
  if (!rom.crc && !rom.md5) {
    const candidate = bestTitleMatch(title, orderSsCandidates([game], ctx), ssNameOf);
    return candidate ? ssMatchOf(candidate, title) : null;
  }
  return ssMatchOf(game, title);
}

/**
 * One-off credential check for the Settings page's test button: the account-info call the fetch pipeline itself makes (ssuserInfos.php).
 * That endpoint validates BOTH credential pairs - the dev pair gates the API, the user pair gates the account.
 * A game search would NOT do: the search endpoint serves logged-out clients as long as the dev pair is valid, so a search-based test reads green even with a wrong user/password.
**/
export async function testScreenscraperCredentials(
  creds: SsCredentials,
): Promise<{ ok: boolean; error?: string }> {
  return runCredentialTest(() => fetchSsUserQuota(creds));
}

/**
 * Dev credentials alone grant systemesListe.php - jeuRecherche and the account-info endpoint additionally require a valid user login
 * (bad logins still scrape as guests, which is why the test button probes the account endpoint rather than a search).
**/
async function ssDevCredentials(): Promise<{
  devid: string;
  devpassword: string;
} | null> {
  const values = await resolveCredentials([
    "SCREENSCRAPER_DEVID",
    "SCREENSCRAPER_DEV_PASSWORD",
  ]);
  const devid = values.SCREENSCRAPER_DEVID;
  const devpassword = values.SCREENSCRAPER_DEV_PASSWORD;
  return devid && devpassword ? { devid, devpassword } : null;
}

// True when the dev id/password alone are present - enough for the catalog sync's system list.
export async function isScreenscraperDevConfigured(): Promise<boolean> {
  return (await ssDevCredentials()) !== null;
}

interface SsSystemRaw {
  id?: string | number;
  /**
   * Name fields, NOT the localized array games use: { nom_eu, nom_us, nom_recalbox, nom_retropie, nom_launchbox, nom_hyperspin, noms_commun } -
   * every value is one or more comma-separated names ("Sega Megadrive,Sega Genesis,Megadrive,Genesis"). All of them feed the matcher.
  **/
  noms?: Record<string, string>;
}

export interface SsSystemEntry {
  id: number;
  // Every name the system is known by - all noms values, split on their commas and deduped.
  names: string[];
}

// Collect a system's names from its noms fields: the EU/US names, the emulator-scene names (recalbox/retropie/launchbox/hyperspin) and the comma-separated common aliases.
function ssSystemNames(raw: SsSystemRaw): string[] {
  const out = new Set<string>();
  for (const value of Object.values(raw.noms ?? {})) {
    for (const name of value.split(",")) {
      const trimmed = name.trim();
      if (trimmed) out.add(trimmed);
    }
  }
  return [...out];
}

interface SsSystemsResponse extends SsEnvelope {
  response?: { systemes?: SsSystemRaw[] };
}

interface SsUserResponse extends SsEnvelope {
  response?: { ssuser?: Record<string, unknown> };
}

/**
 * The account's live limits (ssuserInfos.php): threads, request quotas, and today's usage. The API documents these precisely so scrapers can enforce them client-side;
 * this client applies maxrequestspermin to the rate gate's spacing (see ssPacingIntervalMs), maxthreads caps the genre fetch's ScreenScraper pipeline depth,
 * and the rest is logged for visibility. Cached for a day keyed to the credentials - one cheap call per run at most,
 * never a per-request cost, and an account switch retunes the pacing on its next run instead of up to a day later.
 * Null when unconfigured or unreachable: pacing then keeps the gate's conservative default, and the busy circuit reacts to any overrun exactly as before.
**/
let quotaCache: { creds: SsCredentials; quota: SsUserQuota; fetchedAt: number } | null = null;
const QUOTA_TTL_MS = 24 * 60 * 60 * 1000;

// Same account, same cache: all four fields compared so a partial Settings edit also misses.
function sameCredentials(a: SsCredentials, b: SsCredentials): boolean {
  return (
    a.ssid === b.ssid &&
    a.sspassword === b.sspassword &&
    a.devid === b.devid &&
    a.devpassword === b.devpassword
  );
}

/**
 * The uncached account-info call (ssuserInfos.php): throws on request errors - which is what makes it the credential probe - and returns the parsed quota otherwise.
 * Shared by the cached ssUserQuota wrapper and the Settings page's test button, so the test validates exactly the call the fetch pipeline makes.
**/
async function fetchSsUserQuota(creds: SsCredentials): Promise<SsUserQuota> {
  const params = new URLSearchParams({
    devid: creds.devid,
    devpassword: creds.devpassword,
    ssid: creds.ssid,
    sspassword: creds.sspassword,
    softname: SOFT_NAME,
    output: "json",
  });
  await throttle();
  const data = await ssRequest<SsUserResponse>(USER_URL, params, ", user quota");
  const quota = data.response?.ssuser
    ? parseSsUserQuota(data.response.ssuser)
    : null;
  if (quota == null) {
    throw new Error("ScreenScraper returned no account info for these credentials");
  }
  return quota;
}

export async function ssUserQuota(): Promise<SsUserQuota | null> {
  const creds = await ssCredentials();
  if (!creds) return null;
  if (
    quotaCache &&
    Date.now() - quotaCache.fetchedAt < QUOTA_TTL_MS &&
    sameCredentials(quotaCache.creds, creds)
  ) {
    return quotaCache.quota;
  }
  try {
    const quota = await fetchSsUserQuota(creds);
    console.log(
      `ScreenScraper account limits: ${quota.maxThreads} threads` +
      (quota.maxRequestsPerMin != null ? `, ${quota.maxRequestsPerMin} requests/min` : "") +
      (quota.maxRequestsPerDay != null ? `, ${quota.maxRequestsPerDay} requests/day` : "") +
      (quota.maxRequestsKoPerDay != null
        ? `, ${quota.maxRequestsKoPerDay} not-found/day (used today: ${quota.requestsKoToday ?? "?"}/${quota.requestsToday ?? "?"})`
        : ""),
    );
    // Enforce the per-minute allowance client-side, as the API expects: retune the shared gate every quota refresh (a day at most) so the pacing tracks the account's real allowance.
    throttle.setIntervalMs(ssPacingIntervalMs(quota));
    quotaCache = { creds, quota, fetchedAt: Date.now() };
    return quota;
  } catch (err) {
    // Best-effort introspection: the rate gate and the busy circuit already enforce limits reactively, so an unreachable quota endpoint must not bench or slow the fetch.
    console.warn("ScreenScraper account limits unavailable - keeping default pacing", err);
    return null;
  }
}

/**
 * ScreenScraper's full system list (systemesListe.php), one unpaginated call used by the catalog sync to resolve live system ids per console.
 *
 * The `_` cache-buster is load-bearing: ScreenScraper's CDN caches this endpoint under a key that ignores the credential params,
 * so a stale response (e.g. an error from a since-disabled dev account) keeps replaying for days no matter what credentials are sent.
 * Rotating the key once a day keeps the response current while staying polite to the cache.
 *
 * Error conventions come from ssRequest (shared with the searches): plain-text bodies and header.success:"false" become request errors,
 * 429/430/431 bench the provider instead of failing the sync outright.
**/
export async function fetchSsSystemList(): Promise<SsSystemEntry[]> {
  const creds = await ssDevCredentials();
  if (!creds) return [];
  const params = new URLSearchParams({
    devid: creds.devid,
    devpassword: creds.devpassword,
    softname: SOFT_NAME,
    output: "json",
    _: new Date().toISOString().slice(0, 10), // daily cache-buster - see above
  });
  await throttle();
  const data = await ssRequest<SsSystemsResponse>(
    SYSTEMS_URL,
    params,
    ", system list",
  );
  if (!Array.isArray(data.response?.systemes)) {
    // Defensive: a 200 "success" payload with no systemes array is unusable - surface it as a request error.
    throw new SsRequestError(
      ssRequestFailed(200, "system list response missing systemes array"),
      200,
    );
  }
  const out: SsSystemEntry[] = [];
  for (const system of data.response.systemes) {
    const id = Number(system.id);
    if (!Number.isFinite(id)) continue;
    const names = ssSystemNames(system);
    if (names.length === 0) continue;
    out.push({ id, names });
  }
  return out;
}
