import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { invalidateBulkMatchIndex } from "@/lib/matching/bulkMatch";
import { normalizeTitle, datName } from "@/lib/matching/gamename";
import { isGenreSlug } from "@/lib/genres/genres";
import { GAME_SELECT, gameDto } from "@/lib/gameDto";
import { resolveCredentials } from "@/lib/settings";
import {
  PC_PLATFORM_NAME,
  PC_SLUG,
  REGION_FILTER_GROUPS,
  STOREFRONTS,
  isStorefront,
} from "@/lib/pc";
import { isStatus, STATUSES, type GameDTO } from "@/lib/types";

const SORT_KEYS = new Set([
  "name",
  "sizeBytes",
  "status",
  "updatedAt",
  "platform",
  "releaseDate",
  "rating",
]);

// Same clamp as bulk-match's titles: keeps an absurdly long query from driving a LIKE scan across the whole table.
const MAX_QUERY_LENGTH = 200;

export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;

  const q = sp.get("q")?.trim().slice(0, MAX_QUERY_LENGTH);
  const platform = sp.get("platform");
  const region = sp.get("region");
  const category = sp.get("category");
  const genre = sp.get("genre");
  const status = sp.get("status");
  const players = sp.get("players");
  const sort = sp.get("sort") ?? "name";
  const order = sp.get("order") === "desc" ? "desc" : "asc";
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const pageSize = Math.min(
    200,
    Math.max(1, Number.parseInt(sp.get("pageSize") ?? "100", 10) || 100),
  );

  // Enum-ish filters validate loudly (400) instead of silently matching nothing. category stays free-form - its vocabulary comes from the datfiles.
  if (status != null && status !== "all" && !isStatus(status)) {
    return NextResponse.json(
      { error: `status must be one of: all, ${STATUSES.join(", ")}` },
      { status: 400 },
    );
  }
  // Region values cover the real region groups plus the PC storefronts (src/lib/pc.ts), which live in regionGroup on manually added games.
  if (
    region != null &&
    region !== "all" &&
    !REGION_FILTER_GROUPS.includes(region)
  ) {
    return NextResponse.json(
      { error: `region must be one of: all, ${REGION_FILTER_GROUPS.join(", ")}` },
      { status: 400 },
    );
  }
  if (
    genre != null &&
    genre !== "all" &&
    genre !== "none" &&
    !isGenreSlug(genre)
  ) {
    return NextResponse.json(
      { error: "genre must be all, none, or a known genre slug" },
      { status: 400 },
    );
  }
  if (players != null && players !== "all" && players !== "1") {
    return NextResponse.json(
      { error: "players must be all or 1" },
      { status: 400 },
    );
  }

  /**
   * Display names file the leading article first ("The $1,000,000 Pyramid (USA)") while storage keeps dat order ("$1,000,000 Pyramid, The (USA)"),
   * so a query typed against what the user sees also runs against its dat-filed variant.
   * Partial queries cut off mid-title can still miss - "the $1,000,000"  has no dat-order substring in the stored name - substring semantics, not a tokenized search.
  **/
  const nameFilters: Prisma.GameWhereInput[] = [];
  if (q) {
    nameFilters.push({ name: { contains: q } });
    const datOrdered = datName(q);
    if (datOrdered !== q) nameFilters.push({ name: { contains: datOrdered } });
  }

  const where = {
    ...(nameFilters.length > 0 ? { OR: nameFilters } : {}),
    ...(platform && platform !== "all" ? { platform: { slug: platform } } : {}),
    ...(region && region !== "all" ? { regionGroup: region } : {}),
    ...(category && category !== "all" ? { category } : {}),
    // genre=none surfaces games with no tags so they can be assigned by hand.
    ...(genre === "none" ? { gameGenre: { none: {} } } : {}),
    ...(genre && genre !== "all" && genre !== "none"
      ? { gameGenre: { some: { genre: { slug: genre } } } }
      : {}),
    ...(status && status !== "all" ? { status } : {}),
    // players=1 keeps games playable with 2+ controllers; unknowns excluded.
    ...(players === "1" ? { maxPlayers: { gte: 2 } } : {}),
  };

  const sortKey = SORT_KEYS.has(sort) ? sort : "name";

  /**
   * Unknown release dates sort last in both directions; everything else would put NULLs first on "oldest".
   * Unrated games likewise sort last on "rating" in both directions - "no score yet" is not the worst score.
  **/
  const orderBy: Prisma.GameOrderByWithRelationInput[] =
    sortKey === "platform"
      ? [{ platform: { name: order } }, { name: "asc" }]
      : sortKey === "releaseDate"
        ? [{ releaseDate: { sort: order, nulls: "last" } }, { id: "asc" }]
        : sortKey === "rating"
          ? [{ rating: { sort: order, nulls: "last" } }, { id: "asc" }]
          : [{ [sortKey]: order }, { id: "asc" }];

  const [total, games] = await prisma.$transaction([
    prisma.game.count({ where }),
    prisma.game.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: GAME_SELECT,
    }),
  ]);

  /**
   * English-name display is server-gated (Settings → Preferences): rows carry englishName only when the toggle is on, so the client needs no flag of its own.
   * One indexed IN query per page, keyed by the titles' normalized names; "" sentinels (already English) never surface.
  **/
  const { SHOW_ENGLISH_NAME } = await resolveCredentials(["SHOW_ENGLISH_NAME"]);
  let englishNames: Map<string, string> | null = null;
  if (SHOW_ENGLISH_NAME === "true") {
    const keys = [...new Set(games.map((g) => normalizeTitle(g.name)).filter(Boolean))];
    const rows = keys.length
      ? await prisma.translatedTitle.findMany({
        where: { normalizedName: { in: keys } },
        select: { normalizedName: true, englishName: true },
      })
      : [];
    englishNames = new Map(
      rows
        .filter((r) => r.englishName && r.englishName !== r.normalizedName)
        .map((r) => [r.normalizedName, r.englishName as string]),
    );
  }

  const dto: GameDTO[] = games.map((g) => {
    const game = gameDto(g);
    const englishName = englishNames?.get(normalizeTitle(g.name));
    return englishName ? { ...game, englishName } : game;
  });

  return NextResponse.json({ total, page, pageSize, games: dto });
}

// Manual game names have no dat-length tradition to honor; the cap only stops a pasted novel from landing in a single row.
const MAX_GAME_NAME_LENGTH = 300;

/**
 * Manually add one game to the dat-less PC platform (created on first use) - the only safe home for hand-entered games,
 * since dat re-imports wipe and re-insert every game of their platform. See src/lib/pc.ts for the storefront-as-region convention.
**/
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { name, storefront, status } = (body ?? {}) as {
    name?: unknown;
    storefront?: unknown;
    status?: unknown;
  };

  if (typeof name !== "string" || name.trim().length === 0) {
    return NextResponse.json(
      { error: "name is required" },
      { status: 400 },
    );
  }
  const trimmed = name.trim().slice(0, MAX_GAME_NAME_LENGTH);
  if (storefront != null && !isStorefront(storefront)) {
    return NextResponse.json(
      { error: `storefront must be one of: ${STOREFRONTS.join(", ")}` },
      { status: 400 },
    );
  }
  // Games you add by hand are games you own; "want" is a pick away.
  const initialStatus = status == null ? "have" : status;
  if (!isStatus(initialStatus)) {
    return NextResponse.json(
      { error: `status must be one of: ${STATUSES.join(", ")}` },
      { status: 400 },
    );
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const platform = await tx.platform.upsert({
        where: { slug: PC_SLUG },
        create: { slug: PC_SLUG, name: PC_PLATFORM_NAME },
        update: {},
      });
      const game = await tx.game.create({
        data: {
          name: trimmed,
          normalizedName: normalizeTitle(trimmed),
          category: "Games",
          region: storefront ?? null,
          regionGroup: storefront ?? "Other",
          status: initialStatus,
          platformId: platform.id,
        },
        select: GAME_SELECT,
      });
      await tx.platform.update({
        where: { id: platform.id },
        data: { gameCount: { increment: 1 } },
      });
      return game;
    });

    // The bulk-match title index is name-keyed; new rows must be findable.
    invalidateBulkMatchIndex();

    return NextResponse.json(gameDto(created), { status: 201 });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2002") {
      return NextResponse.json(
        { error: `"${trimmed}" is already in the PC library` },
        { status: 409 },
      );
    }
    throw err;
  }
}
