/**
 * The AI assistant's view of the library: a compact, deduplicated catalog plus the keyword retrieval that decides which slice of it goes into each prompt.
 *
 * Sending the whole library is not an option (a full Redump set is tens of thousands of titles, and local models have small context windows),
 * so each request scores games against the user's message and ships only the top candidates.
 * The scorer is deliberately simple - substring hits on name/genres/platform/description with different weights - because the LLM does the actual semantic reasoning,
 * retrieval only needs to surface plausible candidates, including every game whose maxPlayers rules it out being skipped on explicit player asks.
 *
 * The catalog is cached in memory for a few minutes: a full scan with genre joins is real work on a large library,
 * the app is single-process (the norm for its caches), and recommendations don't need second-fresh data.
**/

import { normalizeTitle } from "../matching/gamename";
import { prisma } from "../prisma";

/**
 * Prompt budget: 50 candidates with near-full descriptions keeps the request fast on local models while still covering any reasonable question - the top slice of the scored pool,
 * plus a round-robin spread when nothing matches.
**/
const CATALOG_LIMIT = 50;
//Long enough that most descriptions fit whole (the chat quotes them as "the full description"); short enough that 50 candidates keep the prompt bounded.
const DESCRIPTION_EXCERPT = 900;
const CATALOG_TTL_MS = 5 * 60_000;

interface CatalogGame {
  name: string;
  platform: string;
  maxPlayers: number | null;
  releaseDate: string | null;
  status: string;
  description: string | null;
  // Community rating 0-100 averaged across providers; null = nobody voted.
  rating: number | null;
  genres: string[];
  // Precomputed lowercase search fields so scoring never re-lowercases the whole catalog per request.
  nameL: string;
  genresL: string;
  platformL: string;
  descriptionL: string;
}

// Library-wide tallies for the system prompt, derived once where the catalog is built so chat requests never re-scan the whole library.
export interface CatalogStats {
  total: number;
  platformLines: string;
  statusLines: string;
}

let catalogCache: {
  at: number;
  games: CatalogGame[];
  stats: CatalogStats;
} | null = null;
/**
 * In-flight build promise: the chat route fetches games and stats through one Promise.all,
 * so on a cold or expired cache both calls would run the full-library scan concurrently without this single-flight (the same pattern the credential overrides in settings.ts use).
**/
let catalogBuild: Promise<{
  games: CatalogGame[];
  stats: CatalogStats;
}> | null = null;

async function buildCatalog(): Promise<{
  games: CatalogGame[];
  stats: CatalogStats;
}> {
  const rows = await prisma.game.findMany({
    select: {
      name: true,
      normalizedName: true,
      maxPlayers: true,
      releaseDate: true,
      status: true,
      description: true,
      rating: true,
      platform: { select: { name: true } },
      gameGenre: { select: { genre: { select: { name: true } } } },
    },
    orderBy: { name: "asc" },
  });
  const seen = new Set<string>();
  const games: CatalogGame[] = [];
  for (const row of rows) {
    // (platform, normalized title) is the identity the rest of the app uses for regional variants (sibling propagation, GenreLookup); raw name is unique per row, so it could never dedupe.
    const key = `${row.platform.name}\u0000${row.normalizedName || normalizeTitle(row.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const genres = row.gameGenre.map((g) => g.genre.name);
    const description = row.description ?? "";
    games.push({
      name: row.name,
      platform: row.platform.name,
      maxPlayers: row.maxPlayers,
      releaseDate: row.releaseDate,
      status: row.status,
      description: row.description,
      rating: row.rating,
      genres,
      nameL: row.name.toLowerCase(),
      genresL: genres.join(" ").toLowerCase(),
      platformL: row.platform.name.toLowerCase(),
      descriptionL: description.toLowerCase(),
    });
  }
  catalogCache = { at: Date.now(), games, stats: buildStats(games) };
  return catalogCache;
}

async function ensureCatalog(): Promise<{
  games: CatalogGame[];
  stats: CatalogStats;
}> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) {
    return catalogCache;
  }
  if (!catalogBuild) {
    /**
     * Cleared once settled so a failed build (or a much later TTL expiry) can start a fresh one;
     * a successful build always populates catalogCache first, so the check above takes over from there.
    **/
    catalogBuild = buildCatalog().finally(() => {
      catalogBuild = null;
    });
  }
  return catalogBuild;
}

// One entry per (platform, title): regional variants of the same game differ only in region fields, so they would waste prompt lines without adding a single recommendation option.
export async function loadCatalog(): Promise<CatalogGame[]> {
  return (await ensureCatalog()).games;
}

export async function catalogStats(): Promise<CatalogStats> {
  return (await ensureCatalog()).stats;
}

function buildStats(games: CatalogGame[]): CatalogStats {
  const byPlatform = new Map<string, number>();
  const byStatus = new Map<string, number>();
  for (const game of games) {
    byPlatform.set(game.platform, (byPlatform.get(game.platform) ?? 0) + 1);
    byStatus.set(game.status, (byStatus.get(game.status) ?? 0) + 1);
  }
  return {
    total: games.length,
    platformLines: [...byPlatform.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name}: ${count}`)
      .join(", "),
    statusLines: [...byStatus.entries()]
      .map(([status, count]) => `${status}: ${count}`)
      .join(", "),
  };
}

// Filler words that carry no retrieval signal; question-style messages are mostly made of these ("can you recommend me a good game to play with my friend").
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "for", "with", "want", "wanna", "like",
  "something", "some", "any", "game", "games", "play", "playing", "player",
  "players", "people", "recommend", "recommendation", "please", "can",
  "could", "you", "your", "i", "me", "my", "we", "our", "on", "in", "of",
  "to", "at", "is", "are", "be", "best", "good", "nice", "what", "which",
  "that", "this", "there", "have", "has", "get", "give", "show", "find",
  "looking", "friend", "friends",
]);

function tokenize(message: string): string[] {
  return [
    ...new Set(
      message
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(
          (token) => token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token),
        ),
    ),
  ];
}

// "3 players", "2 person", "4 people"; standalone year tokens are scored separately.
const PLAYERS_RE = /(?:^|\s)(\d{1,2})\s*(?:players?|persons?|people|gamers?)\b/;
const COOP_RE = /\bco[- ]?op\b|\bmultiplayer\b/;
const YEAR_RE = /\b(19[89]\d|20[0-2]\d)\b/;

function playerFloor(message: string): number | null {
  const worded = PLAYERS_RE.exec(message);
  if (worded) return Number(worded[1]);
  return COOP_RE.test(message) ? 2 : null;
}

const NAME_WEIGHT = 6;
const GENRE_WEIGHT = 5;
const PLATFORM_WEIGHT = 4;
const DESCRIPTION_WEIGHT = 2;
const YEAR_WEIGHT = 4;
/**
 * Unknown player counts: enough score to clear the score > 0 admission (so unknowns reach the prompt, where the LLM sees "players unknown" and can veto them)
 * while ranking below every game known to support the asked player count.
**/
const UNKNOWN_PLAYERS_WEIGHT = 1;

/**
 * Rank games against the message. Player asks are a near-hard filter: games known to support fewer players are dropped,
 * unknowns (maxPlayers null) stay in, ranked below known support - the LLM still sees the count in each line and can veto them.
 * A message with no usable tokens ("recommend me something") gets a diverse sample instead - round-robin across platforms so the model sees the whole spread of the collection.
**/
export function selectCandidates(
  games: CatalogGame[],
  message: string,
): CatalogGame[] {
  const lower = message.toLowerCase();
  const minPlayers = playerFloor(lower);
  const year = YEAR_RE.exec(lower)?.[1] ?? null;
  const tokens = tokenize(message);

  const pool = minPlayers
    ? games.filter(
      (g) => g.maxPlayers == null || g.maxPlayers >= minPlayers,
    )
    : games;

  if (tokens.length === 0 && minPlayers == null && year == null) {
    return roundRobin(pool);
  }

  // Trailing-s variants match singular/plural ("races" query vs "racing" genre, "puzzle" vs "puzzles") - built once per token rather than re-allocated for every game.
  const variantSets = tokens.map((token) =>
    token.endsWith("s") ? [token, token.slice(0, -1)] : [token],
  );

  const scored: { game: CatalogGame; score: number }[] = [];
  for (const game of pool) {
    let score = 0;
    for (const variants of variantSets) {
      if (variants.some((v) => game.nameL.includes(v))) score += NAME_WEIGHT;
      if (variants.some((v) => game.genresL.includes(v))) score += GENRE_WEIGHT;
      if (variants.some((v) => game.platformL.includes(v))) score += PLATFORM_WEIGHT;
      if (variants.some((v) => game.descriptionL.includes(v))) {
        score += DESCRIPTION_WEIGHT;
      }
    }
    if (year && game.releaseDate?.startsWith(year)) score += YEAR_WEIGHT;
    if (minPlayers) {
      // The pool filter already dropped games known to support fewer players, so this splits known support from unknown - never known-too-few.
      score += game.maxPlayers == null ? UNKNOWN_PLAYERS_WEIGHT : NAME_WEIGHT;
    }
    if (score > 0) scored.push({ game, score });
  }

  if (scored.length === 0) {
    // Every token missed (typo, unknown word) - a spread sample beats an empty catalog.
    return roundRobin(pool);
  }
  scored.sort(
    (a, b) => b.score - a.score || a.game.name.localeCompare(b.game.name),
  );
  return scored.slice(0, CATALOG_LIMIT).map((s) => s.game);
}

// One game per platform per round until the limit - a representative spread when no keyword applies.
function roundRobin(pool: CatalogGame[]): CatalogGame[] {
  const byPlatform = new Map<string, CatalogGame[]>();
  for (const game of pool) {
    const bucket = byPlatform.get(game.platform);
    if (bucket) bucket.push(game);
    else byPlatform.set(game.platform, [game]);
  }
  const platforms = [...byPlatform.values()];
  const out: CatalogGame[] = [];
  for (let i = 0; out.length < CATALOG_LIMIT; i++) {
    let added = false;
    for (const bucket of platforms) {
      if (bucket[i]) {
        out.push(bucket[i]);
        added = true;
        if (out.length >= CATALOG_LIMIT) break;
      }
    }
    if (!added) break;
  }
  return out;
}

function yearOf(releaseDate: string | null): string {
  return releaseDate ? releaseDate.slice(0, 4) : "";
}

function catalogLine(game: CatalogGame): string {
  const parts: string[] = [game.platform];
  const year = yearOf(game.releaseDate);
  if (year) parts.push(year);
  parts.push(
    game.maxPlayers != null ? `up to ${game.maxPlayers} players` : "players unknown",
  );
  if (game.rating != null) parts.push(`community rating ${game.rating}/100`);
  if (game.genres.length > 0) parts.push(`genres: ${game.genres.join(", ")}`);
  parts.push(`status: ${game.status}`);
  let line = `- ${game.name} (${parts.join("; ")})`;
  if (game.description) {
    const excerpt = game.description.slice(0, DESCRIPTION_EXCERPT).trim();
    line += ` - ${excerpt}${game.description.length > DESCRIPTION_EXCERPT ? "…" : ""}`;
  }
  return line;
}

/**
 * The system prompt for one chat request. Library stats give the model grounding for generic questions ("what should I play tonight"); the candidate list is what it must pick from.
 * The stats come precomputed from the catalog cache - recomputing them here would re-iterate the full library on every request.
**/
export function buildSystemPrompt(
  stats: CatalogStats,
  candidates: CatalogGame[],
): string {
  const statsBlock = [
    `The library holds ${stats.total} games (regional duplicates excluded).`,
    stats.platformLines ? `Per platform - ${stats.platformLines}.` : "",
    stats.statusLines
      ? `Per status - ${stats.statusLines} (have = owned, want = wishlist not owned, delete = marked for removal, none = undecided).`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const catalog = candidates.length
    ? candidates.map(catalogLine).join("\n")
    : "(no candidate games - the library may be empty)";

  return [
    "You are the recommendation assistant for the user's self-hosted game library. They ask in plain language (\"a co-op game for 2 players\", \"something like Zelda\", \"a short PSP RPG\"); pick games using ONLY the CATALOG below.",
    "Rules:",
    "- Recommend only games that appear in the catalog, with their exact names. Never invent or alter titles.",
    "- Suggest at most 5 games, best match first. Format each recommendation as its own block, with a blank line between blocks:",
    "",
    "Game: <exact name from the catalog>",
    "Platform: <platform>",
    "Year: <year if the catalog shows one, otherwise leave the line out>",
    "Multiplayer: <\"Yes - up to N players\" when the player count is above 1, \"No\" when it is 1, \"Unknown\" when the catalog doesn't say>",
    "<the description text from the catalog as its own paragraph - when the catalog has none, write one short line instead on why the game fits the ask>",
    "",
    "- Quote the description as given—do not paraphrase it. If the description is longer than 400 characters, include only the first 2–3 sentences so it stays concise.",
    "- If the catalog lacks a description, write a single short sentence explaining why the game matches the prompt.",
    "- Several catalog entries may be clones or regional variants of the same game - recommend only the single best version, not each one.",
    "- If nothing in the catalog fits, state plainly that no exact match exists, then offer up to 3 closest alternatives FROM THE CATALOG instead.",
    "- Prefer status \"have\" games unless the user asks about their wishlist; prefer games without a played marker when they want something new.",
    "- \"Community rating\" is an average of player votes from public game databases (0-100). When several candidates fit the ask equally well, prefer the higher community rating; ignore ratings on unknowns.",
    "- Keep the framing text short and conversational - no markdown headings, no tables.",
    "",
    statsBlock,
    "",
    "CATALOG (candidates selected for this request):",
    catalog,
  ].join("\n");
}
