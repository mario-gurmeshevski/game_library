import { NextResponse } from "next/server";
import { bulkApplyStatus } from "@/lib/matching/bulkMatch";
import { prisma } from "@/lib/prisma";
import { isStatus, STATUSES } from "@/lib/types";

const MAX_IDS = 5000;

// Apply the review popup's picks: mark the chosen rows with one status.
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }

  const { gameIds, status } = (body ?? {}) as { gameIds?: unknown; status?: unknown };

  if (
    !Array.isArray(gameIds) ||
    gameIds.length === 0 ||
    gameIds.length > MAX_IDS ||
    !gameIds.every((id): id is number => Number.isInteger(id) && id > 0)
  ) {
    return NextResponse.json({ error: `gameIds must be an array of 1-${MAX_IDS} game ids` }, { status: 400 });
  }
  if (typeof status !== "string" || !isStatus(status)) {
    return NextResponse.json({ error: `status must be one of: ${STATUSES.join(", ")}` }, { status: 400 });
  }

  try {
    const marked = await bulkApplyStatus(prisma, gameIds, status);
    return NextResponse.json({ marked });
  } catch (err) {
    console.error("Bulk apply failed", err);
    const message = err instanceof Error ? err.message : "bulk apply failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
