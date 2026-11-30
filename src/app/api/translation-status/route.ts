import { NextResponse } from "next/server";
import { getGenreJobState } from "@/lib/genres/genreJob";
import { translationStatus } from "@/lib/matching/translationStatus";
import { prisma } from "@/lib/prisma";
import type { TranslationStatus } from "@/lib/types";

/**
 * translationStatus scans every Games-category title and the whole TranslatedTitle cache - heavy at tens of thousands of rows.
 * The badge polls this endpoint continuously, so the scan sits behind a TTL + single-flight cache (same pattern as the genres route):
 * concurrent polls await one in-progress scan instead of each kicking off its own full-table pass.
 * The TTL only tightens while a genre job runs, because that (plus description repairs) is the only thing that moves translation counts
 * when idle the numbers are frozen and the cache may serve for 15s without going stale.
**/
const STATUS_TTL_RUNNING_MS = 3000;
const STATUS_TTL_IDLE_MS = 15000;
let statusCache: { value: TranslationStatus; expiresAt: number } | null = null;
let refreshInFlight: Promise<TranslationStatus> | null = null;

function statusTtlMs(): number {
  return getGenreJobState().running ? STATUS_TTL_RUNNING_MS : STATUS_TTL_IDLE_MS;
}

function freshStatus(): Promise<TranslationStatus> {
  if (statusCache && statusCache.expiresAt > Date.now()) {
    return Promise.resolve(statusCache.value);
  }
  refreshInFlight ??= translationStatus(prisma).then(
    (value) => {
      statusCache = { value, expiresAt: Date.now() + statusTtlMs() };
      refreshInFlight = null;
      return value;
    },
    (err) => {
      refreshInFlight = null;
      throw err;
    },
  );
  return refreshInFlight;
}

export async function GET() {
  return NextResponse.json(await freshStatus());
}
