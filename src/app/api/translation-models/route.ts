import { NextResponse } from "next/server";
import {
  TRANSLATION_MODELS,
  downloadModel,
  isModelDownloaded,
  modelDirSize,
} from "@/lib/matching/translationEngine";
import type { TranslationModelStatus } from "@/lib/types";

/**
 * Translation-model management for the Settings page: GET lists the catalog with each model's on-disk state;
 * POST downloads one model (server-side the downloads queue, so concurrent requests wait their turn instead of racing).
 * A failed download surfaces the library's error text so the card can show what went wrong; an unknown language is a loud 400.
**/

async function statusFor(lang: string): Promise<TranslationModelStatus> {
  const entry = TRANSLATION_MODELS.find((m) => m.lang === lang);
  if (!entry) throw new Error(`Unknown translation language: ${lang}`);
  const downloaded = await isModelDownloaded(lang);
  const sizeOnDisk = downloaded ? ((await modelDirSize(lang)) ?? undefined) : undefined;
  return { ...entry, downloaded, sizeOnDisk };
}

export async function GET() {
  const models = await Promise.all(TRANSLATION_MODELS.map((m) => statusFor(m.lang)));
  return NextResponse.json({ models });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const lang = (body as { lang?: unknown })?.lang;
  if (typeof lang !== "string" || !TRANSLATION_MODELS.some((m) => m.lang === lang)) {
    return NextResponse.json({ error: "Unknown translation language" }, { status: 400 });
  }
  try {
    await downloadModel(lang);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Model download failed" },
      { status: 502 },
    );
  }
  return NextResponse.json({ model: await statusFor(lang) });
}
