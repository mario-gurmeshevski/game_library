import { NextResponse } from "next/server";
import { bulkMatch } from "@/lib/matching/bulkMatch";
import { isIgdbConfigured } from "@/lib/providers/igdb";
import { prisma } from "@/lib/prisma";
import { isStatus, STATUSES } from "@/lib/types";

const MAX_TITLES = 100;
const MAX_TITLE_LENGTH = 200;

/**
 * Mark games from a pasted list against one console's imported set, or against every console when platform is "all".
 * The client loops this endpoint in chunks so a long list shows progress and can stop between batches.
**/
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }

  const { platform, titles, status } = (body ?? {}) as {
    platform?: unknown;
    titles?: unknown;
    status?: unknown;
  };

  if (typeof platform !== "string" || !platform.trim()) {
    return NextResponse.json({ error: "platform (console slug) is required" }, { status: 400 });
  }
  if (!Array.isArray(titles) || titles.length === 0) {
    return NextResponse.json({ error: "titles must be a non-empty array" }, { status: 400 });
  }
  if (titles.length > MAX_TITLES) {
    return NextResponse.json({ error: `at most ${MAX_TITLES} titles per request` }, { status: 400 });
  }
  if (typeof status !== "string" || !isStatus(status)) {
    return NextResponse.json({ error: `status must be one of: ${STATUSES.join(", ")}` }, { status: 400 });
  }

  const cleanTitles = titles
    .filter((title): title is string => typeof title === "string" && title.trim().length > 0)
    .map((title) => title.trim().slice(0, MAX_TITLE_LENGTH));
  if (cleanTitles.length === 0) {
    return NextResponse.json({ error: "titles must contain at least one non-empty string" }, { status: 400 });
  }

  if (platform !== "all") {
    const platformRow = await prisma.platform.findUnique({ where: { slug: platform }, select: { slug: true } });
    if (!platformRow) {
      return NextResponse.json({ error: `unknown platform: ${platform}` }, { status: 404 });
    }
  }

  try {
    const results = await bulkMatch(prisma, { platformSlug: platform, titles: cleanTitles, status });
    return NextResponse.json({ results, igdbConfigured: await isIgdbConfigured() });
  } catch (err) {
    console.error("Bulk match failed", err);
    const message = err instanceof Error ? err.message : "bulk match failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
