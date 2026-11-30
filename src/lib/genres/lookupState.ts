/**
 * Pure lookup-state classification for the genre/metadata fetch pipeline, split out of genreFetch.ts
 * so the pending scan can reason about cached GenreLookup rows without touching the database.
 *
 * A cached row drives four independent needs - genres, players, description, rating - each with its own "every usable source asked" exhaustion rule, plus the skip-parking counter.
 * Parking is deliberately separate from exhaustion: a parked row has received no provider answers (only timeouts/errors),
 * so it must never feed the "no match after full lookup" bucket.
 * Parked and exhausted keys alike retry through the bus on every fetch run (see genreFetch.ts) - the distinction is reporting, not retry eligibility.
**/

// Lookup sources in chain order. "ss" = ScreenScraper.
export const SOURCE_ORDER = ["igdb", "ss", "rawg"] as const;
export type SourceKey = (typeof SOURCE_ORDER)[number];

// Display names for error messages - "ss" would read as gibberish there. Lives next to SourceKeyso the server (genreFetch) and client (GenreFetchPanel) share one copy.
export const SOURCE_LABELS: Record<SourceKey, string> = {
  igdb: "IGDB",
  ss: "ScreenScraper",
  rawg: "RAWG",
};

export function parseTriedSources(csv: string): SourceKey[] {
  const parts = csv.split(",").filter(Boolean);
  return SOURCE_ORDER.filter((source) => parts.includes(source));
}

// RAWG has no player-count field, so player exhaustion covers these only.
export const PLAYER_SOURCES: readonly SourceKey[] = ["igdb", "ss"];

/**
 * Description text: IGDB serves a summary on its search endpoint, ScreenScraper a localized synopsis
 * (rides along the search response; English preferred, community text is often French/German), RAWG `description_raw` via its detail endpoint.
**/
export const DESCRIPTION_SOURCES: readonly SourceKey[] = ["igdb", "ss", "rawg"];

/**
 * Community ratings: all three providers carry one (IGDB user rating, RAWG community score, ScreenScraper "note")
 * critic aggregates (Metacritic, IGDB aggregated_rating) are deliberately not fetched, so the stored score always reflects player sentiment.
**/
export const RATING_SOURCES: readonly SourceKey[] = ["igdb", "ss", "rawg"];

/**
 * Consecutive fetch-run skips (provider timeouts/errors) after which a title counts as parked: no provider ever answered for it,
 * so it is reported separately from "no match" - never in that bucket. Parking is a label, not a bench: parked keys ride the bus and retry on every fetch run;
 * any successful lookup resets the counter (see genreFetch.ts).
**/
const SKIP_GIVE_UP = 3;

/**
 * Version of the local candidate-selection rules (bestTitleMatch's token-span guard, ssScoring's dat year/manufacturer scoring).
 * Rows written by an older version carry a cached miss the current rules may not have produced, so their misses re-open once and settle under the new rules.
 * Bump on every behavioral change to candidate selection.
**/
export const MATCHER_VERSION = 3;

/**
 * A cached lookup's genre side is exhausted when every source that can serve the platform had its shot.
 * That is the platform's available pool (its mapped providers ∩ configured), NOT the configured list:
 * RAWG never asks a console it is not mapped to, so requiring it in triedSources would make such misses unexhaustable - pending forever,
 * re-tallied as zero-network instant misses at the front of every fetch run.
**/
function isLookupDone(
  genres: string,
  triedSources: string,
  available: SourceKey[],
): boolean {
  if (genres !== "") return true;
  const tried = new Set(parseTriedSources(triedSources));
  return available.every((source) => tried.has(source));
}

// Same exhaustion rule as genres, restricted to player-capable sources. `players`: null = never fetched, "" = miss, digits = hit.
function isPlayersDone(
  players: string | null,
  playersTriedSources: string,
  available: SourceKey[],
): boolean {
  if (players != null) return true;
  const relevant = available.filter((source) =>
    PLAYER_SOURCES.includes(source),
  );
  const tried = new Set(parseTriedSources(playersTriedSources));
  return relevant.every((source) => tried.has(source));
}

/**
 * Description tried-list for a cached row. An empty `summary` with an empty tried-list means "asked IGDB only",
 * so such rows seed their list with "igdb": IGDB is not re-asked for nothing, but they DO re-open for their RAWG ask.
**/
export function parseSummaryTriedSources(
  summary: string | null,
  csv: string,
): SourceKey[] {
  const parsed = parseTriedSources(csv);
  if (summary === "" && parsed.length === 0) return ["igdb"];
  return parsed;
}

/**
 * Unlike genres and players, description text only exists on some sources and "no text" from one does not mean another source can't have it:
 * the need settles with text from any description-capable source, or once every description-capable configured source appears in `summaryTriedSources` (none had text).
 * A null `summary` with an empty tried-list means "never asked" - such rows rely on it for their one re-query (here: a full chain pass, since the tried-list tracks who was asked).
**/
function isDescriptionDone(
  summary: string | null,
  summaryTriedSources: string,
  available: SourceKey[],
): boolean {
  if (summary != null && summary !== "") return true;
  const relevant = available.filter((s) =>
    DESCRIPTION_SOURCES.includes(s),
  );
  const tried = new Set(parseSummaryTriedSources(summary, summaryTriedSources));
  return relevant.every((source) => tried.has(source));
}

// Same exhaustion rule as players, over every rating-capable source. `rating`: null = never fetched, "" = miss, digits = hit.
function isRatingDone(
  rating: string | null,
  ratingTriedSources: string,
  available: SourceKey[],
): boolean {
  if (rating != null) return true;
  const relevant = available.filter((s) => RATING_SOURCES.includes(s));
  const tried = new Set(parseTriedSources(ratingTriedSources));
  return relevant.every((source) => tried.has(source));
}

// The fields of a GenreLookup row the classification reads - PrismaClient or a plain object both fit.
interface CachedLookupRow {
  genres: string;
  triedSources: string;
  players: string | null;
  playersTriedSources: string;
  summary: string | null;
  summaryTriedSources: string;
  rating: string | null;
  ratingTriedSources: string;
  timeoutSkips: number;
  matcherVersion: number;
}

export interface LookupState {
  genreDone: boolean;
  playersDone: boolean;
  descriptionDone: boolean;
  ratingDone: boolean;
  // Skipped over provider errors too many times - reported in the parked bucket; retried through the bus like any miss.
  parked: boolean;
}

/**
 * Classify one cached row against the sources that can actually serve the platform: its available pool (mapped providers ∩ configured, see availableSources in providerCatalog)
 *  the same pool the dispatcher prepares lookups against.
 * Measuring against the raw configured list instead would count a provider the platform is never routed to as "not yet asked", making fully-asked misses unexhaustable:
 * every run reclassifies them as pending, dispatches nothing, and tallies an instant miss (the run-start burst of hundreds of misses in about a minute).
 * A parked row reports every side undone regardless of its cached values: the key rides the bus as a whole,
 * so partial progress (e.g. a genre hit with the player fetch skipped three times) is re-queried together rather than retried side-by-side against a broken provider.
**/
export function classifyCachedRow(
  row: CachedLookupRow,
  available: SourceKey[],
): LookupState {
  const parked = row.timeoutSkips >= SKIP_GIVE_UP;
  /**
   * A miss cached by an older matcher re-opens: the current selection rules get one fresh pass at it before the miss counts as settled again.
   * Hits (any non-miss value) never re-open by version alone - replacing those is what "Recheck all titles" is for.
  **/
  const staleMiss = (miss: boolean): boolean => miss && row.matcherVersion < MATCHER_VERSION;
  return {
    parked,
    genreDone:
      !parked &&
      isLookupDone(row.genres, row.triedSources, available) &&
      !staleMiss(row.genres === ""),
    playersDone:
      !parked &&
      isPlayersDone(row.players, row.playersTriedSources, available) &&
      !staleMiss(row.players === ""),
    descriptionDone:
      !parked &&
      isDescriptionDone(row.summary, row.summaryTriedSources, available) &&
      !staleMiss(row.summary === ""),
    ratingDone:
      !parked &&
      isRatingDone(row.rating, row.ratingTriedSources, available) &&
      !staleMiss(row.rating === ""),
  };
}
