import type { Storefront } from "./pc";
import type { RegionGroup } from "./matching/region";
import type { SourceKey } from "./genres/lookupState";
import type { CatalogStatus } from "./providers/providerCatalog";

// "delete" = owned/installed but queued for deletion; unmarking returns it to "have".
export type Status = "none" | "have" | "want" | "delete";

export const STATUSES: Status[] = ["none", "have", "want", "delete"];

export interface GameDTO {
  id: number;
  name: string;
  category: string;
  region: string | null;
  // A Storefront instead of a RegionGroup on manually added PC games - see src/lib/pc.ts.
  regionGroup: RegionGroup | Storefront;
  sizeBytes: number | null;
  discNumber: number | null;
  status: Status;
  // Max simultaneous players (offline preferred) when a provider reported  it; null = unknown - never 0, so "multiplayer" = maxPlayers >= 2.
  maxPlayers: number | null;
  // Release date "YYYY[-MM[-DD]]" when a provider reported it (partial when the source only knows the year/month); null = unknown.
  releaseDate: string | null;
  // IGDB summary shown when a row is expanded by clicking its name; null = none fetched yet.
  description: string | null;
  /**
   * Cached English translation of a localized title (the genre pipeline's search key), shown in a row's expanded view.
   * Present only when the Settings → Preferences toggle is on and the title has a translation - the dat's own displayed name never changes.
  **/
  englishName?: string;
  // Community rating 0-100 (IGDB user score, RAWG community score x20, ScreenScraper note x5 - averaged over the providers that answered); null = no community voted.
  rating: number | null;
  genres: string[];
  platform: { slug: string; name: string };
  // PATCH responses only: every game id the genre write touched - the edited game plus its same-name variants on the same platform.
  updatedGameIds?: number[];
  // PATCH {description: null} responses only: why the synchronous IGDB re-query failed (the clear itself succeeded).
  refetchError?: string;
}

export interface GamesResponse {
  total: number;
  page: number;
  pageSize: number;
  games: GameDTO[];
}

export interface PlatformMeta {
  slug: string;
  name: string;
  gameCount: number;
  datVersion: string | null;
  datDate: string | null;
}

export interface GenreOption {
  slug: string;
  name: string;
}

export interface MetaResponse {
  // Deployed build identifier (package.json version via src/lib/version.ts).
  version: string;
  platforms: PlatformMeta[];
  categories: string[];
  regionGroups: string[];
  genres: GenreOption[];
}

/**
 * Live state of the server-side genre backfill job (src/lib/genres/genreJob.ts).
 * Single definition shared by the job runner and the UI - the runner module imports this rather than declaring its own twin.
**/
// Titles per genre-fetch batch - fixed by design, so "stop after batch" has a predictable boundary.
export const GENRE_BATCH_SIZE = 100;

// Breather between batches; the providers' request pacing happens inside each lookup.
export const GENRE_BATCH_PAUSE_MS = 1000;

// Which lookups a run processes - see genreFetch.ts (fetch = fresh + bus, recheck = everything non-manual, overwriting).
export type GenreJobMode = "fetch" | "recheck";

export interface GenreJobState {
  running: boolean;
  mode: GenreJobMode;
  // Cumulative totals since the job last started.
  processed: number;
  matched: number;
  // Lookups that settled with no match and no skip: providers answered (or had nothing left to ask) but produced no usable genre. The miss is cached, so these ride the next run's bus.
  missed: number;
  taggedGames: number;
  // Entries abandoned after repeated transient failures; no lookup row is written, so the next run retries them.
  skipped: number;
  // Entries re-queued mid-run because a provider they still needed was busy - retried in the same run once it recovers.
  deferred: number;
  // Titles left to look up - seeded at job start, refined after each batch.
  remaining: number;
  // 1-based number of the batch currently (or last) processed.
  batch: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  // Approximate time to completion from the rolling lookup rate; null while the rate or remaining count is not yet measurable.
  etaSeconds: number | null;
  // Providers whose circuit is open right now (rate-limited or repeatedly erroring) - live while running, empty when idle.
  busySources: SourceKey[];
}

export interface GenreStatusResponse {
  configured: boolean;
  screenscraperConfigured: boolean;
  rawgConfigured: boolean;
  totalGames: number;
  taggedGames: number;
  pendingLookups: number;
  // Untagged titles whose cached miss exhausted every configured source (every provider answered "no match").
  exhaustedLookups: number;
  // Titles benched after repeated provider timeouts/errors - no provider ever answered for these, so they are reported separately from exhaustedLookups.
  parkedLookups: number;
  // Exhausted + parked: the titles every "Fetch game data" run re-queries after the fresh work.
  busLookups: number;
  // Provider catalog summary - platforms each provider covers and when the last sync ran (see /api/catalog).
  catalog: CatalogStatus;
  job: GenreJobState;
}

/**
 * One pickable choice in the end-of-run review popup: either a single regional variant, or one candidate title (all of its variants on oneconsole). 
 * The platform lets the popup group choices into console tabs.
**/
export interface BulkMatchOption {
  gameIds: number[];
  label: string;
  platform: { slug: string; name: string };
}

export type BulkMatchResult =
  | {
    query: string;
    outcome: "matched";
    matchedName: string | null;
    // Console the marked row belongs to (multi-console runs).
    platformName?: string;
    marked: number;
  }
  | { query: string; outcome: "not_found" }
  | {
    query: string;
    outcome: "needs_pick";
    options: BulkMatchOption[];
    // Variant groups pre-check every option (Apply = mark all); ambiguous candidates start unchecked.
    preselect: boolean;
  };

export interface BulkMatchChunkResponse {
  results: BulkMatchResult[];
  igdbConfigured: boolean;
}

export interface BulkApplyResponse {
  marked: number;
}

// One line of a POST /api/games/bulk-add paste - added, or why not.
export type BulkAddResult =
  | { name: string; ok: true }
  | { name: string; ok: false; error: string };

export interface BulkAddResponse {
  added: number;
  results: BulkAddResult[];
}

export type PlatformUploadResult =
  | {
    fileName: string;
    ok: true;
    slug: string;
    name: string;
    status: "imported" | "updated" | "unchanged";
    gameCount: number;
    preserved: number;
  }
  | { fileName: string; ok: false; error: string };

export interface PlatformStats {
  slug: string;
  name: string;
  total: number;
  have: number;
  want: number;
  delete: number;
}

export interface UsefulLinkDTO {
  id: number;
  title: string;
  url: string;
  description: string | null;
  category: string;
}

// Settings page: whether a credential field has a saved value.
export type CredentialSource = "settings" | "none";

export interface CredentialField {
  /**
   * Masked preview - "••••" when a secret value is saved, "" when not. Non-secret fields carry their real value
   * (nothing to hide, and the Settings page must show what endpoint/model is configured).
   * Plaintext for secrets is only served by GET /api/settings?reveal=1 (the page's unhide toggle); PUT and /settings/test re-resolve real values server-side.
  **/
  masked: string;
  source: CredentialSource;
}

export interface SettingsResponse {
  fields: Record<string, CredentialField>;
  // Present only on ?reveal=1: plaintext values for the unhide toggle.
  values?: Record<string, string>;
}

export interface ProviderTestResult {
  ok: boolean;
  // True when the test was skipped because credentials are incomplete.
  skipped?: boolean;
  error?: string;
}

export interface SettingsTestResponse {
  igdb: ProviderTestResult;
  screenscraper: ProviderTestResult;
  rawg: ProviderTestResult;
  ai: ProviderTestResult;
}

// Translation models (Settings page card): catalog entry + on-disk state. sizeBytes is the approximate one-time download footprint; sizeOnDisk is the measured size once downloaded.
export interface TranslationModelStatus {
  lang: string;
  label: string;
  modelId: string;
  sizeBytes: number;
  recommended?: boolean;
  downloaded: boolean;
  sizeOnDisk?: number;
}

export interface TranslationModelsResponse {
  models: TranslationModelStatus[];
}

export interface TranslationModelDownloadResponse {
  model: TranslationModelStatus;
}

/**
 * Translation progress (nav-bar status badge): per-language coverage of Games-category titles.
 * Counts are per GAME row, not per distinct title - "how many of my games are covered" is the question the badge answers.
 * modelAvailable is false both for undownloaded models and for languages with no model at all (el, he, no): either way those titles cannot progress yet.
**/
export interface TranslationLanguageProgress {
  lang: string;
  label: string;
  translated: number;
  total: number;
  modelAvailable: boolean;
}

export interface TranslationStatus {
  // Whether the TRANSLATE_ENABLED Settings toggle is on - off means pending counts never move.
  enabled: boolean;
  translatedGames: number;
  totalGames: number;
  pendingGames: number;
  // Most outstanding work first: pending desc, then total desc, then lang code.
  languages: TranslationLanguageProgress[];
}

// AI assistant chat (OpenAI-compatible endpoint configured in Settings). One exchange per POST - history lives client-side.
export interface AiChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiChatStatus {
  // False when disabled via the kill-switch or missing endpoint/model - the chat circle stays hidden.
  available: boolean;
}

export interface AiChatResponse {
  reply: string;
}

export interface StatsResponse {
  category: string;
  overall: { total: number; have: number; want: number; delete: number };
  sizes: { have: number; want: number; delete: number };
  platforms: PlatformStats[];
}

export function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as string[]).includes(value);
}

export function formatSize(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

// Integer percentage for the dashboard/platform progress readouts; a zero-total library shows 0 rather than NaN.
export function pct(have: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((have / total) * 100);
}
