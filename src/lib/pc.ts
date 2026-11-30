import { REGION_GROUPS } from "./matching/region";

/**
 * Manually added PC games (Steam, Epic, GOG, …) have no datfiles - Redump covers no storefronts - so they live on their own dat-less "PC" platform,
 * created on demand by the add-game endpoints. That platform must never gain a datfile: importDatfile deletes every game of its platform before re-inserting the dat's entries,
 * which would wipe everything added by hand (the /api/platforms upload guard rejects such a collision).
 *
 * The storefront is stored in the game's region fields: `region` holds the store name and `regionGroup` mirrors it,
 * so the existing Region filter can slice the PC platform by store. Region parsing (src/lib/matching/region.ts) never sees these values - only the filter vocabulary widens.
 **/
export const PC_SLUG = "pc";
export const PC_PLATFORM_NAME = "PC";

export const STOREFRONTS = [
  "Steam",
  "Epic Games",
  "GOG",
  "Xbox",
  "EA App",
  "Ubisoft Connect",
  "Battle.net",
  "Itch.io",
] as const;

export type Storefront = (typeof STOREFRONTS)[number];

export function isStorefront(value: unknown): value is Storefront {
  return (
    typeof value === "string" &&
    (STOREFRONTS as readonly string[]).includes(value)
  );
}

// Region filter vocabulary: real regions first, PC storefronts last.
export const REGION_FILTER_GROUPS: readonly string[] = [
  ...REGION_GROUPS,
  ...STOREFRONTS,
];
