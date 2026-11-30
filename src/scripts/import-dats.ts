import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";
import { parseDatfile } from "../lib/import/datfile";
import { listDatfilePaths } from "../lib/import/datfileStore";
import { canonicalizeNormalizedNames } from "../lib/import/nameMigration";
import { dataDir, importDatfile, type ImportResult } from "../lib/import/platformImport";

function logResult(label: string, result: ImportResult): void {
  if (result.status === "unchanged") {
    console.log(`= ${label}: up to date (${result.gameCount} entries), skipping`);
    return;
  }
  console.log(
    `+ ${label}: ${result.status} "${result.name}" - ${result.gameCount} entries` +
      (result.preserved > 0 ? `, ${result.preserved} statuses preserved` : ""),
  );
}

async function main(): Promise<void> {
  const force = process.argv.includes("--force");
  const dir = dataDir();
  const files = await listDatfilePaths(dir);

  const url = process.env.DATABASE_URL ?? "file:./data/gamelist.db";
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });
  // See src/lib/prisma.ts: without this pragma, onDelete: Cascade is inert.
  await prisma.$queryRawUnsafe("PRAGMA foreign_keys = ON");

  try {
    /**
     * Key canonicalization runs before the imports so unchanged dats (skipped below) still get their
     * normalizedName keys and GenreLookup caches rekeyed - see src/lib/import/nameMigration.ts.
     * A failure must not block the boot (the entrypoint runs with set -e and starts the app right after this script).
    **/
    try {
      const fixed = await canonicalizeNormalizedNames(prisma);
      if (fixed.games > 0 || fixed.lookups > 0) {
        console.log(
          `~ rekeyed normalized names: ${fixed.games} games, ${fixed.lookups} lookups` +
            (fixed.skippedLookups > 0
              ? ` (${fixed.skippedLookups} lookups skipped - target key already exists)`
              : ""),
        );
      }
    } catch (err) {
      console.error(
        `! name canonicalization failed, continuing - ${err instanceof Error ? err.message : err}`,
      );
    }

    if (files.length === 0) {
      /**
       * NOT an error: a fresh deployment starts with an empty data dir and the app must come up with an empty library (drop .dat files in and restart to import).
       * Exiting nonzero here crash-loops the container - the entrypoint runs with set -e and would never reach the server.
      **/
      console.log(`No .dat files in ${dir} - nothing to import yet.`);
      return;
    }

    for (const file of files) {
      const label = path.basename(file);
      // One corrupt file must not stop the run: the Docker entrypoint starts the app right after this script, so bail out per file, not globally.
      try {
        const result = await importDatfile(prisma, parseDatfile(readFileSync(file, "utf8")), { force });
        logResult(label, result);
      } catch (err) {
        console.error(`! ${label}: import failed, skipping - ${err instanceof Error ? err.message : err}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
