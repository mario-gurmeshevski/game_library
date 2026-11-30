/**
 * Metadata backfill: look up games needing tags, a player count, a description or a community rating and write the results onto every regional variant of that title
 * (one query per normalized title, cached in GenreLookup).
 *
 * Routing is per console: each platform's available providers come from the synced provider catalog
 * (providerCatalog.ts - live provider platform lists matched to the dat platforms, falling back to the static consoleCatalog).
 * A title only queries the providers its platform maps to, as a fallback chain rather than all at once: IGDB and ScreenScraper search in parallel
 * (each drains its own worker pipeline, SOURCE_WORKER_COUNTS below, so no pipe idles while another chews through slow searches),
 * and RAWG - the only one of the three with a hard monthly quota - is held back until they answer.
 * It queries only when they missed (or cannot serve) a need the title still lacks, requeued once per run through the deferral path,
 * so its quota is spent on titles the higher-priority sources cannot cover.
 * The answers merge in the static chain order (IGDB → ScreenScraper → RAWG) - first genre slugs / player count / description text win,
 * and community ratings average whenever more than one provider answered. A busy/rate-limited provider (ProviderBusyError) is benched mid-run without counting as tried.
 * Bus entries spend no RAWG when a higher-priority source can serve their re-check (platforms only RAWG covers dispatch it immediately):
 * the cached RAWG miss stands until a full-recheck run, which queries every source deliberately. Platforms no provider maps to (the manual pc platform, unrecognized dats)
 * query IGDB/RAWG unconstrained; ScreenScraper answers them through its jeuInfos rom lookup, which needs no system id.
 *
 * The bus: titles whose cached miss exhausted every available source, plus titles parked by repeated provider errors,
 * are re-queued after the fresh work on EVERY run - provider catalogs grow, so yesterday's "no match" is always worth one more pass.
 * Manual picks (GenreLookup.manual) keep their hand-picked genres forever - never re-queried or overwritten, though their missing player count/description/rating still get filled;
 * games that already carry data are only filled, never replaced - except in a full-recheck run (startGenreJob({recheck: true}), the "Recheck all titles" button),
 * which re-verifies every non-manual lookup and overwrites mistakes in place.
 *
 * Shared titles: localized dat titles get a cached English translation (matching/translation.ts - requested only when a title misses under its own name, never in bulk)
 * and same-game keys share one provider lookup - same platform always, different platforms only when neither is a handheld.
 * The group's representative searches (original name first, English variants as the retry); the rest inherit its results (titleSharing.ts),
 * and an end-of-run pass re-aligns members that already carry divergent data, so one game ends up with one rating and one category set on every console it appears on.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { errMessage } from "../errors";
import { normalizeTitle, titleSearchVariants } from "../matching/gamename";
import { ensureTranslation, needsTranslation } from "../matching/translation";
import {
  classifyCachedRow,
  DESCRIPTION_SOURCES,
  MATCHER_VERSION,
  parseSummaryTriedSources,
  parseTriedSources,
  PLAYER_SOURCES,
  RATING_SOURCES,
  SOURCE_LABELS,
  SOURCE_ORDER,
  type LookupState,
  type SourceKey,
} from "./lookupState";
import {
  buildTitleSharing,
  resolveSharing,
  unifySharedTitles,
  type TitleSharingSnapshot,
} from "./titleSharing";
import { ensureGenreRows, mapIgdbGenres } from "./genres";
import {
  igdbMaxPlayers,
  igdbRating,
  igdbReleaseDate,
  igdbSummary,
  isIgdbConfigured,
  searchIgdbGame,
} from "../providers/igdb";
import {
  isScreenscraperConfigured,
  searchScreenscraperGame,
  searchScreenscraperGameByRom,
  ssUserQuota,
  type SsMatch,
} from "../providers/screenscraper";
import { isRawgConfigured, searchRawgGame } from "../providers/rawg";
import {
  isTransportError,
  ProviderBusyError,
  transportErrorCode,
  withTransientRetry,
} from "../providers/rateGate";
import {
  isProviderBusy,
  noteProviderFailure,
  noteProviderSuccess,
} from "../providers/providerHealth";
import {
  availableSources,
  catalogStatus,
  platformProviderIds,
  type CatalogStatus,
  type PlatformProviderIds,
} from "../providers/providerCatalog";
import { GENRE_BATCH_PAUSE_MS, GENRE_BATCH_SIZE, type GenreJobMode } from "../types";

const WRITE_CHUNK = 1000;

/**
 * normalizeTitle is pure and the same names are re-scanned by every status poll and pending scan,
 * memoizing keeps repeated full-collection passes cheap. Bounded by the number of distinct game names.
**/
const normalizeCache = new Map<string, string>();
function normalizeCached(name: string): string {
  let normalized = normalizeCache.get(name);
  if (normalized === undefined) {
    normalized = normalizeTitle(name);
    normalizeCache.set(name, normalized);
  }
  return normalized;
}

// Sources usable right now - keys change the moment Settings values do.
async function configuredSourceKeys(): Promise<SourceKey[]> {
  const [igdb, ss, rawg] = await Promise.all([
    isIgdbConfigured(),
    isScreenscraperConfigured(),
    isRawgConfigured(),
  ]);
  return sourceKeysFromConfig(igdb, ss, rawg);
}

/**
 * Callers that already hold the three configured-flags (e.g. genreStatus, which awaits them inside its Promise.all)
 * derive the keys from them  instead of re-resolving the settings through configuredSourceKeys.
**/
function sourceKeysFromConfig(
  igdb: boolean,
  ss: boolean,
  rawg: boolean,
): SourceKey[] {
  return SOURCE_ORDER.filter((source) =>
    source === "igdb" ? igdb : source === "ss" ? ss : rawg,
  );
}

/**
 * PrismaClient or an interactive-transaction client - both expose the same model delegates, and the import pipeline runs these helpers inside a transaction.
 * `platform` feeds the provider-catalog availability map the per-console routing reads.
**/
type Db = Pick<
  PrismaClient,
  "game" | "gameGenre" | "genreLookup" | "genre" | "platform" | "translatedTitle"
>;

export interface GenreStatus {
  configured: boolean;
  screenscraperConfigured: boolean;
  rawgConfigured: boolean;
  totalGames: number;
  taggedGames: number;
  // Distinct (platform, title) keys with no tags and no usable cached lookup yet - fresh keys, plus cached misses some configured source could still retry.
  pendingLookups: number;
  /**
   * Distinct untagged keys whose cached miss exhausted every configured source - every provider genuinely answered "no match".
   * These retry through the bus, so the next "Fetch game data" click queries them again.
  **/
  exhaustedLookups: number;
  /**
   * Distinct keys benched after SKIP_GIVE_UP straight runs of provider timeouts/errors - no provider ever answered for them,
   * so they are deliberately reported separately from exhaustedLookups (see lookupState.ts). The bus retries them too.
  **/
  parkedLookups: number;
  // Exhausted + parked: what the bus re-queries on every fetch run, after the fresh work.
  busLookups: number;
  // Provider catalog summary - how many platforms each provider covers and when the last sync ran.
  catalog: CatalogStatus;
}

export async function genreStatus(prisma: PrismaClient): Promise<GenreStatus> {
  const [
    totalGames,
    taggedGames,
    configured,
    screenscraperConfigured,
    rawgConfigured,
    catalog,
  ] = await Promise.all([
    prisma.game.count(),
    prisma.game.count({ where: { gameGenre: { some: {} } } }),
    isIgdbConfigured(),
    isScreenscraperConfigured(),
    isRawgConfigured(),
    catalogStatus(prisma),
  ]);
  const configuredSources = sourceKeysFromConfig(
    configured,
    screenscraperConfigured,
    rawgConfigured,
  );
  // Counts derive from the exact scan the fetch batches use, so the reported pending count can never drift from what a run would actually process.
  const { entries, exhausted, parked } = await scanPendingWork(
    prisma,
    configuredSources,
  );
  return {
    configured,
    screenscraperConfigured,
    rawgConfigured,
    totalGames,
    taggedGames,
    pendingLookups: entries.length,
    exhaustedLookups: exhausted.size,
    parkedLookups: parked.size,
    busLookups: exhausted.size + parked.size,
    catalog,
  };
}

interface GenreFetchChunk {
  processed: number;
  matched: number;
  taggedGames: number;
  remaining: number;
}

/**
 * Per-entry tally, reported as each lookup completes so callers can show live progress instead of per-batch jumps.
 * `deferred` marks an attempt that was re-queued (busy provider) - it advances no `processed` count, so the retry counts once.
**/
export type GenreProgress = {
  processed: number;
  matched: number;
  // Settled with no match and no skip - providers answered (or had nothing left to ask) but nothing usable came back.
  missed: number;
  taggedGames: number;
  skipped: number;
  deferred: number;
};

/**
 * A run processes pending work in one of two modes (GenreJobMode in types.ts is the single definition; this alias keeps the pipeline's own call sites readable):
 * "fetch" - fresh unfinished lookups first, then the bus (exhausted misses + parked titles). - "recheck" - every non-manual lookup key re-verified with overwrite semantics.
**/
export type GenreRunMode = GenreJobMode;

interface PendingEntry {
  // Composite map key, built once at scan time: the per-chunk remaining pass reads it for every unprocessed entry.
  key: string;
  platformSlug: string;
  normalizedName: string;
  /**
   * Cached English translation of the title (matching/translation.ts) when the dat title is localized: appended as fallback search variants after the original name,
   * and the sharing groups key on it. Null = no translation - the title is its own search key.
  **/
  englishName: string | null;
  gameIds: number[];
  /**
   * Strict routing for this platform: the providers it maps to (already ∩ configured at scan time), or null when no provider maps to it (manual pc, unrecognized dats)
   * those query every configured source unconstrained. Can be empty: a console whose only mapped provider is unconfigured; such entries park on the bus until the provider shows up.
  **/
  sources: SourceKey[] | null;
  // Resolved provider platform ids for the search calls; a null id means "search unconstrained" (only meaningful for unmapped platforms).
  providerIds: PlatformProviderIds;
  // Dat-stated facts shared by this key's game rows (the first row carrying them wins): scoring context for ScreenScraper candidates (ssScoring.ts).
  datYear: number | null;
  manufacturer: string | null;
  /**
   * The key's rom identity, seeded first-row-wins like the dat facts: the dat entry's first named rom (file name, byte size, checksums).
   * Feeds ScreenScraper's jeuInfos.php indexed rom lookup - the primary SS pass, the dat-equivalent of the romnom/romtaille/crc/md5 params a frontend scraper sends for a real file.
   * Null romName = the dat entry stated no roms; the SS pass then falls straight to its fuzzy name search.
  **/
  romName: string | null;
  romSize: number | null;
  romCrc: string | null;
  romMd5: string | null;
  /**
   * Region shared by the key's rows (first row wins), same seeding as the dat facts. Feeds the miss-driven translation trigger:
   * a gated title that settles as a full miss gets its one English translation so the bus retry can search the English name (matching/translation.ts).
  **/
  region: string | null;
  // Bus entries re-query all their available sources, ignoring cached tried-lists.
  bus: boolean;
  // Full-recheck entries: fresh results replace game fields and tags instead of only filling gaps.
  overwrite: boolean;
  // The key's cached row is a hand-picked manual one - sharing and backfill never touch it.
  manual: boolean;
  // Sources the cached lookup already tried (empty for fresh entries) - skipped at dispatch so a retry starts where the last run left off. Ignored at dispatch for bus/overwrite entries (they re-ask everyone), but bus entries still carry the cached lists so a miss write unions with the row's history instead of demoting it to pending.
  triedSources: SourceKey[];
  playersTriedSources: SourceKey[];
  // Cached genre lookup is exhausted for this entry - only players needed.
  needsGenres: boolean;
  // Cached player lookup is exhausted and some game still lacks a count.
  needsPlayers: boolean;
  // Cached summary is null (never asked) and some game still lacks a description.
  needsDescription: boolean;
  // No community rating yet on some game and the cached rating lookup is unfinished.
  needsRating: boolean;
  // Description-capable sources already asked (cached progress) - a source on this list is skipped for descriptions.
  summaryTriedSources: SourceKey[];
  // Rating-capable sources already asked (cached progress).
  ratingTriedSources: SourceKey[];
  // Cached values preserved when the entry only re-searched players - the upsert below must not clobber facts it didn't re-fetch.
  cachedGenres: string;
  cachedPlayers: string | null;
  cachedReleaseDate: string | null;
  cachedDescription: string | null;
  cachedRating: string | null;
  // Consecutive prior-run skips already recorded on the lookup row.
  timeoutSkips: number;
  /**
   * Times this entry has been deferred within the current run because a provider it still needed was circuit-open.
   * Capped at MAX_DEFERRALS_PER_RUN - a provider down for the whole run must eventually park its titles on the bus instead of looping them forever.
  **/
  deferrals: number;
}

function lookupKey(platformSlug: string, normalizedName: string): string {
  return `${platformSlug}\u0000${normalizedName}`;
}

// Shared classification for keys with no cached row yet - nothing done, nothing parked. Read-only by convention.
const FRESH_KEY_STATE: LookupState = {
  genreDone: false,
  playersDone: false,
  descriptionDone: false,
  ratingDone: false,
  parked: false,
};

interface SourceMatch {
  slugs: string[];
  // Max players when the source reports it (IGDB, ScreenScraper only).
  players: number | null;
  // Release date when the source reports it (all three can).
  releaseDate: string | null;
  // Community rating normalized to 0-100 when the source reports one (all three can; critic aggregates excluded by design).
  rating: number | null;
  // Description text when the source reports one (IGDB search summary, ScreenScraper synopsis, RAWG detail "description_raw").
  description: string | null;
}

// ScreenScraper matches share the same shape across both passes, so map once instead of at each call site.
function ssSourceMatch(match: SsMatch): SourceMatch {
  return {
    slugs: match.slugs,
    players: match.players,
    releaseDate: match.releaseDate,
    rating: match.rating,
    description: match.description,
  };
}

/**
 * Every searchable variant of the entry's title: the original name's variants first, then (when the title carries a cached English translation) the English name's variants.
 * The original name is always searched before its translation - providers that catalog the localized title answer on it, and the English retry only runs after those attempts miss.
**/
function searchVariantsOf(entry: PendingEntry): string[] {
  const variants = [...titleSearchVariants(entry.normalizedName)];
  if (entry.englishName) {
    for (const variant of titleSearchVariants(entry.englishName)) {
      if (!variants.includes(variant)) variants.push(variant);
    }
  }
  return variants;
}

/**
 * Search one source for the entry's title, trying every searchable variant of it (searchVariantsOf: titleSearchVariants of the original name,
 * plus the English translation's when one is cached - "~" compounds like "Bakumatsu Roman - Gekka no Kenshi ~ The Last Blade" only ever match through their segments).
 * The first variant the source answers with a real match wins; misses on every variant collapse to the same empty SourceMatch a single-title miss produces,
 * so the merge treats a multi-variant miss like a single-query miss. Matches with no mappable genres still count as "ran, nothing usable".
 *
 * ScreenScraper runs two passes: the indexed jeuInfos.php rom lookup first (the dat entry's own rom identity pins the game in one ~1s request
 *  the same romnom/romtaille/checksum scheme every frontend scraper uses), then the system-scoped fuzzy jeuRecherche with its variant retries only when the rom lookup missed.
 * Unmapped platforms stop after the rom pass: it needs no systemeid, which is exactly how EmulationStation scrapes systems it has no id for,
 * while an unconstrained NAME scan is the ~1min-per-query, megabyte-per-answer latency hole this pipeline deliberately does not have.
 *
 * Platform ids come from the entry's resolved provider mapping (synced catalog, else static fallback)
 * strict routing means a source is only searched when the platform actually maps to it.
**/
async function searchSource(
  source: SourceKey,
  entry: PendingEntry,
): Promise<SourceMatch> {
  const variants = searchVariantsOf(entry);
  if (source === "ss") {
    const ctx = { datYear: entry.datYear, manufacturer: entry.manufacturer };
    if (entry.romName != null) {
      const match = await searchScreenscraperGameByRom(
        {
          name: entry.romName,
          size: entry.romSize,
          crc: entry.romCrc,
          md5: entry.romMd5,
        },
        entry.normalizedName,
        entry.providerIds.ss,
        ctx,
      );
      if (match) return ssSourceMatch(match);
    }
    // Fuzzy pass, system-scoped only: an unmapped platform has no systemeid to scope with, and the rom pass above already covered it the only fast way there is.
    if (entry.providerIds.ss != null) {
      for (const variant of variants) {
        const match = await searchScreenscraperGame(
          variant,
          entry.providerIds.ss,
          ctx,
        );
        if (match) return ssSourceMatch(match);
      }
    }
    return { slugs: [], players: null, releaseDate: null, rating: null, description: null };
  }
  for (const variant of variants) {
    if (source === "igdb") {
      const game = await searchIgdbGame(variant, entry.providerIds.igdb);
      if (game) {
        return {
          slugs: mapIgdbGenres(game.genres ?? [], game.themes ?? []),
          players: igdbMaxPlayers(game),
          releaseDate: igdbReleaseDate(game),
          rating: igdbRating(game),
          description: igdbSummary(game),
        };
      }
      continue;
    }
    const match = await searchRawgGame(variant, {
      wantsDescription: entry.needsDescription,
      platformId: entry.providerIds.rawg,
    });
    if (match) {
      return {
        slugs: match.slugs,
        players: null,
        releaseDate: match.releaseDate,
        rating: match.rating,
        description: match.description,
      };
    }
  }
  return { slugs: [], players: null, releaseDate: null, rating: null, description: null };
}

/**
 * What one provider's search came back with. "busy" marks a ProviderBusyError (routed around, never retried in place, never marked tried);
 * "failed" is a hard/transient failure that exhausted its retry - reported to the entry's merge instead of thrown,
 * so one broken provider cannot discard the answers the others already gave.
**/
type SourceTaskResult =
  | { status: "answered"; match: SourceMatch }
  | { status: "busy" }
  | { status: "failed"; error: Error };

/**
 * One provider's search for one entry, with the transient retry scoped to the source: one flaky provider must neither abort the whole lookup nor
 * re-fire the providers that already answered. Busy errors are deliberately not transient (rateGate.ts),
 * so they propagate out of the retry wrapper immediately and land here as "busy" for the router's bench/defer paths.
**/
async function runSourceTask(
  source: SourceKey,
  entry: PendingEntry,
): Promise<SourceTaskResult> {
  let retried: { ok: true; value: SourceMatch } | { ok: false; error: Error };
  try {
    retried = await withTransientRetry(() => searchSource(source, entry));
  } catch (err) {
    /**
     * ProviderBusyError is non-transient (rateGate.ts), so it always exits through this catch: noteProviderFailure opens the circuit for its Retry-After,
     * and the "busy" result routes the entry around the provider instead of counting a hard failure against it.
    **/
    noteProviderFailure(source, err);
    if (err instanceof ProviderBusyError) return { status: "busy" };
    return {
      status: "failed",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
  if (retried.ok) {
    noteProviderSuccess(source);
    return { status: "answered", match: retried.value };
  }
  // Only a transient failure that exhausted its retry reaches here - busy errors never do.
  noteProviderFailure(source, retried.error);
  /**
   * Transport failures are indistinguishable between providers once they reach the job's log ("fetch failed"), so label them with the source and socket code;
   * the original error stays as `cause`.
  **/
  if (isTransportError(retried.error)) {
    const code = transportErrorCode(retried.error);
    return {
      status: "failed",
      error: new Error(
        `${SOURCE_LABELS[source]} network error: ${retried.error.message}${code ? ` (${code})` : ""}`,
        { cause: retried.error },
      ),
    };
  }
  return { status: "failed", error: retried.error };
}

interface LookupOutcome {
  slugs: string[];
  tried: SourceKey[];
  players: number | null;
  playersTried: SourceKey[];
  summaryTried: SourceKey[];
  releaseDate: string | null;
  description: string | null;
  /**
   * Community rating 0-100: the average (rounded) of every provider that answered with one during this lookup. The fallback chain usually leaves a single source answering,
   * but a deferral retry can layer sources, so several can contribute - their scores average. Null when nobody who answered had a community score.
  **/
  rating: number | null;
  ratingTried: SourceKey[];
  // No source produced an answer (empty routing pool, every candidate circuit-open, or every dispatched search answered "not now" mid-flight) - the entry parks on the bus without counting against the job's error breaker.
  allBusy: boolean;
  /**
   * Sources that were circuit-open (before dispatch, or they answered ProviderBusyError mid-flight) and never answered, so they were not marked tried.
   * When one of them could still serve an unmet need, the entry is deferred to the back of the run and retried once the circuit reopens
   * instead of parking until the next fetch (see usefulSources / MAX_DEFERRALS_PER_RUN).
  **/
  busyUntried: SourceKey[];
  /**
   * Sources deliberately not dispatched this pass because a higher-priority source was asked instead (the RAWG fallback holdback) - never marked tried.
   * When one of them could still serve an unmet need, the entry is deferred to the back of the run for a fallback pass: the higher sources are on its tried-lists by then,
   * so the held-back source dispatches alone. Bus entries settle without theirs - a bus re-check never spends RAWG.
  **/
  heldBack: SourceKey[];
}

/**
 * Which of the entry's still-unmet needs this source could serve, evaluated once at dispatch time when nothing has answered yet: the source is capable of the need
 * (player counts, descriptions and ratings are provider-specific) and the cached lookup hasn't already asked it (unless the entry re-asks everyone - bus/overwrite entries).
 * A source nothing is wanted from is not dispatched and not marked tried.
**/
interface SourceWants {
  genres: boolean;
  players: boolean;
  description: boolean;
  rating: boolean;
}

function sourceWants(
  entry: PendingEntry,
  source: SourceKey,
  honorsTried: boolean,
): SourceWants {
  return {
    genres:
      entry.needsGenres &&
      !(honorsTried && entry.triedSources.includes(source)),
    players:
      entry.needsPlayers &&
      PLAYER_SOURCES.includes(source) &&
      !(honorsTried && entry.playersTriedSources.includes(source)),
    description:
      entry.needsDescription &&
      DESCRIPTION_SOURCES.includes(source) &&
      !(honorsTried && entry.summaryTriedSources.includes(source)),
    rating:
      entry.needsRating &&
      RATING_SOURCES.includes(source) &&
      !(honorsTried && entry.ratingTriedSources.includes(source)),
  };
}

// A lookup whose every dispatched search missed: nothing found - the entry's unmet needs settle into the "" sentinels in applyLookup.
function emptyOutcome(busyUntried: SourceKey[]): LookupOutcome {
  return {
    slugs: [],
    tried: [],
    players: null,
    playersTried: [],
    summaryTried: [],
    releaseDate: null,
    description: null,
    rating: null,
    ratingTried: [],
    allBusy: false,
    busyUntried,
    heldBack: [],
  };
}

// No provider produced an answer at all - same shape, flagged so the entry parks on the bus instead of counting against the error breaker.
function allBusyOutcome(busyUntried: SourceKey[]): LookupOutcome {
  return { ...emptyOutcome(busyUntried), allBusy: true };
}

// Names made entirely of parenthesised/bracketed metadata have nothing to search on - cached as a permanent miss without hitting any API, every source marked tried so no run re-asks.
const EMPTY_NAME_OUTCOME: LookupOutcome = {
  slugs: [],
  tried: [...SOURCE_ORDER],
  players: null,
  playersTried: [...PLAYER_SOURCES],
  summaryTried: [...DESCRIPTION_SOURCES],
  releaseDate: null,
  description: null,
  rating: null,
  ratingTried: [...RATING_SOURCES],
  allBusy: false,
  busyUntried: [],
  heldBack: [],
};

/**
 * Fold every dispatched source's answer into one outcome. Preference order is the static chain (IGDB → ScreenScraper → RAWG):
 * the first genre slugs, player count and description text win, the release date rides along from whoever reported one,
 * and every answering provider's community score averages into the rating. Sources that came back busy or failed never answered:
 * left out of the tried lists so future runs re-ask them, and folded into busyUntried (busy) or the all-failed skip (failed).
 * Sources held back for the fallback wave ride through onto the outcome so applyLookup can decide on their second-wave deferral.
**/
function mergeSourceAnswers(
  participants: SourceKey[],
  wants: Map<SourceKey, SourceWants>,
  results: Map<SourceKey, SourceTaskResult>,
  busyUntried: SourceKey[],
  heldBack: SourceKey[],
): { kind: "outcome"; outcome: LookupOutcome } | { kind: "allFailed"; error: Error } {
  const answered = participants.filter(
    (source) => results.get(source)?.status === "answered",
  );
  if (answered.length === 0) {
    const failures = participants
      .map((source) => results.get(source))
      .filter(
        (result): result is Extract<SourceTaskResult, { status: "failed" }> =>
          result?.status === "failed",
      );
    if (failures.length > 0) {
      return { kind: "allFailed", error: failures[0].error };
    }
    /** 
     * Every dispatched provider answered "not now" mid-flight - the same park-on-the-bus an all-busy pool gets.
     * The retry re-prepares the fallback holdback from scratch, so heldBack is empty here.
    **/
    return {
      kind: "outcome",
      outcome: allBusyOutcome([
        ...new Set([
          ...busyUntried,
          ...participants.filter(
            (source) => results.get(source)?.status === "busy",
          ),
        ]),
      ]),
    };
  }
  const tried: SourceKey[] = [];
  const playersTried: SourceKey[] = [];
  const ratingTried: SourceKey[] = [];
  for (const source of participants) {
    if (results.get(source)?.status !== "answered") continue;
    tried.push(source);
    const want = wants.get(source);
    if (want?.players) playersTried.push(source);
    if (want?.rating) ratingTried.push(source);
  }
  let slugs: string[] = [];
  let players: number | null = null;
  let releaseDate: string | null = null;
  let description: string | null = null;
  const ratingSamples: number[] = [];
  for (const source of SOURCE_ORDER) {
    const result = results.get(source);
    if (!result || result.status !== "answered") continue;
    const match = result.match;
    if (slugs.length === 0 && match.slugs.length > 0) slugs = match.slugs;
    if (players == null && match.players != null) players = match.players;
    if (releaseDate == null && match.releaseDate != null) {
      releaseDate = match.releaseDate;
    }
    // Description text rides along on any description-capable answer (IGDB search, RAWG detail) - first text wins.
    if (description == null && match.description != null) {
      description = match.description;
    }
    if (match.rating != null) ratingSamples.push(match.rating);
  }
  return {
    kind: "outcome",
    outcome: {
      slugs,
      tried,
      players,
      playersTried,
      summaryTried: tried.filter((s) => DESCRIPTION_SOURCES.includes(s)),
      releaseDate,
      description,
      rating:
        ratingSamples.length > 0
          ? Math.round(
            ratingSamples.reduce((sum, value) => sum + value, 0) /
            ratingSamples.length,
          )
          : null,
      ratingTried,
      allBusy: false,
      busyUntried: [
        ...new Set([
          ...busyUntried,
          ...participants.filter(
            (source) => results.get(source)?.status === "busy",
          ),
        ]),
      ],
      heldBack,
    },
  };
}

/**
 * Dispatch-time preparation for one entry: every routing decision, made once up front so the per-source searches can all be queued at once.
 *
 * The candidate pool is the entry's strict per-platform source list (∩ configured right now); within it,
 * sources already tried by a cached miss are skipped (unless the entry rides the bus or overwrites - those re-ask everyone), and circuit-open sources drop out.
 * The surviving sources that can still serve an unmet need become the participants the caller dispatches to the provider pipelines simultaneously - except RAWG,
 * the fallback holdback: while a higher-priority source is being asked, RAWG waits (see the holdback comment below), and the caller learns of it through the returned heldBack list.
 *
 * An entry whose every candidate is circuit-open reports allBusy: the caller parks it on the bus instead of counting a provider outage against the job's consecutive-error breaker.
**/
async function prepareLookup(
  prisma: PrismaClient,
  entry: PendingEntry,
  configured: SourceKey[],
): Promise<
  | { kind: "emptyName" }
  | { kind: "drop" }
  | { kind: "allBusy"; busyUntried: SourceKey[] }
  | {
    kind: "apply";
    participants: SourceKey[];
    wants: Map<SourceKey, SourceWants>;
    busyUntried: SourceKey[];
    heldBack: SourceKey[];
  }
> {
  const honorsTried = !entry.bus && !entry.overwrite;
  /**
   * The run-start snapshot can go stale while later batches work through the queue - a manual tag or player-count edit may have landed meanwhile.
   * Overwrite entries (full recheck) skip the check by design: replacing existing data is their purpose,
   * and the manual rows that must never be replaced were already excluded by the recheck scan.
  **/
  if (
    !entry.overwrite &&
    (entry.needsGenres ||
      entry.needsPlayers ||
      entry.needsDescription ||
      entry.needsRating) &&
    !(await revalidateEntryNeeds(prisma, entry))
  ) {
    return { kind: "drop" };
  }
  // Names made entirely of parenthesised/bracketed metadata have nothing to search on; cache them as permanent misses without hitting any API.
  if (entry.normalizedName.trim().length === 0) {
    return { kind: "emptyName" };
  }
  const available = entry.sources ?? configured;
  const busyPool = available.filter((source) => isProviderBusy(source));
  const pool = available.filter(
    (source) => !isProviderBusy(source) && configured.includes(source),
  );
  /**
   * Busy sources still count as "untried" when they could serve one of the entry's unmet needs - the same per-need capability + tried-list test that admits dispatch participants.
   * Measuring against the genre-wide triedSources alone would bench a source that already served genres but could still serve players,
   * descriptions or ratings, suppressing deferrals and settling needs the benched source never got asked.
  **/
  const busyUntriedOf = (busyPool: SourceKey[]): SourceKey[] =>
    busyPool.filter((source) => {
      if (!configured.includes(source)) return false;
      const want = sourceWants(entry, source, honorsTried);
      return want.genres || want.players || want.description || want.rating;
    });
  if (pool.length === 0) {
    return { kind: "allBusy", busyUntried: busyUntriedOf(busyPool) };
  }
  const participants: SourceKey[] = [];
  const wants = new Map<SourceKey, SourceWants>();
  for (const source of pool) {
    const want = sourceWants(entry, source, honorsTried);
    if (want.genres || want.players || want.description || want.rating) {
      participants.push(source);
      wants.set(source, want);
    }
  }
  /**
   * The RAWG fallback holdback. RAWG is the only source with a hard monthly quota, so while a higher-priority source (IGDB, ScreenScraper) is being asked, RAWG waits:
   * if that wave misses a need RAWG could serve, applyLookup defers the entry once and the retry dispatches RAWG alone (the higher sources are on its tried-lists by then).
   * Platforms only RAWG covers keep their immediate dispatch - no higher source is a participant.
   * Bus entries hold RAWG back without a second wave (their re-check never spends RAWG; its cached miss stands), and full-recheck overwrite entries ask every source deliberately.
  **/
  const heldBack: SourceKey[] = [];
  if (!entry.overwrite && participants.includes("rawg")) {
    const higherAsked = participants.some(
      (source) => SOURCE_ORDER.indexOf(source) < SOURCE_ORDER.indexOf("rawg"),
    );
    if (higherAsked) {
      heldBack.push("rawg");
      participants.splice(participants.indexOf("rawg"), 1);
      wants.delete("rawg");
    }
  }
  return {
    kind: "apply",
    participants,
    wants,
    busyUntried: busyUntriedOf(busyPool),
    heldBack,
  };
}

/**
 * Times an entry may be re-queued at the back of its run while waiting for a busy provider.
 * Each deferral lands it after everything else once more, so the budget only needs to outlast a typical circuit cooldown (Retry-After, else 60s) on a small library;
 * a big queue's tail usually gives the provider time to reopen with a single deferral.
**/
const MAX_DEFERRALS_PER_RUN = 3;

/**
 * Whether a source that did not answer this pass (circuit-open, or held back for the fallback wave) could still serve one of the entry's unmet needs given this outcome:
 * genres settle only on a match's slugs, the other needs on usable data.
**/
function servesUnmetNeed(
  entry: Pick<
    PendingEntry,
    | "needsGenres"
    | "needsPlayers"
    | "needsDescription"
    | "needsRating"
  >,
  outcome: LookupOutcome,
  source: SourceKey,
): boolean {
  const genresMissing = entry.needsGenres && outcome.slugs.length === 0;
  const playersMissing = entry.needsPlayers && outcome.players == null;
  const descriptionMissing =
    entry.needsDescription && outcome.description == null;
  const ratingMissing = entry.needsRating && outcome.rating == null;
  if (
    !genresMissing &&
    !playersMissing &&
    !descriptionMissing &&
    !ratingMissing
  ) {
    return false;
  }
  return genresMissing
    ? true // Every source can serve genres and ratings.
    : (playersMissing && PLAYER_SOURCES.includes(source)) ||
    (descriptionMissing && DESCRIPTION_SOURCES.includes(source)) ||
    (ratingMissing && RATING_SOURCES.includes(source));
}

/**
 * Which of these never-answered sources could still serve one of the entry's unmet needs.
 * Non-empty (for the busy ones) means the lookup is not finished - it merely collided with a busy provider - and the entry should be deferred (retried in this run)
 * rather than parked on the bus for the next one.
 * Non-empty for the held-back ones means the higher-priority wave missed something they serve, so the entry defers for its fallback pass.
**/
function usefulSources(
  entry: Pick<
    PendingEntry,
    | "needsGenres"
    | "needsPlayers"
    | "needsDescription"
    | "needsRating"
  >,
  outcome: LookupOutcome,
  sources: SourceKey[],
): SourceKey[] {
  return sources.filter((source) => servesUnmetNeed(entry, outcome, source));
}

interface PlatformRouting {
  sources: SourceKey[] | null;
  providerIds: PlatformProviderIds;
}

// Strict routing per platform, resolved once per scan - the availability map is process-cached, so this is a map lookup.
function routingFor(
  platformSlug: string,
  availability: Map<string, PlatformProviderIds>,
  configured: SourceKey[],
): PlatformRouting {
  return {
    sources: availableSources(platformSlug, availability, configured),
    providerIds:
      availability.get(platformSlug) ??
      ({ igdb: null, ss: null, rawg: null } as PlatformProviderIds),
  };
}

/**
 * The cached-value fields every scan seeds onto a new entry from its GenreLookup row (absent row means "nothing known yet").
 * applyLookup's upsert must not clobber facts a pass didn't re-fetch, so the entry carries the last-known values through the run.
**/
function cachedFieldsFrom(cachedRow: {
  genres: string;
  players: string | null;
  releaseDate: string | null;
  summary: string | null;
  rating: string | null;
  timeoutSkips: number;
  matcherVersion: number;
} | undefined): {
  cachedGenres: string;
  cachedPlayers: string | null;
  cachedReleaseDate: string | null;
  cachedDescription: string | null;
  cachedRating: string | null;
  timeoutSkips: number;
} {
  return {
    cachedGenres: cachedRow?.genres ?? "",
    cachedPlayers: cachedRow?.players ?? null,
    cachedReleaseDate: cachedRow?.releaseDate ?? null,
    cachedDescription: cachedRow?.summary ?? null,
    cachedRating: cachedRow?.rating ?? null,
    timeoutSkips: cachedRow?.timeoutSkips ?? 0,
  };
}

/**
 * The fields all three scan passes (fresh, bus, recheck) seed identically onto a new entry: identity, strict routing, cached values, fresh deferral counter.
 * Each pass spreads this and declares its own bus/overwrite/needs/tried-list fields, so the shared base cannot drift apart.
 * datYear/manufacturer are seeded from the first game row instead - they are dat facts, not lookup results.
**/
function baseEntry(
  key: string,
  platformSlug: string,
  normalizedName: string,
  routing: PlatformRouting,
  cachedRow: (Parameters<typeof cachedFieldsFrom>[0] & { manual?: boolean }) | undefined,
): Pick<
  PendingEntry,
  | "key"
  | "platformSlug"
  | "normalizedName"
  | "englishName"
  | "gameIds"
  | "sources"
  | "providerIds"
  | "manual"
  | "region"
  | "cachedGenres"
  | "cachedPlayers"
  | "cachedReleaseDate"
  | "cachedDescription"
  | "cachedRating"
  | "timeoutSkips"
  | "deferrals"
> {
  return {
    key,
    platformSlug,
    normalizedName,
    englishName: null,
    region: null,
    gameIds: [],
    sources: routing.sources,
    providerIds: routing.providerIds,
    manual: cachedRow?.manual ?? false,
    ...cachedFieldsFrom(cachedRow),
    deferrals: 0,
  };
}

/**
 * Seed the dat facts onto an entry: the first game row carrying a value wins. Regional variants of one title agree on year and manufacturer in practice;
 * deterministic seeding keeps the scoring context stable across runs.
 * The rom facts absorb as one unit - mixing one row's rom name with another's checksum would fabricate a rom that exists in no dat.
**/
function absorbDatFacts(
  entry: PendingEntry,
  g: {
    datYear: number | null;
    manufacturer: string | null;
    region: string | null;
    romName: string | null;
    romSize: bigint | null;
    romCrc: string | null;
    romMd5: string | null;
  },
): void {
  if (entry.datYear == null) entry.datYear = g.datYear;
  if (entry.manufacturer == null) entry.manufacturer = g.manufacturer;
  if (entry.region == null) entry.region = g.region;
  if (entry.romName == null) {
    entry.romName = g.romName;
    entry.romSize = g.romSize != null ? Number(g.romSize) : null;
    entry.romCrc = g.romCrc;
    entry.romMd5 = g.romMd5;
  }
}

/**
 * Games needing work grouped by (platform slug, normalized title), minus cached lookups that are done for everything those games need.
 * Only rows in the "Games" category enter the queue - demos, coverdiscs, prototypes, bootlegs, hacks, homebrew and the other dat categories stay out of the lookup pipeline entirely,
 * so provider quota is not spent on titles the sources don't catalog and the stats stay about games.
 * A game is pending when it is untagged with an unfinished genre lookup, lacks a player count with an unfinished player lookup,
 * or lacks a description with a never-attempted summary lookup - so entries tagged by runs that didn't fetch players or descriptions still get their count/summary backfilled.
 * A cached genre miss only counts as done once every source available to the platform had its shot - its mapped providers ∩ configured (see availableSources):
 * a provider the console is never routed to can never appear in triedSources, so measuring against all configured sources would leave such misses unexhaustable.
 * Misses whose tried-list covers fewer sources than the pool re-enter the batch when a new source gets configured or mapped.
 *
 * The scan also builds the bus, appended after the fresh entries: keys whose genre miss exhausted every configured source and keys parked after SKIP_GIVE_UP
 * straight runs of provider skips. Bus entries re-query all their available higher-priority sources on every run
 * (their needs come from the games' actual state, not the cached done-flags), because provider catalogs grow - yesterday's miss may match today;
 * RAWG sits out bus re-checks so its monthly quota is not burned re-confirming old misses (a full-recheck run asks it again).
 * Keys whose normalized name is empty stay off the bus: no provider can ever answer for them, so re-queuing would only burn a database write per run.
 *
 * The same pass collects the two side buckets genreStatus reports: - exhausted: untagged titles whose cached miss fully exhausted every configured source
 * (every provider answered "no match"). - parked: keys benched after SKIP_GIVE_UP straight runs of provider skips - no provider ever answered,
 * so they are counted separately from exhausted. Both retry through the bus.
 * A key lands in exactly one of pending/bus; exhausted keys pending only for their player count or summary ride the bus as a whole (the miss gets its re-pass, the count comes along).
 * 
 * Cached English translations keyed by normalized title. "" sentinel rows are left out: a title that needed no translation keeps using its own name as the search key.
**/
async function loadEnglishNames(prisma: Db): Promise<Map<string, string>> {
  const rows = await prisma.translatedTitle.findMany({
    select: { normalizedName: true, englishName: true },
  });
  const out = new Map<string, string>();
  for (const row of rows) {
    if (row.englishName && row.englishName !== "") {
      out.set(row.normalizedName, row.englishName);
    }
  }
  return out;
}

// Seed the cached English translation onto every scanned entry (null when the title has none).
function applyEnglishNames(
  entries: Iterable<PendingEntry>,
  englishByName: Map<string, string>,
): void {
  for (const entry of entries) {
    entry.englishName = englishByName.get(entry.normalizedName) ?? null;
  }
}

async function scanPendingWork(
  prisma: Db,
  configured: SourceKey[],
): Promise<{
  entries: PendingEntry[];
  exhausted: Set<string>;
  parked: Set<string>;
}> {
  const [games, lookups, availability, translations] = await Promise.all([
    prisma.game.findMany({
      where: {
        category: "Games",
        OR: [
          { gameGenre: { none: {} } },
          { maxPlayers: null },
          { description: null },
          { rating: null },
        ],
      },
      select: {
        id: true,
        name: true,
        normalizedName: true,
        maxPlayers: true,
        description: true,
        rating: true,
        datYear: true,
        manufacturer: true,
        region: true,
        romName: true,
        romSize: true,
        romCrc: true,
        romMd5: true,
        _count: { select: { gameGenre: true } },
        platform: { select: { slug: true } },
      },
    }),
    prisma.genreLookup.findMany({
      select: {
        platformSlug: true,
        normalizedName: true,
        genres: true,
        triedSources: true,
        players: true,
        playersTriedSources: true,
        releaseDate: true,
        summary: true,
        summaryTriedSources: true,
        rating: true,
        ratingTriedSources: true,
        timeoutSkips: true,
        matcherVersion: true,
        manual: true,
      },
    }),
    platformProviderIds(prisma),
    loadEnglishNames(prisma),
  ]);
  const cached = new Map(
    lookups.map(
      (l) => [lookupKey(l.platformSlug, l.normalizedName), l] as const,
    ),
  );
  const pending = new Map<string, PendingEntry>();
  const bus = new Map<string, PendingEntry>();
  const exhausted = new Set<string>();
  const parked = new Set<string>();
  const routingBySlug = new Map<string, PlatformRouting>();
  /**
   * Classification per key: regional variants re-run the classifyCachedRow work for every game row,
   * but the state depends only on the cached row and the key's platform (fixed per scan), so it is computed once per distinct key.
   * The classifier gets the platform's available pool - the same list prepareLookup dispatches against - so exhaustion and dispatchability can never disagree.
  **/
  const stateByKey = new Map<string, LookupState>();
  for (const g of games) {
    /**
     * Every import writes the normalizedName column and it is preferred over recomputing here;
     * the normalizeCached fallback is a belt-and-braces guard so a stray "" row doesn't collapse onto the empty lookup key.
    **/
    const normalizedName = g.normalizedName || normalizeCached(g.name);
    const key = lookupKey(g.platform.slug, normalizedName);
    const cachedRow = cached.get(key);
    let routing = routingBySlug.get(g.platform.slug);
    if (routing === undefined) {
      routing = routingFor(g.platform.slug, availability, configured);
      routingBySlug.set(g.platform.slug, routing);
    }
    let state = stateByKey.get(key);
    if (state === undefined) {
      state = cachedRow
        ? classifyCachedRow(cachedRow, routing.sources ?? configured)
        : FRESH_KEY_STATE;
      stateByKey.set(key, state);
    }
    // Untagged with a fully-tried cached miss: every provider answered "no match" - this key rides the bus.
    const missExhausted =
      g._count.gameGenre === 0 &&
      cachedRow?.genres === "" &&
      state.genreDone;
    // Parked keys never got a provider answer at all - the bus is their retry path now.
    const keyParked = state.parked;
    if (missExhausted) exhausted.add(key);
    if (keyParked) parked.add(key);
    // Empty-normalized-name keys count toward the status buckets but stay off the bus: no provider can ever answer for them, so re-queuing would only burn a database write per run.
    const ridesBus =
      (missExhausted || keyParked) && normalizedName.trim().length > 0;

    if (ridesBus) {
      /**
       * Bus entry: needs come from the games' actual state and the cached tried-lists are ignored at dispatch (honorsTried is false - every available higher-priority source re-asks).
       * They still ride on the entry so a miss write unions with the row's history: RAWG sits out bus re-checks,
       * so writing only the re-asked sources would erase its earlier try and demote an exhausted miss back to pending.
      **/
      const entry = bus.get(key) ?? {
        ...baseEntry(key, g.platform.slug, normalizedName, routing, cachedRow),
        datYear: null,
        manufacturer: null,
        region: null,
        romName: null,
        romSize: null,
        romCrc: null,
        romMd5: null,
        bus: true,
        overwrite: false,
        triedSources: cachedRow ? parseTriedSources(cachedRow.triedSources) : [],
        playersTriedSources: cachedRow
          ? parseTriedSources(cachedRow.playersTriedSources)
          : [],
        summaryTriedSources: cachedRow
          ? parseSummaryTriedSources(cachedRow.summary, cachedRow.summaryTriedSources)
          : [],
        ratingTriedSources: cachedRow
          ? parseTriedSources(cachedRow.ratingTriedSources)
          : [],
        needsGenres: false,
        needsPlayers: false,
        needsDescription: false,
        needsRating: false,
      };
      entry.gameIds.push(g.id);
      absorbDatFacts(entry, g);
      entry.needsGenres = entry.needsGenres || g._count.gameGenre === 0;
      entry.needsPlayers = entry.needsPlayers || g.maxPlayers == null;
      entry.needsDescription = entry.needsDescription || g.description == null;
      entry.needsRating = entry.needsRating || g.rating == null;
      bus.set(key, entry);
      continue;
    }

    const needsGenres = g._count.gameGenre === 0 && !state.genreDone;
    const needsPlayers = g.maxPlayers == null && !state.playersDone;
    const needsDescription = g.description == null && !state.descriptionDone;
    const needsRating = g.rating == null && !state.ratingDone;
    if (!needsGenres && !needsPlayers && !needsDescription && !needsRating) continue;
    const entry = pending.get(key) ?? {
      ...baseEntry(key, g.platform.slug, normalizedName, routing, cachedRow),
      datYear: null,
      manufacturer: null,
      region: null,
      romName: null,
      romSize: null,
      romCrc: null,
      romMd5: null,
      bus: false,
      overwrite: false,
      triedSources: cachedRow ? parseTriedSources(cachedRow.triedSources) : [],
      playersTriedSources: cachedRow
        ? parseTriedSources(cachedRow.playersTriedSources)
        : [],
      summaryTriedSources: cachedRow
        ? parseSummaryTriedSources(cachedRow.summary, cachedRow.summaryTriedSources)
        : [],
      ratingTriedSources: cachedRow
        ? parseTriedSources(cachedRow.ratingTriedSources)
        : [],
      needsGenres,
      needsPlayers,
      needsDescription,
      needsRating,
    };
    entry.gameIds.push(g.id);
    absorbDatFacts(entry, g);
    entry.needsGenres = entry.needsGenres || needsGenres;
    entry.needsPlayers = entry.needsPlayers || needsPlayers;
    entry.needsDescription = entry.needsDescription || needsDescription;
    entry.needsRating = entry.needsRating || needsRating;
    pending.set(key, entry);
  }
  applyEnglishNames([...pending.values(), ...bus.values()], translations);
  return { entries: [...pending.values(), ...bus.values()], exhausted, parked };
}

/**
 * The full-recheck scan: every non-manual (platform, title) key of Games-category games,
 * re-verified with overwrite semantics - fresh results replace tags/players/dates/descriptions in place, so a wrong early match gets corrected.
 * Manual rows (GenreLookup.manual) keep their hand-picked tags forever. Keys with an empty normalized name are skipped:
 * they are permanent misses by construction, and overwriting them would erase tags with "".
**/
async function scanRecheckWork(
  prisma: Db,
  configured: SourceKey[],
): Promise<PendingEntry[]> {
  const [games, lookups, availability, translations] = await Promise.all([
    prisma.game.findMany({
      where: { category: "Games" },
      select: {
        id: true,
        name: true,
        normalizedName: true,
        datYear: true,
        manufacturer: true,
        region: true,
        romName: true,
        romSize: true,
        romCrc: true,
        romMd5: true,
        platform: { select: { slug: true } },
      },
    }),
    prisma.genreLookup.findMany({
      select: {
        platformSlug: true,
        normalizedName: true,
        genres: true,
        players: true,
        releaseDate: true,
        summary: true,
        rating: true,
        timeoutSkips: true,
        matcherVersion: true,
        manual: true,
      },
    }),
    platformProviderIds(prisma),
    loadEnglishNames(prisma),
  ]);
  const cached = new Map(
    lookups.map(
      (l) => [lookupKey(l.platformSlug, l.normalizedName), l] as const,
    ),
  );
  const entries = new Map<string, PendingEntry>();
  const routingBySlug = new Map<string, PlatformRouting>();
  for (const g of games) {
    const normalizedName = g.normalizedName || normalizeCached(g.name);
    if (!normalizedName.trim()) continue;
    const key = lookupKey(g.platform.slug, normalizedName);
    const cachedRow = cached.get(key);
    // A manual row's key is never re-verified - hand-picked tags always win.
    if (cachedRow?.manual) continue;
    let routing = routingBySlug.get(g.platform.slug);
    if (routing === undefined) {
      routing = routingFor(g.platform.slug, availability, configured);
      routingBySlug.set(g.platform.slug, routing);
    }
    const entry = entries.get(key) ?? {
      ...baseEntry(key, g.platform.slug, normalizedName, routing, cachedRow),
      datYear: null,
      manufacturer: null,
      region: null,
      romName: null,
      romSize: null,
      romCrc: null,
      romMd5: null,
      bus: true,
      overwrite: true,
      triedSources: [],
      playersTriedSources: [],
      summaryTriedSources: [],
      ratingTriedSources: [],
      needsGenres: true,
      needsPlayers: true,
      needsDescription: true,
      needsRating: true,
    };
    entry.gameIds.push(g.id);
    absorbDatFacts(entry, g);
    entries.set(key, entry);
  }
  applyEnglishNames(entries.values(), translations);
  return [...entries.values()];
}

/**
 * One pending snapshot per job run: the snapshot is taken once (seeded by countPendingLookups at job start) and each chunk pops its batch off it;
 * entries are re-validated per entry in prepareLookup, so concurrent manual edits still win. Games imported after the snapshot wait for the next run.
**/
interface PendingRun {
  entries: PendingEntry[];
  nextIndex: number;
  // Sharing groups for this run (titleSharing.ts), built with the snapshot so every batch sees the same grouping and a title never fetches a lookup its group was about to inherit.
  sharing: TitleSharingSnapshot;
}
let pendingRun: PendingRun | null = null;

/**
 * Drop the run snapshot so the next batch/job rescans from scratch.
 * Job start/stop paths call this - a recheck or settings change mutates what "pending" means, so a new run must never inherit an old snapshot.
**/
export function resetPendingRun(): void {
  pendingRun = null;
}

// Both callers need the configured sources for their own work anyway and hand them in, so seeding a fresh snapshot never re-reads the settings a second time.
async function pendingRunSnapshot(
  prisma: Db,
  configured: SourceKey[],
  mode: GenreRunMode,
): Promise<PendingRun> {
  if (!pendingRun) {
    /**
     * Entries and sharing groups load together: the groups decide which entries inherit instead of searching,
     * so both must come from the same moment or a batch could fetch a title whose twin was about to cover it.
    **/
    const [entries, sharing] = await Promise.all([
      mode === "recheck"
        ? scanRecheckWork(prisma, configured)
        : scanPendingWork(prisma, configured).then((scan) => scan.entries),
      buildTitleSharing(prisma, configured),
    ]);
    pendingRun = { entries, nextIndex: 0, sharing };
  }
  return pendingRun;
}

/**
 * Total pending title count using the exact rule batches use - lets the job seed its remaining count (and thus the ETA) at start,
 * instead of waiting for the first batch of ~100 lookups to land. Also seeds the run snapshot, so the first chunk doesn't repeat this scan.
**/
export async function countPendingLookups(
  prisma: PrismaClient,
  mode: GenreRunMode = "fetch",
): Promise<number> {
  const configured = await configuredSourceKeys();
  const run = await pendingRunSnapshot(prisma, configured, mode);
  return run.entries.length;
}

async function genreIdBySlug(prisma: Db): Promise<Map<string, number>> {
  const rows = await prisma.genre.findMany({
    select: { id: true, slug: true },
  });
  return new Map(rows.map((g) => [g.slug, g.id]));
}

// Look up and apply genres for up to `limit` pending titles. Only one run at a time per server process - overlapping batches would race on the same (gameId, genreId) rows.
let fetchInFlight = false;

export async function fetchGenreChunk(
  prisma: PrismaClient,
  limit = 100,
  onProgress?: (delta: GenreProgress) => void,
  exclude?: Set<string>,
  mode: GenreRunMode = "fetch",
): Promise<GenreFetchChunk> {
  if (fetchInFlight) {
    throw new Error(
      "A genre fetch is already running - wait for it to finish and try again.",
    );
  }
  fetchInFlight = true;
  try {
    return await runFetchGenreChunk(prisma, limit, onProgress, exclude, mode);
  } catch (err) {
    /**
     * A failed run drops the snapshot so the next one rescans - completed entries wrote their GenreLookup rows,
     * and a stale queue would re-serve half-processed state under whatever changed.
    **/
    resetPendingRun();
    throw err;
  } finally {
    fetchInFlight = false;
  }
}

export interface GenreBatchRunHooks {
  mode: GenreRunMode;
  // Lookup keys to skip for this run (the server job's skippedThisRun); CLI runs omit it.
  exclude?: Set<string>;
  // Checked before each batch; true ends the run, keeping the work completed so far.
  shouldStop?: () => boolean;
  // Fired per completed title with totals cumulative across the whole run.
  onProgress?: (totals: GenreProgress) => void;
  // Fired after each completed batch with its 1-based number and the remaining count.
  onBatch?: (batch: number, remaining: number) => void;
}

/**
 * Runs fetchGenreChunk batches until the pending queue is drained. The server job and the CLI script share this one loop so they cannot drift on the run invariants:
 * batch size, the stop rule (nothing processed or nothing remaining), and the inter-batch pause.
**/
export async function runGenreBatches(
  prisma: PrismaClient,
  hooks: GenreBatchRunHooks,
): Promise<GenreProgress & { batches: number; lastRemaining: number }> {
  const totals: GenreProgress = { processed: 0, matched: 0, missed: 0, taggedGames: 0, skipped: 0, deferred: 0 };
  let batches = 0;
  let lastRemaining = 0;
  const configured = await configuredSourceKeys();
  for (; ;) {
    if (hooks.shouldStop?.()) break;
    batches += 1;
    const chunk = await fetchGenreChunk(prisma, GENRE_BATCH_SIZE, (delta) => {
      totals.processed += delta.processed;
      totals.matched += delta.matched;
      totals.missed += delta.missed;
      totals.taggedGames += delta.taggedGames;
      totals.skipped += delta.skipped;
      totals.deferred += delta.deferred;
      hooks.onProgress?.(totals);
    }, hooks.exclude, hooks.mode);
    lastRemaining = chunk.remaining;
    hooks.onBatch?.(batches, chunk.remaining);
    if (chunk.processed === 0 || chunk.remaining === 0) break;
    await new Promise((resolve) => setTimeout(resolve, GENRE_BATCH_PAUSE_MS));
  }
  /**
   * Re-align the shared groups once the run settled: members whose representative landed too late in the run (or that already carried divergent pre-sharing data)
   * get its results now, so one game ends the run with one rating and one category set everywhere it appears. Idempotent and hit-only (titleSharing.unifySharedTitles);
   * a failure logs and leaves the next run to re-align rather than failing a run whose lookups all landed.
  **/
  try {
    const unified = await unifySharedTitles(prisma, configured);
    if (unified > 0) {
      console.log(
        `Shared-title pass: aligned ${unified} same-game title keys with their group's data`,
      );
    }
  } catch (err) {
    console.error(
      "Shared-title unify pass failed - same-game ratings/categories may stay divergent until the next run:",
      err instanceof Error ? err.message : err,
    );
  }
  return { ...totals, batches, lastRemaining };
}

/**
 * The GenreLookup column payload both write paths upsert - all progress/carry-over fields, composite key excluded.
 * The tried-list fields are optional because parkSkippedEntry's UPDATE deliberately omits them
 * (a skip must not overwrite the row's accumulated lists with the entry's seeded ones); the CREATE path always passes them.
**/
type LookupWriteData = {
  genres: string;
  triedSources?: string;
  players: string | null;
  playersTriedSources?: string;
  releaseDate: string | null;
  summary: string | null;
  summaryTriedSources?: string;
  rating: string | null;
  ratingTriedSources?: string;
  timeoutSkips?: number;
  matcherVersion?: number;
};

/**
 * The composite-key GenreLookup upsert both write paths share: parking a skipped entry and recording a finished lookup differ only in payload
 * (and the update's timeoutSkips handling), never in shape.
**/
async function upsertLookup(
  prisma: Db,
  entry: Pick<PendingEntry, "platformSlug" | "normalizedName">,
  data: LookupWriteData,
  update: LookupWriteData,
): Promise<void> {
  await prisma.genreLookup.upsert({
    where: {
      platformSlug_normalizedName: {
        platformSlug: entry.platformSlug,
        normalizedName: entry.normalizedName,
      },
    },
    create: {
      platformSlug: entry.platformSlug,
      normalizedName: entry.normalizedName,
      ...data,
    },
    update,
  });
}

/**
 * Record a fetch-run skip (provider timeouts/errors, or every source busy) on the lookup row: the counter bumps once per run and, at SKIP_GIVE_UP straight skips,
 * classifyCachedRow reports the key as parked, which feeds the status panel's parked bucket.
 * The bus retries parked keys on every run regardless, so parking never benches a title - it only labels why it has no data.
 * The write only bumps the counter and preserves whatever cached values existed - a skipped title has received no provider answers,
 * so inflating triedSources or marking the summary asked here would counterfeit a "no match after full lookup". Any successful lookup resets the counter.
**/
async function parkSkippedEntry(
  prisma: Db,
  entry: Pick<
    PendingEntry,
    | "platformSlug"
    | "normalizedName"
    | "triedSources"
    | "playersTriedSources"
    | "summaryTriedSources"
    | "ratingTriedSources"
    | "cachedGenres"
    | "cachedPlayers"
    | "cachedReleaseDate"
    | "cachedDescription"
    | "cachedRating"
    | "timeoutSkips"
  >,
): Promise<void> {
  /**
   * The CREATE payload seeds a fresh row with the entry's tried-lists - a CREATE only fires when no row exists,
   * where those lists are empty for every scan pass and "nothing has been asked yet" is accurate.
   * The UPDATE payload omits them entirely: parking must never overwrite the row's accumulated tried-lists with the entry's seeded ones,
   * which would demote an exhausted miss back to pending. Cached values ride along unchanged.
   * matcherVersion is deliberately absent: no selection rule evaluated this row, so parking must not launder a stale miss into a current-rules one.
  **/
  await upsertLookup(
    prisma,
    entry,
    {
      genres: entry.cachedGenres,
      triedSources: entry.triedSources.join(","),
      players: entry.cachedPlayers,
      playersTriedSources: entry.playersTriedSources.join(","),
      releaseDate: entry.cachedReleaseDate,
      summary: entry.cachedDescription,
      summaryTriedSources: entry.summaryTriedSources.join(","),
      rating: entry.cachedRating,
      ratingTriedSources: entry.ratingTriedSources.join(","),
      timeoutSkips: entry.timeoutSkips + 1,
    },
    {
      genres: entry.cachedGenres,
      players: entry.cachedPlayers,
      releaseDate: entry.cachedReleaseDate,
      summary: entry.cachedDescription,
      rating: entry.cachedRating,
      timeoutSkips: entry.timeoutSkips + 1,
    },
  );
}

/**
 * The run-start snapshot can go stale while later batches work through the queue - a manual tag or player-count edit may have landed meanwhile.
 * Re-validate cheaply before hitting any provider; manual edits always win.
 * Mutates the entry's needs-flags down to what is still missing and returns whether anything remains.
**/
async function revalidateEntryNeeds(
  prisma: Db,
  entry: PendingEntry,
): Promise<boolean> {
  // One round trip covers the tallies: per-variant genre count + maxPlayers + description + rating.
  const variants = await prisma.game.findMany({
    where: { id: { in: entry.gameIds } },
    select: {
      maxPlayers: true,
      description: true,
      rating: true,
      _count: { select: { gameGenre: true } },
    },
  });
  const taggedVariants = variants.filter((v) => v._count.gameGenre > 0).length;
  const variantsWithoutPlayers = variants.filter(
    (v) => v.maxPlayers == null,
  ).length;
  const variantsWithoutDescription = variants.filter(
    (v) => v.description == null,
  ).length;
  const variantsWithoutRating = variants.filter((v) => v.rating == null).length;
  entry.needsGenres = entry.needsGenres && taggedVariants === 0;
  entry.needsPlayers = entry.needsPlayers && variantsWithoutPlayers > 0;
  entry.needsDescription =
    entry.needsDescription && variantsWithoutDescription > 0;
  entry.needsRating = entry.needsRating && variantsWithoutRating > 0;
  return (
    entry.needsGenres ||
    entry.needsPlayers ||
    entry.needsDescription ||
    entry.needsRating
  );
}

/**
 * Apply one entry's merged lookup outcome: cache it in GenreLookup and tag the entry's games. Returns the tallies for the chunk counters;
 * `skipped` carries the error message when the entry was abandoned after retries,
 * `busySkip` marks provider-outage skips that must not trip the job's consecutive-error breaker (their titles simply ride the bus),
 * and `deferred` re-queues the entry at the back of the run for a retry once a busy provider recovers.
**/
async function applyLookup(
  prisma: PrismaClient,
  entry: PendingEntry,
  configured: SourceKey[],
  outcome: LookupOutcome,
  genreIds: Map<string, number>,
): Promise<{
  matched: boolean;
  taggedGames: number;
  skipped?: string;
  busySkip?: boolean;
  deferred?: boolean;
}> {
  const {
    slugs,
    tried,
    players,
    playersTried,
    summaryTried,
    releaseDate,
    description,
    rating,
    ratingTried,
    allBusy,
  } = outcome;
  /**
   * Two reasons requeue an entry at the back of the run instead of settling it, partial results already written:
   * A busy provider cut the lookup short while it could still have served an unmet need ("missing on IGDB, RAWG busy") retried in THIS run once the circuit reopens.
   * RAWG sat out the first wave for the fallback holdback and the higher-priority sources missed a need RAWG serves - the retry dispatches RAWG alone,
   * since applyLookup already put them on the entry's tried-lists below.
   * Bus entries skip this second reason: their re-check never spends RAWG, so a fresh higher-source miss just settles.
   * Full-recheck entries don't defer: a recheck is a deliberate one-shot pass, and re-querying its half-finished titles would double the provider burn;
   * leftovers ride the next run's bus like any other miss.
  **/
  const defer =
    !entry.overwrite &&
    (usefulSources(entry, outcome, outcome.busyUntried).length > 0 ||
      (entry.bus ? false : usefulSources(entry, outcome, outcome.heldBack).length > 0)) &&
    entry.deferrals < MAX_DEFERRALS_PER_RUN;
  if (allBusy && !defer) {
    await parkSkippedEntry(prisma, entry);
    return {
      matched: false,
      taggedGames: 0,
      skipped: "every available provider is busy or unconfigured",
      busySkip: true,
    };
  }
  if (allBusy && defer) {
    // Nothing ran and nothing was learned - straight back into the queue.
    return { matched: false, taggedGames: 0, deferred: true };
  }
  // Merge with the sources the cached miss had already tried so retries never lose earlier progress.
  const triedAll = [...new Set([...entry.triedSources, ...tried])];
  const playersTriedAll = [
    ...new Set([...entry.playersTriedSources, ...playersTried]),
  ];
  const summaryTriedAll = [
    ...new Set([...entry.summaryTriedSources, ...summaryTried]),
  ];
  const ratingTriedAll = [
    ...new Set([...entry.ratingTriedSources, ...ratingTried]),
  ];
  if (defer) {
    // The deferred retry must start where this attempt left off, so record who answered.
    entry.triedSources = triedAll;
    entry.playersTriedSources = playersTriedAll;
    entry.summaryTriedSources = summaryTriedAll;
    entry.ratingTriedSources = ratingTriedAll;
  }
  const genresValue = entry.needsGenres ? slugs.join(",") : entry.cachedGenres;
  /**
   * The "" ("asked, none available") sentinels mark the players/rating needs done, so they are only written once every capable source in the entry's available pool has been asked
   * the same exhaustion rule isPlayersDone/isRatingDone classify by.
   * A capable source that failed after retry or was benched must leave the cached value in place so it still gets its shot.
   * (RAWG is not player-capable, so a RAWG-only pass must never settle the players need.)
  **/
  const available = entry.sources ?? configured;
  const allPlayersSourcesTried = PLAYER_SOURCES.every(
    (s) => !available.includes(s) || playersTriedAll.includes(s),
  );
  const playersValue = entry.needsPlayers
    ? players != null
      ? String(players)
      : allPlayersSourcesTried
        ? ""
        : entry.cachedPlayers
    : entry.cachedPlayers;
  // The date rides along, so only a source that actually reported one replaces the cached value; otherwise keep whatever was known.
  const releaseDateValue = releaseDate ?? entry.cachedReleaseDate;
  // Same ride-along rule as the date: keep the cached score when this pass saw none.
  const allRatingSourcesTried = RATING_SOURCES.every(
    (s) => !available.includes(s) || ratingTriedAll.includes(s),
  );
  const ratingValue = entry.needsRating
    ? rating != null
      ? String(rating)
      : allRatingSourcesTried
        ? ""
        : entry.cachedRating
    : entry.cachedRating;
  /**
   * Description text from any description-capable source replaces the cached value; with no text anywhere, the "" ("asked, none available")
   * sentinel is only written once every description-capable source in the entry's available pool has been asked - the same exhaustion rule isPlayersDone/isRatingDone classify by.
   * A source the platform never routes to can't be asked, so it must not hold the sentinel open. Otherwise the cached value persists so the untried sources still get their shot.
   * (Cached "" rows without a tried-list count as IGDB-asked via parseSummaryTriedSources.)
  **/
  const allDescriptionSourcesTried = DESCRIPTION_SOURCES.every(
    (s) => !available.includes(s) || summaryTriedAll.includes(s),
  );
  const summaryValue = description
    ? description
    : entry.needsDescription && allDescriptionSourcesTried
      ? ""
      : entry.cachedDescription;

  const lookupData = {
    genres: genresValue,
    triedSources: triedAll.join(","),
    players: playersValue,
    playersTriedSources: playersTriedAll.join(","),
    releaseDate: releaseDateValue,
    summary: summaryValue,
    summaryTriedSources: summaryTriedAll.join(","),
    rating: ratingValue,
    ratingTriedSources: ratingTriedAll.join(","),
    // The matcher version stamps the rules that produced this row, so old misses re-open under new ones.
    matcherVersion: MATCHER_VERSION,
  };
  /**
   * Miss-driven translation: a gated title settling with no match under its own name is the one moment an English name can rescue it - translate once
   * (cached forever; a 429 benches translation internally) and the bus re-asks with the English variants on the next run.
   * Titles that already carry a translation, or whose region never gated them in, spend nothing.
  **/
  if (
    slugs.length === 0 &&
    entry.needsGenres &&
    entry.englishName == null &&
    needsTranslation(entry.region, entry.normalizedName)
  ) {
    void ensureTranslation(prisma, entry.normalizedName, entry.region);
  }
  /**
   * The cache row and the game writes must land atomically: a crash in between would leave the games untagged while the cache says "done",
   * and the pending scan never re-queues them (needsGenres is false once the cache holds genres) - they'd stay stranded until a full recheck or platform re-import.
  **/
  return prisma.$transaction(async (tx) => {
    await upsertLookup(
      tx,
      entry,
      lookupData,
      /**
       * A successful lookup clears the timeout-parking history. `manual` is never written here:
       * a manual row keeps its flag (and its genres, via cachedGenres) even when players/description get filled.
      **/
      { ...lookupData, timeoutSkips: 0 },
    );

    if (entry.overwrite) {
      return applyOverwriteResult(
        tx,
        entry,
        { slugs, players, releaseDate, description, rating },
        playersValue,
        summaryValue,
        ratingValue,
        genreIds,
      );
    }

    return applyFillResult(
      tx,
      entry,
      { slugs, players, releaseDate, description, rating },
      defer,
      genreIds,
    );
  });
}

// Cross product of the entry's game ids with the matched slugs' genre ids; slugs with no Genre row drop out.
function buildGenrePairs(
  gameIds: number[],
  slugs: string[],
  genreIds: Map<string, number>,
): { gameId: number; genreId: number }[] {
  const pairs: { gameId: number; genreId: number }[] = [];
  for (const gameId of gameIds) {
    for (const slug of slugs) {
      const genreId = genreIds.get(slug);
      if (genreId) pairs.push({ gameId, genreId });
    }
  }
  return pairs;
}

/**
 * Full recheck write path: fresh values replace the games' fields outright - correcting a wrong early match is the point.
 * Fields only clear to null when the lookup's settle rules say the miss was exhaustive (the "" sentinels), and a total genre miss wipes whatever tags the old match left.
**/
async function applyOverwriteResult(
  prisma: Db,
  entry: PendingEntry,
  found: Pick<
    LookupOutcome,
    "slugs" | "players" | "releaseDate" | "description" | "rating"
  >,
  playersValue: string | null,
  summaryValue: string | null,
  ratingValue: string | null,
  genreIds: Map<string, number>,
): Promise<{ matched: boolean; taggedGames: number }> {
  if (found.players != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { maxPlayers: found.players },
    });
  } else if (playersValue === "") {
    /**
     * Every player-capable source answered with no count - an old (mistaken) count is cleared.
     * A null playersValue means the ask was not exhaustive (a capable source failed or was benched), so whatever the games already have must stand.
    **/
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds }, maxPlayers: { not: null } },
      data: { maxPlayers: null },
    });
  }
  if (found.releaseDate != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { releaseDate: found.releaseDate },
    });
  }
  // No fresh description text only clears when the ask was exhaustive - same rule as the "" sentinel in applyLookup.
  if (found.description != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { description: found.description },
    });
  } else if (summaryValue === "") {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { description: null },
    });
  }
  if (found.rating != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { rating: found.rating },
    });
  } else if (ratingValue === "") {
    // No community score anywhere - clear any score the old (mistaken) match left behind.
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds } },
      data: { rating: null },
    });
  }
  if (found.slugs.length === 0) {
    // The fresh pass found no match at all - clear whatever tags the old (mistaken) match left.
    await prisma.gameGenre.deleteMany({
      where: { gameId: { in: entry.gameIds } },
    });
    return { matched: false, taggedGames: 0 };
  }
  await prisma.gameGenre.deleteMany({
    where: { gameId: { in: entry.gameIds } },
  });
  const pairs = buildGenrePairs(entry.gameIds, found.slugs, genreIds);
  for (let i = 0; i < pairs.length; i += WRITE_CHUNK) {
    await prisma.gameGenre.createMany({
      data: pairs.slice(i, i + WRITE_CHUNK),
    });
  }
  return {
    matched: true,
    taggedGames: new Set(pairs.map((p) => p.gameId)).size,
  };
}

// Normal (non-recheck) write path: every value lands only where still unknown - games that already carry data are filled, never replaced.
async function applyFillResult(
  prisma: Db,
  entry: PendingEntry,
  found: Pick<
    LookupOutcome,
    "slugs" | "players" | "releaseDate" | "description" | "rating"
  >,
  defer: boolean,
  genreIds: Map<string, number>,
): Promise<{ matched: boolean; taggedGames: number; deferred?: boolean }> {
  // Player counts land on every variant of the title that doesn't have one.
  if (found.players != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds }, maxPlayers: null },
      data: { maxPlayers: found.players },
    });
  }

  if (found.releaseDate != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds }, releaseDate: null },
      data: { releaseDate: found.releaseDate },
    });
  }

  if (found.description != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds }, description: null },
      data: { description: found.description },
    });
  }

  if (found.rating != null) {
    await prisma.game.updateMany({
      where: { id: { in: entry.gameIds }, rating: null },
      data: { rating: found.rating },
    });
  }

  if (found.slugs.length === 0) {
    return { matched: false, taggedGames: 0, ...(defer ? { deferred: true } : {}) };
  }

  /**
   * The batch snapshot was taken before the queries ran; a concurrent tag edit or finished entry may have written some pairs already.
   * SQLite createMany has no skipDuplicates, so filter what exists.
   * The existence query is narrowed to the slugs' genre ids - pairs outside them are never inserted, so their presence is irrelevant.
  **/
  const pairs = buildGenrePairs(entry.gameIds, found.slugs, genreIds);
  if (pairs.length === 0) {
    return { matched: true, taggedGames: 0, ...(defer ? { deferred: true } : {}) };
  }
  const existing = await prisma.gameGenre.findMany({
    where: {
      gameId: { in: entry.gameIds },
      genreId: { in: [...new Set(pairs.map((p) => p.genreId))] },
    },
    select: { gameId: true, genreId: true },
  });
  const present = new Set(
    existing.map((row) => `${row.gameId}:${row.genreId}`),
  );
  const rows = pairs.filter((p) => !present.has(`${p.gameId}:${p.genreId}`));
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    await prisma.gameGenre.createMany({ data: rows.slice(i, i + WRITE_CHUNK) });
  }
  return {
    matched: true,
    taggedGames: new Set(rows.map((row) => row.gameId)).size,
    ...(defer ? { deferred: true } : {}),
  };
}

/**
 * Per-provider pipeline depths: how many of each provider's search tasks may be in flight at once.
 * Each pipeline drains its own queue, so the providers work simultaneously - a title's searches sit in per-provider queues instead of a generic worker,
 * and a slow ScreenScraper search never idles the IGDB and RAWG pipes. Sized to each provider's ceiling,
 * which the rate gates still enforce: IGDB's 275ms gate saturates at 4, RAWG's 3.7s gate (~16 requests/min on the free plan) at 2.
 * ScreenScraper lookups are ~1s each (jeuInfos rom hits answer fastest, fuzzy recherche a bit slower),
 * so 8 workers keep the pipe busy while the quota-paced gate (250ms-1.2s spacing) controls the actual request rate
 * and the depth is additionally capped to the account's thread allowance at runtime - see ssWorkerDepth below.
**/
const SOURCE_WORKER_COUNTS: Record<SourceKey, number> = {
  igdb: 4,
  ss: 8,
  rawg: 2,
};

/**
 * The ScreenScraper pipeline depth, capped to the account's allowed concurrent requests (ssuserInfos maxthreads, cached for a day by screenscraper.ts):
 * in-flight searches must never exceed the documented thread allowance - a 429 from thread overrun is wasted latency even though the busy circuit absorbs it.
 * Falls back to the table depth when the account info is unavailable (unconfigured quota endpoint, network trouble).
**/
async function ssWorkerDepth(): Promise<number> {
  const quota = await ssUserQuota();
  if (quota == null) return SOURCE_WORKER_COUNTS.ss;
  return Math.max(1, Math.min(SOURCE_WORKER_COUNTS.ss, quota.maxThreads));
}

/**
 * A handful of entries in a row whose every dispatched provider failed (after retry) means the provider (or the network) is properly down
 * halt instead of burning two timeouts per title. Any answered source resets the streak.
 * Busy skips (every source circuit-open or unconfigured) do not count: those entries park on the bus and the rest of the queue keeps working through its other providers.
**/
const CONSECUTIVE_SKIP_LIMIT = 5;

async function runFetchGenreChunk(
  prisma: PrismaClient,
  limit: number,
  onProgress?: (delta: GenreProgress) => void,
  exclude?: Set<string>,
  mode: GenreRunMode = "fetch",
): Promise<GenreFetchChunk> {
  await ensureGenreRows(prisma);
  const configured = await configuredSourceKeys();
  const run = await pendingRunSnapshot(prisma, configured, mode);

  // Pop the next batch off the run snapshot; titles skipped earlier in this run (in `exclude`) are passed over without counting as processed.
  const batch: PendingEntry[] = [];
  while (batch.length < limit && run.nextIndex < run.entries.length) {
    const entry = run.entries[run.nextIndex];
    run.nextIndex += 1;
    if (exclude?.has(entry.key)) {
      continue;
    }
    batch.push(entry);
  }
  if (batch.length === 0) {
    resetPendingRun();
    return { processed: 0, matched: 0, taggedGames: 0, remaining: 0 };
  }

  const genreIds = await genreIdBySlug(prisma);
  let matched = 0;
  let taggedGames = 0;
  let consecutiveSkips = 0;
  let lastSkipMessage = "";
  const failures: unknown[] = [];
  // Every key present in this run's snapshot - a representative outside it will never land, so an inheritor waiting on it must search for itself instead of deferring (resolveSharing)./
  const queuedKeys = new Set(run.entries.map((entry) => entry.key));

  /**
   * A dispatched entry: its per-source searches are queued on their provider pipelines and the results collect here until the last one lands,
   * which triggers the apply step (cache write, game tags, progress). `preset` carries a fixed outcome for entries that skip the pipelines entirely
   * (permanent-miss names, all-busy pools, nothing left to ask).
  **/
  interface Dispatched {
    entry: PendingEntry;
    preset: LookupOutcome | null;
    participants: SourceKey[];
    wants: Map<SourceKey, SourceWants>;
    busyUntried: SourceKey[];
    // Sources held back for the fallback wave (prepareLookup's RAWG holdback) - threaded onto the merged outcome so applyLookup can defer for their pass.
    heldBack: SourceKey[];
    pending: number;
    results: Map<SourceKey, SourceTaskResult>;
  }

  const queues: Record<
    SourceKey,
    { dispatched: Dispatched; source: SourceKey }[]
  > = { igdb: [], ss: [], rawg: [] };
  const cursors: Record<SourceKey, number> = { igdb: 0, ss: 0, rawg: 0 };
  const finalizations: Promise<void>[] = [];

  const tallyResult = (
    entry: PendingEntry,
    result: {
      matched: boolean;
      taggedGames: number;
      skipped?: string;
      busySkip?: boolean;
      deferred?: boolean;
      // Needs were already filled when revalidation ran (manual edits win) - neither a miss nor a skip.
      dropped?: boolean;
    },
  ): void => {
    /**
     * Deferred: back onto the run's tail for an in-run retry once the busy provider's circuit reopens.
     * Not excluded, not parked, no streak impact - the entry simply hasn't had its turn yet.
     * A partial match still counts; the retry's re-validation will find the games tagged and won't count them twice.
    **/
    if (result.deferred) {
      if (result.matched) matched += 1;
      taggedGames += result.taggedGames;
      entry.deferrals += 1;
      run.entries.push(entry);
      onProgress?.({
        processed: 0,
        matched: result.matched ? 1 : 0,
        missed: 0,
        taggedGames: result.taggedGames,
        skipped: 0,
        deferred: 1,
      });
      return;
    }
    if (result.matched) matched += 1;
    taggedGames += result.taggedGames;
    if (result.skipped) {
      lastSkipMessage = result.skipped;
      exclude?.add(entry.key);
      if (!result.busySkip) {
        consecutiveSkips += 1;
        if (
          consecutiveSkips >= CONSECUTIVE_SKIP_LIMIT &&
          failures.length === 0
        ) {
          failures.push(
            new Error(
              `${CONSECUTIVE_SKIP_LIMIT} lookups in a row failed after retry - provider or network down? Last error: ${lastSkipMessage}`,
            ),
          );
        }
      }
    } else {
      consecutiveSkips = 0;
    }
    onProgress?.({
      processed: 1,
      matched: result.matched ? 1 : 0,
      missed: !result.matched && !result.skipped && !result.dropped ? 1 : 0,
      taggedGames: result.taggedGames,
      skipped: result.skipped ? 1 : 0,
      deferred: 0,
    });
  };

  const finalizeDispatched = async (dispatched: Dispatched): Promise<void> => {
    try {
      let result: {
        matched: boolean;
        taggedGames: number;
        skipped?: string;
        busySkip?: boolean;
        deferred?: boolean;
      };
      if (dispatched.preset) {
        result = await applyLookup(
          prisma,
          dispatched.entry,
          configured,
          dispatched.preset,
          genreIds,
        );
      } else {
        const merged = mergeSourceAnswers(
          dispatched.participants,
          dispatched.wants,
          dispatched.results,
          dispatched.busyUntried,
          dispatched.heldBack,
        );
        if (merged.kind === "allFailed") {
          // Every dispatched provider failed after its retry - park the entry, breaker streak included.
          await parkSkippedEntry(prisma, dispatched.entry);
          result = {
            matched: false,
            taggedGames: 0,
            skipped: errMessage(merged.error),
          };
        } else {
          result = await applyLookup(
            prisma,
            dispatched.entry,
            configured,
            merged.outcome,
            genreIds,
          );
        }
      }
      tallyResult(dispatched.entry, result);
    } catch (err) {
      // An apply that dies (DB trouble) must not take the whole batch down mid-write; the breaker halts the queues instead and the error propagates once everything drained.
      if (failures.length === 0) failures.push(err);
      else console.error("Additional apply failure (first failure propagates)", err);
    }
  };

  // The last task to land for an entry fires its apply step, so cache writes and progress still land per title while the pipelines drain.
  const settle = (dispatched: Dispatched): void => {
    dispatched.pending -= 1;
    if (dispatched.pending === 0) {
      finalizations.push(finalizeDispatched(dispatched));
    }
  };

  // One pipeline worker: drains its provider's queue in order. The provider rate gates space the actual request starts; the worker count only decides how many slow answers overlap.
  const pump = async (source: SourceKey): Promise<void> => {
    for (; ;) {
      const task = queues[source][cursors[source]];
      if (task === undefined) return;
      cursors[source] += 1;
      if (failures.length > 0) {
        /**
         * The error breaker tripped mid-batch: abandon the queue's tail without network calls,
         * failing those tasks so every dispatched entry still finalizes (as skips) and the batch ends promptly.
        **/
        task.dispatched.results.set(task.source, {
          status: "failed",
          error:
            failures[0] instanceof Error
              ? failures[0]
              : new Error(String(failures[0])),
        });
        settle(task.dispatched);
        continue;
      }
      task.dispatched.results.set(
        task.source,
        await runSourceTask(task.source, task.dispatched.entry),
      );
      settle(task.dispatched);
    }
  };

  /**
   * Fan the whole batch out before draining: every entry's per-source searches land on their provider's queue at once,
   * so each pipeline drains with full depth - a generic worker pool claiming one title at a time would idle the fast pipes whenever a slow ScreenScraper search held the title.
   * Dispatch is sequential (one revalidation read per entry), then all SOURCE_WORKER_COUNTS pipelines drain concurrently, then the tail applies finish.
   * A fatal error during dispatch aborts the batch outright (no search has started yet);
   * a fatal error during apply is collected in `failures` so the other applies finish - their GenreLookup rows keep the progress durable
   *  then propagates so the job halts with lastError. Skipped entries leave no row (retrying next run) and are added to `exclude` so later batches this run don't pick them up again.
   * 
   * Preset entries start their finalize writes during dispatch, so a prepareLookup failure later in the loop must not leave them unawaited:
   * fetchGenreChunk's catch drops the run snapshot and a rescan could race still-in-flight lookups.
   * The drain runs even when dispatch aborts; queued searches that never started simply stay pending and are re-scanned next run.
  **/
  try {
    for (const entry of batch) {
      const prepared = await prepareLookup(prisma, entry, configured);
      if (prepared.kind === "drop") {
        // Revalidation found every need already filled (manual edits win) - count it and move on.
        tallyResult(entry, { matched: false, taggedGames: 0, dropped: true });
        continue;
      }
      if (prepared.kind === "apply" && !entry.manual) {
        const repKey = run.sharing.index.representativeOf.get(entry.key);
        if (repKey) {
          /**
           * Shared-title members never duplicate their representative's search: they inherit its cached hits (no provider call), wait for it when it is still queued in this run,
           * or - once it settled without covering their needs - search for themselves with the English variants in searchVariantsOf (see titleSharing.resolveSharing).
          **/
          const shared = await resolveSharing(
            prisma,
            entry,
            repKey,
            run.sharing.index,
            configured,
            genreIds,
            queuedKeys.has(repKey),
          );
          if (shared.kind === "inherit") {
            tallyResult(entry, {
              matched: shared.matched,
              taggedGames: shared.taggedGames,
            });
            continue;
          }
          if (shared.kind === "wait") {
            if (entry.deferrals < MAX_DEFERRALS_PER_RUN) {
              tallyResult(entry, { matched: false, taggedGames: 0, deferred: true });
            } else {
              // Out of in-run retries - leave the needs open for the next run's inherit instead of burning a duplicate search; the end-of-run unify pass catches late landings.
              tallyResult(entry, { matched: false, taggedGames: 0, dropped: true });
            }
            continue;
          }
        }
      }
      const dispatched: Dispatched = {
        entry,
        preset: null,
        participants: [],
        wants: new Map(),
        busyUntried: [],
        heldBack: [],
        pending: 0,
        results: new Map(),
      };
      if (prepared.kind === "emptyName") {
        dispatched.preset = EMPTY_NAME_OUTCOME;
      } else if (prepared.kind === "allBusy") {
        dispatched.preset = allBusyOutcome(prepared.busyUntried);
      } else {
        dispatched.participants = prepared.participants;
        dispatched.wants = prepared.wants;
        dispatched.busyUntried = prepared.busyUntried;
        dispatched.heldBack = prepared.heldBack;
        if (prepared.participants.length === 0) {
          // The cached tried-lists cover every configured source for what this entry needs - nothing to ask, apply the empty outcome.
          dispatched.preset = emptyOutcome(prepared.busyUntried);
        } else {
          dispatched.pending = prepared.participants.length;
          for (const source of prepared.participants) {
            queues[source].push({ dispatched, source });
          }
        }
      }
      if (dispatched.pending === 0) {
        finalizations.push(finalizeDispatched(dispatched));
      }
    }
  } finally {
    await Promise.all(finalizations);
  }
  // The SS depth resolves the account's thread allowance first (cached after the first chunk).
  const workerCounts: Record<SourceKey, number> = {
    ...SOURCE_WORKER_COUNTS,
    ss: await ssWorkerDepth(),
  };
  await Promise.all(
    SOURCE_ORDER.flatMap((source) =>
      Array.from({ length: workerCounts[source] }, () => pump(source)),
    ),
  );
  await Promise.all(finalizations);
  if (failures.length > 0) throw failures[0];

  // What's left on the snapshot after this batch, minus anything this run has since excluded. Reaching zero completes the run - drop the snapshot so the next one rescans fresh data.
  let remaining = 0;
  for (let i = run.nextIndex; i < run.entries.length; i += 1) {
    if (!exclude?.has(run.entries[i].key)) {
      remaining += 1;
    }
  }
  if (remaining === 0) resetPendingRun();

  return {
    processed: batch.length,
    matched,
    taggedGames,
    remaining,
  };
}

/**
 * Re-apply cached lookups after a dat re-import: new Game rows with no tags whose (platform, title)
 * key has a cached lookup get their tags back - and their player count and description - without hitting any provider again.
 * Manual rows restore like any other: a hand-picked tag must survive re-imports above all.
 **/
export async function applyCachedLookups(
  prisma: Db,
  platformId: number,
  platformSlug: string,
): Promise<number> {
  const games = await prisma.game.findMany({
    where: {
      platformId,
      OR: [
        { gameGenre: { none: {} } },
        { maxPlayers: null },
        { releaseDate: null },
        { description: null },
        { rating: null },
      ],
    },
    select: {
      id: true,
      name: true,
      normalizedName: true,
      maxPlayers: true,
      releaseDate: true,
      description: true,
      rating: true,
      _count: { select: { gameGenre: true } },
    },
  });
  if (games.length === 0) return 0;

  const lookups = await prisma.genreLookup.findMany({
    where: { platformSlug },
    select: {
      normalizedName: true,
      genres: true,
      players: true,
      releaseDate: true,
      summary: true,
      rating: true,
    },
  });
  // One pass over the lookups feeding everything the loop below needs. Slugs are deduped here once per row rather than per game in the loop.
  const cachedByName = new Map(
    lookups.map((l) => {
      const players = l.players && l.players !== "" ? Number(l.players) : null;
      const rating =
        l.rating && l.rating !== "" ? Number(l.rating) : null;
      return [
        l.normalizedName,
        {
          slugs: [...new Set(l.genres.split(",").filter(Boolean))],
          players,
          releaseDate: l.releaseDate,
          description:
            l.summary && l.summary !== "" ? l.summary : null,
          rating: rating != null && Number.isFinite(rating) ? Math.round(rating) : null,
        },
      ] as const;
    }),
  );
  const rowsToInsert: { gameId: number; genreId: number }[] = [];
  const ids = await genreIdBySlug(prisma);
  // Player updates grouped by value - one updateMany per distinct count instead of one update per game inside the import transaction.
  const idsByPlayers = new Map<number, number[]>();
  // Same grouping for release dates (far fewer distinct values than games).
  const idsByReleaseDate = new Map<string, number[]>();
  const idsByDescription = new Map<string, number[]>();
  const idsByRating = new Map<number, number[]>();

  for (const g of games) {
    // Precomputed column preferred - see scanPendingWork for the "" fallback.
    const normalized = g.normalizedName || normalizeCached(g.name);
    const cached = cachedByName.get(normalized);
    /**
     * The OR above also pulls in tagged games that only lack a player count, release date or description - inserting their genre rows again would collide with the
     * tags the import's carry-over step just restored (and with each other on the composite key), so only untagged games get genre rows.
    **/
    const slugs = g._count.gameGenre === 0 ? cached?.slugs : undefined;
    if (slugs && slugs.length > 0) {
      for (const slug of slugs) {
        const genreId = ids.get(slug);
        if (genreId) rowsToInsert.push({ gameId: g.id, genreId });
      }
    }
    const players = cached?.players;
    if (g.maxPlayers == null && players != null && Number.isFinite(players)) {
      const bucket = idsByPlayers.get(players);
      if (bucket) bucket.push(g.id);
      else idsByPlayers.set(players, [g.id]);
    }
    const releaseDate = cached?.releaseDate;
    if (g.releaseDate == null && releaseDate != null) {
      const bucket = idsByReleaseDate.get(releaseDate);
      if (bucket) bucket.push(g.id);
      else idsByReleaseDate.set(releaseDate, [g.id]);
    }
    const description = cached?.description;
    if (g.description == null && description != null) {
      const bucket = idsByDescription.get(description);
      if (bucket) bucket.push(g.id);
      else idsByDescription.set(description, [g.id]);
    }
    const rating = cached?.rating;
    if (g.rating == null && rating != null) {
      const bucket = idsByRating.get(rating);
      if (bucket) bucket.push(g.id);
      else idsByRating.set(rating, [g.id]);
    }
  }

  for (const [players, gameIds] of idsByPlayers) {
    await prisma.game.updateMany({
      where: { id: { in: gameIds } },
      data: { maxPlayers: players },
    });
  }

  for (const [releaseDate, gameIds] of idsByReleaseDate) {
    await prisma.game.updateMany({
      where: { id: { in: gameIds } },
      data: { releaseDate },
    });
  }

  for (const [description, gameIds] of idsByDescription) {
    await prisma.game.updateMany({
      where: { id: { in: gameIds } },
      data: { description },
    });
  }

  for (const [rating, gameIds] of idsByRating) {
    await prisma.game.updateMany({
      where: { id: { in: gameIds } },
      data: { rating },
    });
  }

  for (let i = 0; i < rowsToInsert.length; i += WRITE_CHUNK) {
    await prisma.gameGenre.createMany({
      data: rowsToInsert.slice(i, i + WRITE_CHUNK),
    });
  }
  return rowsToInsert.length > 0
    ? new Set(rowsToInsert.map((r) => r.gameId)).size
    : 0;
}
