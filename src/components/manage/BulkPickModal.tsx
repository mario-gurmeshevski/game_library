"use client";

import { memo } from "react";
import { motion } from "motion/react";
import type { BulkMatchResult, Status } from "@/lib/types";
import { displayName } from "@/lib/matching/gamename";

export type NeedsPickResult = Extract<
  BulkMatchResult,
  { outcome: "needs_pick" }
>;

// Type guard for the needs_pick variant, shared by BulkMatchPanel and MatchResultRow.
export function isNeedsPick(r: BulkMatchResult): r is NeedsPickResult {
  return r.outcome === "needs_pick";
};


// Consoles an entry's options span, in first-appearance order, with the number of options on each - drives the review popup's console tabs.
export function platformsOf(options: { platform: { slug: string; name: string } }[]) {
  const out: { slug: string; name: string; count: number }[] = [];
  for (const option of options) {
    const existing = out.find((p) => p.slug === option.platform.slug);
    if (existing) existing.count++;
    else out.push({ slug: option.platform.slug, name: option.platform.name, count: 1 });
  }
  return out;
}

interface PickEntryProps {
  // Position in the entries array, forwarded to onToggle/onTab.
  ei: number;
  entry: NeedsPickResult;
  // The entry's own row of the selections matrix; BulkMatchPanel's toggle replaces only the toggled row, so the other rows keep their reference and their PickEntry skips re-rendering.
  selection: boolean[] | undefined;
  // The entry's active console tab, or undefined to fall back to its first platform.
  tabSlug: string | undefined;
  applying: boolean;
  onToggle: (entryIndex: number, optionIndex: number) => void;
  onTab: (entryIndex: number, slug: string) => void;
}

/**
 * Memoized so a checkbox click re-renders only the entry whose selection row changed.
 * No render cap here (unlike the panel's own list): a review dialog the user must be able to scroll in full,
 * so the cost is one mount per run rather than a re-render per click.
**/
const PickEntry = memo(function PickEntry({
  ei,
  entry,
  selection,
  tabSlug,
  applying,
  onToggle,
  onTab,
}: PickEntryProps) {
  const platforms = platformsOf(entry.options);
  const activeSlug = tabSlug ?? platforms[0]?.slug ?? "";
  const visible = entry.options
    .map((option, oi) => ({ option, oi }))
    .filter(({ option }) => option.platform.slug === activeSlug);
  return (
    <div>
      <p className="text-sm text-zinc-200">{entry.query}</p>
      {platforms.length > 1 && (
        <div
          className="mt-1.5 flex flex-wrap gap-1.5"
          role="tablist"
          aria-label={`Consoles for ${entry.query}`}
        >
          {platforms.map((p) => (
            <button
              key={p.slug}
              type="button"
              role="tab"
              aria-selected={activeSlug === p.slug}
              disabled={applying}
              onClick={() => onTab(ei, p.slug)}
              className={`h-7 rounded-lg px-2.5 text-xs transition-colors ${
                activeSlug === p.slug
                  ? "bg-emerald-500/20 font-medium text-emerald-300 ring-1 ring-emerald-500/40"
                  : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              {p.name} ({p.count})
            </button>
          ))}
        </div>
      )}
      <div className="mt-1 space-y-1">
        {visible.map(({ option, oi }) => (
          <label
            key={`${oi}-${option.platform.slug}-${option.label}`}
            className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2.5 text-sm text-zinc-300 transition-colors hover:bg-zinc-900 active:bg-zinc-900 md:py-1.5 md:text-xs"
          >
            <input
              type="checkbox"
              checked={selection?.[oi] ?? false}
              disabled={applying}
              onChange={() => onToggle(ei, oi)}
              className="mt-0.5 size-5 accent-emerald-500 md:size-4"
            />
            <span>{displayName(option.label)}</span>
          </label>
        ))}
      </div>
    </div>
  );
});

interface Props {
  entries: NeedsPickResult[];
  selections: boolean[][];
  // Active console tab per entry (index -> platform slug).
  entryTabs: Record<number, string>;
  applying: boolean;
  // Status the run used, mirrored for the "mark as …" copy.
  runStatus: Status;
  // Run/apply failure message; the panel's own error line sits underneath this full-viewport dialog, so it must be echoed here.
  error?: string | null;
  selectedCount: number;
  onToggle: (entryIndex: number, optionIndex: number) => void;
  onTab: (entryIndex: number, slug: string) => void;
  onClose: () => void;
  onApply: () => void;
}

export default function BulkPickModal({
  entries,
  selections,
  entryTabs,
  applying,
  runStatus,
  error,
  selectedCount,
  onToggle,
  onTab,
  onClose,
  onApply,
}: Props) {
  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-end bg-black/70 md:items-center md:justify-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pick games to mark"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={() => {
        if (!applying) onClose();
      }}
    >
      <motion.div
        className="flex max-h-[85dvh] w-full max-w-lg flex-col rounded-t-2xl border border-zinc-800 bg-zinc-950 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:max-h-[80vh] md:rounded-xl"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 24, scale: 0.97 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-2 h-1 w-10 shrink-0 rounded-full bg-zinc-700 md:hidden" aria-hidden />
        <h3 className="text-sm font-medium text-zinc-200">
          {entries.length} title{entries.length === 1 ? "" : "s"} with multiple options
        </h3>
        <p className="mt-0.5 text-xs text-zinc-500">
          Check the game{selectedCount === 1 ? "" : "s"} to mark as
          {runStatus === "have" ? "have" : runStatus === "want" ? "want" : "unmarked"} -
          unchecked titles stay as they are. Esc closes.
        </p>
        <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1">
          {entries.map((entry, ei) => (
            <PickEntry
              key={`${entry.query}-${ei}`}
              ei={ei}
              entry={entry}
              selection={selections[ei]}
              tabSlug={entryTabs[ei]}
              applying={applying}
              onToggle={onToggle}
              onTab={onTab}
            />
          ))}
        </div>
        {error && (
          <p role="alert" className="mt-2 shrink-0 text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="mt-4 flex items-center justify-between gap-2">
          <p className="text-xs text-zinc-500">{selectedCount.toLocaleString()} game row{selectedCount === 1 ? "" : "s"} selected</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="h-11 rounded-lg px-4 text-sm text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 active:bg-zinc-800 disabled:opacity-50 md:h-9 md:px-3"
            >
              Skip
            </button>
            <button
              type="button"
              disabled={applying || selectedCount === 0}
              onClick={onApply}
              className={`h-11 rounded-lg px-4 text-sm font-medium transition-colors md:h-9 md:px-3 ${
                !applying && selectedCount > 0
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                  : "pointer-events-none text-zinc-500 ring-1 ring-zinc-800"
              }`}
            >
              {applying ? "Marking…" : `Mark ${selectedCount.toLocaleString()} game${selectedCount === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
