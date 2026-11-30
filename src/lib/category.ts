/**
 * Category inference for dats that carry no <category> per entry (FinalBurn Neo, MAME): hacks, bootlegs, prototypes, homebrew and demos
 * are only recognizable from the description - bracket tags ("... [Hack]"), paren words ("... (bootleg)") - or from <manufacturer>hack</manufacturer>.
 *
 * The import only consults this when the dat supplied no category of its own,
 * so real Redump/TOSEC categories ("Demos", "Preproduction", ...) are never overridden. Names are pluralized to match that free-form vocabulary.
**/

import { splitParentheses } from "./matching/region";

// Priority when several signals disagree: a hacked bootleg is still a hack.
const CATEGORY_KEYWORDS: [keyword: string, category: string][] = [
  ["hack", "Hacks"],
  ["bootleg", "Bootlegs"],
  ["prototype", "Prototypes"],
  ["homebrew", "Homebrew"],
  ["demo", "Demos"],
];

// Word-split so "Hackney" or "[No sound]" never trip a keyword.
function matchKeywords(texts: string[]): string | null {
  const found = new Set<string>();
  for (const text of texts) {
    const words = new Set(text.toLowerCase().split(/[^a-z]+/).filter(Boolean));
    for (const [keyword, category] of CATEGORY_KEYWORDS) {
      if (words.has(keyword)) found.add(category);
    }
  }
  return CATEGORY_KEYWORDS.find(([, category]) => found.has(category))?.[1] ?? null;
}

export function inferCategory(description: string, manufacturer?: string): string | null {
  // Bracket tags are the dat's explicit verdict, e.g. "(bootleg) [Hack]".
  const tags = [...description.matchAll(/\[([^\[\]]*)\]/g)].map((m) => m[1]);
  const fromTags = matchKeywords(tags) ?? matchKeywords(splitParentheses(description));
  if (fromTags) return fromTags;
  return manufacturer ? matchKeywords([manufacturer]) : null;
}
