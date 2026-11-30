"use client";

import { useEffect, useState } from "react";
import { LuCheck, LuDownload } from "react-icons/lu";
import { errorMessage, getJson, postJson } from "@/lib/apiClient";
import {
  formatSize,
  type TranslationModelDownloadResponse,
  type TranslationModelStatus,
  type TranslationModelsResponse,
  type TranslationStatus,
} from "@/lib/types";

/**
 * The download manager inside the Settings page's Title Translation card: one row per -> English model with its size, the library's game count for that language, and a Download button.
 * Independent of the credential machinery (useSettings) - downloads are immediate actions, not saved fields, so they never ride the global Save/Test buttons.
 * One download at a time in the UI; the server queues concurrent requests anyway.
 *
 * The counts come from GET /api/translation-status (titles are classified by dat region and script, not stored per game).
 * A failed status fetch just hides the counts - the download buttons must keep working either way.
**/
export default function TranslationModels() {
  const [models, setModels] = useState<TranslationModelStatus[] | null>(null);
  const [gameCounts, setGameCounts] = useState<Record<string, number> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyLang, setBusyLang] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // A slow catalog response must not setState after unmount mid-flight.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [catalog, status] = await Promise.all([
          getJson<TranslationModelsResponse>("/api/translation-models"),
          getJson<TranslationStatus>("/api/translation-status").catch((err) => {
            console.error("Failed to load translation status for game counts", err);
            return null;
          }),
        ]);
        if (cancelled) return;
        setModels(catalog.models);
        if (status) {
          setGameCounts(
            Object.fromEntries(status.languages.map((l) => [l.lang, l.total])),
          );
        }
      } catch (err) {
        console.error("Failed to load translation models", err);
        if (!cancelled) setLoadError(errorMessage(err, "Failed to load translation models"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function download(lang: string): Promise<void> {
    setBusyLang(lang);
    setDownloadError(null);
    try {
      const data = await postJson<TranslationModelDownloadResponse>("/api/translation-models", {
        lang,
      });
      setModels((current) =>
        current === null
          ? current
          : current.map((m) => (m.lang === data.model.lang ? data.model : m)),
      );
    } catch (err) {
      console.error("Failed to download translation model", err);
      setDownloadError(errorMessage(err, "Failed to download the model"));
    } finally {
      setBusyLang(null);
    }
  }

  if (loadError) {
    return <p className="mt-3 text-xs text-red-400">{loadError}</p>;
  }
  if (models === null) {
    return <p className="mt-3 text-xs text-zinc-500">Loading models…</p>;
  }

  return (
    <div className="mt-3">
      <div className="grid gap-2 sm:grid-cols-2">
        {models.map((m) => (
          <div
            key={m.lang}
            className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                <span className="truncate">
                  {m.label} <span className="text-zinc-500">→</span> English
                </span>
                {m.recommended && (
                  <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                    Recommended
                  </span>
                )}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                {m.downloaded
                  ? `${formatSize(m.sizeOnDisk ?? m.sizeBytes)} on disk`
                  : `download ≈ ${formatSize(m.sizeBytes)}`}
                {gameCounts !== null &&
                  ` · ${gameCounts[m.lang] > 0 ? `${gameCounts[m.lang].toLocaleString()} games` : "no games"}`}
              </p>
            </div>
            {m.downloaded ? (
              <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-300/90">
                <LuCheck size={13} aria-hidden /> Downloaded
              </span>
            ) : (
              <button
                type="button"
                disabled={busyLang != null}
                onClick={() => void download(m.lang)}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-zinc-800 px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-700 active:bg-zinc-800 disabled:opacity-50"
              >
                <LuDownload size={13} aria-hidden />
                {busyLang === m.lang ? "Downloading…" : "Download"}
              </button>
            )}
          </div>
        ))}
      </div>
      {downloadError && <p className="mt-2 text-xs text-red-400">{downloadError}</p>}
    </div>
  );
}
