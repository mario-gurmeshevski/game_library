"use client";

import { memo } from "react";
import type { BulkMatchResult } from "@/lib/types";
import { displayName } from "@/lib/matching/gamename";
import { isNeedsPick, platformsOf } from "./BulkPickModal";

/**
 * One row of the bulk-match results list: matched / needs-pick / not-found branch.
 * Memoized because chunk arrivals replace the `results` array while keeping its elements' identity -
 * previously rendered rows therefore skip re-rendering as each chunk lands (the render cap in BulkMatchPanel bounds the list).
**/
const MatchResultRow = memo(function MatchResultRow({
  r,
  onOpenPicks,
}: {
  r: BulkMatchResult;
  // Open the review popup for all pending picks; only the needs_pick branch uses it.
  onOpenPicks: () => void;
}) {
  const platformCount = isNeedsPick(r) ? platformsOf(r.options).length : 0;
  return (
    <li
      className={
        r.outcome === "matched"
          ? "text-xs text-zinc-400"
          : r.outcome === "needs_pick"
            ? "text-xs text-amber-400/80"
            : "text-xs text-red-400/80"
      }
    >
      {r.outcome === "matched" ? (
        <>
          ✓ {r.query} → {r.matchedName != null ? displayName(r.matchedName) : ""}
          {r.platformName ? ` · ${r.platformName}` : ""}
          {r.marked > 1 ? ` (${r.marked} variants marked)` : ""}
        </>
      ) : r.outcome === "needs_pick" ? (
        <button type="button" className="text-left hover:underline" onClick={onOpenPicks}>
          ◆ {r.query} - {r.options.length} option{r.options.length === 1 ? "" : "s"}
          {platformCount > 1 ? ` across ${platformCount} consoles` : ""}, waiting for your pick
        </button>
      ) : (
        <>✗ {r.query} - not found</>
      )}
    </li>
  );
});

export default MatchResultRow;
