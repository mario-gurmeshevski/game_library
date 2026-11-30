/**
 * Shared cleanup for provider description text headed for Game.description (IGDB summary, ScreenScraper synopsis, RAWG description_raw all funnel through here):
 * collapse newline and whitespace runs to single spaces, cap at 2000 chars,
 * and report empty text as null so the lookup state can keep the "no source had prose" sentinel convention.
**/
export function cleanDescription(text: string | null | undefined): string | null {
  const cleaned = (text ?? "").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 2000) : null;
}
