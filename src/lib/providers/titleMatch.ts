/**
 * Shared candidate selection for the metadata providers (IGDB, ScreenScraper, RAWG).
 *
 * None of the providers' search rankings can be trusted with dat-style names - IGDB's fuzzy search regularly ranks loosely related titles above the real one
 * when a leading article is involved - so every search result must pass the same local name check before its data is used.
 * A wrong acceptance poisons genres, players, release date and description at once: searching "a way out" surfaces the unrelated VR game "Way Out" ahead of the real "A Way Out".
**/

function titleTokens(value: string): Set<string> {
  return new Set(value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

/**
 * Order-insensitive token-set similarity (Jaccard) between the searched title and a candidate name.
 * Word order must not matter because dat conventions disagree on article placement - "Way Out, A" and "A Way Out" are the same game,
 * while a candidate sharing one common word out of many must score low, so loosely related titles ranked first still lose.
**/
export function titleSimilarity(
  queryTitle: string,
  candidateName: string,
): number {
  const query = titleTokens(queryTitle);
  const candidate = titleTokens(candidateName);
  if (query.size === 0 || candidate.size === 0) return 0;
  let shared = 0;
  for (const token of query) if (candidate.has(token)) shared += 1;
  return shared / (query.size + candidate.size - shared);
}

/**
 * Query tokens a candidate may lack and still count as the same game: dat names routinely append "Version" or "Edition"
 * ("Pokemon Silver Version") where the provider's canonical name omits it ("Pokemon Silver").
 * Everything else must be present on BOTH sides, articles above all, because "A Way Out" and "Way Out" are different games,
 * and dropping any other token ("Super Mario Bros" -> "Mario Bros") turns the candidate into a shorter, different title that token similarity alone rates highly.
**/
const OPTIONAL_QUERY_TOKENS = new Set(["version", "edition"]);

function coversQueryTokens(query: Set<string>, candidate: Set<string>): boolean {
  for (const token of query) {
    if (!candidate.has(token) && !OPTIONAL_QUERY_TOKENS.has(token)) return false;
  }
  return true;
}

/**
 * Token sets describe the same game only when neither has real tokens the other lacks.
 * One-directional* coverage (every query token present) still admits a LONGER candidate - "Mario Bros" accepting* "Super Mario Bros", or a " - "
 * variant piece accepting its own subtitle expansion ("Street Fighter II"* taking "Super Street Fighter II", 0.75 similarity) - which is a different game however much it shares.
 * A candidate that adds tokens beyond the optional suffixes is therefore ineligible, full stop: the* lookup records a miss instead of caching another game's data.
**/
function sameTokenSpan(a: Set<string>, b: Set<string>): boolean {
  return coversQueryTokens(a, b) && coversQueryTokens(b, a);
}

/**
 * A candidate below this similarity is treated as "no match" however the provider ranked it; the lookup chain then records a miss instead of caching a wrong game's data.
 * Eligible candidates span the same token set (sameTokenSpan), so scores sit below 1 only when the sides disagree on optional
 * "Version"/"Edition" suffixes - the threshold separates those from tokenization debris.
**/
const TITLE_MATCH_THRESHOLD = 0.5;

/**
 * Pick the best candidate for a query title: only names spanning the same token set are eligible (see sameTokenSpan), and among those the highest similarity wins,
 * ties keeping the caller's order (the provider's own ranking). Returns null when nothing is eligible and similar enough - a miss, never a guess.
**/
export function bestTitleMatch<T>(
  queryTitle: string,
  candidates: readonly T[],
  nameOf: (candidate: T) => string,
): T | null {
  const query = titleTokens(queryTitle);
  if (query.size === 0) return null;
  let best: T | null = null;
  let bestScore = TITLE_MATCH_THRESHOLD;
  for (const candidate of candidates) {
    const name = titleTokens(nameOf(candidate));
    if (!sameTokenSpan(query, name)) continue;
    const score = titleSimilarity(queryTitle, nameOf(candidate));
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
