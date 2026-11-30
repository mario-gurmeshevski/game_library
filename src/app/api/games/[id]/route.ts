import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { invalidateBulkMatchIndex } from "@/lib/matching/bulkMatch";
import { GAME_SELECT, gameDto } from "@/lib/gameDto";
import {
  igdbMaxPlayers,
  igdbPlatformIdFor,
  igdbRating,
  igdbReleaseDate,
  igdbSummary,
  isIgdbConfigured,
  searchIgdbGame,
} from "@/lib/providers/igdb";
import { ensureGenreRows, isGenreSlug } from "@/lib/genres/genres";
import { propagateManualTags } from "@/lib/genres/titleSharing";
import { normalizeTitle, titleSearchVariants } from "@/lib/matching/gamename";
import { ensureTranslation } from "@/lib/matching/translation";
import { isStatus, STATUSES } from "@/lib/types";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const gameId = Number.parseInt(id, 10);
  if (!Number.isInteger(gameId)) {
    return NextResponse.json({ error: "Invalid game id" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { status, genres, description } = (body ?? {}) as {
    status?: unknown;
    genres?: unknown;
    description?: unknown;
  };
  const hasStatus = status != null;
  const hasGenres = genres != null;
  // `description` only ever appears as null - the field is provider-owned, and null means "clear and re-fetch" (wrong-match repair).
  const clearsDescription = description === null;

  if (description !== undefined && !clearsDescription) {
    return NextResponse.json(
      { error: "description can only be cleared (null), not set to a value" },
      { status: 400 },
    );
  }
  if (clearsDescription && (hasStatus || hasGenres)) {
    return NextResponse.json(
      { error: "description: null cannot be combined with status or genres" },
      { status: 400 },
    );
  }
  if (!hasStatus && !hasGenres && !clearsDescription) {
    return NextResponse.json(
      { error: "Provide status and/or genres" },
      { status: 400 },
    );
  }
  if (hasStatus && !isStatus(status)) {
    return NextResponse.json(
      { error: `status must be one of: ${STATUSES.join(", ")}` },
      { status: 400 },
    );
  }
  if (hasGenres) {
    if (!Array.isArray(genres) || !genres.every(isGenreSlug)) {
      // An empty array is valid - it clears the game's tags.
      return NextResponse.json(
        { error: "genres must be an array of known genre slugs" },
        { status: 400 },
      );
    }
  }

  /**
   * Description repair: a wrong IGDB match poisons the description (and often players/release date) of every same-title variant at once,
   * so null means "clear the provider-fetched fields for this title, then immediately re-query IGDB" - one click instead of waiting for the bulk job.
   * Genre tags are never touched: manual picks win.
   * The re-query is best-effort - on failure the cleared state stands (the title is pending again, so the next genre fetch retries it) and the reason comes back as `refetchError`.
  **/
  if (clearsDescription) {
    try {
      const target = await prisma.game.findUniqueOrThrow({
        where: { id: gameId },
        select: {
          name: true,
          normalizedName: true,
          region: true,
          platformId: true,
          platform: { select: { slug: true, igdbId: true } },
        },
      });
      const normalizedName = target.normalizedName || normalizeTitle(target.name);
      // Includes the clicked game: it matches its own platform + normalized title.
      const writtenIds = (
        await prisma.game.findMany({
          where: { platformId: target.platformId, normalizedName },
          select: { id: true },
        })
      ).map((g) => g.id);

      await prisma.$transaction([
        prisma.game.updateMany({
          where: { id: { in: writtenIds } },
          data: { description: null, rating: null },
        }),
        prisma.genreLookup.upsert({
          where: {
            platformSlug_normalizedName: {
              platformSlug: target.platform.slug,
              normalizedName,
            },
          },
          create: { platformSlug: target.platform.slug, normalizedName },
          // Null re-opens the summary and rating needs so the bulk job would retry too; the sync re-query below usually settles them first.
          update: { summary: null, rating: null },
        }),
      ]);

      let refetchError: string | undefined;
      if (await isIgdbConfigured()) {
        try {
          // Live catalog id first - the static map drifts and misses several consoles; null degrades to an unconstrained search.
          const igdbPlatformId = target.platform.igdbId ?? igdbPlatformIdFor(target.platform.slug);
          let match = await searchIgdbGame(normalizedName, igdbPlatformId);
          if (!match) {
            /**
             * Localized titles catalog under their English name: retry the cached (or freshly translated, matching/translation.ts)
             * English title's variants before giving up - the same original-first/English-retry order the bulk pipeline searches in.
            **/
            const englishName = await ensureTranslation(
              prisma,
              normalizedName,
              target.region,
            );
            if (englishName) {
              for (const variant of titleSearchVariants(englishName)) {
                match = await searchIgdbGame(variant, igdbPlatformId);
                if (match) break;
              }
            }
          }
          const summary = match ? igdbSummary(match) : null;
          const players = match ? igdbMaxPlayers(match) : null;
          const releaseDate = match ? igdbReleaseDate(match) : null;
          const rating = match ? igdbRating(match) : null;
          // Fresh provider values replace the poisoned ones on every variant; fields the match didn't report stay as cleared/previous.
          await prisma.game.updateMany({
            where: { id: { in: writtenIds } },
            data: {
              ...(summary != null ? { description: summary } : {}),
              ...(players != null ? { maxPlayers: players } : {}),
              ...(releaseDate != null ? { releaseDate } : {}),
              ...(rating != null ? { rating } : {}),
            },
          });
          await prisma.genreLookup.upsert({
            where: {
              platformSlug_normalizedName: {
                platformSlug: target.platform.slug,
                normalizedName,
              },
            },
            create: {
              platformSlug: target.platform.slug,
              normalizedName,
              summary: summary ?? "",
            },
            update: {
              // "" marks "asked, none available" so the title doesn't re-open on every scan; no match at all settles the same way.
              summary: summary ?? "",
              ...(players != null ? { players: String(players) } : {}),
              ...(releaseDate != null ? { releaseDate } : {}),
              ...(rating != null ? { rating: String(rating) } : {}),
            },
          });
        } catch (err) {
          console.error(
            `Description refetch failed for ${target.platform.slug}/${normalizedName}:`,
            err,
          );
          refetchError =
            err instanceof Error ? err.message : "IGDB lookup failed";
        }
      }

      const result = await prisma.game.findUniqueOrThrow({
        where: { id: gameId },
        select: GAME_SELECT,
      });
      return NextResponse.json({
        ...gameDto(result),
        updatedGameIds: writtenIds,
        ...(refetchError ? { refetchError } : {}),
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "P2025") {
        return NextResponse.json({ error: "Game not found" }, { status: 404 });
      }
      throw err;
    }
  }

  try {
    const uniqueSlugs = [...new Set(genres as string[])];
    const { result, updatedGameIds } = await prisma.$transaction(async (tx) => {
      /**
       * Manual tags land on every same-name game on the platform: regional variants ("Game (USA)", "Game (Europe)") share one normalized title
       * (persisted on the row by the import pipeline), so tagging one tags them all via one indexed equality. The pick then also spreads through the title's sharing group
       * localized variants on this platform and the game's console copies elsewhere - so one hand-pick covers the game everywhere the fetch pipeline would have shared it.
      **/
      let writtenIds = [gameId];
      if (hasGenres) {
        await ensureGenreRows(tx);
        const target = await tx.game.findUniqueOrThrow({
          where: { id: gameId },
          select: {
            name: true,
            normalizedName: true,
            platformId: true,
            platform: { select: { slug: true } },
          },
        });
        /**
         * Same derivation as the repair path above and every other write site: prefer the persisted
         * column so the sibling query and cache key stay on the normalization the rows were imported with.
        **/
        const normalizedName = target.normalizedName || normalizeTitle(target.name);
        const siblings = await tx.game.findMany({
          where: {
            platformId: target.platformId,
            normalizedName,
            id: { not: gameId },
          },
          select: { id: true },
        });
        writtenIds = [gameId, ...siblings.map((g) => g.id)];
        const genreIds = (
          await tx.genre.findMany({
            where: { slug: { in: uniqueSlugs } },
            select: { id: true },
          })
        ).map((genre) => genre.id);

        // One statement per write instead of one pair per game: every written id receives the same tag set, so they batch into a single deleteMany + createMany.

        await tx.gameGenre.deleteMany({ where: { gameId: { in: writtenIds } } });
        if (genreIds.length > 0) {
          await tx.gameGenre.createMany({
            data: writtenIds.flatMap((gameId) =>
              genreIds.map((genreId) => ({ gameId, genreId })),
            ),
          });
        }
        if (uniqueSlugs.length > 0) {
          /**
           * Cache the manual pick so a dat re-import restores it and the automatic backfill skips the title.
           * `manual: true` also shields the row from the full recheck's re-verification - hand-picked tags always win.
           * manualSource stays null: this row is the platform's own pick, not a propagation, so no other platform's clear may ever revert it (see titleSharing.propagateManualTags).
          **/
          await tx.genreLookup.upsert({
            where: {
              platformSlug_normalizedName: {
                platformSlug: target.platform.slug,
                normalizedName,
              },
            },
            create: {
              platformSlug: target.platform.slug,
              normalizedName,
              genres: uniqueSlugs.join(","),
              manual: true,
            },
            update: {
              genres: uniqueSlugs.join(","),
              manual: true,
              manualSource: null,
            },
          });
        } else {
          // Manual clear drops the cached lookup too - otherwise the next dat re-import would resurrect exactly the tags being removed.
          await tx.genreLookup.deleteMany({
            where: { platformSlug: target.platform.slug, normalizedName },
          });
        }
        /**
         * The same pick (or clear) spreads through the sharing group: localized variants of the title on this platform and its console copies elsewhere,
         * each shielded with the manual flag; handheld copies and platforms carrying their own hand-pick are left alone (titleSharing.propagateManualTags).
        **/
        const sharedIds = await propagateManualTags(
          tx,
          { platformSlug: target.platform.slug, normalizedName },
          uniqueSlugs,
        );
        writtenIds = [...writtenIds, ...sharedIds];
      }

      // The status write returns the row with the response select attached, so those paths skip a separate re-read; a genres-only patch writes no Game row and still fetches explicitly.

      const result = hasStatus
        ? await tx.game.update({
          where: { id: gameId },
          data: { status },
          select: GAME_SELECT,
        })
        : await tx.game.findUniqueOrThrow({
          where: { id: gameId },
          select: GAME_SELECT,
        });
      return { result, updatedGameIds: writtenIds };
    });

    return NextResponse.json({
      ...gameDto(result),
      updatedGameIds,
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2025") {
      return NextResponse.json({ error: "Game not found" }, { status: 404 });
    }
    throw err;
  }
}

/**
 * Delete a manually added game. Dat-backed platforms are refused: their rows belong to the datfile,
 * and the next re-import would resurrect a deleted entry anyway - only dat-less platforms (the PC platform, whose rows have no dat to fall back on) may lose rows by hand.
**/
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const gameId = Number.parseInt(id, 10);
  if (!Number.isInteger(gameId)) {
    return NextResponse.json({ error: "Invalid game id" }, { status: 400 });
  }

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const game = await tx.game.findUnique({
        where: { id: gameId },
        select: { platform: { select: { slug: true, datVersion: true } } },
      });
      if (game == null) return "missing" as const;
      if (game.platform.datVersion != null) return "dat-backed" as const;
      // Delete children explicitly, like the importer does - see the comment on the deleteMany pair in platformImport.ts.
      await tx.gameGenre.deleteMany({ where: { gameId } });
      await tx.game.delete({ where: { id: gameId } });
      await tx.platform.update({
        where: { slug: game.platform.slug },
        data: { gameCount: { decrement: 1 } },
      });
      return "deleted" as const;
    });

    if (outcome === "missing") {
      return NextResponse.json({ error: "Game not found" }, { status: 404 });
    }
    if (outcome === "dat-backed") {
      return NextResponse.json(
        {
          error:
            "Only manually added games (PC platform) can be deleted - datfile imports own the rest",
        },
        { status: 400 },
      );
    }

    // The bulk-match title index is name-keyed; the row must stop matching.
    invalidateBulkMatchIndex();
    return NextResponse.json({ ok: true });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2025") {
      return NextResponse.json({ error: "Game not found" }, { status: 404 });
    }
    throw err;
  }
}
