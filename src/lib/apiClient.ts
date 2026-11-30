/**
 * JSON fetch helpers for the client components.
 *
 * The API routes answer errors as `{ error: string }` over a non-2xx status;
 * these turn that contract into a thrown Error so callers only write the happy path plus one catch. The body parse tolerates non-JSON error
 * responses (proxy/HTML error pages) - the status line is the most actionable message in that case, not a JSON SyntaxError.
**/

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `Request failed: ${res.status}`);
  return data as T;
}

// `init` carries per-call options such as an AbortController signal (see useGames' fetchPage).
export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  return readJson<T>(await fetch(url, init));
}

export async function sendJson<T>(
  url: string,
  { method, body }: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown },
): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readJson<T>(res);
}

export async function postJson<T>(url: string, body?: unknown): Promise<T> {
  return sendJson<T>(url, { method: "POST", body });
}

/**
 * Unwrap a caught value into display text: API-route and fetch errors are Error instances (thrown by readJson above),
 * but a catch can receive anything - non-Error values fall back to the caller's action-specific message.
**/
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}
