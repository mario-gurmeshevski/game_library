"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence } from "motion/react";
import type {
  BulkApplyResponse,
  BulkMatchChunkResponse,
  BulkMatchResult,
  MetaResponse,
  Status,
} from "@/lib/types";
import { errorMessage, postJson } from "@/lib/apiClient";
import {
  ringDisabled,
  ringEmerald,
  ringNeutralSoft,
  selectClass,
  textareaClass,
} from "@/lib/ui";
import BulkPickModal, { isNeedsPick, type NeedsPickResult } from "./BulkPickModal";
import MatchResultRow from "./MatchResultRow";

interface Props {
  meta: MetaResponse | null;
  // Console filter active when the panel was opened; pre-selects the dropdown.
  defaultPlatform?: string;
  // Refresh the games list after statuses were set so counts and badges update.
  onDone: () => void;
}

const CHUNK_SIZE = 25;

/**
 * Render cap for the results list: a 1,000-line paste would otherwise mount 1,000 <li> nodes that all re-render on every chunk arrival.
 * The summary line above the list still reports the true totals.
**/
const MAX_RENDERED_RESULTS = 200;

function parseLines(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function applySelectionsToResults(
  results: BulkMatchResult[],
  pickEntries: NeedsPickResult[],
  selections: boolean[][],
): BulkMatchResult[] {
  // Index needs-pick entries once so each result needs a single Map lookup.
  const pickIndex = new Map(pickEntries.map((entry, ei) => [entry, ei] as const));
  return results.map((r) => {
    if (!isNeedsPick(r)) return r;
    const ei = pickIndex.get(r) ?? -1;
    const chosen = r.options.filter((_, oi) => selections[ei]?.[oi]);
    if (chosen.length === 0) return r;
    return {
      query: r.query,
      outcome: "matched" as const,
      matchedName: chosen[0]?.label ?? null,
      platformName: chosen.length === 1 ? chosen[0]?.platform.name : undefined,
      marked: chosen.reduce((sum, option) => sum + option.gameIds.length, 0),
    };
  });
}

export default function BulkMatchPanel({ meta, defaultPlatform, onDone }: Props) {
  const [text, setText] = useState("");
  const [platform, setPlatform] = useState(defaultPlatform ?? "all");
  const [status, setStatus] = useState<Status>("want");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BulkMatchResult[] | null>(null);
  const [progress, setProgress] = useState({ processed: 0, total: 0 });
  const [igdbConfigured, setIgdbConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picksOpen, setPicksOpen] = useState(false);
  const [selections, setSelections] = useState<boolean[][]>([]);
  // Active console tab per review entry (index -> platform slug).
  const [entryTabs, setEntryTabs] = useState<Record<number, string>>({});
  const [applying, setApplying] = useState(false);
  const runStatusRef = useRef<Status>("want");
  // Mirrors runStatusRef for rendering (refs must not be read during render).
  const [runStatus, setRunStatus] = useState<Status>("want");
  const stopRef = useRef(false);
  /**
   * Canonical results for the active run: needs-pick rows stay clickable mid-run, so applyPicks can rewrite entries while later chunks are still landing.
   * Both run()'s chunk loop and applyPicks() publish from this ref - a run-local array would republish the pre-apply entries on the next chunk and revert the user's picks.
  **/
  const collectedRef = useRef<BulkMatchResult[]>([]);
  /**
   * The chunk loop in run() outlives the click that started it: closing the manage sheet unmounts the panel mid-run,
   * and without this flag it would keep POSTing the remaining chunks (and their server-side provider lookups) with no way to stop it.
  **/
  const unmountedRef = useRef(false);
  useEffect(() => {
    // Reset in setup too - StrictMode's mount/unmount/remount cycle reuses the same instance and ref.
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  // Memoized: `text` changes per keystroke and `results` per chunk arrival.
  const lines = useMemo(() => parseLines(text), [text]);
  const { matched, notFound, pickEntries } = useMemo(() => {
    const picks: NeedsPickResult[] = [];
    let matched = 0;
    let notFound = 0;
    for (const r of results ?? []) {
      if (isNeedsPick(r)) picks.push(r);
      else if (r.outcome === "matched") matched++;
      else notFound++;
    }
    return { matched, notFound, pickEntries: picks };
  }, [results]);
  const leftToPick = pickEntries.length;

  /**
   * Latest-ref mirror of the pending pick entries, read by the stable openReview callback below:
   * the memoized MatchResultRow would re-render every row on each chunk arrival if the callback identity followed pickEntries.
  **/
  const pickEntriesRef = useRef(pickEntries);
  useEffect(() => {
    pickEntriesRef.current = pickEntries;
  });

  /**
   * Latest-ref mirror of picksOpen: run()'s finally outlives the click that started it,
   * so reading the state directly would see the value from when the run began, not whether review is open now.
  **/
  const picksOpenRef = useRef(picksOpen);
  useEffect(() => {
    picksOpenRef.current = picksOpen;
  });

  useEffect(() => {
    if (!picksOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicksOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picksOpen]);

  const openPicks = useCallback((picks: NeedsPickResult[]) => {
    setSelections(picks.map((entry) => entry.options.map(() => entry.preselect)));
    setEntryTabs({});
    setPicksOpen(true);
  }, []);

  // Stable identity for the memoized result rows; reads the latest pick entries at click time.
  const openReview = useCallback(() => openPicks(pickEntriesRef.current), [openPicks]);

  async function run() {
    if (lines.length === 0 || !platform) return;
    setRunning(true);
    setError(null);
    setResults(null);
    setPicksOpen(false);
    setProgress({ processed: 0, total: lines.length });
    stopRef.current = false;
    runStatusRef.current = status;
    setRunStatus(status);
    let anyMarked = false;
    collectedRef.current = [];

    try {
      for (let i = 0; i < lines.length; i += CHUNK_SIZE) {
        if (stopRef.current || unmountedRef.current) break;
        const data = await postJson<BulkMatchChunkResponse>("/api/games/bulk-match", {
          platform,
          titles: lines.slice(i, i + CHUNK_SIZE),
          status: runStatusRef.current,
        });
        setIgdbConfigured(data.igdbConfigured);
        collectedRef.current.push(...data.results);
        anyMarked = anyMarked || data.results.some((r) => r.outcome === "matched");
        setResults([...collectedRef.current]);
        setProgress({ processed: collectedRef.current.length, total: lines.length });
      }
    } catch (err) {
      console.error("Bulk match stopped", err);
      setError(errorMessage(err, "Bulk match failed"));
    } finally {
      setRunning(false);
      if (anyMarked) onDone();
      /**
       * Review may already be open (the user followed the "Review pending picks" link mid-run):
       * re-snapshotting would reset every checkbox to its preselect and wipe the toggles made while later chunks were landing, so only auto-open when review isn't up yet.
       * Entries that arrived after it opened render unchecked and backfill their selections on first toggle, exactly like any other mid-run arrival.
      **/
      const picks = collectedRef.current.filter(isNeedsPick);
      if (picks.length > 0 && !picksOpenRef.current) openPicks(picks);
    }
  }

  const selectedIds = useMemo(
    () =>
      pickEntries.flatMap((entry, ei) =>
        entry.options.flatMap((option, oi) => (selections[ei]?.[oi] ? option.gameIds : [])),
      ),
    [pickEntries, selections],
  );

  /**
   * Replaces only the toggled row so untouched rows keep their reference - the identity memoized PickEntry relies on to skip re-rendering on every checkbox click.
   * Entries that arrived after the modal opened have no row in selections yet (openPicks snapshots at open time);
   * backfill them unchecked to match how they render (selection?.[oi] ?? false) and how selectedIds reads them,
   * so toggling one entry can't silently check rows the user never saw checked.
  **/
  const toggle = useCallback((ei: number, oi: number) => {
    const entries = pickEntriesRef.current;
    setSelections((prev) => {
      const next = prev.slice();
      while (next.length <= ei) {
        const entry = entries[next.length];
        next.push(entry ? entry.options.map(() => false) : []);
      }
      next[ei] = next[ei].map((v, j) => (j === oi ? !v : v));
      return next;
    });
  }, []);

  const pickTab = useCallback((ei: number, slug: string) => {
    setEntryTabs((prev) => ({ ...prev, [ei]: slug }));
  }, []);

  async function applyPicks() {
    if (selectedIds.length === 0) return;
    setApplying(true);
    try {
      await postJson<BulkApplyResponse>("/api/games/bulk-match/apply", {
        gameIds: selectedIds,
        status: runStatusRef.current,
      });
      // Rewrite the canonical list too, or the next chunk landing mid-run would republish the pre-apply entries.
      const next = applySelectionsToResults(collectedRef.current, pickEntries, selections);
      collectedRef.current = next;
      setResults(next);
      setPicksOpen(false);
      onDone();
    } catch (err) {
      console.error("Bulk apply failed", err);
      setError(errorMessage(err, "Applying picks failed"));
    } finally {
      setApplying(false);
    }
  }

  const hasPlatforms = (meta?.platforms.length ?? 0) > 0;
  const buttonClass = `h-11 w-full shrink-0 rounded-lg px-3 text-sm font-medium transition-colors active:bg-zinc-800/60 md:h-9 md:w-auto ${
    !running && hasPlatforms && platform && lines.length > 0
      ? ringEmerald
      : ringDisabled
  }`;

  return (
    <section className="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-zinc-200">Mark games from a list</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Paste one title per line to mark games have/want - single matches apply right away,
            ambiguous ones open a review popup. A line like &quot;Game (USA)&quot; narrows to that variant.
          </p>
        </div>
        {running ? (
          <button
            type="button"
            onClick={() => {
              stopRef.current = true;
            }}
            className={`h-11 w-full shrink-0 rounded-lg px-3 text-sm transition-colors active:bg-zinc-800 md:h-9 md:w-auto ${ringNeutralSoft}`}
          >
            Stop after batch
          </button>
        ) : (
          <button type="button" disabled={!hasPlatforms || !platform || lines.length === 0} onClick={run} className={buttonClass}>
            {lines.length > 0 ? `Find & mark ${lines.length} title${lines.length === 1 ? "" : "s"}` : "Find & mark"}
          </button>
        )}
      </div>

      {!hasPlatforms && <p className="mt-2 text-xs text-zinc-500">No consoles yet - import a .dat file first.</p>}

      <textarea
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={running || !hasPlatforms}
        placeholder={"One game per line, e.g.\nCrash Bandicoot\nFinal Fantasy VII\nMetal Gear Solid (USA)"}
        className={`mt-3 ${textareaClass} ${running || !hasPlatforms ? "opacity-60" : ""}`}
        aria-label="Game list, one title per line"
      />

      <div className="mt-2 flex flex-wrap gap-2 md:flex-nowrap">
        <select
          className={selectClass}
          value={platform}
          disabled={running || !hasPlatforms}
          onChange={(e) => setPlatform(e.target.value)}
          aria-label="Console"
        >
          <option value="all">All consoles</option>
          {meta?.platforms.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name} ({p.gameCount.toLocaleString()})
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          value={status}
          disabled={running}
          onChange={(e) => setStatus(e.target.value as Status)}
          aria-label="Status to set"
        >
          <option value="want">Want</option>
          <option value="have">Have</option>
          <option value="none">Unmarked</option>
        </select>
      </div>

      {running && (
        <p className="mt-2 text-xs text-emerald-300/80">
          Matched {progress.processed.toLocaleString()} of {progress.total.toLocaleString()} titles - {matched} found,
          {notFound} missed so far…
        </p>
      )}

      {results && (
        <>
          <p className="mt-3 text-xs text-zinc-500">
            {matched.toLocaleString()} matched · {leftToPick.toLocaleString()} left to pick ·
            {notFound.toLocaleString()} not found
            {leftToPick > 0 && !picksOpen && (
              <>
                {" · "}
                <button type="button" onClick={openReview} className="text-emerald-400 hover:underline">
                  Review pending picks
                </button>
              </>
            )}
          </p>
          <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
            {results.slice(0, MAX_RENDERED_RESULTS).map((r, i) => (
              <MatchResultRow key={`${r.query}-${i}`} r={r} onOpenPicks={openReview} />
            ))}
            {results.length > MAX_RENDERED_RESULTS && (
              <li className="text-xs text-zinc-500">
                …and {(results.length - MAX_RENDERED_RESULTS).toLocaleString()} more
              </li>
            )}
          </ul>
          {notFound > 0 && !igdbConfigured && (
            <p className="mt-2 text-xs text-zinc-500">
              Titles with no match can be retried after configuring
              <a
                href="https://dev.twitch.tv/console"
                target="_blank"
                rel="noreferrer"
                className="text-emerald-400 hover:underline"
              >
                IGDB
              </a>
              on the
              <Link href="/settings" className="text-emerald-400 hover:underline">
                Settings
              </Link>
              page - it matches informal titles like &quot;Final Fantasy 7&quot;.
            </p>
          )}
        </>
      )}

      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}

      <AnimatePresence>
        {picksOpen && pickEntries.length > 0 && (
          <BulkPickModal
            entries={pickEntries}
            selections={selections}
            entryTabs={entryTabs}
            applying={applying}
            runStatus={runStatus}
            error={error}
            selectedCount={selectedIds.length}
            onToggle={toggle}
            onTab={pickTab}
            onClose={() => setPicksOpen(false)}
            onApply={applyPicks}
          />
        )}
      </AnimatePresence>
    </section>
  );
}
