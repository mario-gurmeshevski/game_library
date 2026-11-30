"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type {
  CatalogStatus,
  CatalogSyncReport,
} from "@/lib/providers/providerCatalog";
import type { GenreJobState, GenreStatusResponse } from "@/lib/types";
import { SOURCE_LABELS, type SourceKey } from "@/lib/genres/lookupState";
import { getJson, postJson, sendJson } from "@/lib/apiClient";
import {
  ringDanger,
  ringDisabled,
  ringEmerald,
  ringNeutral,
  ringNeutralSoft,
} from "@/lib/ui";
import { useAction } from "@/hooks/useAction";
import { useArmedConfirm } from "@/hooks/useArmedConfirm";
import CollapsibleSection from "./CollapsibleSection";
import IgdbSignupNote from "../IgdbSignupNote";

interface Props {
  // Refresh the games list after tags were applied so badges appear.
  onDone: () => void;
}

const POLL_MS = 2000;
// Keys for the two armed-confirm buttons (6s self-disarm): "Recheck all titles" rewrites tags, "Remove all tags" wipes them.
const RECHECK_KEY = "recheck";
const CLEAR_KEY = "clear";

// Rough duration label for the ETA - the estimate wobbles with provider pacing, so anything finer than minutes is false precision.
function etaLabel(seconds: number): string {
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `~${minutes} min`;
  return `~${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function sinceLabel(iso: string | null): string {
  if (!iso) return "never synced";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return "synced just now";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `synced ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `synced ${hours}h ago`;
  return `synced ${Math.round(hours / 24)}d ago`;
}

function syncSummary(report: CatalogSyncReport): string {
  const parts = (["igdb", "ss", "rawg"] as const).map((provider) => {
    const outcome = report.providers[provider];
    const label = SOURCE_LABELS[provider];
    if (outcome.status === "ok")
      return `${label}: ${outcome.fetched ?? 0} platforms`;
    if (outcome.status === "skipped") return `${label}: skipped (not configured)`;
    return `${label}: failed - ${outcome.error ?? "unknown error"}`;
  });
  return `Catalog sync - ${parts.join(" · ")} - ${report.updatedPlatforms.toLocaleString()} platform${report.updatedPlatforms === 1 ? "" : "s"} updated.`;
}

export default function GenreFetchPanel({ onDone }: Props) {
  const [status, setStatus] = useState<GenreStatusResponse | null>(null);
  const [job, setJob] = useState<GenreJobState | null>(null);
  // Shared busy/error state for the panel's actions (start/recheck/stop/clear/sync) - one job runs at a time, so a single flag covers them all.
  const { busy, error, run } = useAction();

  // Status-poll failures shown separately (amber): polling keeps retrying, so a dead server must not look like a frozen panel.
  const [pollError, setPollError] = useState<string | null>(null);
  // Two-click confirms for the destructive buttons; each arm self-disarms after 6s.
  const { armedKey, arm, disarm } = useArmedConfirm();
  const clearArmed = armedKey === CLEAR_KEY;
  const recheckArmed = armedKey === RECHECK_KEY;
  const [clearedMsg, setClearedMsg] = useState<string | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  // Secondary actions (recheck/clear/sync) hide behind this disclosure until needed.
  const [moreOpen, setMoreOpen] = useState(false);
  const wasRunningRef = useRef(false);

  /**
   * Shared run-finished transition used by both pollers: if the previous poll saw the job running and it isn't anymore,
   * fire onDone (when the run tagged anything) and consume the transition so the other poller can't fire onDone a second time.
  **/
  const finishRun = useCallback(
    (jobState: GenreJobState): boolean => {
      if (!wasRunningRef.current || jobState.running) return false;
      wasRunningRef.current = false;
      if (jobState.taggedGames > 0) onDone();
      return true;
    },
    [onDone],
  );

  const loadStatus = useCallback(async () => {
    try {
      const data = await getJson<GenreStatusResponse>("/api/genres");
      setStatus(data);
      setJob(data.job);
      setPollError(null);
      finishRun(data.job);
      wasRunningRef.current = data.job.running;
    } catch (err) {
      console.error("Failed to load genre status", err);
      setPollError(err instanceof Error ? err.message : "Failed to load genre status");
    }
  }, [finishRun]);

  // Live-progress poll while a job runs: hits the cheap in-memory job counters (?job=1) - the full status (GET without ?job) scans every untagged game.
  const loadJob = useCallback(async () => {
    try {
      const data = await getJson<{ job: GenreJobState }>("/api/genres?job=1");
      setJob(data.job);
      setPollError(null);
      if (finishRun(data.job)) {
        // The run just finished or was stopped: refresh the counts it moved (and the games list if it tagged anything).
        await loadStatus();
      } else {
        wasRunningRef.current = data.job.running;
      }
    } catch (err) {
      console.error("Failed to load genre job state", err);
      setPollError(err instanceof Error ? err.message : "Failed to load genre job state");
    }
  }, [finishRun, loadStatus]);

  useEffect(() => {
    (async () => {
      await loadStatus();
    })();
  }, [loadStatus]);

  useEffect(() => {
    if (!job?.running) return;
    const id = setInterval(() => {
      // The job runs on the server, so a backgrounded tab can skip the poll entirely and pick up where it left off on return.
      if (typeof document !== "undefined" && document.hidden) return;
      void loadJob();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [job?.running, loadJob]);

  // start and recheck differ only in the request body - one shared body keeps their precondition handling from drifting apart.
  function startJob(body?: unknown, failureLabel = "genre fetch") {
    return run(async () => {
      disarm();
      setClearedMsg(null);
      setSyncMsg(null);
      const data = await postJson<{ job?: GenreJobState }>("/api/genres", body);
      setJob(data.job ?? null);
      wasRunningRef.current = true;
      await loadStatus();
    }, `Failed to start ${failureLabel}`, `Failed to start ${failureLabel}`);
  }

  function start() {
    return startJob();
  }

  // Full recheck: re-verify every non-manual lookup and overwrite the auto-fetched data with fresh results. Armed - it rewrites tags.
  function recheck() {
    return startJob({ recheck: true }, "full recheck");
  }

  function stop() {
    return run(async () => {
      const data = await sendJson<{ job?: GenreJobState }>("/api/genres", {
        method: "DELETE",
      });
      setJob(data.job ?? null);
      /**
       * The DELETE response can observe the run's finish before any poller does (it ended between the last poll tick and this request landing):
       * setJob alone then tears down the poller with the finish transition unconsumed,
       * skipping onDone and leaving the counts stale. Consume the transition here like the pollers do.
      **/
      if (data.job) {
        if (finishRun(data.job)) await loadStatus();
      } else if (wasRunningRef.current) {
        wasRunningRef.current = false;
        await loadStatus();
      }
    }, "Failed to stop genre fetch", "Failed to stop genre fetch");
  }

  // Remove every genre tag and the per-game lookup data (two-click confirm - the armed button is the first click).
  function removeAll() {
    return run(async () => {
      const data = await postJson<{ clearedGames?: number }>("/api/genres", {
        clear: true,
      });
      disarm();
      setClearedMsg(
        `Removed tags, player counts, release dates and summaries from ${(data.clearedGames ?? 0).toLocaleString()} games.`,
      );
      await loadStatus();
      onDone();
    }, "Failed to remove all genres", "Failed to remove all genres");
  }

  // Re-fetch the providers' platform lists and re-resolve every console's provider mappings (see /api/catalog).
  function syncCatalog() {
    return run(async () => {
      const report = await postJson<CatalogSyncReport>("/api/catalog");
      setSyncMsg(syncSummary(report));
      await loadStatus();
    }, "Failed to sync platform catalog", "Failed to sync platform catalog");
  }

  const running = job?.running ?? false;
  const igdbOn = status?.configured ?? false;
  const ssOn = status?.screenscraperConfigured ?? false;
  const rawgOn = status?.rawgConfigured ?? false;
  // Per-console routing works with any single provider - the fetch gate is "at least one source", not "IGDB".
  const anyConfigured = igdbOn || ssOn || rawgOn;
  const exhausted = status?.exhaustedLookups ?? 0;
  const parked = status?.parkedLookups ?? 0;
  const catalog: CatalogStatus | null = status?.catalog ?? null;
  const busyNow = running && job ? job.busySources : [];
  // Shared sizing/layout base for the panel's action buttons; the ring* variant supplies the color+ring look (lib/ui.ts composition rule).
  const actionButton = (ring: string, extra = "") =>
    `h-10 shrink-0 rounded-lg px-3 text-sm font-medium transition-colors md:h-9 ${ring}${extra ? ` ${extra}` : ""}`;
  const buttonClass = actionButton(
    running ? ringNeutralSoft : anyConfigured && !busy ? ringEmerald : ringDisabled,
    "active:bg-zinc-800/60",
  );
  const recheckButtonClass = actionButton(
    recheckArmed ? ringDanger : anyConfigured && !busy ? ringNeutralSoft : ringDisabled,
    "active:bg-zinc-800/60 disabled:opacity-50",
  );
  const clearButtonClass = actionButton(clearArmed ? ringDanger : ringNeutral, "active:bg-zinc-800/60 disabled:opacity-50");
  const syncButtonClass = actionButton(
    anyConfigured && !busy ? ringNeutralSoft : ringDisabled,
    "active:bg-zinc-800/60",
  );

  // One provider chip: configured dot, catalog coverage, busy badge while its circuit is open mid-run.
  function providerChip(key: SourceKey, on: boolean): React.ReactNode {
    const mapped = catalog?.mapped[key];
    const isBusy = busyNow.includes(key);
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 ${
          on ? "border-zinc-700 bg-zinc-900/80" : "border-zinc-800 bg-zinc-950/80 opacity-60"
        }`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${on ? "bg-emerald-400" : "bg-zinc-600"}`} />
        <span className="text-zinc-300">{SOURCE_LABELS[key]}</span>
        {catalog && (
          <span className="text-zinc-500">
            {mapped ?? 0}/{catalog.total} consoles
          </span>
        )}
        {isBusy && (
          <span className="rounded bg-amber-500/20 px-1 text-[10px] font-medium uppercase tracking-wide text-amber-400">
            busy
          </span>
        )}
      </span>
    );
  }

  return (
    <section className="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-zinc-200">Game data</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Backfills genres, player counts, release dates and descriptions
            from IGDB, ScreenScraper and RAWG - runs server-side, so you can
            close this page.
          </p>
        </div>
        {running ? (
          <button
            type="button"
            disabled={busy}
            onClick={stop}
            className={buttonClass}
            title="Finish the batch currently running (~100 titles), then stop"
          >
            Stop after batch
          </button>
        ) : (
          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 md:w-auto">
            <button
              type="button"
              disabled={!anyConfigured || busy}
              onClick={start}
              className={buttonClass}
              title="Regional variants share one lookup and results are kept across dat re-imports; missing games re-check on every fetch, and unmatched games can be tagged by hand in the list"
            >
              {busy ? "Starting…" : "Fetch game data"}
            </button>
            <CollapsibleSection
              label="More actions"
              open={moreOpen}
              onToggle={() => setMoreOpen((o) => !o)}
              className="h-10 md:h-9"
            >
              <div className="flex w-full flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!anyConfigured || busy}
                  onClick={() => (recheckArmed ? recheck() : arm(RECHECK_KEY))}
                  className={recheckButtonClass}
                  title="Re-verify every auto-fetched lookup with fresh provider data and fix mistakes in place - your hand-picked tags are never touched"
                >
                  {busy ? "Starting…" : recheckArmed ? "Confirm recheck" : "Recheck all titles"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (clearArmed ? removeAll() : arm(CLEAR_KEY))}
                  className={clearButtonClass}
                  title="Remove every genre tag from every game and clear the cached lookups (player counts, release dates and summaries included)"
                >
                  {busy ? "Removing…" : clearArmed ? "Confirm removal" : "Remove all tags"}
                </button>
                <button
                  type="button"
                  disabled={!anyConfigured || busy}
                  onClick={syncCatalog}
                  className={syncButtonClass}
                  title="Re-fetch every provider's platform list and re-resolve which providers cover each console"
                >
                  {busy ? "Syncing…" : "Sync platform catalog"}
                </button>
              </div>
              {recheckArmed && (
                <p className="w-full text-xs text-red-400">
                  Re-queries every auto-tagged title and overwrites its tags,
                  player counts, dates and descriptions with fresh results -
                  hand-picked tags are never touched.
                </p>
              )}
              {clearArmed && (
                <p className="w-full text-xs text-red-400">
                  Wipes genres, player counts, dates and summaries from every
                  game, manual picks included - fetch again afterwards to
                  rebuild.
                </p>
              )}
            </CollapsibleSection>
          </div>
        )}
      </div>

      {clearedMsg && <p className="mt-2 text-xs text-zinc-400">{clearedMsg}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {providerChip("igdb", igdbOn)}
        {providerChip("ss", ssOn)}
        {providerChip("rawg", rawgOn)}
        {catalog && (
          <span className="text-zinc-500">
            {sinceLabel(catalog.syncedAt)} ·
            {catalog.mapped.igdb + catalog.mapped.ss + catalog.mapped.rawg > 0
              ? "each console only queries the providers it maps to"
              : "no mappings yet - sync to build them"}
          </span>
        )}
      </div>
      {syncMsg && <p className="mt-1.5 text-xs text-zinc-400">{syncMsg}</p>}

      {status && (
        <p className="mt-2 text-xs text-zinc-500">
          {status.taggedGames.toLocaleString()} of {status.totalGames.toLocaleString()} games tagged ·
          {(running && job ? job.remaining : status.pendingLookups).toLocaleString()} title
          {(running && job ? job.remaining : status.pendingLookups) === 1 ? "" : "s"} left
          {exhausted + parked > 0 &&
            ` · the bus re-checks ${exhausted.toLocaleString()} missing + ${parked.toLocaleString()} parked on every fetch`}
        </p>
      )}

      {running && job && (
        <p className="mt-2 text-xs text-emerald-300/80">
          {job.mode === "recheck" ? "Full recheck" : "Fetch"} running on the server - batch {job.batch.toLocaleString()} (100 titles each),
          {job.processed.toLocaleString()} looked up so far ({job.matched.toLocaleString()}
          matched, {job.missed.toLocaleString()} missed,
          {job.taggedGames.toLocaleString()} games tagged
          {job.skipped > 0 ? `, ${job.skipped.toLocaleString()} skipped` : ""}
          {job.deferred > 0
            ? `, ${job.deferred.toLocaleString()} deferred until a busy provider recovers`
            : ""})
          {job.etaSeconds != null ? ` · ${etaLabel(job.etaSeconds)} left` : ""}…
          {busyNow.length > 0 && (
            <span className="text-amber-400/90">
              ({busyNow.map((s) => SOURCE_LABELS[s]).join(", ")} busy - routing around)
            </span>
          )}
        </p>
      )}

      {!running && job && job.skipped > 0 && (
        <p className="mt-2 text-xs text-amber-400/90">
          {job.skipped.toLocaleString()} title{job.skipped === 1 ? "" : "s"} skipped after provider
          errors or busy providers - they ride the bus and are retried on the next fetch.
        </p>
      )}

      {!running && job?.lastError && (
        <p className="mt-2 text-xs text-red-400">Last run stopped: {job.lastError}</p>
      )}

      {status && !anyConfigured && !running && (
        <div className="mt-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-400">
          <p className="font-medium text-zinc-300">No provider is configured yet.</p>
          <p className="mt-1">
            <IgdbSignupNote
              trailing={
                <>
                  , then add the client id and secret on the
                  <Link href="/settings" className="text-emerald-400 hover:underline">
                    Settings
                  </Link>
                  page - or configure ScreenScraper / RAWG there instead. Any one of the three is enough; no restart needed.
                </>
              }
            />
          </p>
        </div>
      )}

      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
      {pollError && (
        <p className="mt-2 text-xs text-amber-400/90">
          Status unavailable ({pollError}) - retrying automatically.
        </p>
      )}
    </section>
  );
}
