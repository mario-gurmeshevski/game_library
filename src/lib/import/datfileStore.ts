/**
 * Datfile filesystem layer: listing, header-name resolution, replacement and removal of the raw .dat/.xml files in the data directory.
 * Split from platformImport.ts (which owns the DB side of an import) so the storage concerns can evolve independently,
 * request paths (uploads, platform deletes) resolve slugs against these files on every call.
**/

import { promises as fsp } from "node:fs";
import path from "node:path";
import { parseDatfile, slugifyName } from "./datfile";
import { dataDir } from "./platformImport";

export async function listDatfilePaths(dir: string): Promise<string[]> {
  try {
    const names = await fsp.readdir(dir);
    return names
      .filter((f) => f.toLowerCase().endsWith(".dat") || f.toLowerCase().endsWith(".xml"))
      .sort()
      .map((f) => path.join(dir, f));
  } catch (err) {
    /**
     * A missing directory is a fresh deployment - nothing imported yet. Any other failure (permissions, I/O) must not pose as "empty":
     * the CLI importer would report a false all-clear instead of surfacing the problem, so log it and still degrade to [].
    **/
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.error(`Failed to read datfile directory ${dir}`, err);
    }
    return [];
  }
}

interface CachedDatHeader {
  mtimeMs: number;
  size: number;
  // Header name of the datfile at this (mtime, size) version.
  name: string;
}

/**
 * Datfile header names keyed by path + (mtime, size). Request paths (uploads, platform deletes) resolve a slug against every datfile in the data directory,
 * and re-reading + re-parsing every datfile per request would tie up the event loop. fast-xml-parser is synchronous so the parse can't move off the request thread;
 * header-slice parsing (readDatHeaderName below) keeps even a cache miss to a bounded prefix of the file,
 * and the cache runs the parse once per file version instead of once per request. Entries for replaced files miss on their new mtime; entries for deleted files are never stat'd again.
**/
const datHeaderCache = new Map<string, CachedDatHeader>();

// Only <header> is needed to learn a datfile's platform name. Dat headers are a few hundred bytes, so 128 KiB is vast headroom for finding the block.
const HEADER_SLICE_BYTES = 128 * 1024;

/**
 * Read a datfile's header name from a bounded prefix of the file instead of parsing the whole file.
 * Falls back to the full read only when the closing </header> tag doesn't fit the prefix.
**/
async function readDatHeaderName(file: string): Promise<string> {
  const handle = await fsp.open(file, "r");
  try {
    const buffer = Buffer.alloc(HEADER_SLICE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_SLICE_BYTES, 0);
    const prefix = buffer.subarray(0, bytesRead).toString("utf8");
    const start = prefix.indexOf("<header");
    const end = prefix.indexOf("</header>");
    if (start !== -1 && end > start) {
      const headerXml = prefix.slice(start, end + "</header>".length);
      return parseDatfile(`<datafile>${headerXml}</datafile>`).header.name;
    }
  } finally {
    await handle.close();
  }
  const xml = await fsp.readFile(file, "utf8");
  return parseDatfile(xml).header.name;
}

async function datHeaderName(file: string): Promise<string | null> {
  try {
    const stat = await fsp.stat(file);
    const cached = datHeaderCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.name;
    }
    const name = await readDatHeaderName(file);
    datHeaderCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, name });
    return name;
  } catch (err) {
    /**
     * ENOENT here is a file vanishing between the directory listing and this read - a concurrent replace/delete.
     * Any other failure (permissions, I/O, truncated header) must not pose as "not this platform's dat": the datfile would silently vanish from slug resolution,
     * so a platform delete would skip it and its re-import would fail invisibly. Log it and still degrade to null.
    **/
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.error(`Failed to resolve datfile header ${file}`, err);
    }
    return null;
  }
}
/**
 * Datfiles in `dir` whose parsed header belongs to the given platform slug.
 * Sequential on purpose: a parallel fan-out would hold every cold header read in memory at once, and the parse itself is synchronous either way.
**/
export async function datfilePathsForSlug(dir: string, slug: string): Promise<string[]> {
  const paths = await listDatfilePaths(dir);
  const matches: string[] = [];
  for (const file of paths) {
    const name = await datHeaderName(file);
    if (name != null && slugifyName(name) === slug) matches.push(file);
  }
  return matches;
}

export async function removeDatfiles(paths: string[]): Promise<void> {
  for (const file of paths) {
    try {
      await fsp.unlink(file);
      datHeaderCache.delete(file);
    } catch {
      // best-effort: the database is the source of truth
    }
  }
}

// Strip anything that could escape the data dir; Redump filenames stay intact.
function safeFileName(name: string): string {
  const base = path.basename(name).replace(/[\0/\\]+/g, "_").trim();
  return base || "datfile.dat";
}

/**
 * Persist an uploaded datfile into the data directory, replacing any older datfile for the same platform so only the latest version remains for the Docker re-import.
 * The stored name carries the platform's slug prefix so two platforms uploaded under the same file name can never overwrite each other's file on disk
 * (slug resolution reads the dat headers, not the names). Best-effort: returns false when the write fails.
**/
export async function saveDatfileForSlug(
  slug: string,
  fileName: string,
  xml: string,
): Promise<boolean> {
  // The directory comes from dataDir() here rather than a parameter so the tracer sees the write path anchored at the statically-scoped data dir instead of an opaque value.
  const dir = dataDir();
  /**
   * The "data" segment is spelled out here because Turbopack's tracer does not evaluate across dataDir()'s call boundary -
   * without a literal segment it flags the write as unscoped and traces the whole project into the standalone output.
   * Keep in sync with dataDir(); the runtime path is the same directory.
  **/
  const target = path.join(process.cwd(), "data", `${slug}-${safeFileName(fileName)}`);
  try {
    // Resolve the platform's current files before writing so the new file (whose header resolves to the same slug) can never end up in the removal list.
    const stale = (await datfilePathsForSlug(dir, slug)).filter((p) => p !== target);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(target, xml, "utf8");
    // Only now remove the old files: a failed write must leave the previous datfile on disk, or a container restart would have nothing to re-import the platform from.
    await removeDatfiles(stale);
    return true;
  } catch {
    return false;
  }
}
