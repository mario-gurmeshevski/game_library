import { NextResponse } from "next/server";
import { aiChatComplete, aiSettings, isAiAvailable } from "@/lib/ai/ai";
import { buildSystemPrompt, catalogStats, loadCatalog, selectCandidates } from "@/lib/ai/aiCatalog";
import type { AiChatMessage } from "@/lib/types";
/**
 * Caps mirror the app's validate-at-the-boundary convention: oversized history or messages are rejected,
 * not silently truncated (a truncated question would make the model answer the wrong thing).
**/
const MAX_MESSAGE_CHARS = 2000;
const MAX_HISTORY_ENTRIES = 8;
const MAX_ENTRY_CHARS = 4000;

export async function GET() {
  return NextResponse.json({ available: await isAiAvailable() });
}

function parseHistory(raw: unknown): AiChatMessage[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const entries: AiChatMessage[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return null;
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") return null;
    if (typeof content !== "string" || content.length === 0) return null;
    if (content.length > MAX_ENTRY_CHARS) return null;
    entries.push({ role, content });
  }
  return entries.slice(-MAX_HISTORY_ENTRIES);
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { message, history } = (body ?? {}) as {
    message?: unknown;
    history?: unknown;
  };
  if (typeof message !== "string" || message.trim().length === 0) {
    return NextResponse.json({ error: "A message is required" }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return NextResponse.json(
      { error: `Message is too long (max ${MAX_MESSAGE_CHARS} chars)` },
      { status: 400 },
    );
  }
  const parsedHistory = parseHistory(history);
  if (parsedHistory === null) {
    return NextResponse.json(
      {
        error: `History must be an array of { role: "user"|"assistant", content } entries (max ${MAX_HISTORY_ENTRIES}, ${MAX_ENTRY_CHARS} chars each)`,
      },
      { status: 400 },
    );
  }

  const settings = await aiSettings();
  if (!settings.enabled) {
    return NextResponse.json(
      { error: "The AI assistant is disabled - enable it on the Settings page" },
      { status: 400 },
    );
  }
  if (settings.endpointUrl === "" || settings.model === "") {
    return NextResponse.json(
      {
        error:
          "The AI assistant is not configured - set the endpoint URL and model on the Settings page",
      },
      { status: 400 },
    );
  }

  try {
    const [catalog, stats] = await Promise.all([loadCatalog(), catalogStats()]);
    const candidates = selectCandidates(catalog, message);
    const reply = await aiChatComplete(settings, [
      { role: "system", content: buildSystemPrompt(stats, candidates) },
      ...parsedHistory,
      { role: "user", content: message },
    ]);
    return NextResponse.json({ reply });
  } catch (err) {
    console.error("AI chat request failed", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "The AI request failed",
      },
      { status: 502 },
    );
  }
}
