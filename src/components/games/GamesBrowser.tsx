"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams, type ReadonlyURLSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { getJson } from "@/lib/apiClient";
import { useGames } from "@/hooks/useGames";
import type { MetaResponse } from "@/lib/types";
import FilterBar, {
  DEFAULT_FILTERS,
  SORT_OPTIONS,
  type Filters,
} from "./FilterBar";
import GameList from "./GameList";
import ManageSection from "../manage/ManageSection";

function filtersToQuery(filters: Filters) {
  return {
    q: filters.q || undefined,
    platform: filters.platform !== "all" ? filters.platform : undefined,
    region: filters.region !== "all" ? filters.region : undefined,
    category: filters.category !== "all" ? filters.category : undefined,
    genre: filters.genre !== "all" ? filters.genre : undefined,
    status: filters.status !== "all" ? filters.status : undefined,
    players: filters.players !== "all" ? filters.players : undefined,
    sort: filters.sort,
    order: filters.order,
  };
}

/**
 * The shareable URL is derived from the query object so the two encodings can't drift: 
 * every filter already default-omitted from the query is absent from the URL, and sort/order (always sent to the API) drop out of the URL only at their own "name"/"asc" defaults.
**/
function filtersToUrl(filters: Filters): string {
  const { sort, order, ...scoped } = filtersToQuery(filters);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(scoped)) {
    if (value !== undefined) params.set(key, value);
  }
  if (sort !== "name") params.set("sort", sort);
  if (order !== "asc") params.set("order", order);
  const qs = params.toString();
  return qs ? `/games?${qs}` : "/games";
}
/**
 * Seed the filters from a shareable URL. Runs inside the page's Suspense boundary (useSearchParams client-renders it),
 * so reading the URL at first render cannot hydration-mismatch - and the first games query already uses the adopted filters.
 */
function filtersFromSearchParams(sp: ReadonlyURLSearchParams): Filters {
  const fromUrl: Partial<Filters> = {};
  const q = sp.get("q");
  const platform = sp.get("platform");
  const region = sp.get("region");
  const category = sp.get("category");
  const genre = sp.get("genre");
  const status = sp.get("status");
  const players = sp.get("players");
  const sort = sp.get("sort");
  const order = sp.get("order");
  if (q != null) fromUrl.q = q;
  if (platform != null) fromUrl.platform = platform;
  if (region != null) fromUrl.region = region;
  if (category != null) fromUrl.category = category;
  if (genre != null) fromUrl.genre = genre;
  if (status != null) fromUrl.status = status;
  if (players === "1") fromUrl.players = players;
  /**
   * Adopt a sort/order pair only when the dropdown can represent it exactly, so it never mislabels the active sort: ?sort=platform has no option at all,
   * and ?sort=updatedAt without ?order=desc pairs the default "asc" with a sort that only exists descending - both drop to the defaults.
  **/
  const urlOrder = order === "asc" || order === "desc" ? order : DEFAULT_FILTERS.order;
  if (
    (sort != null || order != null) &&
    SORT_OPTIONS.some((o) => o.sort === (sort ?? DEFAULT_FILTERS.sort) && o.order === urlOrder)
  ) {
    if (sort != null) fromUrl.sort = sort;
    fromUrl.order = urlOrder;
  }
  return { ...DEFAULT_FILTERS, ...fromUrl };
}

export default function GamesBrowser() {
  const searchParams = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() =>
    filtersFromSearchParams(searchParams),
  );
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [metaError, setMetaError] = useState(false);
  const [managing, setManaging] = useState(false);
  const filtersKey = JSON.stringify(filters);

  const {
    games,
    total,
    loading,
    hasMore,
    error,
    loadMore,
    setStatus,
    setGenres,
    refetchDescription,
    deleteGame,
    refresh,
    retry,
  } = useGames(filtersToQuery(filters));

  // Fire-and-forget loads (effects, dataset changes) - must swallow their own errors or they become unhandled promise rejections with no user feedback.
  const loadMeta = useCallback(async () => {
    try {
      // getJson turns a non-ok response into a thrown error so it is logged here instead of being silently swallowed.
      setMeta(await getJson<MetaResponse>("/api/meta"));
      setMetaError(false);
    } catch (err) {
      console.error("Failed to load metadata", err);
      // Kept user-visible: without it the filter dropdowns render empty and the manage panel claims there are no consoles.
      setMetaError(true);
    }
  }, []);

  useEffect(() => {
    /**
     * Fetch-on-mount is what effects are for; awaiting the loader inside an async IIFE keeps every setState in the async continuation,
     * react-hooks/set-state-in-effect flags a bare loader call.
    **/
    (async () => {
      await loadMeta();
    })();
  }, [loadMeta]);

  // Reload the games list after a dataset add/remove; when the console being viewed was removed, falling back to "all" already triggers the reload.
  const handleDatasetsChanged = useCallback(
    (removedSlug?: string) => {
      loadMeta();
      if (removedSlug && filters.platform === removedSlug) {
        setFilters((f) => ({ ...f, platform: "all" }));
      } else {
        refresh();
      }
    },
    [loadMeta, refresh, filters.platform],
  );

  // Keep the URL shareable as filters change; debounced so keystroke-level filter edits don't call history.replaceState on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      history.replaceState(null, "", filtersToUrl(JSON.parse(filtersKey)));
    }, 300);
    return () => clearTimeout(timer);
  }, [filtersKey]);

  /**
   * Esc closes the mobile manage sheet, but a dialog already open on top of it (the bulk-pick review modal, an open chat panel)
   * owns the first Esc press - every one of these listens on window, so defer to the innermost layer.
  **/
  useEffect(() => {
    if (!managing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) {
        setManaging(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [managing]);

  return (
    <div>
      <div className="-mx-4 mb-3 border-b border-zinc-800/70 px-4 py-2.5 md:sticky md:top-14 md:z-10 md:bg-[#09090b]/90 md:py-3 md:backdrop-blur">
        <FilterBar
          filters={filters}
          meta={meta}
          managing={managing}
          onToggleManage={() => setManaging((m) => !m)}
          onChange={(patch) => setFilters((f) => ({ ...f, ...patch }))}
          onReset={() => setFilters(DEFAULT_FILTERS)}
        />
        {metaError && (
          <div className="mt-2 flex items-center gap-3 rounded-lg border border-zinc-800 px-4 py-3 text-sm text-red-400">
            <p>Could not load filter options.</p>
            <button
              type="button"
              onClick={loadMeta}
              className="rounded-md px-3 py-1 text-xs text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
            >
              Retry
            </button>
          </div>
        )}
        <p className="mt-2 text-xs text-zinc-500">
          {loading && games.length === 0
            ? "Searching…"
            : `${total.toLocaleString()} result${total === 1 ? "" : "s"}`}
        </p>
      </div>

      <AnimatePresence>
        {managing && (
          <motion.div
            key="manage-layer"
            className="fixed inset-0 z-50 bg-black/70 md:static md:z-auto md:bg-transparent"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setManaging(false)}
          >
            <motion.div
              className="absolute inset-x-0 bottom-0 top-14 flex flex-col bg-[#09090b] md:static md:bg-transparent"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ duration: 0.22, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
            >
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4 md:hidden">
              <h2 className="text-sm font-medium text-zinc-200">
                Manage library
              </h2>
              <button
                type="button"
                onClick={() => setManaging(false)}
                className="h-9 rounded-lg px-3 text-sm text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 active:bg-zinc-800"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 md:overflow-visible md:px-0 md:pb-0 md:pt-0">
              <ManageSection
                meta={meta}
                defaultPlatform={
                  filters.platform !== "all" ? filters.platform : undefined
                }
                onDatasetsChanged={handleDatasetsChanged}
                onRefresh={refresh}
              />
            </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <GameList
        games={games}
        total={total}
        loading={loading}
        hasMore={hasMore}
        error={error}
        showCategory={filters.category === "all"}
        showPlatform={filters.platform === "all"}
        onLoadMore={loadMore}
        onSetStatus={setStatus}
        onSetGenres={setGenres}
        onRefetchDescription={refetchDescription}
        onDelete={deleteGame}
        onRetry={retry}
      />
    </div>
  );
}
