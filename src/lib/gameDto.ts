/**
 * The Game select + DTO serializer behind every /api/games response (list, single-game PATCH, manual add).
 * One copy by design: a new Game column added to only one route's copy would silently drop the field from the client's GameDTO (src/lib/types.ts) on the other routes.
**/

import type { Prisma } from "../generated/prisma/client";
import { sortGenreSlugs } from "./genres/genres";
import type { RegionGroup } from "./matching/region";
import type { Storefront } from "./pc";
import type { GameDTO, Status } from "./types";

export const GAME_SELECT = {
  id: true,
  name: true,
  category: true,
  region: true,
  regionGroup: true,
  sizeBytes: true,
  discNumber: true,
  status: true,
  maxPlayers: true,
  releaseDate: true,
  description: true,
  rating: true,
  platform: { select: { slug: true, name: true } },
  gameGenre: { select: { genre: { select: { slug: true } } } },
} satisfies Prisma.GameSelect;

type GameRow = Prisma.GameGetPayload<{ select: typeof GAME_SELECT }>;

// Prisma hands status/regionGroup back as plain strings (the columns carry no enum) and sizeBytes as BigInt; the DTO contract wants the narrow types and a JSON-safe number.
export function gameDto(row: GameRow): GameDTO {
  const { gameGenre, ...game } = row;
  return {
    ...game,
    status: game.status as Status,
    regionGroup: game.regionGroup as RegionGroup | Storefront,
    sizeBytes: game.sizeBytes == null ? null : Number(game.sizeBytes),
    genres: sortGenreSlugs(gameGenre.map((j) => j.genre.slug)),
  };
}
