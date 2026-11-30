/**
 * Cross-platform and cross-language title sharing for the metadata pipeline.
 *
 * Left to itself, every (platform, title) key fetches its own provider data, so the same game ends up with different ratings and genres per platform
 * ("007 - Everything or Nothing" on PS2 vs GameCube) and localized titles ("007 - Le Monde ne Suffit Pas (France)") miss providers that catalog the game under its English name.
 * This module groups keys that describe one game: the group key is the EFFECTIVE title - the English translation when one is cached (matching/translation.ts),
 * else the normalized name; - members on the same platform always share (a "(France)" variant and the "(USA)" variant of one title are the same release family);
 * - members on different platforms share only when NEITHER platform is a handheld (consoleCatalog.isHandheldPlatform)
 * handheld versions usually are a genuinely different game and keep their own lookups.
 *
 * Each group picks one REPRESENTATIVE (natively-English member preferred, then the richest provider routing, then a deterministic key order).
 * The representative is the only member that queries providers; the others inherit its results - during the run when the representative already answered (resolveSharing),
 * and after the run for members that already carry divergent data (unifySharedTitles).
 * Inheritance never rewrites a game's name, never touches manual rows, and only ever propagates hits - a member's existing data is replaced by better data,
 * never cleared by the representative's misses.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { normalizeTitle } from "../matching/gamename";
import { availableSources, platformProviderIds } from "../providers/providerCatalog";
import { isHandheldPlatform } from "../providers/consoleCatalog";
import { classifyCachedRow, MATCHER_VERSION, type SourceKey } from "./lookupState";

// PrismaClient or an interactive-transaction client - both expose the model delegates used here.
type Db = Pick<
  PrismaClient,
  "game" | "gameGenre" | "genreLookup" | "genre" | "platform" | "translatedTitle"
>;

// Composite lookup key, same shape genreFetch builds: platform slug, NUL, normalized title.
function lookupKey(platformSlug: string, normalizedName: string): string {
  return `${platformSlug}\u0000${normalizedName}`;
}

export interface SharedTitleMember {
  key: string;
  platformSlug: string;
  normalizedName: string;
  // Cached English translation (see matching/translation.ts); null = none - the title is its own search key.
  englishName: string | null;
  // The member's available provider pool; null = platform no provider maps to (searches unconstrained).
  sources: SourceKey[] | null;
  // Pool size for the representative preference (unmapped platforms count the whole configured list).
  sourceCount: number;
}

export interface TitleSharingIndex {
  // Inheritor key → representative key, for every member of a multi-member group except the representative itself.
  representativeOf: Map<string, string>;
  membersByKey: Map<string, SharedTitleMember>;
}

// The title a member is grouped under: its English name when translated, else its own normalized name.
export function effectiveTitleOf(
  member: Pick<SharedTitleMember, "normalizedName" | "englishName">,
): string {
  return member.englishName ?? member.normalizedName;
}

/**
 * Whether titles on these two platforms may share one lookup: same platform always (a "(France)" variant and the "(USA)" variant of one title are the same release family),
 * different platforms only when neither is a handheld.
 * The pairwise statement of the rule groupSharedTitles clusters by structurally, and the one propagateManualTags applies per member.
**/
export function canShareAcrossPlatforms(a: string, b: string): boolean {
  return a === b || (!isHandheldPlatform(a) && !isHandheldPlatform(b));
}

/**
 * Representative preference: natively-English members first (providers see the English name, and "the ones with a translated name get what the English one has"),
 * then the member whose platform routes to more providers,
 * then the lowest composite key - the tie-break keeps the choice stable across runs, so a group never flip-flops between fetchers.
**/
function compareMembers(a: SharedTitleMember, b: SharedTitleMember): number {
  const aEnglish = a.englishName == null ? 0 : 1;
  const bEnglish = b.englishName == null ? 0 : 1;
  if (aEnglish !== bEnglish) return aEnglish - bEnglish;
  if (a.sourceCount !== b.sourceCount) return b.sourceCount - a.sourceCount;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * Group members by effective title under the sharing rules (canShareAcrossPlatforms) and map every non-representative member to its group's representative.
 * Within one title bucket the members split into sharing components: all non-handheld members form one component,
 * and each handheld platform keeps its own - so a Game Boy Advance version of a title never merges with the console group,
 * but localized variants on that same handheld still share with each other.
**/
export function groupSharedTitles(
  members: SharedTitleMember[],
): Map<string, string> {
  const buckets = new Map<string, SharedTitleMember[]>();
  for (const member of members) {
    const title = effectiveTitleOf(member);
    const bucket = buckets.get(title);
    if (bucket) bucket.push(member);
    else buckets.set(title, [member]);
  }
  const representativeOf = new Map<string, string>();
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const consoles: SharedTitleMember[] = [];
    const handheldsBySlug = new Map<string, SharedTitleMember[]>();
    for (const member of bucket) {
      if (isHandheldPlatform(member.platformSlug)) {
        const list = handheldsBySlug.get(member.platformSlug);
        if (list) list.push(member);
        else handheldsBySlug.set(member.platformSlug, [member]);
      } else {
        consoles.push(member);
      }
    }
    const components = [
      ...(consoles.length > 1 ? [consoles] : []),
      ...handheldsBySlug.values(),
    ];
    for (const component of components) {
      if (component.length < 2) continue;
      const representative = component.reduce((best, member) =>
        compareMembers(member, best) < 0 ? member : best,
      );
      for (const member of component) {
        if (member !== representative) {
          representativeOf.set(member.key, representative.key);
        }
      }
    }
  }
  return representativeOf;
}

export interface TitleSharingSnapshot {
  index: TitleSharingIndex;
  // Game row ids per member key - the rows a unified value lands on.
  gameIdsByKey: Map<string, number[]>;
}

/**
 * Load the sharing snapshot for the whole Games catalog: one member per distinct (platform, normalized title) key, joined with the cached translations.
 * Grouping needs every key of a title - including members that are fully fetched and therefore absent from the pending scan
 * or inheritance would never find the English twin that already has data.
**/
export async function buildTitleSharing(
  prisma: Db,
  configured: SourceKey[],
): Promise<TitleSharingSnapshot> {
  const [games, translations, availability] = await Promise.all([
    prisma.game.findMany({
      where: { category: "Games" },
      select: {
        id: true,
        name: true,
        normalizedName: true,
        platform: { select: { slug: true } },
      },
    }),
    prisma.translatedTitle.findMany({
      select: { normalizedName: true, englishName: true },
    }),
    platformProviderIds(prisma),
  ]);
  const englishByName = new Map<string, string>();
  for (const row of translations) {
    if (row.englishName && row.englishName !== "") {
      englishByName.set(row.normalizedName, row.englishName);
    }
  }
  const membersByKey = new Map<string, SharedTitleMember>();
  const gameIdsByKey = new Map<string, number[]>();
  const sourcesBySlug = new Map<string, SourceKey[] | null>();
  for (const g of games) {
    const slug = g.platform.slug;
    // Precomputed column preferred - see scanPendingWork for the normalizeTitle fallback's role.
    const normalizedName = g.normalizedName || normalizeTitle(g.name);
    if (!normalizedName.trim()) continue;
    const key = lookupKey(slug, normalizedName);
    let member = membersByKey.get(key);
    if (member === undefined) {
      if (!sourcesBySlug.has(slug)) {
        sourcesBySlug.set(
          slug,
          availableSources(slug, availability, configured),
        );
      }
      const sources = sourcesBySlug.get(slug) ?? null;
      member = {
        key,
        platformSlug: slug,
        normalizedName,
        englishName: englishByName.get(normalizedName) ?? null,
        sources,
        sourceCount: (sources ?? configured).length,
      };
      membersByKey.set(key, member);
      gameIdsByKey.set(key, []);
    }
    gameIdsByKey.get(key)!.push(g.id);
  }
  const representativeOf = groupSharedTitles([...membersByKey.values()]);
  return {
    index: { representativeOf, membersByKey },
    gameIdsByKey,
  };
}

// The entry fields the inherit path reads - PendingEntry satisfies this structurally.
export interface InheritableEntry {
  key: string;
  platformSlug: string;
  normalizedName: string;
  gameIds: number[];
  // Full-recheck entries replace values in place; normal entries only fill gaps.
  overwrite: boolean;
  needsGenres: boolean;
  needsPlayers: boolean;
  needsDescription: boolean;
  needsRating: boolean;
  // Last-known cached values - the row upsert must not clobber needs it did not inherit.
  cachedGenres: string;
  cachedPlayers: string | null;
  cachedReleaseDate: string | null;
  cachedDescription: string | null;
  cachedRating: string | null;
}

export type SharingDecision =
  | { kind: "inherit"; matched: boolean; taggedGames: number }
  | { kind: "wait" }
  | { kind: "fetch" };

/**
 * Dispatch-time decision for a non-representative entry: - "inherit" - the representative's cached row holds a hit for at least one of the entry's needs;
 * the values are copied onto the entry's row and games and no provider is queried. - "wait" - the representative has nothing settled yet but is queued in this run,
 * so the entry defers instead of spending a duplicate search (the end-of-run unify pass catches anything whose representative landed too late in the run).
 * "fetch" - the representative settled without covering these needs; the entry searches for itself (with the English variants when a translation exists),
 * so a representative's miss on a narrower-routed platform never strands the whole group.
**/
export async function resolveSharing(
  prisma: PrismaClient,
  entry: InheritableEntry,
  repKey: string,
  index: TitleSharingIndex,
  configured: SourceKey[],
  genreIds: Map<string, number>,
  repQueued: boolean,
): Promise<SharingDecision> {
  const representative = index.membersByKey.get(repKey);
  if (representative === undefined) return { kind: "fetch" };
  const repRow = await prisma.genreLookup.findUnique({
    where: {
      platformSlug_normalizedName: {
        platformSlug: representative.platformSlug,
        normalizedName: representative.normalizedName,
      },
    },
    select: {
      genres: true,
      players: true,
      releaseDate: true,
      summary: true,
      rating: true,
      timeoutSkips: true,
      matcherVersion: true,
      triedSources: true,
      playersTriedSources: true,
      summaryTriedSources: true,
      ratingTriedSources: true,
    },
  });
  const hit = {
    genres: entry.needsGenres && repRow != null && repRow.genres !== "",
    players:
      entry.needsPlayers &&
      repRow?.players != null &&
      repRow.players !== "",
    description:
      entry.needsDescription &&
      repRow?.summary != null &&
      repRow.summary !== "",
    rating:
      entry.needsRating && repRow?.rating != null && repRow.rating !== "",
  };
  if (hit.genres || hit.players || hit.description || hit.rating) {
    const applied = await applyInheritedValues(
      prisma,
      entry,
      repRow!,
      genreIds,
    );
    return { kind: "inherit", ...applied };
  }
  if (repRow != null) {
    // The representative's own available pool decides what "settled" means for it - the same list (mapped providers, else the whole configured set) its dispatch would use.
    const state = classifyCachedRow(
      repRow,
      representative.sources ?? configured,
    );
    const unsettled =
      (entry.needsGenres && !state.genreDone) ||
      (entry.needsPlayers && !state.playersDone) ||
      (entry.needsDescription && !state.descriptionDone) ||
      (entry.needsRating && !state.ratingDone);
    if (unsettled && repQueued) return { kind: "wait" };
  } else if (repQueued) {
    // No row at all yet - the representative has not had its first pass.
    return { kind: "wait" };
  }
  return { kind: "fetch" };
}

// Cross product of game ids with the inherited slugs' genre ids; slugs with no Genre row drop out.
function buildGenrePairs(
  gameIds: number[],
  slugs: string[],
  genreIds: Map<string, number>,
): { gameId: number; genreId: number }[] {
  const pairs: { gameId: number; genreId: number }[] = [];
  for (const gameId of gameIds) {
    for (const slug of slugs) {
      const genreId = genreIds.get(slug);
      if (genreId) pairs.push({ gameId, genreId });
    }
  }
  return pairs;
}

const WRITE_CHUNK = 1000;

/**
 * Copy the representative's hits onto the entry's lookup row and games, honoring the entry's mode: overwrite entries replace in place, normal entries only fill gaps.
 * Only the needs with a hit are written; the row's other fields keep the entry's cached values, so partial inherits never erase what an earlier pass settled.
 * Misses are deliberately NOT copied - the entry keeps its own exhaustion state and may still find data the representative missed.
**/
async function applyInheritedValues(
  prisma: PrismaClient,
  entry: InheritableEntry,
  repRow: {
    genres: string;
    players: string | null;
    releaseDate: string | null;
    summary: string | null;
    rating: string | null;
  },
  genreIds: Map<string, number>,
): Promise<{ matched: boolean; taggedGames: number }> {
  const slugs = [...new Set(repRow.genres.split(",").filter(Boolean))];
  const players =
    repRow.players && repRow.players !== ""
      ? Number(repRow.players)
      : null;
  const playersValid = players != null && Number.isFinite(players);
  const rating =
    repRow.rating && repRow.rating !== ""
      ? Math.round(Number(repRow.rating))
      : null;
  const ratingValid = rating != null && Number.isFinite(rating);
  const description =
    repRow.summary && repRow.summary !== "" ? repRow.summary : null;

  return prisma.$transaction(async (tx) => {
    let taggedGames = 0;
    if (entry.needsGenres && slugs.length > 0) {
      const pairs = buildGenrePairs(entry.gameIds, slugs, genreIds);
      if (entry.overwrite) {
        await tx.gameGenre.deleteMany({
          where: { gameId: { in: entry.gameIds } },
        });
        for (let i = 0; i < pairs.length; i += WRITE_CHUNK) {
          await tx.gameGenre.createMany({
            data: pairs.slice(i, i + WRITE_CHUNK),
          });
        }
        taggedGames = new Set(pairs.map((p) => p.gameId)).size;
      } else if (pairs.length > 0) {
        /**
         * The run snapshot predates the queries; a concurrent edit or finished sibling may have written some pairs already.
         * SQLite createMany has no skipDuplicates, so filter what exists - the same rule applyFillResult applies.
        **/
        const existing = await tx.gameGenre.findMany({
          where: {
            gameId: { in: entry.gameIds },
            genreId: { in: [...new Set(pairs.map((p) => p.genreId))] },
          },
          select: { gameId: true, genreId: true },
        });
        const present = new Set(
          existing.map((row) => `${row.gameId}:${row.genreId}`),
        );
        const rows = pairs.filter(
          (p) => !present.has(`${p.gameId}:${p.genreId}`),
        );
        for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
          await tx.gameGenre.createMany({
            data: rows.slice(i, i + WRITE_CHUNK),
          });
        }
        taggedGames = new Set(rows.map((row) => row.gameId)).size;
      }
    }
    if (playersValid) {
      await tx.game.updateMany({
        where: {
          id: { in: entry.gameIds },
          ...(entry.overwrite ? {} : { maxPlayers: null }),
        },
        data: { maxPlayers: players },
      });
    }
    if (repRow.releaseDate != null) {
      await tx.game.updateMany({
        where: {
          id: { in: entry.gameIds },
          ...(entry.overwrite ? {} : { releaseDate: null }),
        },
        data: { releaseDate: repRow.releaseDate },
      });
    }
    if (description != null) {
      await tx.game.updateMany({
        where: {
          id: { in: entry.gameIds },
          ...(entry.overwrite ? {} : { description: null }),
        },
        data: { description },
      });
    }
    if (ratingValid) {
      await tx.game.updateMany({
        where: {
          id: { in: entry.gameIds },
          ...(entry.overwrite ? {} : { rating: null }),
        },
        data: { rating },
      });
    }
    // Row values mirror what the games just received; untouched needs keep the cached values.
    await tx.genreLookup.upsert({
      where: {
        platformSlug_normalizedName: {
          platformSlug: entry.platformSlug,
          normalizedName: entry.normalizedName,
        },
      },
      create: {
        platformSlug: entry.platformSlug,
        normalizedName: entry.normalizedName,
        genres:
          entry.needsGenres && slugs.length > 0
            ? repRow.genres
            : entry.cachedGenres,
        players:
          entry.needsPlayers && playersValid
            ? repRow.players
            : entry.cachedPlayers,
        releaseDate: repRow.releaseDate ?? entry.cachedReleaseDate,
        summary:
          entry.needsDescription && description != null
            ? repRow.summary
            : entry.cachedDescription,
        rating:
          entry.needsRating && ratingValid
            ? repRow.rating
            : entry.cachedRating,
        matcherVersion: MATCHER_VERSION,
      },
      // A successful inherit is progress like any lookup: clear the parking history.
      update: {
        genres:
          entry.needsGenres && slugs.length > 0
            ? repRow.genres
            : entry.cachedGenres,
        players:
          entry.needsPlayers && playersValid
            ? repRow.players
            : entry.cachedPlayers,
        releaseDate: repRow.releaseDate ?? entry.cachedReleaseDate,
        summary:
          entry.needsDescription && description != null
            ? repRow.summary
            : entry.cachedDescription,
        rating:
          entry.needsRating && ratingValid
            ? repRow.rating
            : entry.cachedRating,
        timeoutSkips: 0,
        matcherVersion: MATCHER_VERSION,
      },
    });
    return {
      matched: entry.needsGenres && slugs.length > 0,
      taggedGames,
    };
  });
}

/**
 * Spread a manual tag pick (PATCH /api/games/:id genres) through the picker title's sharing group - everything the origin's own same-name fan-out does not already cover:
 * localized variants of the title on the same platform, and the game's copies on other consoles (handheld copies excluded, per canShareAcrossPlatforms).
 * Every touched member receives the picked tags and a manual cache row stamped with the origin (manualSource),
 * so the pick is shielded group-wide and clearing it later reverts exactly the rows it created;
 * a member already carrying its own independent hand-pick keeps that platform's choice instead.
 * An empty `slugs` clears the tags and drops the cache rows the pick owns, mirroring the same-platform clear.
 *
 * Runs inside the caller's transaction (the route's own pick is in there); returns the game ids written outside the origin's own (platform, title) key.
**/
export async function propagateManualTags(
  db: Db,
  origin: { platformSlug: string; normalizedName: string },
  slugs: string[],
): Promise<number[]> {
  /**
   * An origin named entirely from metadata ("(Bonus Disc)") normalizes to "" - and "" is the englishName every "translates to itself" sentinel row carries,
   * so spreading from it would sweep all of them into the group.
   * Empty names never form sharing groups (the same rule buildTitleSharing applies); nothing matches, so the spread is a no-op.
  **/
  if (!origin.normalizedName.trim()) return [];
  const originKey = lookupKey(origin.platformSlug, origin.normalizedName);
  const originTranslation = await db.translatedTitle.findUnique({
    where: { normalizedName: origin.normalizedName },
    select: { englishName: true },
  });
  const effectiveTitle =
    originTranslation?.englishName && originTranslation.englishName !== ""
      ? originTranslation.englishName
      : origin.normalizedName;
  // Every key whose effective title is the origin's: the natively-English key itself, plus every localized title cached to translate to it (the origin included, filtered out below).
  const candidateNames = new Set<string>([effectiveTitle]);
  const localized = await db.translatedTitle.findMany({
    where: { englishName: effectiveTitle },
    select: { normalizedName: true },
  });
  for (const row of localized) candidateNames.add(row.normalizedName);
  const games = await db.game.findMany({
    where: { category: "Games", normalizedName: { in: [...candidateNames] } },
    select: { id: true, normalizedName: true, platform: { select: { slug: true } } },
  });
  const idsByMember = new Map<
    string,
    { platformSlug: string; normalizedName: string; gameIds: number[] }
  >();
  for (const g of games) {
    // The query already filtered on the stored normalizedName; empty names never form groups (their effective title is empty too), so they are skipped like in buildTitleSharing.
    if (!g.normalizedName.trim()) continue;
    const key = lookupKey(g.platform.slug, g.normalizedName);
    const member = idsByMember.get(key);
    if (member) member.gameIds.push(g.id);
    else
      idsByMember.set(key, {
        platformSlug: g.platform.slug,
        normalizedName: g.normalizedName,
        gameIds: [g.id],
      });
  }

  const touched: number[] = [];
  for (const [key, member] of idsByMember) {
    if (key === originKey) continue;
    if (!canShareAcrossPlatforms(origin.platformSlug, member.platformSlug)) continue;
    const cached = await db.genreLookup.findUnique({
      where: {
        platformSlug_normalizedName: {
          platformSlug: member.platformSlug,
          normalizedName: member.normalizedName,
        },
      },
      select: { manual: true, manualSource: true },
    });
    if (slugs.length > 0) {
      // A member carrying its own hand-pick (or one propagated from a different origin) keeps it; a member this origin tagged earlier follows the re-pick, mirroring the clear below.
      if (cached?.manual && cached.manualSource !== originKey) continue;

      await db.gameGenre.deleteMany({ where: { gameId: { in: member.gameIds } } });
      const genreIds = (
        await db.genre.findMany({
          where: { slug: { in: slugs } },
          select: { id: true },
        })
      ).map((genre) => genre.id);
      const pairs = member.gameIds.flatMap((gameId) =>
        genreIds.map((genreId) => ({ gameId, genreId })),
      );
      for (let i = 0; i < pairs.length; i += WRITE_CHUNK) {
        await db.gameGenre.createMany({ data: pairs.slice(i, i + WRITE_CHUNK) });
      }
      /**
       * manual shields the pick group-wide from fetch, recheck and unify; manualSource records which pick landed the row so clearing that pick reverts it.
       * Only genres and the flags are written - the member's players/date/description/rating cache stands.
      **/
      await db.genreLookup.upsert({
        where: {
          platformSlug_normalizedName: {
            platformSlug: member.platformSlug,
            normalizedName: member.normalizedName,
          },
        },
        create: {
          platformSlug: member.platformSlug,
          normalizedName: member.normalizedName,
          genres: slugs.join(","),
          manual: true,
          manualSource: originKey,
        },
        update: { genres: slugs.join(","), manual: true, manualSource: originKey },
      });
    } else {
      /**
       * Clearing reverts exactly what this pick created: rows it propagated (manualSource match) plus ordinary non-manual rows, mirroring the same-platform clear.
       * A member with its own independent hand-pick (manual with a different or absent source) keeps it.
      **/
      if (cached?.manual && cached.manualSource !== originKey) continue;

      await db.gameGenre.deleteMany({ where: { gameId: { in: member.gameIds } } });
      await db.genreLookup.deleteMany({
        where: {
          platformSlug: member.platformSlug,
          normalizedName: member.normalizedName,
        },
      });
    }
    touched.push(...member.gameIds);
  }
  return touched;
}

interface UnifiedLookupRow {
  platformSlug: string;
  normalizedName: string;
  manual: boolean;
  genres: string;
  triedSources: string;
  players: string | null;
  playersTriedSources: string;
  releaseDate: string | null;
  summary: string | null;
  summaryTriedSources: string;
  rating: string | null;
  ratingTriedSources: string;
}

function lookupHasHit(row: UnifiedLookupRow): boolean {
  return (
    row.genres !== "" ||
    (row.players != null && row.players !== "") ||
    (row.summary != null && row.summary !== "") ||
    (row.rating != null && row.rating !== "")
  );
}

/**
 * End-of-run pass: propagate each group's best data onto members that lack it or carry something divergent - this is what makes the same game show
 * the same rating and categories on every console platform.
 * The authoritative member is the representative when it has data (the comparator already prefers it), else any member with a hit;
 * manual rows are never touched, and only hits propagate - a member's values are replaced by better ones, never cleared by the authority's misses.
 * Returns how many members were written.
**/
export async function unifySharedTitles(
  prisma: PrismaClient,
  configured: SourceKey[],
): Promise<number> {
  const snapshot = await buildTitleSharing(prisma, configured);
  const groups = new Map<string, string[]>();
  for (const [inheritorKey, repKey] of snapshot.index.representativeOf) {
    const list = groups.get(repKey);
    if (list) list.push(inheritorKey);
    else groups.set(repKey, [inheritorKey]);
  }
  if (groups.size === 0) return 0;
  const [lookupRows, genreRows] = await Promise.all([
    prisma.genreLookup.findMany({
      select: {
        platformSlug: true,
        normalizedName: true,
        manual: true,
        genres: true,
        triedSources: true,
        players: true,
        playersTriedSources: true,
        releaseDate: true,
        summary: true,
        summaryTriedSources: true,
        rating: true,
        ratingTriedSources: true,
      },
    }),
    prisma.genre.findMany({ select: { id: true, slug: true } }),
  ]);
  const rowsByKey = new Map(
    lookupRows.map((row) => [
      lookupKey(row.platformSlug, row.normalizedName),
      row,
    ]),
  );
  const genreIds = new Map(genreRows.map((g) => [g.slug, g.id]));

  let unified = 0;
  for (const [repKey, inheritorKeys] of groups) {
    const memberKeys = [repKey, ...inheritorKeys];
    const members = memberKeys
      .map((key) => snapshot.index.membersByKey.get(key))
      .filter((member): member is SharedTitleMember => member !== undefined);
    const withHits = members
      .map((member) => ({ member, row: rowsByKey.get(member.key) }))
      .filter(
        (entry): entry is { member: SharedTitleMember; row: UnifiedLookupRow } =>
          entry.row !== undefined && lookupHasHit(entry.row),
      );
    if (withHits.length === 0) continue;
    const authority = withHits.reduce((best, candidate) =>
      compareMembers(candidate.member, best.member) < 0 ? candidate : best,
    );
    for (const member of members) {
      if (member.key === authority.member.key) continue;
      const row = rowsByKey.get(member.key);
      // A manual row keeps its hand-picked values forever - skip the whole member.
      if (row?.manual) continue;
      const gameIds = snapshot.gameIdsByKey.get(member.key) ?? [];
      await unifyMember(prisma, member, row, authority.row, gameIds, genreIds);
      unified += 1;
    }
  }
  return unified;
}

/**
 * Write the authority's hits onto one member.
 * Every field the authority has and the member lacks-or-differs on lands on both the member's lookup row (so dat re-imports restore the shared values) and its game rows;
 * fields where the authority has no hit leave the member's own state alone. Genre equality is a set comparison - slug order differences are not divergence.
**/
async function unifyMember(
  prisma: PrismaClient,
  member: SharedTitleMember,
  row: UnifiedLookupRow | undefined,
  authority: UnifiedLookupRow,
  gameIds: number[],
  genreIds: Map<string, number>,
): Promise<void> {
  const authoritySlugs = new Set(
    authority.genres.split(",").filter(Boolean),
  );
  const memberSlugs = new Set(row?.genres.split(",").filter(Boolean) ?? []);
  const genresDiffer =
    authoritySlugs.size > 0 &&
    (authoritySlugs.size !== memberSlugs.size ||
      [...authoritySlugs].some((slug) => !memberSlugs.has(slug)));
  const playersDiffer =
    authority.players != null &&
    authority.players !== "" &&
    authority.players !== (row?.players ?? null);
  const releaseDateDiffer =
    authority.releaseDate != null &&
    authority.releaseDate !== (row?.releaseDate ?? null);
  const descriptionDiffer =
    authority.summary != null &&
    authority.summary !== "" &&
    authority.summary !== (row?.summary ?? null);
  const ratingDiffer =
    authority.rating != null &&
    authority.rating !== "" &&
    authority.rating !== (row?.rating ?? null);
  if (
    !genresDiffer &&
    !playersDiffer &&
    !releaseDateDiffer &&
    !descriptionDiffer &&
    !ratingDiffer
  ) {
    return;
  }

  await prisma.$transaction(async (tx) => {
    /**
     * The rows this pass works from were snapshotted before the first member was written, and a manual pick can land on this member mid-pass.
     * Manual edits always win (the same rule the fetch pipeline revalidates at write time), so the flag is re-read under the transaction.
    **/
    const current = await tx.genreLookup.findUnique({
      where: {
        platformSlug_normalizedName: {
          platformSlug: member.platformSlug,
          normalizedName: member.normalizedName,
        },
      },
      select: { manual: true },
    });
    if (current?.manual) return;
    if (genresDiffer && gameIds.length > 0) {
      await tx.gameGenre.deleteMany({ where: { gameId: { in: gameIds } } });
      const pairs = buildGenrePairs(gameIds, [...authoritySlugs], genreIds);
      for (let i = 0; i < pairs.length; i += WRITE_CHUNK) {
        await tx.gameGenre.createMany({
          data: pairs.slice(i, i + WRITE_CHUNK),
        });
      }
    }
    if (playersDiffer && gameIds.length > 0) {
      const players = Number(authority.players);
      if (Number.isFinite(players)) {
        await tx.game.updateMany({
          where: { id: { in: gameIds } },
          data: { maxPlayers: players },
        });
      }
    }
    if (releaseDateDiffer && gameIds.length > 0) {
      await tx.game.updateMany({
        where: { id: { in: gameIds } },
        data: { releaseDate: authority.releaseDate },
      });
    }
    if (descriptionDiffer && gameIds.length > 0) {
      await tx.game.updateMany({
        where: { id: { in: gameIds } },
        data: { description: authority.summary },
      });
    }
    if (ratingDiffer && gameIds.length > 0) {
      const rating = Math.round(Number(authority.rating));
      if (Number.isFinite(rating)) {
        await tx.game.updateMany({
          where: { id: { in: gameIds } },
          data: { rating },
        });
      }
    }
    await tx.genreLookup.upsert({
      where: {
        platformSlug_normalizedName: {
          platformSlug: member.platformSlug,
          normalizedName: member.normalizedName,
        },
      },
      /**
       * A rowless member inherits the authority's provenance wholesale - its tried-lists say who was asked for exactly this data.
      **/
      create: {
        platformSlug: member.platformSlug,
        normalizedName: member.normalizedName,
        genres: authority.genres,
        triedSources: authority.triedSources,
        players: authority.players,
        playersTriedSources: authority.playersTriedSources,
        releaseDate: authority.releaseDate,
        summary: authority.summary,
        summaryTriedSources: authority.summaryTriedSources,
        rating: authority.rating,
        ratingTriedSources: authority.ratingTriedSources,
        matcherVersion: MATCHER_VERSION,
      },
      update: {
        ...(genresDiffer ? { genres: authority.genres } : {}),
        ...(playersDiffer ? { players: authority.players } : {}),
        ...(releaseDateDiffer ? { releaseDate: authority.releaseDate } : {}),
        ...(descriptionDiffer ? { summary: authority.summary } : {}),
        ...(ratingDiffer ? { rating: authority.rating } : {}),
        timeoutSkips: 0,
        matcherVersion: MATCHER_VERSION,
      },
    });
  });
}
