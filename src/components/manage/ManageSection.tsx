"use client";

import { memo, useState } from "react";
import type { MetaResponse } from "@/lib/types";
import BulkMatchPanel from "./BulkMatchPanel";
import DatasetManager from "./DatasetManager";
import GenreFetchPanel from "./GenreFetchPanel";
import PcGamesPanel from "./PcGamesPanel";

type Tab = "consoles" | "bulk" | "genres" | "pc";

const TABS: { id: Tab; label: string }[] = [
  { id: "consoles", label: "Consoles" },
  { id: "pc", label: "PC games" },
  { id: "bulk", label: "Mark from list" },
  { id: "genres", label: "Game data" },
];

interface Props {
  meta: MetaResponse | null;
  // Console filter active when Manage was opened; pre-selects the bulk panel's dropdown.
  defaultPlatform?: string;
  onDatasetsChanged: (removedSlug?: string) => void;
  onRefresh: () => void;
}

// The Manage section: one tab bar, one visible panel. Panels stay mounted while hidden so pasted lists and running genre fetches survive switching.
function ManageSection({ meta, defaultPlatform, onDatasetsChanged, onRefresh }: Props) {
  const [tab, setTab] = useState<Tab>("consoles");

  return (
    <div className="mb-3">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Manage">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            data-tour={`manage-tab-${t.id}`}
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`h-9 rounded-lg px-3 text-sm transition-colors ${
              tab === t.id
                ? "bg-emerald-500/20 font-medium text-emerald-300 ring-1 ring-emerald-500/40"
                : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className={tab === "consoles" ? "mt-3" : "hidden"}>
        <DatasetManager meta={meta} onChanged={onDatasetsChanged} />
      </div>
      <div className={tab === "pc" ? "mt-3" : "hidden"}>
        <PcGamesPanel onChanged={onDatasetsChanged} />
      </div>
      <div className={tab === "bulk" ? "mt-3" : "hidden"}>
        <BulkMatchPanel meta={meta} defaultPlatform={defaultPlatform} onDone={onRefresh} />
      </div>
      <div className={tab === "genres" ? "mt-3" : "hidden"}>
        <GenreFetchPanel onDone={onRefresh} />
      </div>
    </div>
  );
}

/**
 * Every keystroke in the games search re-renders GamesBrowser; memo keeps the four permanently-mounted panels
 * (their parseLines / grouping work runs per render) from re-rendering when nothing they see changed.
 * The props hold stable identities across a keystroke, so memo blocks the cascade.
*/
export default memo(ManageSection);
