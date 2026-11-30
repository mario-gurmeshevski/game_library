"use client";

import { useState } from "react";
import type { MetaResponse } from "@/lib/types";
import { STOREFRONTS } from "@/lib/pc";
import {
  ringEmeraldSteady,
  ringNeutral,
  searchClass,
  selectClass,
} from "@/lib/ui";

export interface Filters {
  q: string;
  platform: string;
  region: string;
  category: string;
  genre: string;
  status: string;
  players: string;
  sort: string;
  order: "asc" | "desc";
}

export const DEFAULT_FILTERS: Filters = {
  q: "",
  platform: "all",
  region: "all",
  category: "Games",
  genre: "all",
  status: "all",
  players: "all",
  sort: "name",
  order: "asc",
};

export const SORT_OPTIONS: {
  label: string;
  sort: string;
  order: "asc" | "desc";
}[] = [
  { label: "Name A→Z", sort: "name", order: "asc" },
  { label: "Name Z→A", sort: "name", order: "desc" },
  { label: "Newest release", sort: "releaseDate", order: "desc" },
  { label: "Oldest release", sort: "releaseDate", order: "asc" },
  { label: "Size ↓", sort: "sizeBytes", order: "desc" },
  { label: "Size ↑", sort: "sizeBytes", order: "asc" },
  { label: "Rating ↓", sort: "rating", order: "desc" },
  { label: "Rating ↑", sort: "rating", order: "asc" },
  { label: "Recently changed", sort: "updatedAt", order: "desc" },
];

/**
 * Region values cover real regions plus PC storefronts (src/lib/pc.ts); optgroups keep the two meanings apart in the dropdown.
 * Module-level so the per-keystroke render doesn't rebuild it.
**/
const storeSet = new Set<string>(STOREFRONTS);

interface FilterSelectProps {
  label: string;
  value: string;
  className?: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}

function FilterSelect({
  label,
  value,
  className,
  onChange,
  children,
}: FilterSelectProps) {
  return (
    <select
      className={`${selectClass} ${className ?? ""}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
    >
      {children}
    </select>
  );
}

interface Props {
  filters: Filters;
  meta: MetaResponse | null;
  managing: boolean;
  onToggleManage: () => void;
  onChange: (patch: Partial<Filters>) => void;
  onReset: () => void;
}

export default function FilterBar({
  filters,
  meta,
  managing,
  onToggleManage,
  onChange,
  onReset,
}: Props) {
  const [open, setOpen] = useState(false);
  const realRegions = (meta?.regionGroups ?? []).filter((r) => !storeSet.has(r));
  const storeOptions = (meta?.regionGroups ?? []).filter((r) => storeSet.has(r));
  const activeSort = SORT_OPTIONS.find(
    (o) => o.sort === filters.sort && o.order === filters.order,
  );
  const activeCount = [
    filters.platform !== DEFAULT_FILTERS.platform,
    filters.region !== DEFAULT_FILTERS.region,
    filters.category !== DEFAULT_FILTERS.category,
    filters.genre !== DEFAULT_FILTERS.genre,
    filters.status !== DEFAULT_FILTERS.status,
    filters.players !== DEFAULT_FILTERS.players,
    filters.sort !== DEFAULT_FILTERS.sort ||
      filters.order !== DEFAULT_FILTERS.order,
  ].filter(Boolean).length;

  const consoleOptions = (
    <>
      {meta?.platforms.map((p) => (
        <option key={p.slug} value={p.slug}>
          {p.name} ({p.gameCount.toLocaleString()})
        </option>
      ))}
    </>
  );

  const genreOptions = (
    <>
      <option value="none">Untagged</option>
      {meta?.genres.map((g) => (
        <option key={g.slug} value={g.slug}>
          {g.name}
        </option>
      ))}
    </>
  );

  const manageClass = `h-10 rounded-lg px-3 text-sm transition-colors ${
    managing ? ringEmeraldSteady : ringNeutral
  }`;

  /** 
   * Every control is defined exactly once and rendered by both layouts below (desktop flex row / mobile grid panel), so the two can never drift apart.
   * These are plain functions returning JSX - calling one just inlines the elements without creating a component boundary, so nothing remounts.
  **/
  const searchInput = (className: string) => (
    <input
      type="search"
      value={filters.q}
      onChange={(e) => onChange({ q: e.target.value })}
      placeholder="Search games…"
      className={className}
    />
  );

  const consoleSelect = (className?: string) => (
    <FilterSelect
      label="Console"
      value={filters.platform}
      className={className}
      onChange={(platform) => onChange({ platform })}
    >
      <option value="all">All consoles</option>
      {consoleOptions}
    </FilterSelect>
  );

  const regionSelect = () => (
    <FilterSelect
      label="Region"
      value={filters.region}
      onChange={(region) => onChange({ region })}
    >
      <option value="all">All regions</option>
      <optgroup label="Regions">
        {realRegions.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </optgroup>
      {storeOptions.length > 0 && (
        <optgroup label="PC stores">
          {storeOptions.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </optgroup>
      )}
    </FilterSelect>
  );

  const categorySelect = () => (
    <FilterSelect
      label="Category"
      value={filters.category}
      onChange={(category) => onChange({ category })}
    >
      <option value="all">All categories</option>
      {meta?.categories.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </FilterSelect>
  );

  const genreSelect = () => (
    <FilterSelect
      label="Genre"
      value={filters.genre}
      onChange={(genre) => onChange({ genre })}
    >
      <option value="all">All genres</option>
      {genreOptions}
    </FilterSelect>
  );

  const statusSelect = () => (
    <FilterSelect
      label="Status"
      value={filters.status}
      onChange={(status) => onChange({ status })}
    >
      <option value="all">Any status</option>
      <option value="have">Have</option>
      <option value="want">Want</option>
      <option value="delete">To delete</option>
      <option value="none">Unmarked</option>
    </FilterSelect>
  );

  const playersSelect = () => (
    <FilterSelect
      label="Players"
      value={filters.players}
      onChange={(players) => onChange({ players })}
    >
      <option value="all">Any players</option>
      <option value="1">2+ players</option>
    </FilterSelect>
  );

  const sortSelect = () => (
    <FilterSelect
      label="Sort"
      value={activeSort ? `${activeSort.sort}:${activeSort.order}` : "name:asc"}
      onChange={(value) => {
        const [sort, order] = value.split(":");
        onChange({ sort, order: order as "asc" | "desc" });
      }}
    >
      {SORT_OPTIONS.map((o) => (
        <option key={`${o.sort}:${o.order}`} value={`${o.sort}:${o.order}`}>
          {o.label}
        </option>
      ))}
    </FilterSelect>
  );

  const manageButton = (extra?: string) => (
    <button
      type="button"
      data-tour="games-manage-button"
      aria-pressed={managing}
      onClick={() => {
        setOpen(false);
        onToggleManage();
      }}
      className={extra ? `${manageClass} ${extra}` : manageClass}
    >
      Manage
    </button>
  );

  const resetButton = (extra?: string) => (
    <button
      type="button"
      onClick={onReset}
      className={`h-10 rounded-lg px-3 text-sm transition-colors ${ringNeutral}${extra ? ` ${extra}` : ""}`}
    >
      Reset
    </button>
  );

  return (
    <div data-tour="games-filters">
      <div className="flex gap-2 md:hidden">
        {searchInput(
          "h-11 min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-base text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors focus:border-emerald-500/60 md:h-10 md:text-sm",
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-pressed={open}
          onClick={() => setOpen((o) => !o)}
          className={`h-11 shrink-0 rounded-lg px-3 text-sm font-medium transition-colors active:bg-zinc-800 md:h-10 ${
            open ? ringEmeraldSteady : ringNeutral
          }`}
        >
          Filters
          {activeCount > 0 && (
            <span className="ml-1.5 rounded-full bg-zinc-800 px-1.5 py-0.5 text-xs tabular-nums">
              {activeCount}
            </span>
          )}
        </button>
      </div>

      <div className="hidden flex-wrap items-center gap-2 md:flex">
        {consoleSelect("font-medium")}
        {searchInput(searchClass)}
        {regionSelect()}
        {categorySelect()}
        {genreSelect()}
        {statusSelect()}
        {playersSelect()}
        {sortSelect()}
        {manageButton()}
        {resetButton()}
      </div>

      {open && (
        <div className="mt-2 grid max-h-[70vh] grid-cols-2 gap-2 overflow-y-auto overscroll-contain rounded-lg border border-zinc-800/70 bg-zinc-950/95 p-2 md:hidden">
          {consoleSelect("col-span-2 font-medium")}
          {regionSelect()}
          {categorySelect()}
          {genreSelect()}
          {statusSelect()}
          {playersSelect()}
          {sortSelect()}
          <div className="col-span-2 flex gap-2">
            {manageButton("h-11 flex-1 active:bg-zinc-800 md:h-10")}
            {resetButton("h-11 flex-1 active:bg-zinc-800 md:h-10")}
          </div>
        </div>
      )}
    </div>
  );
}
