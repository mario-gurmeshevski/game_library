"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Virtuoso } from "react-virtuoso";
import { useGames } from "@/hooks/useGames";
import type { GameDTO, MetaResponse, StatsResponse } from "@/lib/types";
import { formatSize } from "@/lib/types";
import { selectClass } from "@/lib/ui";
import { getJson } from "@/lib/apiClient";
import GameRow from "./games/GameRow";
import LoadError from "./games/LoadError";

type View = "have" | "want" | "delete";

type ListItem =
  | { kind: "header"; key: string; label: string }
  | { kind: "game"; key: string; game: GameDTO };

const VIEW_ACTIVE: Record<View, string> = {
  have: "bg-emerald-500/20 text-emerald-300",
  want: "bg-amber-500/20 text-amber-300",
  delete: "bg-red-500/20 text-red-300",
};

const EMPTY_STATE: Record<View, string> = {
  have: "No owned games yet - mark games as Have in the Games browser.",
  want: "Nothing on the wishlist yet - mark games as Want in the Games browser.",
  delete: "Nothing queued for deletion - mark games as Delete in the Games browser.",
};

const VIEW_NOUN: Record<View, string> = {
  have: "owned",
  want: "wanted",
  delete: "delete-marked",
};

export default function ListsView() {
  const searchParams = useSearchParams();
  // Seed from a shareable ?view= param; useSearchParams client-renders this tree inside the page's Suspense boundary, so reading it at first render cannot hydration-mismatch.
  const [view, setView] = useState<View>(() => {
    const v = searchParams.get("view");
    return v === "want" || v === "delete" ? v : "have";
  });
  const [platform, setPlatform] = useState("all");
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [metaError, setMetaError] = useState(false);

  /**    
   * category=all: the lists span every category (unlike the Games browser's default "Games" filter), so the counts must match what the list shows.
   * Invoked un-awaited (onStatusChange), so it must catch its own errors - otherwise a network hiccup becomes an unhandled promise rejection.
  **/ 
  const loadStats = useCallback(async () => {
    try {
      // getJson turns a non-ok response into a thrown error so it is logged here instead of being silently swallowed.
      setStats(await getJson<StatsResponse>("/api/stats?category=all"));
    } catch (err) {
      console.error("Failed to load stats", err);
    }
  }, []);

  const loadMetaAndStats = useCallback(async () => {
    try {
      const [meta] = await Promise.all([getJson<MetaResponse>("/api/meta"), loadStats()]);
      setMeta(meta);
      setMetaError(false);
    } catch (err) {
      console.error("Failed to load lists metadata", err);
      setMetaError(true);
    }
  }, [loadStats]);

  useEffect(() => {
    /**
     * Fetch-on-mount is what effects are for; awaiting the loader inside an async IIFE keeps every setState in the async continuation,
     * react-hooks/set-state-in-effect flags a bare loader call.
    **/
    (async () => {
      await loadMetaAndStats();
    })();
  }, [loadMetaAndStats]);

  const { games, total, loading, hasMore, error, loadMore, setStatus, setGenres, refetchDescription, deleteGame, retry, queryKey } = useGames(
    {
      status: view,
      platform: platform !== "all" ? platform : undefined,
      sort: "platform",
      order: "asc",
    },
    { refetchOnStatusChange: true, onStatusChange: loadStats },
  );

  const items = useMemo(() => {
    const out: ListItem[] = [];
    let lastSlug: string | null = null;
    for (const game of games) {
      if (game.platform.slug !== lastSlug) {
        lastSlug = game.platform.slug;
        out.push({ kind: "header", key: `h:${game.platform.slug}`, label: game.platform.name });
      }
      out.push({ kind: "game", key: `g:${game.id}`, game });
    }
    return out;
  }, [games]);

  const switchView = (next: View) => {
    setView(next);
    /**      
     * The dropdown only lists consoles with games in the active view,
     * so a selection with nothing in the next view must fall back to "all" - the select would otherwise show a phantom option.
    **/
    if (platform !== "all" && stats) {
      const count = stats.platforms.find((p) => p.slug === platform)?.[next] ?? 0;
      if (count === 0) setPlatform("all");
    }
    history.replaceState(null, "", next === "have" ? "/lists" : `/lists?view=${next}`);
  };

  // Only consoles with at least one game in the active view - a console with nothing owned/wanted/queued would just produce an empty selection.
  const consoles = useMemo(() => {
    if (!stats) return meta?.platforms ?? [];
    const counts = new Map(stats.platforms.map((p) => [p.slug, p[view]] as const));
    return (meta?.platforms ?? []).filter((p) => (counts.get(p.slug) ?? 0) > 0);
  }, [meta, stats, view]);

  const segments: { key: View; label: string; count: number | undefined }[] = [
    { key: "have", label: "Owned", count: stats?.overall.have },
    { key: "want", label: "Wanted", count: stats?.overall.want },
    { key: "delete", label: "To Delete", count: stats?.overall.delete },
  ];

  return (
    <div>
      <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Lists</h1>
      <p className="mt-1 text-sm text-zinc-500">Your owned games, wishlist, and deletion queue.</p>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-zinc-700 p-0.5">
          {segments.map((seg) => (
            <button
              key={seg.key}
              type="button"
              data-tour={`lists-tab-${seg.key}`}
              onClick={() => switchView(seg.key)}
              className={`rounded-md px-3 py-2.5 text-sm font-medium transition-colors active:bg-zinc-800 sm:px-4 md:py-2 ${
                view === seg.key ? VIEW_ACTIVE[seg.key] : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {seg.label}
              {seg.count != null && (
                <span className="ml-1.5 tabular-nums text-zinc-500">{seg.count.toLocaleString()}</span>
              )}
            </button>
          ))}
        </div>
        {view === "delete" && stats && stats.overall.delete > 0 && (
          <p className="text-xs text-zinc-500">Will free {formatSize(stats.sizes.delete)}</p>
        )}
        <select
          className={selectClass}
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
          aria-label="Console"
        >
          <option value="all">All consoles</option>
          {consoles.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {metaError && (
        <div className="mt-4 flex items-center gap-3 rounded-lg border border-zinc-800 px-4 py-3 text-sm text-red-400">
          <p>Could not load consoles and counts.</p>
          <button
            type="button"
            onClick={loadMetaAndStats}
            className="rounded-md px-3 py-1 text-xs text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
          >
            Retry
          </button>
        </div>
      )}

      <div className="mt-4">
        {games.length === 0 && loading ? (
          <div className="flex justify-center py-16 text-sm text-zinc-500">Loading…</div>
        ) : games.length === 0 && error ? (
          <div className="rounded-xl border border-zinc-800">
            <LoadError error={error} onRetry={retry} />
          </div>
        ) : games.length === 0 ? (
          <div className="rounded-xl border border-zinc-800 py-16 text-center text-sm text-zinc-500">
            {EMPTY_STATE[view]}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/60">
            <Virtuoso
              key={queryKey}
              data={items}
              useWindowScroll
              computeItemKey={(_, item) => item.key}
              increaseViewportBy={{ top: 400, bottom: 800 }}
              endReached={loadMore}
              itemContent={(_, item) =>
                item.kind === "header" ? (
                  <div className="border-b border-zinc-800/70 bg-zinc-900/40 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-400">
                    {item.label}
                  </div>
                ) : (
                  <GameRow
                    game={item.game}
                    showCategory={false}
                    showPlatform={false}
                    onSetStatus={setStatus}
                    onSetGenres={setGenres}
                    onRefetchDescription={refetchDescription}
                    onDelete={deleteGame}
                  />
                )
              }
            />
            <div className="flex justify-center py-4 text-xs text-zinc-500">
              {error ? (
                <LoadError error={error} onRetry={retry} />
              ) : loading ? (
                "Loading more…"
              ) : hasMore ? (
                "Scroll for more"
              ) : (
                `End of ${total.toLocaleString()} ${VIEW_NOUN[view]} game${total === 1 ? "" : "s"}`
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
