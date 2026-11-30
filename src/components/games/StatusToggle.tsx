"use client";

import type { GameDTO, Status } from "@/lib/types";
import { displayName } from "@/lib/matching/gamename";

interface Props {
  game: GameDTO;
  onSetStatus: (id: number, status: Status) => void;
}

export default function StatusToggle({ game, onSetStatus }: Props) {
  const have = game.status === "have";
  const want = game.status === "want";
  const del = game.status === "delete";

  return (
    <>
      <div
        className="flex h-9 shrink-0 items-center divide-x divide-zinc-700 overflow-hidden rounded-lg text-[11px] font-medium ring-1 ring-zinc-700 md:hidden"
        role="group"
        aria-label={`Status for ${displayName(game.name)}`}
      >
        <button
          type="button"
          aria-pressed={have}
          onClick={() => onSetStatus(game.id, have ? "none" : "have")}
          className={`flex h-full min-w-11 items-center justify-center px-1 transition-colors active:bg-zinc-800 ${
            have ? "bg-emerald-500/20 text-emerald-300" : "text-zinc-400"
          }`}
        >
          Have
        </button>
        <button
          type="button"
          aria-pressed={want}
          onClick={() => onSetStatus(game.id, want ? "none" : "want")}
          className={`flex h-full min-w-11 items-center justify-center px-1 transition-colors active:bg-zinc-800 ${
            want ? "bg-amber-500/20 text-amber-300" : "text-zinc-400"
          }`}
        >
          Want
        </button>
        <button
          type="button"
          aria-pressed={del}
          title="Mark for deletion (stays in your library until you remove it)"
          onClick={() => onSetStatus(game.id, del ? "have" : "delete")}
          className={`flex h-full min-w-11 items-center justify-center px-1 transition-colors active:bg-zinc-800 ${
            del ? "bg-red-500/20 text-red-300" : "text-zinc-400"
          }`}
        >
          Del
        </button>
      </div>

      <div className="hidden shrink-0 items-center gap-1.5 md:flex">
        <button
          type="button"
          aria-pressed={have}
          onClick={() => onSetStatus(game.id, have ? "none" : "have")}
          className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
            have
              ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
              : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
          }`}
        >
          Have
        </button>
        <button
          type="button"
          aria-pressed={want}
          onClick={() => onSetStatus(game.id, want ? "none" : "want")}
          className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
            want
              ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
              : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
          }`}
        >
          Want
        </button>
        <button
          type="button"
          aria-pressed={del}
          title="Mark for deletion (stays in your library until you remove it)"
          onClick={() => onSetStatus(game.id, del ? "have" : "delete")}
          className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
            del
              ? "bg-red-500/20 text-red-300 ring-1 ring-red-500/40"
              : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
          }`}
        >
          Delete
        </button>
      </div>
    </>
  );
}
