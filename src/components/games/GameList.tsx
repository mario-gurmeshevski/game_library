"use client";

import { memo } from "react";
import { Virtuoso } from "react-virtuoso";
import type { GameDTO, Status } from "@/lib/types";
import GameRow from "./GameRow";
import LoadError from "./LoadError";

interface Props {
  games: GameDTO[];
  total: number;
  loading: boolean;
  hasMore: boolean;
  error: string | null;
  showCategory: boolean;
  showPlatform: boolean;
  onLoadMore: () => void;
  onSetStatus: (id: number, status: Status) => void;
  onSetGenres: (id: number, genres: string[]) => void;
  onRefetchDescription: (id: number) => Promise<void>;
  onDelete: (id: number) => void;
  onRetry: () => void;
}

function GameList({
  games,
  total,
  loading,
  hasMore,
  error,
  showCategory,
  showPlatform,
  onLoadMore,
  onSetStatus,
  onSetGenres,
  onRefetchDescription,
  onDelete,
  onRetry,
}: Props) {
  if (games.length === 0 && loading) {
    return (
      <div className="flex justify-center py-16 text-sm text-zinc-500">Loading games…</div>
    );
  }

  if (games.length === 0 && error) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60">
        <LoadError error={error} onRetry={onRetry} />
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-sm text-zinc-500">
        <p>No games match these filters.</p>
        <p className="text-xs">{total.toLocaleString()} entries scanned.</p>
      </div>
    );
  }

  /**
   * Virtualized because an unfiltered browse appends pages without bound - far too many rows to mount at once.
   * The page itself is the scroll container (useWindowScroll).
   * The status footer sits after the (virtually sized) list so it always renders.
  **/
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/60">
      <Virtuoso
        data={games}
        useWindowScroll
        computeItemKey={(_, game) => game.id}
        increaseViewportBy={{ top: 400, bottom: 800 }}
        endReached={onLoadMore}
        itemContent={(index, game) => (
          <div className={index > 0 ? "border-t border-zinc-800/70" : undefined}>
            <GameRow
              game={game}
              showCategory={showCategory}
              showPlatform={showPlatform}
              onSetStatus={onSetStatus}
              onSetGenres={onSetGenres}
              onRefetchDescription={onRefetchDescription}
              onDelete={onDelete}
            />
          </div>
        )}
      />
      <div className="flex justify-center py-4 text-xs text-zinc-500">
        {error ? (
          <LoadError error={error} onRetry={onRetry} />
        ) : loading ? (
          "Loading more…"
        ) : hasMore ? (
          "Scroll for more"
        ) : (
          `End of ${total.toLocaleString()} results`
        )}
      </div>
    </div>
  );
}

/**
 * Every keystroke in the games search re-renders GamesBrowser; memo keeps the list (and the Virtuoso shell it wraps) out of that render pass.
 * All props hold stable identities until the debounced fetch settles - same reason GameRow and ManageSection are memoized.
*/
export default memo(GameList);
