"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, sendJson } from "@/lib/apiClient";
import type { GameDTO, GamesResponse, Status } from "@/lib/types";

interface GamesQuery {
  q?: string;
  platform?: string;
  region?: string;
  category?: string;
  genre?: string;
  status?: string;
  players?: string;
  sort?: string;
  order?: "asc" | "desc";
}

interface Options {
  // Refetch the first page after a status change (list views where rows leave the list).
  refetchOnStatusChange?: boolean;
  // Called after a successful status change (e.g. to refresh dependent stats).
  onStatusChange?: () => void;
}

// Issues a sequence number for one starting optimistic edit; see pendingEditsRef.
function beginEdit(pending: Map<number, number>, id: number): number {
  const seq = (pending.get(id) ?? 0) + 1;
  pending.set(id, seq);
  return seq;
}

/**
 * True when this edit is still the newest one issued for the game, so its caller owns the row's visible value and must apply the server's response or roll back.
 * Ownership follows the newest issued click, not the last response to settle: responses can arrive out of order,
 * and a late older response must neither overwrite the newer click's value nor roll it back - the newest edit settles the row instead.
**/
function ownsEdit(pending: Map<number, number>, id: number, seq: number): boolean {
  return pending.get(id) === seq;
}

/**
 * True when a game with these tags belongs in the currently active genre filter, mirroring the server's filter (see src/app/api/games/route.ts):
 * "none" is the untagged view, a slug requires the tag, and "all"/absent is unfiltered. The query and GameDTO.genres both use slugs, so they compare directly.
**/
function matchesGenreFilter(
  filter: string | undefined,
  genres: string[],
): boolean {
  if (filter === "none") return genres.length === 0;
  if (filter != null && filter !== "" && filter !== "all")
    return genres.includes(filter);
  return true;
}

export function useGames(
  query: GamesQuery,
  { refetchOnStatusChange, onStatusChange }: Options = {},
) {
  const [games, setGames] = useState<GameDTO[]>([]);
  const [total, setTotal] = useState(0);
  // A fetch is always scheduled on mount - starting true avoids flashing "No games match" for a frame before the first request kicks off.
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pageRef = useRef(1);
  const requestIdRef = useRef(0);
  // In-flight list request, aborted when superseded or on unmount - the requestId check already discards stale responses, but aborting also stops the wasted download.
  const abortRef = useRef<AbortController | null>(null);
  /**
   * Synchronous twin of `loading`, set inside fetchPage before its first await loadMore's guard must block
   * same-tick duplicate calls that the committed loading state cannot see yet (see loadMore).
  **/
  const inFlightRef = useRef(false);
  // Trailing debounce for post-status-change reconciliation (see scheduleRefresh).
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Per-game removal timers for genre-filtered views, so tagging a still-visible row again cancels and reschedules its pending removal.
  const removalTimersRef = useRef(
    new Map<number, ReturnType<typeof setTimeout>>(),
  );
  /**
   * Last server-confirmed status/genres per game (recorded from list fetches and PATCH responses), and a per-game monotonic sequence for optimistic edits:
   * beginEdit issues the next number per starting edit, and only the newest-issued edit for a game owns the row's visible value when it settles (see ownsEdit).
   * Rollbacks restore the confirmed value instead of the click-time row snapshot,
   * which can itself be a prior request's unconfirmed optimistic value (two rapid edits on one row, both failing).
  **/
  const confirmedRef = useRef(
    new Map<number, { status?: Status; genres?: string[] }>(),
  );
  // Never reset per game: a fresh counter could alias the sequence of an older edit still in flight and let it win ownership over a newer click.
  const pendingEditsRef = useRef(new Map<number, number>());
  const queryKey = JSON.stringify(query);

  /**
   * Latest-ref mirrors read by the mutation callbacks. Syncing them in an effect (instead of depending on the values directly) keeps the callbacks'
   * identities stable - they are passed to every GameRow, so churn there would re-render the whole list on each keystroke.
  **/
  const gamesRef = useRef(games);
  const queryKeyRef = useRef(queryKey);
  useEffect(() => {
    gamesRef.current = games;
    queryKeyRef.current = queryKey;
  });

  /**
   * Pending removal timers must not outlive the component - they call setGames/setTotal,
   * which is a leak  (and a total-drift hazard) if the view unmounts while a grace period is still running.
  **/
  useEffect(() => {
    const timers = removalTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      abortRef.current?.abort();
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const fetchPage = useCallback(
    async (page: number, currentQuery: GamesQuery) => {
      const requestId = ++requestIdRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      inFlightRef.current = true;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(currentQuery)) {
          if (value != null && value !== "") params.set(key, String(value));
        }
        params.set("page", String(page));
        const data: GamesResponse = await getJson(`/api/games?${params.toString()}`, {
          signal: controller.signal,
        });
        if (requestId !== requestIdRef.current) return; // a newer request superseded this one
        setGames((prev) =>
          page === 1 ? data.games : [...prev, ...data.games],
        );
        // Rows just came from the server - their status/genres are the rollback baseline (see confirmedRef).
        for (const g of data.games) {
          confirmedRef.current.set(g.id, { status: g.status, genres: g.genres });
        }
        setTotal(data.total);
        setHasMore(page * data.pageSize < data.total);
      } catch (err) {
        // An aborted request was superseded or the view unmounted - neither is an error worth showing.
        if ((err as { name?: string } | null)?.name === "AbortError") return;
        if (requestId === requestIdRef.current) {
          console.error("Failed to load games", err);
          setError(
            "Couldn't load games - the server may be unreachable. Try again.",
          );
          setHasMore(false);
        }
      } finally {
        if (requestId === requestIdRef.current) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [],
  );

  /**
   * Reconcile after status changes: status-filtered lists need a refetch (rows leave the list) and dependent stats need reloading.
   * Both run through onetrailing debounce so a burst of toggles collapses into a single refresh,
   * the optimistic update already moved each row, so the refetch only reconciles membership, counts, and ordering.
  **/
  const scheduleRefresh = useCallback(() => {
    // Views wired to neither callback (the main browser) would otherwise run a dead 500ms timer per status toggle.
    if (!refetchOnStatusChange && !onStatusChange) return;
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      if (refetchOnStatusChange) {
        pageRef.current = 1;
        void fetchPage(1, JSON.parse(queryKeyRef.current));
      }
      onStatusChange?.();
    }, 500);
  }, [fetchPage, refetchOnStatusChange, onStatusChange]);

  // Reload whenever the query changes; debounce typing in the search box.
  useEffect(() => {
    const current: GamesQuery = JSON.parse(queryKey);
    const timer = setTimeout(
      () => {
        pageRef.current = 1;
        fetchPage(1, current);
      },
      current.q ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [queryKey, fetchPage]);

  /**
   * Infinite scroll: the list views call loadMore from the virtualizer's endReached callback,
   * which can fire repeatedly while a page is in flight - including twice before React commits setLoading(true), which the loading state alone cannot dedupe.
   * The second call would abort the first fetchPage and silently drop its page, leaving a permanent gap in the virtualized list, so the guard reads the synchronous inFlightRef.
  **/
  const loadMore = useCallback(() => {
    if (inFlightRef.current || !hasMore) return;
    pageRef.current += 1;
    void fetchPage(pageRef.current, JSON.parse(queryKeyRef.current));
  }, [hasMore, fetchPage]);

  const setStatus = useCallback(
    async (gameId: number, status: Status) => {
      const previous =
        gamesRef.current.find((g) => g.id === gameId)?.status ?? "none";
      setGames((gs) => gs.map((g) => (g.id === gameId ? { ...g, status } : g)));
      const seq = beginEdit(pendingEditsRef.current, gameId);
      try {
        const updated: GameDTO = await sendJson(`/api/games/${gameId}`, {
          method: "PATCH",
          body: { status },
        });
        confirmedRef.current.set(gameId, {
          ...confirmedRef.current.get(gameId),
          status: updated.status,
        });
        /**
         * Apply the server's status only while this is still the row's newest edit - whatever the row showed meanwhile
         * (an older optimistic value, an unrestored rollback) is stale by definition.
         * A newer edit owns the row and settles it; this older response must not clobber it.
        **/
        if (ownsEdit(pendingEditsRef.current, gameId, seq)) {
          setGames((gs) =>
            gs.map((g) =>
              g.id === gameId ? { ...g, status: updated.status } : g,
            ),
          );
        }
        // Membership/count reconciliation runs through the debounce - see scheduleRefresh.
        scheduleRefresh();
      } catch (err) {
        console.error("Failed to update status", err);
        if (ownsEdit(pendingEditsRef.current, gameId, seq)) {
          /**
           * Newest edit failed: restore the last server-confirmed value - the click-time snapshot can itself be a prior request's unconfirmed optimistic value,
           * so it is only a fallback for a row the list never confirmed. An older in-flight edit does not own the row and settles silently.
          **/
          const confirmed = confirmedRef.current.get(gameId)?.status ?? previous;
          setGames((gs) =>
            gs.map((g) => (g.id === gameId ? { ...g, status: confirmed } : g)),
          );
        }
      }
    },
    [scheduleRefresh],
  );
  const setGenres = useCallback(async (gameId: number, genres: string[]) => {
    const previous =
      gamesRef.current.find((g) => g.id === gameId)?.genres ?? [];
    setGames((gs) => gs.map((g) => (g.id === gameId ? { ...g, genres } : g)));
    const seq = beginEdit(pendingEditsRef.current, gameId);
    try {
      const updated: GameDTO = await sendJson(`/api/games/${gameId}`, {
        method: "PATCH",
        body: { genres },
      });
      // The server writes the tags onto every same-name variant on the game's platform, so sync all of them, not just the clicked row.
      const updatedIds = new Set(updated.updatedGameIds ?? [gameId]);
      for (const id of updatedIds) {
        confirmedRef.current.set(id, {
          ...confirmedRef.current.get(id),
          genres: updated.genres,
        });
      }
      /**
       * Apply the server's tags while this is still the clicked row's newest edit; a newer edit owns the row and settles it (same reasoning as setStatus).
       * Sibling rows carry no optimistic value of their own, so they take the server tags unconditionally; the clicked row is gated by `owned`/reference equality.
      **/
      const owned = ownsEdit(pendingEditsRef.current, gameId, seq);
      setGames((gs) =>
        gs.map((g) =>
          updatedIds.has(g.id) && (g.id !== gameId || owned || g.genres === genres)
            ? { ...g, genres: updated.genres }
            : g,
        ),
      );
      const currentQuery: GamesQuery = JSON.parse(queryKeyRef.current);
      if (matchesGenreFilter(currentQuery.genre, updated.genres)) return;
      /**
       * The game no longer matches the active genre filter - it gained tags on the untagged view, or lost the active tag on a slug-filtered view,
       * but keep it around for a short grace period so the tags can be edited further without the row vanishing mid-editing.
       * Removal only happens after the server confirms, so there is nothing to roll back.
      **/
      const timers = removalTimersRef.current;
      for (const id of updatedIds) {
        const existing = timers.get(id);
        if (existing) clearTimeout(existing);
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id);
            const row = gamesRef.current.find((g) => g.id === id);
            /**
             * Skip if the row matches the current filter again - either the tags were reverted,
             * or the query changed and a refetch has replaced (or is about to replace) the list this timer was armed against.
            **/
            const currentGenre = JSON.parse(queryKeyRef.current).genre;
            if (!row || matchesGenreFilter(currentGenre, row.genres)) return;
            setGames((gs) => gs.filter((g) => g.id !== id));
            setTotal((t) => Math.max(0, t - 1));
          }, 2000),
        );
      }
    } catch (err) {
      console.error("Failed to update genres", err);
      if (ownsEdit(pendingEditsRef.current, gameId, seq)) {
        /**
         * Newest edit failed: restore the last server-confirmed value (see setStatus for why the click-time snapshot is only a fallback).
         * An older in-flight edit does not own the row.
        **/
        const confirmed = confirmedRef.current.get(gameId)?.genres ?? previous;
        setGames((gs) =>
          gs.map((g) => (g.id === gameId ? { ...g, genres: confirmed } : g)),
        );
      }
    }
  }, []);
  /**
   * Clear-and-refetch a game's description - the repair path for a wrong provider match.
   * No optimistic state: the row keeps showing the old description until the server answers with the fresh one (or the cleared null).
  **/
  const refetchDescription = useCallback(async (gameId: number) => {
    try {
      const updated: GameDTO = await sendJson(`/api/games/${gameId}`, {
        method: "PATCH",
        body: { description: null },
      });
      if (updated.refetchError) {
        console.error("Description refetch failed:", updated.refetchError);
      }
      // The server cleared/re-fetched every same-title variant, so sync them all, not just the clicked row.
      const updatedIds = new Set(updated.updatedGameIds ?? [gameId]);
      setGames((gs) =>
        gs.map((g) =>
          updatedIds.has(g.id)
            ? {
              ...g,
              description: updated.description,
              maxPlayers: updated.maxPlayers,
              releaseDate: updated.releaseDate,
            }
            : g,
        ),
      );
    } catch (err) {
      console.error("Failed to refetch description", err);
    }
  }, []);

  /**
   * Optimistically remove a manually added game (PC platform only - the row renders the delete affordance, not the hook).
   * A failed delete rolls back in place: a refetch would replace the loaded list with page 1 and drop
   * everything the user scrolled through, and the only mutations to undo are the filtered row and the total.
  **/
  const deleteGame = useCallback(
    async (gameId: number) => {
      const index = gamesRef.current.findIndex((g) => g.id === gameId);
      const removed = index >= 0 ? gamesRef.current[index] : null;
      setGames((gs) => gs.filter((g) => g.id !== gameId));
      setTotal((t) => Math.max(0, t - 1));
      try {
        await sendJson(`/api/games/${gameId}`, { method: "DELETE" });
        scheduleRefresh();
      } catch (err) {
        console.error("Failed to delete game", err);
        if (removed) {
          setGames((gs) => {
            const next = [...gs];
            // The list may have changed shape while the request was in flight - clamp so the game is restored within the current rows rather than at a stale index.
            next.splice(Math.min(index, next.length), 0, removed);
            return next;
          });
          setTotal((t) => t + 1);
        }
      }
    },
    [scheduleRefresh],
  );

  // Reload the first page with the current query (e.g. after dataset add/remove).
  const refresh = useCallback(async () => {
    pageRef.current = 1;
    await fetchPage(1, JSON.parse(queryKeyRef.current));
  }, [fetchPage]);

  // Retry after a failed load: resume from the failed page when pages are already shown.
  const retry = useCallback(() => {
    const page = gamesRef.current.length === 0 ? 1 : pageRef.current;
    void fetchPage(page, JSON.parse(queryKeyRef.current));
  }, [fetchPage]);

  return {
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
    queryKey,
  };
}
