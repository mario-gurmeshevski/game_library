/**
 * Region helpers for Redump naming conventions.
 *
 * Redump game names carry their region in the first parenthesised group, e.g.
 *   "Bio Hazard (Japan) (Rev 1)"            -> region "Japan"
 *   "Chrono Cross (USA, Canada) (Disc 1)"    -> region "USA, Canada"
 *   "Ace Combat 3 (Europe) (En,Fr,De,Es,It)" -> region "Europe"
 *
 * A raw region string can list several territories; we collapse it into a single bucket (regionGroup) for filtering,
 * with a fixed priority so combined regions like "Japan, Asia" land in the most distinctive bucket.
 *
 * FinalBurn Neo names carry no region at all; the region hides in rom names ("... (japan).pce") and descriptions ("... (Jpn, v2.6)") using abbreviated tokens.
 * Those tokens map to the same buckets, and findRegion() recovers a region from any of those texts when the Redump-style parse came up empty.
 * MAME-style description groups separate fields with spaces instead of commas ("... (900227 World)", "... (World 911106 Joystick)"),
 * so findRegion() also matches individual words once the comma-separated passes come up empty.
 *
 * MAME/TOSEC sets also tag territory or language with 3-letter codes ("El Mundo Perdido (Spa)", "Show do Milhao (Bra)")
 * or spelled-out language words inside version groups ("(ver.1.01, Spanish, CODERE, set 1)") - both are recognized so localized titles recover their region
 * (and with it the translation hint). Two-letter language codes ("En", "Fr", ...) stay unrecognized on purpose: Redump carries them as language lists ("(En,Fr,De,Es,It)"),
 * not regions, and treating them as regions would misfile those releases.
 * "English" is likewise absent: an English-language tag must never resolve to a region, and English titles need no translation hint anyway - a "(English / Spanish)"
 * group therefore lands on Spain, the half that can actually use one.
**/

export const REGION_GROUPS = ["USA", "Europe", "Japan", "Asia", "World", "Other"] as const;

export type RegionGroup = (typeof REGION_GROUPS)[number];

/**
 * Membership tests against this table use Object.hasOwn, never `in`: a plain object literal inherits "constructor"/"toString"/etc.,
 * and a paren group of prototype names would otherwise classify as a region.
**/
const TOKEN_GROUPS: Record<string, RegionGroup> = {
  usa: "USA",
  canada: "USA",
  us: "USA",
  japan: "Japan",
  jpn: "Japan",
  europe: "Europe",
  euro: "Europe",
  uk: "Europe",
  england: "Europe",
  scotland: "Europe",
  wales: "Europe",
  ireland: "Europe",
  france: "Europe",
  fra: "Europe",
  french: "Europe",
  germany: "Europe",
  ger: "Europe",
  german: "Europe",
  austria: "Europe",
  switzerland: "Europe",
  spain: "Europe",
  spa: "Europe",
  spanish: "Europe",
  portugal: "Europe",
  portuguese: "Europe",
  italy: "Europe",
  ita: "Europe",
  italian: "Europe",
  netherlands: "Europe",
  belgium: "Europe",
  luxembourg: "Europe",
  denmark: "Europe",
  sweden: "Europe",
  norway: "Europe",
  finland: "Europe",
  scandinavia: "Europe",
  iceland: "Europe",
  poland: "Europe",
  czech: "Europe",
  slovakia: "Europe",
  hungary: "Europe",
  romania: "Europe",
  bulgaria: "Europe",
  greece: "Europe",
  turkey: "Europe",
  ukraine: "Europe",
  russia: "Europe",
  rus: "Europe",
  russian: "Europe",
  dutch: "Europe",
  polish: "Europe",
  estonia: "Europe",
  latvia: "Europe",
  lithuania: "Europe",
  croatia: "Europe",
  slovenia: "Europe",
  serbia: "Europe",
  "bosnia and herzegovina": "Europe",
  albania: "Europe",
  macedonia: "Europe",
  moldova: "Europe",
  belarus: "Europe",
  asia: "Asia",
  as: "Asia",
  china: "Asia",
  chi: "Asia",
  chinese: "Asia",
  "hong kong": "Asia",
  hk: "Asia",
  taiwan: "Asia",
  tw: "Asia",
  korea: "Asia",
  kor: "Asia",
  kr: "Asia",
  korean: "Asia",
  japanese: "Japan",
  singapore: "Asia",
  thailand: "Asia",
  indonesia: "Asia",
  malaysia: "Asia",
  philippines: "Asia",
  vietnam: "Asia",
  india: "Asia",
  israel: "Asia",
  "united arab emirates": "Asia",
  "saudi arabia": "Asia",
  pakistan: "Asia",
  world: "World",
  australia: "Other",
  aus: "Other",
  "new zealand": "Other",
  "latin america": "Other",
  brazil: "Other",
  br: "Other",
  bra: "Other",
  argentina: "Other",
  chile: "Other",
  mexico: "Other",
  colombia: "Other",
  peru: "Other",
  venezuela: "Other",
  uruguay: "Other",
  "south africa": "Other",
  nigeria: "Other",
  kenya: "Other",
  egypt: "Other",
};

// Combined regions resolve to the most distinctive bucket listed first.
const GROUP_PRIORITY: RegionGroup[] = ["Japan", "USA", "Europe", "Asia", "World", "Other"];

// Returns the content of every parenthesised group in a Redump name.
export function splitParentheses(name: string): string[] {
  const out: string[] = [];
  const re = /\(([^()]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(name)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

// True when every comma-separated token is a recognized region name.
export function isKnownRegion(value: string): boolean {
  const tokens = value
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => Object.hasOwn(TOKEN_GROUPS, token));
}

// Maps a raw region string like "USA, Canada" to a single filter bucket.
export function regionGroupFor(region: string): RegionGroup {
  const groups = new Set<RegionGroup>();
  for (const token of region.split(",")) {
    const key = token.trim().toLowerCase();
    if (!key) continue;
    groups.add(TOKEN_GROUPS[key] ?? "Other");
  }
  if (groups.size === 0) return "Other";
  return GROUP_PRIORITY.find((g) => groups.has(g)) ?? "Other";
}

/**
 * Display spelling per token, e.g. "jpn" -> "Japan"; others fall back to capitalizing.
 * Multi-word phrases need entries too: the fallback only capitalizes the first character ("new zealand" -> "New zealand").
**/
const CANONICAL_REGION: Record<string, string> = {
  usa: "USA",
  us: "USA",
  japan: "Japan",
  jpn: "Japan",
  europe: "Europe",
  euro: "Europe",
  uk: "UK",
  "bosnia and herzegovina": "Bosnia and Herzegovina",
  world: "World",
  asia: "Asia",
  as: "Asia",
  china: "China",
  "hong kong": "Hong Kong",
  hk: "Hong Kong",
  taiwan: "Taiwan",
  tw: "Taiwan",
  korea: "Korea",
  kor: "Korea",
  kr: "Korea",
  "saudi arabia": "Saudi Arabia",
  canada: "Canada",
  australia: "Australia",
  aus: "Australia",
  "new zealand": "New Zealand",
  "latin america": "Latin America",
  "south africa": "South Africa",
  brazil: "Brazil",
  br: "Brazil",
  bra: "Brazil",
  spa: "Spain",
  spanish: "Spain",
  fra: "France",
  french: "France",
  ger: "Germany",
  german: "Germany",
  ita: "Italy",
  italian: "Italy",
  portuguese: "Portugal",
  dutch: "Netherlands",
  chi: "China",
  chinese: "China",
  japanese: "Japan",
  korean: "Korea",
  rus: "Russia",
  russian: "Russia",
  polish: "Poland",
};

function canonicalRegion(token: string): string {
  return CANONICAL_REGION[token] ?? token.charAt(0).toUpperCase() + token.slice(1);
}

/**
 * Canonical display form of a known region string: "Spa" -> "Spain", "USA, Canada" stays "USA, Canada".
 * The canonical names are what LANGUAGE_REGIONS (matching/translation.ts) keys on,
 * so every stored region goes through here - a raw "(Spa)" first group must land as "Spain" or the title loses its translation hint.
**/
export function canonicalRegionList(region: string): string {
  return region
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)
    .map(canonicalRegion)
    .join(", ");
}

interface RegionMatch {
  region: string;
  regionGroup: RegionGroup;
}

/**
 * Recover a region from arbitrary texts (FBNeo descriptions and rom names) when the Redump-style name parse found none.
 * Scans every parenthesised group of every text in three passes: a group wins outright when all its comma tokens are regions ("(japan, europe)"),
 * otherwise the first lone region token wins ("(Jpn, v2.6, OMV)"). MAME-style groups carry no commas, so a final pass matches individual words and short phrases inside the
 * leftover groups ("(900227 World)", "(Hong Kong 9110)"). Returns null when nothing looks like a region.
**/
export function findRegion(...texts: string[]): RegionMatch | null {
  const partialGroups: string[][] = [];
  for (const text of texts) {
    for (const group of splitParentheses(text)) {
      const tokens = group
        .split(",")
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean);
      if (tokens.length === 0) continue;
      if (tokens.every((token) => Object.hasOwn(TOKEN_GROUPS, token))) {
        return { region: tokens.map(canonicalRegion).join(", "), regionGroup: regionGroupFor(tokens.join(",")) };
      }
      partialGroups.push(tokens);
    }
  }
  for (const tokens of partialGroups) {
    const token = tokens.find((t) => Object.hasOwn(TOKEN_GROUPS, t));
    if (token) return { region: canonicalRegion(token), regionGroup: TOKEN_GROUPS[token] };
  }
  for (const tokens of partialGroups) {
    for (const token of tokens) {
      const word = findRegionWord(token);
      if (word) return { region: canonicalRegion(word), regionGroup: TOKEN_GROUPS[word] };
    }
  }
  return null;
}

/**
 * Two-letter tokens mean too many things to match as one word among others ("US Gold" the publisher is British). 
 * They still count when the group is clearly an FBNeo/MAME set description rather than a name - see below.
**/
const AMBIGUOUS_WORDS = new Set(["us", "as", "br", "hk", "tw", "kr"]);
/**
 * "US set 1" and "bootleg of US set" describe a regional set, but "US Gold" in a TOSEC publisher group is a company name: 
 * an ambiguous token only counts when the surrounding group also carries a set/version marker or a date.
 * Digits never survive the word split, so test the raw token too.
**/
const SET_MARKERS = new Set([
  "set",
  "sets",
  "rev",
  "revision",
  "ver",
  "version",
  "edition",
  "pcb",
  "proto",
  "prototype",
]);

function looksLikeSetGroup(token: string, words: string[]): boolean {
  return /\d/.test(token) || words.some((w) => SET_MARKERS.has(w));
}

// First region word or short phrase ("hong kong", "united arab emirates") inside a comma token, longest phrases first at each position.
function findRegionWord(token: string): string | null {
  const words = token.split(/[^a-z]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    for (const len of [3, 2, 1]) {
      if (i + len > words.length) continue;
      const phrase = words.slice(i, i + len).join(" ");
      if (Object.hasOwn(TOKEN_GROUPS, phrase)) {
        if (len === 1 && AMBIGUOUS_WORDS.has(phrase) && !looksLikeSetGroup(token, words)) continue;
        return phrase;
      }
    }
  }
  return null;
}

interface ParsedName {
  // Raw region segment, e.g. "USA, Canada" - null when the name has no region.
  region: string | null;
  regionGroup: RegionGroup;
  // Disc number for multi-disc releases, e.g. "(Disc 2)" -> 2; null when absent.
  discNumber: number | null;
}

export function discNumberOf(name: string): number | null {
  const match = name.match(/\((?:Disc|Disk)\s*(\d+)\)/i);
  return match ? parseInt(match[1], 10) : null;
}

/**
 * A bare four-digit group as a release year, when it is a plausible one. TOSEC packs the year as the first name group ("Title (1996)(Publisher)(US)")
 * and Redump-style groups never carry one, so the only competing shapes are MAME-style serial groups ("(900227 World)") whose digits fail the exact-four test,
 * and placeholder years ("19??", "0") that fail the range check.
**/
export function plausibleYear(text: string): number | null {
  if (!/^\d{4}$/.test(text)) return null;
  const year = Number(text);
  // Video games predate 1950 only in joke dats; a year past the near future is a serial or id misread.
  return year >= 1950 && year <= 2035 ? year : null;
}

export function yearFromName(name: string): number | null {
  for (const group of splitParentheses(name)) {
    const year = plausibleYear(group);
    if (year != null) return year;
  }
  return null;
}

export function parseName(name: string): ParsedName {
  const parens = splitParentheses(name);
  const region = parens.length > 0 ? parens[0] : null;
  return {
    region,
    regionGroup: region ? regionGroupFor(region) : "Other",
    discNumber: discNumberOf(name),
  };
}
