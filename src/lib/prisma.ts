import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";

const url = process.env.DATABASE_URL ?? "file:./data/gamelist.db";

const createClient = () => {
  const client = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url }),
  });
  /**
   * SQLite ships with foreign_keys OFF per connection and the adapter never turns it on - every onDelete: Cascade in the schema would be inert.
   * The adapter holds one long-lived connection, so this sticks for the process lifetime.
   * Destructive paths also clean up child rows explicitly in transactions, so correctness does not depend on this pragma alone,
   * but a silent no-op would stay invisible until an orphan row appears, so log the failure instead of swallowing it.
  **/
  void client.$queryRawUnsafe("PRAGMA foreign_keys = ON").catch((err) => {
    console.error("Failed to enable SQLite foreign_keys - cascade deletes are inactive for this connection", err);
  });
  return client;
};

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createClient> };

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
