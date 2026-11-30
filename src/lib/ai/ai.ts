/**
 * OpenAI-compatible chat-completions client for the AI recommendation assistant.
 *
 * One endpoint setting covers both shapes the assistant supports: a local server (Ollama, LM Studio, llama.cpp all expose /v1/chat/completions)
 * and hosted APIs (OpenAI, OpenRouter, Groq, ...) - the ecosystem shares the schema, so the client is a thin POST with timeouts and actionable error text,
 * following the igdb.ts/rawg.ts conventions.
**/

import { resolveCredentials, runCredentialTest } from "../settings";

// Local models generate slowly - the chat route is user-triggered and single-flight, so a long budget beats failing mid-answer.
const AI_TIMEOUT_MS = 90_000;
const TEST_TIMEOUT_MS = 15_000;

export interface AiSettings {
  // Absent row = enabled: the kill-switch is opt-out, matching "fully disable the AI" semantics.
  enabled: boolean;
  endpointUrl: string;
  model: string;
  apiKey: string;
}

export interface AiCompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export async function aiSettings(): Promise<AiSettings> {
  const values = await resolveCredentials([
    "AI_ENABLED",
    "AI_ENDPOINT_URL",
    "AI_MODEL",
    "AI_API_KEY",
  ]);
  return {
    enabled: values.AI_ENABLED !== "false",
    endpointUrl: values.AI_ENDPOINT_URL,
    model: values.AI_MODEL,
    apiKey: values.AI_API_KEY,
  };
}

/**
 * Whether the chat circle should render: enabled AND endpoint AND model.
 * An API-key-only gap stays "available" because local servers need no key - the request will explain if auth fails.
**/
export async function isAiAvailable(): Promise<boolean> {
  const s = await aiSettings();
  return s.enabled && s.endpointUrl !== "" && s.model !== "";
}

// Accepts either a base URL ("http://localhost:11434/v1") or a full completions URL - users paste both forms - and normalizes to the base without a trailing slash.
function endpointBase(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions")
    ? trimmed.slice(0, -"/chat/completions".length)
    : trimmed;
}

function chatCompletionsUrl(endpoint: string): string {
  return `${endpointBase(endpoint)}/chat/completions`;
}

function modelsUrl(endpoint: string): string {
  return `${endpointBase(endpoint)}/models`;
}

// Rejects unparseable endpoints and non-HTTP schemes with actionable text; shared by the chat and model-list URLs.
function assertHttpUrl(url: string, endpoint: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`The AI endpoint URL is not valid: ${endpoint}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The AI endpoint URL must use http or https");
  }
}

function validatedChatUrl(endpoint: string): string {
  const url = chatCompletionsUrl(endpoint);
  assertHttpUrl(url, endpoint);
  return url;
}

// One chat completion. Throws Errors with actionable text (the route maps them straight to the UI): unreachable endpoint, timeout, non-OK status with a body snippet, or an empty reply.
export async function aiChatComplete(
  settings: AiSettings,
  messages: AiCompletionMessage[],
): Promise<string> {
  const url = validatedChatUrl(settings.endpointUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: settings.model,
        messages,
        temperature: 0.4,
        /**
         * Generous cap: thinking-mode models (e.g. Qwen 3.x via Ollama) emit hidden reasoning that counts against max_tokens before the visible answer,
         * so a tight cap returns reasoning only and empty content.
        **/
        max_tokens: 2000,
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error(
        "The AI endpoint timed out - local models can be slow; try again or use a smaller model",
      );
    }
    throw new Error(
      `Could not reach the AI endpoint (${url}): ${err instanceof Error ? err.message : err}`,
    );
  }

  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403 ? " (check the AI API key)" : "";
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(
      `AI request failed: ${res.status}${hint}${body ? ` - ${body}` : ""}`,
    );
  }

  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const reply = extractChatReply(data);
  if (reply === "") {
    throw new Error("The AI endpoint returned an empty reply");
  }
  return reply;
}

/**
 * Visible answer from an OpenAI-shaped completion: the first choice's `content`, trimmed, with any inline <think> block stripped.
 * Thinking-mode models either split reasoning into a separate field (invisible here, fine) or inline it into `content` (must be removed before the text reaches the chat).
 * An empty result means the model produced nothing usable within its token budget.
**/
function extractChatReply(data: unknown): string {
  const choices = (data as { choices?: { message?: { content?: unknown } }[] } | null)?.choices;
  const reply = choices?.[0]?.message?.content;
  if (typeof reply !== "string") return "";
  return reply
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    // An unclosed <think> means generation was truncated mid-reasoning - there is no answer after it.
    .replace(/<think>[\s\S]*$/i, "")
    .trim();
}

/**
 * Settings-page probe: lists the endpoint's models. A wrong model name is the most common misconfiguration,
 * so when the server reports a model list and ours is absent from it, the test fails with a few available names.
**/
export async function testAiEndpoint(
  endpointUrl: string,
  model: string,
  apiKey: string,
): Promise<{ ok: boolean; error?: string }> {
  return runCredentialTest(async () => {
    const url = modelsUrl(endpointUrl);
    assertHttpUrl(url, endpointUrl);
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    let res: Response;
    try {
      res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        throw new Error("The AI endpoint did not respond in time");
      }
      throw new Error(
        `Could not reach the AI endpoint: ${err instanceof Error ? err.message : err}`,
      );
    }
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403 ? " (check the AI API key)" : "";
      throw new Error(`The AI endpoint responded ${res.status}${hint}`);
    }

    const data = (await res.json().catch(() => null)) as {
      data?: { id?: unknown }[];
    } | null;
    const ids = Array.isArray(data?.data)
      ? data.data.map((m) => String(m?.id ?? "")).filter(Boolean)
      : [];
    if (
      ids.length > 0 &&
      !ids.some((id) => id.toLowerCase() === model.toLowerCase())
    ) {
      throw new Error(
        `Model "${model}" is not offered by this endpoint - available include: ${ids.slice(0, 5).join(", ")}`,
      );
    }
  });
}
