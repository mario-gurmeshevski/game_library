/**
 * Server-side metadata backfill job: runs fetchGenreChunk in a loop inside the Node process so the browser can be closed mid-run.
 * Started via POST /api/genres, stopped via DELETE, reported by GET.
 *
 * Two modes: a plain fetch (fresh pending work, then the bus of missing/parked titles) and a
 * full recheck ({recheck: true} - every non-manual lookup re-verified, overwriting mistakes).
 * Each start refreshes the provider catalog when it is missing or stale (ensureCatalogFresh),
 * so per-console routing sees the providers' current platform lists.
 *
 * Per-process singleton - the app runs a single Node server (dev and the Docker standalone build alike).
 * A process restart ends the run silently; progress is durable per batch (GenreLookup cache) and one click resumes.
**/

import {
  countPendingLookups,
  resetPendingRun,
  runGenreBatches,
  type GenreRunMode,
} from "./genreFetch";
import { ensureCatalogFresh } from "../providers/providerCatalog";
import { busySources } from "../providers/providerHealth";
import { prisma } from "../prisma";
import type { GenreJobState } from "../types";

/**
 * Rolling (timestamp, cumulative processed) samples the ETA rate is derived from; long enough to smooth batch pauses,
 * provider pacing and the slow first titles, short enough to react to stalls. Cleared on every job start.
**/
const RATE_WINDOW_MS = 180_000;
// Below this much sample span the rate is too noisy to publish.
const MIN_RATE_SPAN_MS = 30_000;
let rateSamples: { t: number; processed: number }[] = [];

const IDLE: GenreJobState = {
  running: false,
  mode: "fetch",
  processed: 0,
  matched: 0,
  missed: 0,
  taggedGames: 0,
  skipped: 0,
  deferred: 0,
  remaining: 0,
  batch: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
  etaSeconds: null,
  busySources: [],
};

let state: GenreJobState = IDLE;
let stopRequested = false;
/**
 * Lookup keys skipped during the current run, so a persistently hanging title stays out of later batches.
 * Re-created on every start - the next run gives skipped titles another chance.
**/
let skippedThisRun = new Set<string>();

export function getGenreJobState(): GenreJobState {
  return {
    ...state,
    busySources: state.running ? busySources() : [],
    etaSeconds: state.running ? computeEtaSeconds() : null,
  };
}

function recordRateSample(): void {
  rateSamples.push({ t: Date.now(), processed: state.processed });
  pruneRateSamples(Date.now());
}

function pruneRateSamples(now: number): void {
  const cutoff = now - RATE_WINDOW_MS;
  while (rateSamples.length > 0 && rateSamples[0].t < cutoff) rateSamples.shift();
}

// Rough time-to-completion from the rolling rate; null until there's enough of a span to trust it and a batch has reported what's left.
function computeEtaSeconds(): number | null {
  pruneRateSamples(Date.now());
  const first = rateSamples[0];
  const last = rateSamples[rateSamples.length - 1];
  if (!first || !last || last.t - first.t < MIN_RATE_SPAN_MS) return null;
  const rate = (last.processed - first.processed) / ((last.t - first.t) / 1000);
  if (rate <= 0 || state.remaining <= 0) return null;
  return state.remaining / rate;
}

// Start the job if it isn't running; returns the (new) state immediately.
export function startGenreJob(
  options: { recheck?: boolean } = {},
): GenreJobState {
  if (state.running) return getGenreJobState();
  const mode: GenreRunMode = options.recheck ? "recheck" : "fetch";
  stopRequested = false;
  skippedThisRun = new Set();
  rateSamples = [];
  /**
   * A new run must see current data - a recheck or settings change since the last run mutated what counts as pending,
   * and the previous run's snapshot (if one survived) reflects neither.
  **/
  resetPendingRun();
  state = {
    ...IDLE,
    running: true,
    mode,
    startedAt: new Date().toISOString(),
  };
  void runGenreJob(mode);
  return getGenreJobState();
}

// Ask the running job to stop after the current batch.
export function stopGenreJob(): void {
  if (state.running) stopRequested = true;
}

async function runGenreJob(mode: GenreRunMode): Promise<void> {
  try {
    // Provider platform lists drift (new consoles, renamed ids); a stale catalog gets one best-effort refresh before routing starts.
    await ensureCatalogFresh(prisma);
    // Seed the remaining count so the ETA can show before the first batch (up to a minute or more) finishes; batches refine it after.
    state.remaining = await countPendingLookups(prisma, mode);
    await runGenreBatches(prisma, {
      mode,
      exclude: skippedThisRun,
      shouldStop: () => stopRequested,
      onProgress: (totals) => {
        /**
         * Counters tick per completed title (not per batch) so the panel's polling shows continuous progress.
         * state starts at zero on every run, so assigning the driver's cumulative totals equals accumulating deltas.
        **/
        state.processed = totals.processed;
        state.matched = totals.matched;
        state.missed = totals.missed;
        state.taggedGames = totals.taggedGames;
        state.skipped = totals.skipped;
        state.deferred = totals.deferred;
        recordRateSample();
      },
      onBatch: (batch, remaining) => {
        // The batch number updates when a batch completes rather than when the next starts, so it lags one batch while one is in flight - cosmetic only.
        state.batch = batch;
        state.remaining = remaining;
      },
    });
  } catch (err) {
    console.error("Genre job stopped with error", err);
    state.lastError = err instanceof Error ? err.message : "genre fetch failed";
  } finally {
    state.running = false;
    state.finishedAt = new Date().toISOString();
    stopRequested = false;
  }
}
