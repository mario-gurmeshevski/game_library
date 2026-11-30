import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { genreStatus, type GenreStatus } from "@/lib/genres/genreFetch";
import { getGenreJobState, startGenreJob, stopGenreJob } from "@/lib/genres/genreJob";
import { isIgdbConfigured } from "@/lib/providers/igdb";
import { isScreenscraperConfigured } from "@/lib/providers/screenscraper";
import { isRawgConfigured } from "@/lib/providers/rawg";

const SETUP_HINT =
  "No metadata provider is configured. Add IGDB, ScreenScraper or RAWG credentials on the Settings page, then try again.";

/**
 * genreStatus scans every untagged game and every lookup row - heavy at tens of thousands of titles.
 * It is only computed for full-status requests (panel mount, post-run refresh), the live progress poll (`?job=1`) reads the in-memory job counters instead,
 * so a running job never triggers a full-table pass every poll. When idle only manual edits move the numbers (and the interactive paths invalidate explicitly),
 * so the TTL relaxes to 15s. Single-flight on top: concurrent polls await the same in-progress scan instead of each kicking off its own full-table pass.
**/
const STATUS_TTL_RUNNING_MS = 3000;
const STATUS_TTL_IDLE_MS = 15000;
let statusCache: { value: GenreStatus; expiresAt: number } | null = null;
let refreshInFlight: Promise<GenreStatus> | null = null;

function statusTtlMs(): number {
  return getGenreJobState().running ? STATUS_TTL_RUNNING_MS : STATUS_TTL_IDLE_MS;
}

function freshStatus(): Promise<GenreStatus> {
  if (statusCache && statusCache.expiresAt > Date.now()) return Promise.resolve(statusCache.value);
  refreshInFlight ??= genreStatus(prisma).then(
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

export async function GET(req: Request) {
  /**
   * Live-progress poll while a job runs: just the in-memory job state - no genreStatus scan.
   * Neither response ships the genre pool: the panel only reads counts/flags, and GameRow imports GENRES directly from the module.
  **/
  if (new URL(req.url).searchParams.has("job")) {
    return NextResponse.json({ job: getGenreJobState() });
  }
  const status = await freshStatus();
  return NextResponse.json({ ...status, job: getGenreJobState() });
}

/**
 * Start the server-side metadata job (batches of 100 lookups until done).
 * Body `{}` runs a fetch: fresh pending lookups first, then the bus of missing/parked titles.
 * Body `{ recheck: true }` runs a full recheck instead: every non-manual lookup re-verified,
 * fresh results overwriting tags/players/dates/descriptions - manual picks always survive.
**/
export async function POST(req: Request) {
  let body: { recheck?: unknown; clear?: unknown } = {};
  try {
    body = (await req.json()) as { recheck?: unknown; clear?: unknown };
  } catch {
    // No JSON body - a plain fetch start.
  }

  /**
   * The running check, count, and deletes share one transaction: checking outside it would let a job started mid-wipe race the deletes and
   * resurrect rows, and the count could go stale before the deletes land.
   * (startGenreJob refuses to run concurrently with an active job, so the remaining start-vs-clear window is a transaction, not a whole fetch.)
  **/
  if (body.clear) {
    const cleared = await prisma.$transaction(async (tx) => {
      if (getGenreJobState().running) return null;
      const taggedGames = await tx.game.count({ where: { gameGenre: { some: {} } } });
      const lookups = await tx.genreLookup.deleteMany({});
      await tx.gameGenre.deleteMany({});
      /**
       * Same reset as the two deletes above, for the lookup fields living on the Game rows themselves
       * without it years, player counts, ratings and descriptions would outlive their own cache. 
      **/
      await tx.game.updateMany({ data: { maxPlayers: null, releaseDate: null, description: null, rating: null } });
      return { taggedGames, clearedLookups: lookups.count };
    });
    if (cleared === null) {
      return NextResponse.json(
        { error: "A genre fetch is running - stop it and wait for it to finish before clearing." },
        { status: 400 },
      );
    }
    statusCache = null; // serve fresh counts on the panel's next poll
    return NextResponse.json({ clearedGames: cleared.taggedGames, clearedLookups: cleared.clearedLookups });
  }

  // Any single provider suffices: per-console routing picks whatever sources the platform's catalog mapping allows, so IGDB is not a hard requirement.
  const [igdb, screenscraper, rawg] = await Promise.all([
    isIgdbConfigured(),
    isScreenscraperConfigured(),
    isRawgConfigured(),
  ]);
  if (!igdb && !screenscraper && !rawg) {
    return NextResponse.json({ error: SETUP_HINT }, { status: 400 });
  }
  if (getGenreJobState().running) {
    return NextResponse.json(
      { error: "A genre fetch is already running - wait for it to finish before starting another." },
      { status: 400 },
    );
  }
  // Drop any cached status so the post-run refresh (the panel's next full poll) reflects what this run is about to change.
  statusCache = null;
  const job = startGenreJob({ recheck: Boolean(body.recheck) });
  return NextResponse.json({ job });
}

// Ask the running job to stop after the current batch.
export async function DELETE() {
  stopGenreJob();
  // Same as start: the panel's post-run refresh must not serve counts from before the (possibly partial) run.
  statusCache = null;
  return NextResponse.json({ job: getGenreJobState() });
}
