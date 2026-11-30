/**
 * Provider-name candidates for platforms the static console catalog does not carry - TOSEC computer dats,
 * regional or renamed dat variants - derived from the dat's own header name instead of a curated table.
 *
 * The catalog sync matches candidates by exact normalized equality against the live provider lists (providerCatalog.matchProvider),
 * so every candidate is a guess about a NAME, never about an id: a wrong name simply fails to match,
 * and a name several providers share stays ambiguous-fatal exactly like a catalog platform's candidates.
 *
 * Pure string work - kept free of imports so the derivation stays testable in isolation.
**/

/**
 * Strip parenthesised/bracketed metadata groups (TOSEC packs "(TOSEC-v...)" and "[TAP]" into header names).
 * A group removed at the edge leaves an orphaned " - " behind, so edge dashes/spaces are trimmed too -
 * "Platform - Games - [TAP]" must not end with a dangling separator.
**/
function stripGroups(name: string): string {
  return name
    .replace(/\([^()]*\)/g, " ")
    .replace(/\[[^\[\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^(?:[\s-]+)|(?:[\s-]+)$/g, "")
    .trim();
}

/**
 * Head-trims of a multi-word segment, stopping at two words: TOSEC stacks publisher and platform into one segment ("Jupiter Cantab Jupiter Ace")
 * while providers carry only the platform ("Jupiter Ace").
 * Single-word trims are excluded - "Ace" or "Amiga" alone matches far too much to be a deliberate platform name.
**/
function segmentVariants(segment: string): string[] {
  const words = segment.split(" ").filter(Boolean);
  const out: string[] = [];
  for (let drop = 1; words.length - drop >= 2; drop += 1) {
    out.push(words.slice(drop).join(" "));
  }
  return out;
}

// Every name a non-catalog dat platform may be known by to a provider.
export function datNameCandidates(headerName: string): string[] {
  const segments = stripGroups(headerName)
    .split(" - ")
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  // Rebuilt from the surviving segments so a name whose groups sat between separators ("Platform - Games - [TAP] (TOSEC-v...)") does not trail with an orphaned " - ".
  add(segments.join(" - "));
  for (const segment of segments) {
    add(segment);
    for (const variant of segmentVariants(segment)) add(variant);
  }
  return out;
}
