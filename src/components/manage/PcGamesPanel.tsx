"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { STOREFRONTS } from "@/lib/pc";
import type { BulkAddResponse, Status } from "@/lib/types";
import { postJson } from "@/lib/apiClient";
import {
  inputClass,
  primaryButtonClass,
  selectClass,
  textareaClass,
} from "@/lib/ui";
import CollapsibleSection from "./CollapsibleSection";

interface Props {
  // Reloads meta + the games list so the PC platform, counts, and new rows appear.
  onChanged: () => void;
}

/**
 * Manually add PC games (Steam, Epic, GOG, …) - storefronts Redump has no datfiles for.
 * Games land on the dat-less "PC" platform, with the store kept in the region fields so the Region filter slices by store.
**/
export default function PcGamesPanel({ onChanged }: Props) {
  const [storefront, setStorefront] = useState("");
  const [status, setStatus] = useState<Status>("have");

  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [bulkText, setBulkText] = useState("");
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkResults, setBulkResults] = useState<BulkAddResponse | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  // The bulk textarea is a secondary flow - collapsed until asked for, and locked while it runs.
  const [bulkOpen, setBulkOpen] = useState(false);

  const bulkNames = bulkText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  async function addSingle(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      await postJson("/api/games", {
        name: trimmed,
        storefront: storefront || undefined,
        status,
      });
      setName("");
      onChanged();
    } catch (err) {
      console.error("Failed to add game", err);
      setAddError(err instanceof Error ? err.message : "Failed to add game");
    } finally {
      setAdding(false);
    }
  }

  async function addBulk(e: FormEvent) {
    e.preventDefault();
    if (bulkNames.length === 0 || bulkRunning) return;
    setBulkRunning(true);
    setBulkError(null);
    setBulkResults(null);
    try {
      const data = await postJson<BulkAddResponse>("/api/games/bulk-add", {
        names: bulkNames,
        storefront: storefront || undefined,
        status,
      });
      setBulkResults(data);
      if (data.added > 0) onChanged();
    } catch (err) {
      console.error("Failed to add games", err);
      setBulkError(err instanceof Error ? err.message : "Failed to add games");
    } finally {
      setBulkRunning(false);
    }
  }

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <h2 className="text-sm font-medium text-zinc-200">Add PC games</h2>
      <p className="mt-0.5 text-xs text-zinc-500">
        PC games have no datfiles - add them by hand; they live on their own
        &ldquo;PC&rdquo; platform and the store shows up in the Region filter.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <select
          value={storefront}
          onChange={(e) => setStorefront(e.target.value)}
          aria-label="Store"
          className={selectClass}
        >
          <option value="">No store</option>
          {STOREFRONTS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as Status)}
          aria-label="Status"
          className={selectClass}
        >
          <option value="have">Have</option>
          <option value="want">Want</option>
          <option value="none">Unmarked</option>
        </select>
      </div>

      <form onSubmit={addSingle} className="mt-3 flex gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Game title (e.g. Half-Life 2)"
          aria-label="Game title"
          className={inputClass}
        />
        <button type="submit" disabled={adding || !name.trim()} className={primaryButtonClass}>
          {adding ? "Adding…" : "Add"}
        </button>
      </form>
      {addError && <p className="mt-2 text-xs text-red-400">{addError}</p>}

      <div className="mt-4 border-t border-zinc-800 pt-4">
        <CollapsibleSection
          label="Bulk add"
          open={bulkOpen}
          onToggle={() => setBulkOpen((o) => !o)}
          disabled={bulkRunning}
          className="h-10 md:h-9"
        >
          <form onSubmit={addBulk} className="mt-3">
            <p className="text-xs text-zinc-500">
              Paste a list - one title per line (up to 1,000), e.g. copied from
              a Steam library. Uses the store and status selected above.
            </p>
            <textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              rows={5}
              placeholder={"Hollow Knight\nCeleste\nHades"}
              aria-label="Game titles, one per line"
              className={`mt-2 ${textareaClass}`}
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <p className="text-xs text-zinc-600">
                {bulkNames.length.toLocaleString()} title
                {bulkNames.length === 1 ? "" : "s"}
              </p>
              <button
                type="submit"
                disabled={bulkRunning || bulkNames.length === 0}
                className={primaryButtonClass}
              >
                {bulkRunning ? "Adding…" : "Add all"}
              </button>
            </div>
            {bulkError && <p className="mt-2 text-xs text-red-400">{bulkError}</p>}
            {bulkResults && (
              <div className="mt-3">
                <p className="text-xs text-zinc-400">
                  Added {bulkResults.added.toLocaleString()} of
                  {bulkResults.results.length.toLocaleString()} titles
                </p>
                <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto">
                  {bulkResults.results.map((r, i) => (
                    <li
                      key={`${r.name}-${i}`}
                      className="flex items-baseline justify-between gap-2 text-xs"
                    >
                      <span className="min-w-0 truncate text-zinc-300">{r.name}</span>
                      {r.ok ? (
                        <span className="shrink-0 text-emerald-400">added</span>
                      ) : (
                        <span className="shrink-0 text-amber-400">{r.error}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </form>
        </CollapsibleSection>
      </div>
    </section>
  );
}
