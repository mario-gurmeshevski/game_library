"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { LuLanguages, LuX } from "react-icons/lu";
import { getJson } from "@/lib/apiClient";
import type { TranslationStatus } from "@/lib/types";

/**
 * Fast while work is outstanding (the badge and an open popup track genre-job progress),
 * slow once nothing is pending - only a datfile import can create new pending titles at that point.
**/
const POLL_ACTIVE_MS = 5000;
const POLL_IDLE_MS = 60000;

function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800"
    >
      <div
        className="h-full rounded-full bg-emerald-500/70 transition-[width] duration-500"
        style={{ width: `${value}%` }}
      />
    </div>
  );
}

/**
 * Nav-bar translation status: a chip that appears while any game still awaits an English title and disappears once every language is covered.
 * Mounted in the desktop Nav (and beside the brand on mobile), polled from GET /api/translation-status.
 * Renders nothing until the first poll lands, so the chip never flashes on libraries with nothing to translate.
**/
export default function TranslationStatusBadge() {
  // null = status not loaded yet.
  const [status, setStatus] = useState<TranslationStatus | null>(null);
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await getJson<TranslationStatus>("/api/translation-status"));
    } catch (err) {
      // A failed poll keeps the last known counts on screen; the next interval retries.
      console.error("Failed to load translation status", err);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await loadStatus();
    })();
  }, [loadStatus]);

  // Derived primitive (not `status` itself): the interval only needs to switch cadence when the pending count crosses zero, not on every poll response.
  const pending = status?.pendingGames ?? 0;

  useEffect(() => {
    const id = setInterval(() => {
      // The work happens on the server, so a backgrounded tab skips polls and catches up on return.
      if (document.hidden) return;
      void loadStatus();
    }, pending > 0 ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    return () => clearInterval(id);
  }, [loadStatus, pending]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /**
       * A dialog open on top of this popup (e.g. the bulk-pick modal) owns the first Esc press - every layer listens on window,
       * so defer to the innermost one (same protocol as ChatWidget; checked via ref, not aria-label, so a label reword can't silently break the guard).
      **/
      const panel = panelRef.current;
      const foreignDialog = [...document.querySelectorAll('[role="dialog"]')].some(
        (el) => el !== panel,
      );
      if (!foreignDialog) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!status || status.pendingGames === 0) return null;

  const overallPercent = Math.round(
    (status.translatedGames / Math.max(status.totalGames, 1)) * 100,
  );

  return (
    /**
     * Pinned inside the Nav header itself (its direct child), vertically centered on the h-14 bar - NOT inside the header's inner div,
     * whose overflow-x-auto would drag the badge along on horizontal scrolls.
     * Renders nothing while hidden, so no phantom element stays parked at the header's edge.
    **/
    <div className="absolute right-4 top-1/2 flex -translate-y-1/2 items-center">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Title translation progress"
        className={
          status.enabled
            ? "flex items-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium tabular-nums text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            : "flex items-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium tabular-nums text-amber-300 ring-1 ring-amber-500/30 transition-colors hover:bg-zinc-800/60"
        }
      >
        <LuLanguages aria-hidden className="size-4 shrink-0" />
        <span>
          {status.translatedGames}/{status.totalGames}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-label="Title translation progress"
            className="fixed right-4 top-16 z-40 flex w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-xl"
            style={{ transformOrigin: "top right" }}
            initial={{ opacity: 0, y: -10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
              <h2 className="text-sm font-medium text-zinc-200">
                Title translation
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close translation status"
                className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              >
                <LuX aria-hidden className="size-4" />
              </button>
            </div>
            <div className="flex max-h-[70dvh] flex-col gap-3 overflow-y-auto p-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs text-zinc-500">
                    Games needing translation
                  </span>
                  <span className="text-sm font-medium tabular-nums text-zinc-200">
                    {status.translatedGames}→{status.totalGames}
                  </span>
                </div>
                <ProgressBar
                  value={overallPercent}
                  label={`Overall translation progress: ${status.translatedGames} of ${status.totalGames} games`}
                />
              </div>
              <ul className="flex flex-col gap-2.5">
                {status.languages.map((language) => {
                  const percent = Math.round(
                    (language.translated / Math.max(language.total, 1)) * 100,
                  );
                  return (
                    <li key={language.lang} className="flex flex-col gap-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate text-sm text-zinc-300">
                          <span className="font-medium">{language.lang}→en</span>
                          <span className="ml-1.5 text-xs text-zinc-500">
                            {language.label}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-zinc-400">
                          {language.translated}→{language.total}
                        </span>
                      </div>
                      <ProgressBar
                        value={percent}
                        label={`${language.label}: ${language.translated} of ${language.total} games translated`}
                      />
                      {!language.modelAvailable && (
                        <span className="text-[11px] text-amber-400/90">
                          Model not downloaded - these titles stay untranslated
                          until it is (Settings)
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
            {!status.enabled && (
              <div className="border-t border-zinc-800 px-3 py-2 text-xs text-amber-400/90">
                Translation is disabled - turn it on in Settings to keep these
                counts moving.
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
