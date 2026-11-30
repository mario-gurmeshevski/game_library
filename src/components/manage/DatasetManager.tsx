"use client";

import { useRef, useState } from "react";
import type { MetaResponse, PlatformUploadResult } from "@/lib/types";
import { groupPlatforms } from "@/lib/platformGroups";
import { useArmedConfirm } from "@/hooks/useArmedConfirm";

interface Props {
  meta: MetaResponse | null;
  // Called after a successful add/remove; removedSlug is set for removals.
  onChanged: (removedSlug?: string) => void;
}

interface UploadResponse {
  results: PlatformUploadResult[];
}

export default function DatasetManager({ meta, onChanged }: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { armedKey: armedSlug, arm, disarm } = useArmedConfirm();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResults, setUploadResults] = useState<
    PlatformUploadResult[] | null
  >(null);
  const [removingSlug, setRemovingSlug] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  async function upload(files: FileList) {
    setUploading(true);
    setUploadError(null);
    setUploadResults(null);
    try {
      const form = new FormData();
      for (const file of files) form.append("files", file);
      const res = await fetch("/api/platforms", { method: "POST", body: form });
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      const data = (await res.json()) as UploadResponse;
      setUploadResults(data.results);
      onChanged();
    } catch (err) {
      console.error("Failed to import datfiles", err);
      const reason = err instanceof Error ? err.message : "network error";
      setUploadError(
        `Import failed - ${reason}. Check the dev server log for details.`,
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function remove(slug: string) {
    setRemovingSlug(slug);
    setRemoveError(null);
    try {
      const res = await fetch(`/api/platforms/${encodeURIComponent(slug)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      disarm();
      onChanged(slug);
    } catch (err) {
      console.error("Failed to remove console", err);
      setRemoveError("Removal failed - try again.");
    } finally {
      setRemovingSlug(null);
    }
  }

  return (
    <section className="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-zinc-200">Manage consoles</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Each console is one imported datfile (.dat / .xml); removing a console deletes its games and have/want marks.
          </p>
        </div>
        <label
          className={`inline-flex h-11 shrink-0 cursor-pointer items-center rounded-lg px-3 text-sm text-zinc-400 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 hover:text-zinc-200 active:bg-zinc-800 md:h-10 ${
            uploading ? "pointer-events-none opacity-60" : ""
          }`}
        >
          {uploading ? "Importing…" : "Add datfiles…"}
          <input
            ref={fileInputRef}
            type="file"
            accept=".dat,.xml"
            multiple
            className="hidden"
            disabled={uploading}
            onChange={(e) => {
              if (e.target.files?.length) upload(e.target.files);
            }}
          />
        </label>
      </div>

      {uploadError && (
        <p className="mt-2 text-xs text-red-400">{uploadError}</p>
      )}
      {uploadResults && (
        <UploadResults results={uploadResults} />
      )}

      <div className="mt-3 space-y-4">
        {groupPlatforms(meta?.platforms ?? []).map((group) => (
          <div key={group.label}>
            <p className="flex items-baseline gap-2 border-b border-zinc-800 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              {group.label}
              <span className="font-normal normal-case tracking-normal text-zinc-600">
                {group.platforms.length}
                {group.platforms.length === 1 ? "console" : "consoles"}
              </span>
            </p>
            <ul className="divide-y divide-zinc-800/70">
              {group.platforms.map((p) => {
                const armed = armedSlug === p.slug;
                const removing = removingSlug === p.slug;
                return (
                  <li
                    key={p.slug}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-200">
                        {p.name}
                      </p>
                      <p className="text-xs text-zinc-500">
                        {p.gameCount.toLocaleString()} games
                        {p.datVersion ? ` · dat ${p.datVersion}` : ""}
                      </p>
                      {armed && (
                        <p className="text-xs text-red-400">
                          Deletes {p.gameCount.toLocaleString()} games and their
                          have/want marks.
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={removingSlug != null}
                      onClick={() => (armed ? remove(p.slug) : arm(p.slug))}
                      className={`shrink-0 rounded-md px-3 py-2 text-xs font-medium transition-colors active:bg-zinc-800 md:py-1.5 ${
                        armed
                          ? "bg-red-500/20 text-red-300 ring-1 ring-red-500/40 hover:bg-red-500/30"
                          : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
                      } disabled:opacity-50`}
                    >
                      {removing
                        ? "Removing…"
                        : armed
                          ? "Confirm removal"
                          : "Remove"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {meta && meta.platforms.length === 0 && (
        <p className="mt-3 text-xs text-zinc-500">
          No consoles yet - add a datfile to get started.
        </p>
      )}
      {removeError && (
        <p className="mt-2 text-xs text-red-400">{removeError}</p>
      )}
    </section>
  );
}

/**
 * Per-upload outcome: one summary line for the routine counts, with individual rows only for
 * failures (red) and same-version skips (amber) - the two outcomes that need a second look.
 * Plain successes live in the summary so a multi-file import stays two lines tall.
**/
function UploadResults({ results }: { results: PlatformUploadResult[] }) {
  const imported = results.filter((r) => r.ok && r.status !== "unchanged").length;
  const unchanged = results.filter((r) => r.ok && r.status === "unchanged").length;
  const failed = results.filter((r) => !r.ok).length;
  const details = results.filter((r) => !r.ok || r.status === "unchanged");
  return (
    <div className="mt-2">
      <p className="text-xs text-zinc-500">
        {results.length.toLocaleString()} datfile{results.length === 1 ? "" : "s"} processed:
        {imported.toLocaleString()} imported
        {unchanged > 0 ? `, ${unchanged.toLocaleString()} unchanged` : ""}
        {failed > 0 ? `, ${failed.toLocaleString()} failed` : ""}
      </p>
      <ul className="mt-1 space-y-1">
        {details.map((r, i) => (
          <li
            key={`${r.fileName}-${i}`}
            className={r.ok ? "text-xs text-amber-400" : "text-xs text-red-400"}
          >
            {r.ok
              ? `${r.fileName}: already imported - "${r.name}" is at the same dat version (${r.gameCount.toLocaleString()} games), nothing changed.`
              : `${r.fileName}: ${r.error}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
