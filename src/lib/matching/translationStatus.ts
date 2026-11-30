/**
 * Library-wide translation progress for the nav-bar status badge: how many games still wait on
 * an English title, split by source language.
 *
 * Neither table stores a language - TranslatedTitle is keyed by title alone and Game carries only its dat region -
 * so both sides are classified here with the pipeline's own derivation (translationLanguage, i.e. region hint first, script detection as the fallback).
 * Counts are per GAME row, not per distinct title: a localized dat lists the same title on several platforms, and "how many of my games are covered" is the question the badge answers.
 *
 * A cache row settles its titles the moment it exists with a non-null englishName - the "" sentinel means the pipeline asked, found the title already English,
 * and will never spend another run on it, so it counts as translated, not pending. Only Games-category rows are counted:
 * the genre pipeline that produces translations never queues the other categories (see genreFetch.ts), so counting them would freeze the badge's pending total forever.
**/

import type { PrismaClient } from "../../generated/prisma/client";
import { resolveCredentials } from "../settings";
import type { TranslationLanguageProgress, TranslationStatus } from "../types";
import { isModelDownloaded, modelForLang } from "./translationEngine";
import { isTranslationEnabled, translationLanguage } from "./translation";

// PrismaClient or an interactive-transaction client - both expose the model delegates used here.
type Db = Pick<PrismaClient, "game" | "translatedTitle">;

// One distinct (title, region) combo with the number of Game rows sharing it - a groupBy result.
export interface TitleGroup {
  normalizedName: string;
  region: string | null;
  count: number;
}

export interface TranslationStatusInput {
  enabled: boolean;
  // Languages whose model is fully downloaded - the rest cannot progress until it is.
  downloaded: ReadonlySet<string>;
}

// Pure aggregation over the two table scans, so tests need no database.
export function computeTranslationStatus(
  groups: readonly TitleGroup[],
  translations: readonly { normalizedName: string; englishName: string | null }[],
  input: TranslationStatusInput,
): TranslationStatus {
  const settled = new Set(
    translations
      .filter((row) => row.englishName != null)
      .map((row) => row.normalizedName),
  );
  const byLang = new Map<string, TranslationLanguageProgress>();
  let translatedGames = 0;
  let totalGames = 0;

  for (const group of groups) {
    const lang = translationLanguage(group.region, group.normalizedName);
    // null = the title needs no translation (English region, Latin script) - outside the totals.
    if (!lang || lang === "en") continue;
    const row =
      byLang.get(lang) ??
      {
        lang,
        label: modelForLang(lang)?.label ?? lang.toUpperCase(),
        translated: 0,
        total: 0,
        modelAvailable: input.downloaded.has(lang),
      };
    row.total += group.count;
    totalGames += group.count;
    if (settled.has(group.normalizedName)) {
      row.translated += group.count;
      translatedGames += group.count;
    }
    byLang.set(lang, row);
  }

  const languages = [...byLang.values()].sort(
    (a, b) =>
      b.total - b.translated - (a.total - a.translated) ||
      b.total - a.total ||
      a.lang.localeCompare(b.lang),
  );

  return {
    enabled: input.enabled,
    translatedGames,
    totalGames,
    pendingGames: totalGames - translatedGames,
    languages,
  };
}

// Full-table aggregation behind GET /api/translation-status - heavy, so the route caches it.
export async function translationStatus(prisma: Db): Promise<TranslationStatus> {
  const [groups, translations, { TRANSLATE_ENABLED }] = await Promise.all([
    prisma.game.groupBy({
      by: ["normalizedName", "region"],
      _count: { _all: true },
      where: { category: "Games" },
    }),
    prisma.translatedTitle.findMany({
      select: { normalizedName: true, englishName: true },
    }),
    resolveCredentials(["TRANSLATE_ENABLED"]),
  ]);

  const classified = groups.map((group) => ({
    normalizedName: group.normalizedName,
    region: group.region,
    count: group._count._all,
  }));

  // One fs probe per language present in the library, not per title.
  const langs = new Set(
    classified
      .map((group) => translationLanguage(group.region, group.normalizedName))
      .filter((lang): lang is string => lang != null && lang !== "en"),
  );
  const downloaded = new Set<string>();
  for (const lang of langs) {
    if (await isModelDownloaded(lang)) downloaded.add(lang);
  }

  return computeTranslationStatus(classified, translations, {
    enabled: isTranslationEnabled(TRANSLATE_ENABLED),
    downloaded,
  });
}
