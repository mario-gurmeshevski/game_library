/**
 * Title normalization for genre lookups, plus the display/query views of dat-style names.
 *
 * Redump names carry region/language/disc metadata in parenthesised groups; stripping it collapses regional variants of the same game onto one key so a
 * single IGDB lookup covers every variant: "Ace Combat 3 - Electrosphere (Europe) (En,Fr,De,Es,It)" -> "ace combat 3 - electrosphere"
**/

// Strip parenthesised/bracketed metadata while keeping the original casing.
export function stripMetadata(name: string): string {
  return name
    .replace(/\([^()]*\)/g, " ")
    .replace(/\[[^\[\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Restores a leading article that a dat convention sorted to the end: Redump and TOSEC file "A Way Out" as "Way Out, A" and "The Legend of Zelda" as "Legend of Zelda,
 * The - Ocarina of Time". Only an article followed by end-of-name or the " - " subtitle separator moves; anything else ("…, The Great Escape")
 * is genuine title text and stays untouched. No-Intro, FBNeo/MAME and hand-added PC names are already in natural order, so this is a no-op for them.
 * Case-insensitive: callers restore on mixed-case text too (bulk matching parses pasted lines before lowercasing), and every stored key was normalized from lowercase text,
 * so a mixed-case match always corresponds to a lowercase one - no new false positives.
**/
const SUFFIXED_ARTICLE = /,\s*(a|an|the)\b(?=\s*(?:-|$))/i;

export function restoreLeadingArticle(name: string): string {
  const match = SUFFIXED_ARTICLE.exec(name);
  if (!match) return name;
  const head = name.slice(0, match.index).trimEnd();
  const tail = name.slice(match.index + match[0].length);
  return `${match[1]} ${head}${tail}`.replace(/\s+/g, " ").trim();
}

export function normalizeTitle(name: string): string {
  return restoreLeadingArticle(stripMetadata(name).toLowerCase());
}

/**
 * Trailing dat metadata on a display name: the run of parenthesised/bracketed groups (region, language, revision, dump flags) that ends the name.
 * TOSEC glues its groups on without spaces, so the separator between groups is optional - but whatever the dat wrote is re-emitted verbatim so display keeps the file name's shape.
**/
const TRAILING_METADATA = /(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]))+\s*$/;

/**
 * Display form of a dat name: the same article move as restoreLeadingArticle, but applied to the title core only,
 * with the trailing metadata groups kept in place - "$1,000,000 Pyramid, The (USA)" displays as "The $1,000,000 Pyramid (USA)".
 * Storage keeps the dat's verbatim name (the unique key and the re-import diff depend on it), so this is a render-time view,
 * never a stored value - copy-to-clipboard and anything that feeds a name back to the API must keep using the raw name.
**/
export function displayName(name: string): string {
  const match = TRAILING_METADATA.exec(name);
  if (!match) return restoreLeadingArticle(name);
  const core = name.slice(0, match.index).trimEnd();
  // Re-attach the groups exactly as written; only the single space between core and first group is normalized, and collapsed to none when the dat glued its groups on.
  const separator = match[0].startsWith(" ") ? " " : "";
  return `${restoreLeadingArticle(core)}${separator}${match[0].trim()}`;
}

/**
 * Inverse of displayName, for search queries typed against displayed names: a query starting with an article is re-filed dat-style so "the $1,000,000 pyramid (usa)"
 * can also match the stored "$1,000,000 Pyramid, The (USA)". Queries without a leading article are already dat-shaped (or article-free) and come back unchanged.
**/
export function datName(text: string): string {
  const match = TRAILING_METADATA.exec(text);
  const core = match ? text.slice(0, match.index).trimEnd() : text;
  // Longest articles first so "an " matches before "a " steals its first letter.
  const leading = /^(the|an|a)\s+(.+)$/i.exec(core);
  if (!leading) return text;
  const moved = `${leading[2]}, ${leading[1]}`;
  if (!match) return moved;
  const separator = match[0].startsWith(" ") ? " " : "";
  return `${moved}${separator}${match[0].trim()}`;
}

/**
 * Searchable variants for a normalized title. Two dat conventions hide the provider's canonical name inside a longer one:
 * - FBNeo / Neo Geo CD bilingual compounds - "Bakumatsu Roman - Gekka no Kenshi ~ The Last Blade" - where either   side may be the name the provider cataloged under;
 * - Redump subtitles - "Cosmic Fantasy 2 - Bouken Shounen Ban" - where the provider's canonical name omits the   subtitle entirely ("Cosmic Fantasy 2"),
 * so full-title query-token coverage can never pass. Each segment is therefore searched on its own; the full string stays first so names that match whole keep their exact behavior.
 * Dash pieces with a single token are skipped - a bare number or word ("1942") would accept a different game that happens to share the short name.
 * Dedupe is case-insensitive so a segment identical to the full name or a sibling segment never triggers a duplicate provider query.
**/
export function titleSearchVariants(normalizedName: string): string[] {
  const variants: string[] = [normalizedName];
  const seen = new Set([normalizedName.toLowerCase()]);
  const add = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    variants.push(trimmed);
  };
  for (const segment of normalizedName.split("~")) {
    add(segment);
    const pieces = segment.split(" - ");
    if (pieces.length > 1) {
      for (const piece of pieces) {
        if (piece.split(/[^a-z0-9]+/i).filter(Boolean).length >= 2) add(piece);
      }
    }
  }
  return variants;
}
