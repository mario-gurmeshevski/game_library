/**
 * Dat-context scoring for ScreenScraper candidates.
 *
 * Title tokens alone cannot tell same-named games apart once the exact title is absent from the candidate list - and the dat entry itself carries facts the candidates also report:
 * FBNeo/MAME state a release year and manufacturer per entry, TOSEC packs the year into the name, and every ScreenScraper candidate reports its community-entered dates
 * and publisher/developer. A candidate whose date contradicts the dat by more than regional release drift is a different game;
 * a matching manufacturer is strong evidence for the right one among equal titles.
 *
 * Pure functions over response shapes - no settings, credentials or network imports - so the selection rules stay testable in isolation (screenscraper.ts owns the HTTP plumbing).
**/

export interface SsLocalizedFact {
  langue?: string;
  region?: string;
  text?: string;
}

// The candidate fields the scoring rules read. ScreenScraper's game objects satisfy this structurally (SsGameRaw in screenscraper.ts), so no adapter layer is needed.
export interface SsCandidateFacts {
  dates?: { region?: string; text?: string }[];
  // Publisher ("editeur") and developer ("developpeur"); jeuRecherche responses carry both.
  editeur?: SsLocalizedFact[];
  developpeur?: SsLocalizedFact[];
}

// Dat-stated facts for one lookup: what the dat entry itself claims about the game.
export interface SsMatchContext {
  datYear: number | null;
  manufacturer: string | null;
}

// Region preference for a release date: ScreenScraper's own curated entry first, then worldwide, then the big regions, then any country entry.
const DATE_REGION_PRIORITY = ["ss", "wor", "us", "eu", "jp"];

// Normalize free-text community dates ("July 1994", "1990-02-01") to the stored "YYYY[-MM[-DD]]" form; null when no year is present.
export function normalizeSsDateText(text: string): string | null {
  const match = text.match(/(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!match) return null;
  return match[2] ? (match[3] ? match[0] : `${match[1]}-${match[2]}`) : match[1];
}

// Release date for the game, best-region first, or null.
export function ssReleaseDateOf(game: Pick<SsCandidateFacts, "dates">): string | null {
  const dates = game.dates ?? [];
  const pick = (region: string) => {
    const hit = dates.find((d) => d.region === region && d.text);
    return hit?.text ? normalizeSsDateText(hit.text) : null;
  };
  for (const region of DATE_REGION_PRIORITY) {
    const date = pick(region);
    if (date) return date;
  }
  for (const d of dates) {
    if (d.text) return normalizeSsDateText(d.text);
  }
  return null;
}

// Candidate's release year, read off its best-region date; null when it has no dates.
export function ssCandidateYear(game: Pick<SsCandidateFacts, "dates">): number | null {
  const date = ssReleaseDateOf(game);
  if (date == null) return null;
  const year = Number(date.slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

function localizedFact(entries: SsLocalizedFact[] | undefined): string | null {
  const hit = entries?.find((e) => typeof e.text === "string" && e.text.trim());
  return hit?.text?.trim() ?? null;
}

// First publisher/developer text, publisher preferred - arcade manufacturers usually land in the publisher field.
export function ssCandidateMaker(game: Pick<SsCandidateFacts, "editeur" | "developpeur">): string | null {
  return localizedFact(game.editeur) ?? localizedFact(game.developpeur);
}

// Comparison key for maker names: case-folded, everything but letters/digits dropped.
function makerKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Maker agreement via containment ("Sega" inside "Sega Enterprises", "(Konami license)" variants): dats and ScreenScraper abbreviate company names differently,
 * so exact equality would miss most real pairs. Sub-3-letter keys never match - "US" as a manufacturer matches everyone.
**/
function makerMatches(datMaker: string, candidateMaker: string): boolean {
  const a = makerKey(datMaker);
  const b = makerKey(candidateMaker);
  if (a.length < 3 || b.length < 3) return false;
  return a.includes(b) || b.includes(a);
}

/**
 * Year gate: community dates wobble by a year across regions (JP vs US releases of one game), so |Δ| ≤ 1 passes; a wider gap is a different game.
 * Candidates without dates pass - absent evidence is not a contradiction.
**/
function yearCompatible(datYear: number, candidateYear: number): boolean {
  return Math.abs(datYear - candidateYear) <= 1;
}

/**
 * The candidate pool bestTitleMatch should score. Year-contradicted candidates drop out outright - an empty pool is a miss,
 * preferable to a contradicted guess - and among the survivors, maker-matching ones move ahead so equal-score ties resolve to them.
 * The sort is stable, so the provider's own probability order otherwise stands. No dat context means the pool passes through unchanged.
**/
export function orderSsCandidates<T extends SsCandidateFacts>(
  candidates: readonly T[],
  ctx: SsMatchContext,
): T[] {
  let pool = [...candidates];
  const datYear = ctx.datYear;
  if (datYear != null) {
    pool = pool.filter((game) => {
      const year = ssCandidateYear(game);
      return year == null || yearCompatible(datYear, year);
    });
  }
  const maker = ctx.manufacturer;
  if (maker == null) return pool;
  return pool.sort((a, b) => {
    const aMatch = makerMatches(maker, ssCandidateMaker(a) ?? "") ? 1 : 0;
    const bMatch = makerMatches(maker, ssCandidateMaker(b) ?? "") ? 1 : 0;
    return bMatch - aMatch;
  });
}
