/**
 * Genre helpers on top of the shared pool: display names, ordering, validation, DB seeding, and the IGDB/RAWG mappings.
 * The vocabulary itself (the genre pool and the per-source alias tables) lives in genrePool.ts so the scrapers can import it directly.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { GENRE_POOL, IGDB_GENRES, RAWG_GENRES } from "./genrePool";

export const GENRES = GENRE_POOL;

const GENRE_SLUGS = GENRES.map((g) => g.slug);

// O(1) membership for the per-genre mapping paths.
const GENRE_SLUG_SET = new Set(GENRE_SLUGS);

export function isGenreSlug(value: unknown): value is string {
  return typeof value === "string" && GENRE_SLUG_SET.has(value);
}

export function genreName(slug: string): string {
  return GENRES.find((g) => g.slug === slug)?.name ?? slug;
}

// Display order rank per slug. Module-level because sortGenreSlugs runs once per game row of every /api/games response.
const GENRE_RANK = new Map(GENRE_SLUGS.map((slug, i) => [slug, i]));

export function sortGenreSlugs(slugs: string[]): string[] {
  return [...slugs].sort(
    (a, b) => (GENRE_RANK.get(a) ?? GENRES.length) - (GENRE_RANK.get(b) ?? GENRES.length),
  );
}

/**
 * Shared normalization prefix for human genre names: lowercase, accents stripped, parentheticals removed.
 * Callers apply their own collapse rule (spaces vs hyphens, "&" kept or dropped) the alias tables keep "&" while the ScreenScraper pool keys are &-free,
 * so one function can't own that decision.
**/
export function normalizeGenreText(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "");
}

function mapIgdbGenre(raw: { slug?: string; name?: string }): string | null {
  if (raw.slug && IGDB_GENRES[raw.slug]) return IGDB_GENRES[raw.slug];
  if (isGenreSlug(raw.slug)) return raw.slug;
  if (raw.name) {
    const key = normalizeGenreText(raw.name)
      .replace(/[^a-z&]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (IGDB_GENRES[key]) return IGDB_GENRES[key];
    if (GENRE_SLUG_SET.has(key)) return key;
    // "Role-playing (RPG)" and friends after parenthetical stripping
    const stem = key.replace(/-+/g, " ").trim();
    if (stem === "role playing" || stem === "role-playing") return "rpg";
    if (stem === "real time strategy" || stem === "turn based strategy") return "strategy";
    if (stem === "hack and slash/beat em up" || stem === "hack and slash") return "beat-em-up";
    if (stem === "sport") return "sports";
  }
  return null;
}

// Map an IGDB game's genres (and the horror theme) to pool slugs, deduped and sorted.
export function mapIgdbGenres(genres: { slug?: string; name?: string }[], themes: { slug?: string }[] = []): string[] {
  const out = new Set<string>();
  for (const g of genres) {
    const mapped = mapIgdbGenre(g);
    if (mapped) out.add(mapped);
  }
  // Horror is a theme on IGDB rather than a genre - pull it in explicitly.
  if (themes.some((t) => t.slug === "horror")) out.add("horror");
  return sortGenreSlugs([...out]);
}

/**
 * Normalize a human genre name into a lookup key: lowercase, no accents, parentheticals stripped, non-letters collapsed to single spaces
 * so "Role-Playing (RPG)" becomes "role playing rpg" and "Party / Mini Games" becomes "party mini games".
**/
function genreNameKey(name: string): string {
  return normalizeGenreText(name)
    .replace(/[^a-z&]+/g, " ")
    .trim();
}

/**
 * Map a RAWG game's genres to pool slugs, deduped and sorted.
 * Names are matched in both space and hyphen form ("Board Games" -> "board games" /"board-games") since the table carries slug-style keys.
 * A slug that is already a pool slug ("indie") passes straight through.
**/
export function mapRawgGenres(genres: { slug?: string; name?: string }[]): string[] {
  const out = new Set<string>();
  for (const g of genres) {
    if (g.slug && RAWG_GENRES[g.slug]) {
      out.add(RAWG_GENRES[g.slug]);
      continue;
    }
    const key = genreNameKey(g.name ?? g.slug ?? "");
    const slug = RAWG_GENRES[key] ?? RAWG_GENRES[key.replace(/ /g, "-")];
    if (slug) out.add(slug);
    else if (isGenreSlug(g.slug)) out.add(g.slug);
  }
  return sortGenreSlugs([...out]);
}

/**
 * Set once this process has seeded the Genre table (and applied any pool renames).
 * The pool is static - dropping Genre rows mid-run is not a  supported operation,
 * so one successful pass per process is enough and the per-PATCH re-check would be pure overhead inside every tag transaction.
**/
let ensuredOnce = false;

/**
 * Idempotently seed the Genre table with the pool. One read plus at most a handful of writes - the pool is static,
 * so after the first seed this is a  single findMany (SQLite's createMany has no skipDuplicates, hence the existence diff instead of blind upserts).
**/
export async function ensureGenreRows(prisma: Pick<PrismaClient, "genre">): Promise<void> {
  if (ensuredOnce) return;
  const rows = await prisma.genre.findMany({ select: { slug: true, name: true } });
  const nameBySlug = new Map(rows.map((r) => [r.slug, r.name]));
  const missing = GENRES.filter((g) => nameBySlug.get(g.slug) === undefined);
  if (missing.length > 0) {
    await prisma.genre.createMany({
      data: missing.map((g) => ({ slug: g.slug, name: g.name })),
    });
  }
  // Refresh display names if the static pool ever renames one (rare).
  for (const g of GENRES) {
    const current = nameBySlug.get(g.slug);
    if (current !== undefined && current !== g.name) {
      await prisma.genre.update({ where: { slug: g.slug }, data: { name: g.name } });
    }
  }
  ensuredOnce = true;
}
