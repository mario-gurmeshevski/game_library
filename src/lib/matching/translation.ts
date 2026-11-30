/**
 * English translation of localized dat titles, cached durably in the TranslatedTitle table so every title pays for at most one model run over the library's lifetime.
 *
 * The dat's own name is never rewritten - a translation only exists to give the genre pipeline an English search key for titles providers catalog under their English name
 * ("007 - Le Monde ne Suffit Pas (France)" -> "007 - the world is not enough") and to group localized variants onto their English twin (see genres/titleSharing.ts).
 * Display and storage keep the raw dat name.
 *
 * Translation runs on local OPUS-MT models (translationEngine.ts), is opt-in (the Settings page toggle must read "true") AND miss-driven:
 * only titles whose dat region implies a non-English language (plus any title containing non-Latin script) are ever translated,
 * and only after the title missed a full provider pass under its own name - the one moment an English name can rescue it.
 * Titles that match as-is ("FIFA 13 (Japan)") never spend a model run. The source language never needs detection: the region settles it via LANGUAGE_REGIONS,
 * and every other gated title carries non-Latin script, whose ranges map to a language deterministically (translationEngine.scriptLanguageOf).
 * Titles whose language has no model, or whose model is not downloaded, are skipped without a cache row so they translate once it appears;
 * a failed run also writes no row and retries later. A title that translates to itself is cached as "" and never asked again.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { resolveCredentials } from "../settings";
import { scriptLanguageOf, translateTitle } from "./translationEngine";
import { normalizeTitle } from "./gamename";

/** PrismaClient or an interactive-transaction client - both expose the model delegate used here. */
type Db = Pick<PrismaClient, "translatedTitle">;

/**
 * Dat regions (region.ts canonical spellings, lowercase) whose releases commonly carry a title in the local language, mapped to the source-language code passed to the translation model.
 * Regions are matched per comma-separated token, so combined regions like "France, Germany" pick the first listed hint.
 * Extend freely - an unknown region simply means "no hint", and titles in it only translate when their script gives them away.
**/
const LANGUAGE_REGIONS: Record<string, string> = {
  france: "fr",
  belgium: "fr",
  switzerland: "de",
  germany: "de",
  austria: "de",
  italy: "it",
  spain: "es",
  portugal: "pt",
  brazil: "pt",
  japan: "ja",
  russia: "ru",
  ukraine: "uk",
  belarus: "ru",
  korea: "ko",
  china: "zh",
  "hong kong": "zh",
  taiwan: "zh",
  netherlands: "nl",
  sweden: "sv",
  denmark: "da",
  norway: "no",
  finland: "fi",
  poland: "pl",
  czech: "cs",
  hungary: "hu",
  greece: "el",
  turkey: "tr",
};

// First recognized region token's language code, else null (script-based detection).
export function languageHintFor(region: string | null): string | null {
  if (!region) return null;
  for (const token of region.split(",")) {
    const code = LANGUAGE_REGIONS[token.trim().toLowerCase()];
    if (code) return code;
  }
  return null;
}

/**
 * Whether this title is worth a translation at all - the "only translate when useful" gate: non-Latin script always qualifies
 * (TOSEC-style names pack language info the region parse misses), otherwise the dat region must imply a language.
**/
export function needsTranslation(region: string | null, normalizedName: string): boolean {
  if (scriptLanguageOf(normalizedName)) return true;
  return languageHintFor(region) != null;
}

// One title -> English translation via a local model - injectable so tests need no models.
export type TitleTranslator = (lang: string, text: string) => Promise<string | null>;

export interface TranslationDeps {
  translateFn?: TitleTranslator;
}

/**
 * Translate one title and return the value to cache: "" when no translation is needed
 * (the result normalizes back to the input - "007 - Agent Under Fire" typed with a French region must not churn the cache), else the normalized English title.
 * Returns null when the title must stay uncached (no model for its language, model not downloaded, or model benched) so a later run retries it.
 * Throws only on unexpected errors - the caller decides what to do.
**/
export async function translateForCache(
  normalizedName: string,
  region: string | null,
  deps: TranslationDeps = {},
): Promise<string | null> {
  const translateFn = deps.translateFn ?? translateTitle;
  const lang = translationLanguage(region, normalizedName);
  if (!lang || lang === "en") return null;
  const raw = await translateFn(lang, normalizedName);
  if (raw == null) return null;
  const english = normalizeTitle(raw);
  if (!english || english === normalizedName) return "";
  return english;
}

/**
 * The language the pipeline would translate this title from, or null when it needs no translation - the region hint settles it,
 * and only script-less evidence falls through to script detection. The one authoritative expression: translationStatus.ts counts the nav badge's per-language totals with it,
 * so keep both callers on this helper.
**/
export function translationLanguage(
  region: string | null,
  normalizedName: string,
): string | null {
  return languageHintFor(region) ?? scriptLanguageOf(normalizedName);
}

// Whether a TRANSLATE_ENABLED setting value turns translation on - opt-in, so "" (absent row) is off.
export function isTranslationEnabled(value: string): boolean {
  return value === "true";
}

async function translationEnabled(): Promise<boolean> {
  const { TRANSLATE_ENABLED } = await resolveCredentials(["TRANSLATE_ENABLED"]);
  // Absent row = disabled: translation is opt-in - the models must be downloaded first anyway.
  return isTranslationEnabled(TRANSLATE_ENABLED);
}

// Cached English name for a title, or null when no row exists (never attempted or failed).
export async function cachedEnglishName(
  prisma: Db,
  normalizedName: string,
): Promise<string | null> {
  const row = await prisma.translatedTitle.findUnique({
    where: { normalizedName },
    select: { englishName: true },
  });
  return row?.englishName ?? null;
}

/**
 * Translate one title on demand and return its cached English name (null-or-"" = none). Used by the two miss paths - the pipeline's full-miss trigger
 * (see genreFetch.applyLookup) and the description repair route. Never throws: a failed lookup yields no English name and writes no cache row (so a later attempt retries);
 * a skipped lookup (model missing or benched, see translationEngine.translateTitle) equally leaves the row untouched.
**/
export async function ensureTranslation(
  prisma: Db,
  normalizedName: string,
  region: string | null,
  deps: TranslationDeps = {},
): Promise<string | null> {
  if (!(await translationEnabled())) return null;
  const cached = await cachedEnglishName(prisma, normalizedName);
  if (cached != null) return cached;
  if (!normalizedName.trim() || !needsTranslation(region, normalizedName)) return null;
  try {
    const english = await translateForCache(normalizedName, region, deps);
    if (english == null) return null;
    await prisma.translatedTitle.upsert({
      where: { normalizedName },
      create: { normalizedName, englishName: english },
      update: { englishName: english },
    });
    return english;
  } catch (err) {
    console.error(
      `Title translation failed for "${normalizedName}" - leaving it uncached, it retries on a later run:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}
