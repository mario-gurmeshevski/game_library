/**
 * ScreenScraper per-account limits, as documented for ssuserInfos.php: the API returns the account's allowed concurrent scrapes ("threads")
 * and request/day/not-found quotas "so the scraping software can enforce them client-side".
 * Parsing lives here, free of the credentials and network plumbing in screenscraper.ts, so the field tolerances stay testable.
 *
 * Every field may arrive as a string or number; only maxthreads is required - without it there is nothing to cap the worker depth to, so the account info counts as unavailable.
**/

export interface SsUserQuota {
  // Allowed concurrent requests ("threads").
  maxThreads: number;
  maxRequestsPerMin: number | null;
  maxRequestsPerDay: number | null;
  // Daily cap on NOT-FOUND requests - bus re-checks of old misses spend this one.
  maxRequestsKoPerDay: number | null;
  requestsToday: number | null;
  requestsKoToday: number | null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// Parsed account limits from a raw ssuser object, or null when it carries no usable maxthreads.
export function parseSsUserQuota(raw: Record<string, unknown>): SsUserQuota | null {
  const maxThreads = num(raw.maxthreads);
  if (maxThreads == null || maxThreads < 1) return null;
  return {
    maxThreads,
    maxRequestsPerMin: num(raw.maxrequestspermin),
    maxRequestsPerDay: num(raw.maxrequestsperday),
    maxRequestsKoPerDay: num(raw.maxrequestskoperday),
    requestsToday: num(raw.requeststoday),
    requestsKoToday: num(raw.requestskotoday),
  };
}

// The shared rate gate's conservative spacing before any account quota loads (and for accounts that report no per-minute figure) - ~50 requests/min, safe for any documented tier.
export const SS_DEFAULT_GATE_MS = 1200;

// Requests-per-minute the client is willing to spend of the advertised allowance: headroom for the credential test and catalog sync riding the same gate, and for SS's own accounting jitter.
const QUOTA_SPEND_RATIO = 0.8;

// A generous donator tier must not turn into a hammer aimed at community servers.
const MIN_GATE_MS = 250;

/**
 * Rate-gate spacing for an account's per-minute allowance: 80% of maxrequestspermin, clamped to [250ms, 1200ms].
 * ScreenScraper documents the quotas "so the scraping software can enforce them client-side" - this is that enforcement for request starts
 * (concurrency is maxthreads, applied as the pipeline's worker depth). A null quota or missing per-minute figure keeps the default.
**/
export function ssPacingIntervalMs(quota: SsUserQuota | null): number {
  const perMin = quota?.maxRequestsPerMin;
  if (perMin == null || perMin < 1) return SS_DEFAULT_GATE_MS;
  const ideal = Math.round(60_000 / (perMin * QUOTA_SPEND_RATIO));
  return Math.min(SS_DEFAULT_GATE_MS, Math.max(MIN_GATE_MS, ideal));
}
