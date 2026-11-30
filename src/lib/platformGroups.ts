import type { PlatformMeta } from "./types";

interface PlatformGroup {
  label: string;
  platforms: PlatformMeta[];
}

/**
 * Keyword matchers against the platform slug/name. Order matters only for determinism - each platform joins the first group that matches. 
 * Keywords containing separators (e.g. "sg-1000") match as substrings; bare words (e.g. "nes") match whole tokens only, so "nes" doesn't hit "genesis".
 **/
const GROUPS: { label: string; keywords: string[] }[] = [
  {
    label: "Nintendo",
    keywords: [
      "nintendo",
      "nes",
      "famicom",
      "snes",
      "n64",
      "gamecube",
      "wii",
      "switch",
      "game-boy",
      "gameboy",
      "virtual-boy",
      "nds",
      "3ds",
    ],
  },
  {
    label: "Sega",
    keywords: [
      "sega",
      "megadrive",
      "mega-drive",
      "genesis",
      "master-system",
      "dreamcast",
      "saturn",
      "game-gear",
      "sg-1000",
    ],
  },
  {
    label: "Sony PlayStation",
    keywords: [
      "sony",
      "playstation",
      "psx",
      "ps2",
      "ps3",
      "ps4",
      "ps5",
      "psp",
      "vita",
    ],
  },
  { label: "Microsoft Xbox", keywords: ["xbox", "microsoft"] },
  { label: "SNK", keywords: ["neo-geo", "neogeo", "ngp", "snk"] },
  {
    label: "NEC",
    keywords: [
      "nec",
      "turbografx",
      "turbo-grafx",
      "pc-engine",
      "pcengine",
      "suprgrafx",
      "supergrafx",
    ],
  },
  { label: "Atari", keywords: ["atari", "jaguar", "lynx", "7800", "2600"] },
  { label: "Panasonic 3DO", keywords: ["panasonic", "3do"] },
  { label: "Bandai", keywords: ["bandai", "wonderswan"] },
  { label: "Commodore", keywords: ["commodore", "amiga", "c64"] },
  { label: "Arcade", keywords: ["arcade", "fbneo", "finalburn", "mame"] },
  {
    label: "Computers",
    // "pc" is the manually created PC platform (src/lib/pc.ts); PC-FX and PC Engine stay in NEC because that group matches their tokens first.
    keywords: ["msx", "ms-dos", "dos", "windows", "apple", "macintosh", "pc"],
  },
];

function matches(
  haystack: string,
  tokens: Set<string>,
  keyword: string,
): boolean {
  if (/[^a-z0-9]/.test(keyword)) return haystack.includes(keyword);
  return tokens.has(keyword);
}

function matchGroup(platform: PlatformMeta): string | null {
  const slug = platform.slug.toLowerCase();
  const name = platform.name.toLowerCase();
  const tokens = new Set(`${slug} ${name}`.split(/[^a-z0-9]+/));
  for (const group of GROUPS) {
    for (const keyword of group.keywords) {
      if (matches(slug, tokens, keyword) || matches(name, tokens, keyword))
        return group.label;
    }
  }
  return null;
}

/**
 * Group platforms by manufacturer for display. Matched groups come first (largest first, then alphabetical); 
 * "Other" (unmatched platforms) always last. Platforms within a group are alphabetical by name.
 **/
export function groupPlatforms(platforms: PlatformMeta[]): PlatformGroup[] {
  const buckets = new Map<string, PlatformMeta[]>();
  for (const platform of platforms) {
    const label = matchGroup(platform) ?? "Other";
    const bucket = buckets.get(label);
    if (bucket) bucket.push(platform);
    else buckets.set(label, [platform]);
  }

  const groups = [...buckets.entries()].map(([label, list]) => ({
    label,
    platforms: [...list].sort((a, b) => a.name.localeCompare(b.name)),
  }));

  const matched = groups
    .filter((g) => g.label !== "Other")
    .sort(
      (a, b) =>
        b.platforms.length - a.platforms.length ||
        a.label.localeCompare(b.label),
    );
  const other = groups.filter((g) => g.label === "Other");
  return [...matched, ...other];
}
