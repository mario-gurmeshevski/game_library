import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";
import {
  runGenreBatches,
  type GenreRunMode,
} from "../lib/genres/genreFetch";
import {
  ensureCatalogFresh,
  syncProviderCatalog,
} from "../lib/providers/providerCatalog";

// Rough duration label for the progress ticker's time-to-completion estimate.
function etaLabel(seconds: number): string {
  if (seconds < 60) return "~1m";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `~${minutes}m` : `~${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

interface PlatformTally {
  name: string;
  total: number;
  tagged: number;
}

// Tagged vs total games per platform for the final summary.
async function platformTallies(prisma: PrismaClient): Promise<PlatformTally[]> {
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT p.name AS name,
            COUNT(DISTINCT g.id) AS total,
            COUNT(DISTINCT gg.gameId) AS tagged
       FROM Platform p
       JOIN Game g ON g.platformId = p.id
       LEFT JOIN GameGenre gg ON gg.gameId = g.id
      GROUP BY p.id
      ORDER BY p.name`,
  )) as { name: string; total: number | bigint; tagged: number | bigint }[];
  return rows.map((row) => ({
    name: row.name,
    total: Number(row.total),
    tagged: Number(row.tagged),
  }));
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "file:./data/gamelist.db";
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });
  await prisma.$queryRawUnsafe("PRAGMA foreign_keys = ON");

  try {
    const mode: GenreRunMode = process.argv.includes("--recheck")
      ? "recheck"
      : "fetch";
    if (mode === "recheck") {
      console.log(
        "Full recheck: re-verifying every non-manual lookup - fresh results overwrite existing tags, players, dates and descriptions.",
      );
    }
    if (process.argv.includes("--sync-catalog")) {
      const report = await syncProviderCatalog(prisma);
      const summary = (Object.keys(report.providers) as (keyof typeof report.providers)[])
        .map((provider) => {
          const outcome = report.providers[provider];
          return `${provider}: ${outcome.status}${outcome.fetched != null ? ` (${outcome.fetched} platforms)` : ""}${outcome.error ? ` - ${outcome.error}` : ""}`;
        })
        .join(" · ");
      console.log(`Provider catalog sync - ${summary}`);
    } else {
      // Same best-effort freshness check the server job runs at start.
      await ensureCatalogFresh(prisma);
    }
    let lastRemaining = 0;
    const startedAtMs = Date.now();
    const totals = await runGenreBatches(prisma, {
      mode,
      onProgress: (t) => {
        // Average rate since start is steady enough for a rough ETA; the remaining count lags one batch behind, which is fine at this scale.
        const elapsedSec = (Date.now() - startedAtMs) / 1000;
        const eta =
          lastRemaining > 0 && t.processed > 0
            ? ` · ${etaLabel(lastRemaining / (t.processed / elapsedSec))} left`
            : "";
        process.stdout.write(
          `\r${t.processed} looked up · ${t.matched} matched · ${t.taggedGames} games tagged${eta}    `,
        );
      },
      onBatch: (batch, remaining) => {
        lastRemaining = remaining;
        // Skip the periodic log on the final drained batch - the Done: summary follows immediately.
        if (batch % 10 === 0 && remaining > 0) {
          console.log(`\n…${remaining.toLocaleString()} titles remaining`);
        }
      },
    });
    console.log(`\nDone: ${totals.processed} titles looked up, ${totals.matched} matched, ${totals.taggedGames} games tagged.`);

    const tallies = await platformTallies(prisma);
    const grandTotal = tallies.reduce((sum, t) => sum + t.total, 0);
    const grandTagged = tallies.reduce((sum, t) => sum + t.tagged, 0);
    console.log(`\nCoverage: ${grandTagged.toLocaleString()} / ${grandTotal.toLocaleString()} games tagged\n`);
    for (const t of tallies) {
      const pct = t.total === 0 ? 0 : Math.round((t.tagged / t.total) * 100);
      console.log(`  ${String(pct).padStart(3)}%  ${t.tagged.toLocaleString()}/${t.total.toLocaleString()}  ${t.name}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("\nGenre fetch stopped:", err instanceof Error ? err.message : err);
  process.exit(1);
});
