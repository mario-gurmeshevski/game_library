"use client";

import { memo, useEffect, useRef, useState } from "react";
import { LuCheck, LuCopy, LuRotateCcw } from "react-icons/lu";
import type { GameDTO, Status } from "@/lib/types";
import { formatSize } from "@/lib/types";
import { displayName } from "@/lib/matching/gamename";
import { useArmedConfirm } from "@/hooks/useArmedConfirm";
import { GENRES, genreName } from "@/lib/genres/genres";
import { PC_SLUG, isStorefront } from "@/lib/pc";
import StarRating from "./StarRating";
import StatusToggle from "./StatusToggle";

const REGION_STYLES: Record<string, string> = {
  USA: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  Europe: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
  Japan: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  Asia: "bg-cyan-500/15 text-cyan-300 ring-cyan-500/30",
  World: "bg-teal-500/15 text-teal-300 ring-teal-500/30",
  Other: "bg-zinc-500/15 text-zinc-400 ring-zinc-500/30",
};

// PC storefront "regions" (src/lib/pc.ts) share one look - they label the store the game was added from, not a place.
const STOREFRONT_STYLE = "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30";

const STATUS_DOTS: Record<Status, string> = {
  have: "bg-emerald-400",
  want: "bg-amber-400",
  delete: "bg-red-400",
  none: "bg-zinc-700",
};

const GENRE_BADGE_STYLE =
  "bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-500/30";
const MAX_GENRE_BADGES = 4;

// Inferred unofficial-set categories (src/lib/category.ts) get their own colors so they stand out from the plain zinc info chips.
const CATEGORY_STYLES: Record<string, string> = {
  Hacks: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  Bootlegs: "bg-orange-500/15 text-orange-300 ring-orange-500/30",
  Prototypes: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  Homebrew: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  Demos: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
};

interface Props {
  game: GameDTO;
  showCategory: boolean;
  // Show the console name - true when browsing "All consoles", where the row's platform isn't obvious from the filter.
  showPlatform: boolean;
  onSetStatus: (id: number, status: Status) => void;
  onSetGenres: (id: number, genres: string[]) => void;
  // Clear and re-query the description from IGDB - the repair path for a wrong provider match.
  onRefetchDescription: (id: number) => Promise<void>;
  // Deletes a manually added game; only PC-platform rows render the control.
  onDelete: (id: number) => void;
}

// Memoized so filter/keystroke re-renders skip the (potentially thousands of) unchanged rows; relies on useGames keeping the callback identities stable.
function GameRow({
  game,
  showCategory,
  showPlatform,
  onSetStatus,
  onSetGenres,
  onRefetchDescription,
  onDelete,
}: Props) {
  const [editingTags, setEditingTags] = useState(false);
  const [nameExpanded, setNameExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refetching, setRefetching] = useState(false);
  // A pending "Copied" reset must not outlive the row - virtualized rows unmount on scroll, leaving an orphaned timer behind.
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const deletable = game.platform.slug === PC_SLUG;

  // Arm-then-confirm via the shared hook - a stray double tap must not delete a game. Keyed by game.id so sibling rows arm independently.
  const { armedKey: armedRemoveId, arm, disarm } = useArmedConfirm();
  const removeArmed = armedRemoveId === game.id;

  const removeGame = () => {
    if (removeArmed) {
      disarm();
      onDelete(game.id);
      return;
    }
    arm(game.id);
  };

  const copyName = async () => {
    // navigator.clipboard only exists in secure contexts (HTTPS / localhost); over plain HTTP (e.g. LAN IP) fall back to the deprecated execCommand path.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(game.name);
      } else {
        const ta = document.createElement("textarea");
        ta.value = game.name;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        if (!ok) throw new Error("execCommand copy failed");
      }
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error("Failed to copy name", err);
    }
  };
  const regionStyle =
    REGION_STYLES[game.regionGroup] ??
    (isStorefront(game.regionGroup) ? STOREFRONT_STYLE : REGION_STYLES.Other);
  const visibleGenres = game.genres.slice(0, MAX_GENRE_BADGES);
  const hiddenGenres = game.genres.length - visibleGenres.length;

  const toggleGenre = (slug: string) => {
    onSetGenres(
      game.id,
      game.genres.includes(slug)
        ? game.genres.filter((s) => s !== slug)
        : [...game.genres, slug],
    );
  };

  const refetchDescription = async () => {
    if (refetching) return;
    setRefetching(true);
    try {
      await onRefetchDescription(game.id);
    } finally {
      setRefetching(false);
    }
  };

  return (
    <div className="px-4 py-2.5 transition-colors hover:bg-zinc-900/60 active:bg-zinc-900 md:py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <span
              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${STATUS_DOTS[game.status]}`}
              aria-hidden
            />
            <button
              type="button"
              aria-expanded={nameExpanded}
              onClick={() => setNameExpanded((e) => !e)}
              title={game.description == null ? displayName(game.name) : `${displayName(game.name)} (click for description)`}
              className={`min-w-0 text-left text-sm text-zinc-200 transition-colors hover:text-white active:text-white ${
                nameExpanded ? "whitespace-normal wrap-break-word" : "truncate"
              }`}
            >
              {displayName(game.name)}
            </button>
            <button
              type="button"
              onClick={copyName}
              title="Copy the name as the datfile lists it"
              aria-label={`Copy datfile name: ${game.name}`}
              className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors active:bg-zinc-800 ${
                copied
                  ? "text-emerald-400"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {copied ? (
                <LuCheck className="h-3.5 w-3.5" aria-hidden />
              ) : (
                <LuCopy className="h-3.5 w-3.5" aria-hidden />
              )}
            </button>
          </div>
          {nameExpanded && (
            <div className="mt-1 flex items-start gap-2 pl-6">
              <div className="min-w-0 flex-1">
                {game.englishName && (
                  <p className="text-xs leading-5 text-zinc-500">
                    English name:
                    <span className="text-zinc-300 capitalize">{game.englishName}</span>
                  </p>
                )}
                <p className="min-w-0 flex-1 text-xs leading-5 text-zinc-400">
                  {game.description ?? (
                    <span className="text-zinc-600">
                      No description fetched yet.
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={refetchDescription}
                disabled={refetching}
                title={
                  refetching
                    ? "Re-fetching description…"
                    : "Clear and re-fetch the description from IGDB (also refreshes player count and release date)"
                }
                aria-label={`Re-fetch description for ${displayName(game.name)}`}
                className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-600 transition-colors hover:text-zinc-200 active:bg-zinc-800 disabled:opacity-50"
              >
                <LuRotateCcw
                  size={13}
                  aria-hidden
                  className={refetching ? "animate-spin" : undefined}
                />
              </button>
            </div>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-zinc-500">
            {showPlatform && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px]">
                {game.platform.name}
              </span>
            )}
            <span
              className={`rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${regionStyle}`}
            >
              {game.regionGroup}
            </span>
            {game.region && game.region !== game.regionGroup && (
              <span className="truncate">{game.region}</span>
            )}
            {visibleGenres.map((slug) => (
              <span
                key={slug}
                className={`rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${GENRE_BADGE_STYLE}`}
              >
                {genreName(slug)}
              </span>
            ))}
            {hiddenGenres > 0 && (
              <span className="rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ring-fuchsia-500/20 text-fuchsia-400/80">
                +{hiddenGenres}
              </span>
            )}
            {game.discNumber != null && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px]">
                Disc {game.discNumber}
              </span>
            )}
            {game.releaseDate != null && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] tabular-nums">
                {game.releaseDate}
              </span>
            )}
            {game.maxPlayers != null && game.maxPlayers > 1 && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px]">
                {game.maxPlayers}P
              </span>
            )}
            {game.rating != null && (
              <span className="inline-flex items-center rounded bg-zinc-800 px-1.5 py-0.5 text-[11px]">
                <StarRating rating={game.rating} />
              </span>
            )}
            {showCategory && (
              <span
                className={`rounded px-1.5 py-0.5 text-[11px] ${
                  CATEGORY_STYLES[game.category]
                    ? `font-medium ring-1 ring-inset ${CATEGORY_STYLES[game.category]}`
                    : "bg-zinc-800"
                }`}
              >
                {game.category}
              </span>
            )}
            <span>{formatSize(game.sizeBytes)}</span>
            <button
              type="button"
              aria-expanded={editingTags}
              aria-pressed={editingTags}
              onClick={() => setEditingTags((e) => !e)}
              className="-mx-1 rounded px-2.5 py-1 text-[11px] text-zinc-500 ring-1 ring-inset ring-zinc-700/60 transition-colors hover:text-zinc-200 active:bg-zinc-800 md:py-0.5 md:px-1.5 md:active:bg-transparent"
            >
              {editingTags
                ? "Close"
                : game.genres.length > 0
                  ? "Tags"
                  : "+ Tags"}
            </button>
            {deletable && (
              <button
                type="button"
                aria-pressed={removeArmed}
                onClick={removeGame}
                className={`-mx-1 rounded px-2.5 py-1 text-[11px] font-medium ring-1 ring-inset transition-colors md:py-0.5 md:px-1.5 ${
                  removeArmed
                    ? "bg-red-500/20 text-red-300 ring-red-500/40"
                    : "text-zinc-500 ring-zinc-700/60 hover:text-red-300 active:bg-zinc-800 md:active:bg-transparent"
                }`}
              >
                {removeArmed ? "Confirm remove" : "Remove"}
              </button>
            )}
          </div>
        </div>
        <StatusToggle game={game} onSetStatus={onSetStatus} />
      </div>

      {editingTags && (
        <div className="mt-2.5 flex flex-wrap gap-2 pl-6">
          {GENRES.map((g) => {
            const active = game.genres.includes(g.slug);
            return (
              <button
                key={g.slug}
                type="button"
                aria-pressed={active}
                onClick={() => toggleGenre(g.slug)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-medium ring-1 ring-inset transition-colors active:bg-zinc-800 md:px-2.5 md:py-1 ${
                  active
                    ? "bg-fuchsia-500/20 text-fuchsia-300 ring-fuchsia-500/40"
                    : "text-zinc-500 ring-zinc-700/60 hover:text-zinc-200"
                }`}
              >
                {g.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default memo(GameRow);
