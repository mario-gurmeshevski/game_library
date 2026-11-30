/**
 * Minimum-interval gate for outbound API requests.
 * Callers await the gateright before fetching; the returned promise resolves when the caller's turn comes, keeping requests at least `intervalMs` apart.
 *
 * Waiters are serialized on a promise chain: a naive "sleep until last request + interval" lets concurrent callers compute the same wait and fire simultaneously.
 * Chaining makes each caller wait out its own gap after the previous one, so spacing holds no matter how many callers queue up.
 *
 * Also hosts the shared request-failure vocabulary: ProviderBusyError (a provider's "not now" answer - routed around, never retried in place),
 * Retry-After parsing, and transient-network-error classification (timeouts/aborts, rate-limit and 5xx responses, provider HTTP-200 error bodies, transport-level failures).
 * 
 * A created gate: await it right before fetching; the returned promise resolves when the caller's turn comes, keeping requests at least `intervalMs` apart.
 * `depth()` exposes how many callers are still waiting for their turn (a backlog gauge for diagnostics),
 * and `intervalMs` the configured spacing, so callers can estimate a wait without knowing either number.
 * `setIntervalMs` retunes the spacing mid-flight: every waiter applies whichever spacing is current when its turn comes,
 * so a quota-driven retune takes effect without draining the queue.
**/
export type RateGate = (() => Promise<void>) & {
  depth(): number;
  readonly intervalMs: number;
  setIntervalMs(ms: number): void;
};

export function createRateGate(initialIntervalMs: number): RateGate {
  let intervalMs = initialIntervalMs;
  let lastReleaseAt = 0;
  let chain: Promise<void> = Promise.resolve();
  let waiting = 0;
  const gate = () => {
    waiting += 1;
    const release = chain.then(async () => {
      try {
        const wait = lastReleaseAt + intervalMs - Date.now();
        if (wait > 0)
          await new Promise((resolve) => setTimeout(resolve, wait));
        lastReleaseAt = Date.now();
      } finally {
        // The caller's turn has arrived - it is no longer part of the backlog.
        waiting -= 1;
      }
    });
    // Keep the chain alive even if a caller aborts its wait; the gate body itself never rejects, so this is purely defensive.
    chain = release.catch(() => { });
    return release;
  };
  const withInterval = Object.assign(gate, {
    depth: () => waiting,
    setIntervalMs: (ms: number) => {
      intervalMs = ms;
    },
  }) as RateGate;
  // An accessor, not a snapshot: Object.assign would copy the value once and go stale after setIntervalMs.
  Object.defineProperty(withInterval, "intervalMs", {
    get: () => intervalMs,
  });
  return withInterval;
}

/**
 * A provider answered "not now" - HTTP 429, ScreenScraper's 430/431 daily/KO limits, or any Retry-After-bearing refusal.
 * Distinct from a transient blip: the provider is healthy but busy, so the caller routes around it (next source now, this source benched until the circuit reopens)
 * instead of retrying in place. Never classified transient, so withTransientRetry lets it propagate.
**/
export class ProviderBusyError extends Error {
  constructor(
    message: string,
    public readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = "ProviderBusyError";
  }
}

// Ceiling for a server-advertised Retry-After - a far-future or bogus header must not bench a provider for hours.
const MAX_RETRY_AFTER_MS = 15 * 60_000;

// Parse a Retry-After header (delay-seconds or HTTP-date) into a bounded millisecond delay; null when absent/unparseable.
export function retryAfterMsFromHeader(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  return Math.min(Math.max(0, at - Date.now()), MAX_RETRY_AFTER_MS);
}

/**
 * Socket error codes a failed fetch can carry in its cause chain - all mean the request never became an HTTP exchange
 * (connect timed out, connection reset, DNS blip), i.e. network trouble worth a retry, not a bad request.
**/
const TRANSIENT_SOCKET_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

interface ErrorWithCode extends Error {
  code?: string;
}

/**
 * Transport-level fetch failure. Node reports these as TypeError "fetch failed" with the socket error nested in `cause` -
 * typically an AggregateError (one Error per tried address) carrying the errno as its own `code`.
 * Walks the whole chain so source-labeled rethrows (genreFetch's runSourceTask) stay classified as transport too.
**/
export function isTransportError(err: unknown): boolean {
  let node: unknown = err;
  while (node instanceof Error) {
    const e = node as ErrorWithCode;
    const fetchFailed = e.name === "TypeError" && e.message === "fetch failed";
    if ((e.code != null && TRANSIENT_SOCKET_CODES.has(e.code)) || fetchFailed)
      return true;
    node = e.cause;
  }
  return false;
}

// First transient socket code in the cause chain, for error messages.
export function transportErrorCode(err: unknown): string | null {
  let node: unknown = err;
  while (node instanceof Error) {
    const code = (node as ErrorWithCode).code;
    if (code != null && TRANSIENT_SOCKET_CODES.has(code)) return code;
    node = (node as ErrorWithCode).cause;
  }
  return null;
}

/**
 * Transient errors get one retry, then the entry is skipped - never written as a cached miss, so systemic breakage (e.g. credentials gone bad) can't  poison the cache.
 * "request failed: 200" is a provider answering HTTP 200 with an error body - ScreenScraper's plain-text validation errors for a recherche it rejects -
 * which is per-request trouble, never a reason to abort the whole batch on its own.
 * ProviderBusyError is deliberately NOT transient: a busy provider is routed around, never retried in place.
**/
export function isTransientError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof ProviderBusyError) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    /request failed: (200|429|5\d\d)/.test(err.message) ||
    isTransportError(err)
  );
}

/**
 * Run `fn`, retrying once after a short pause when it fails with a transient error.
 * Non-transient errors rethrow immediately (both attempts); a second transient failure comes back as `{ ok: false, error }`
 * so each caller can apply its own skip policy (the bulk matcher rethrows, the genre backfill parks the entry).
**/
export async function withTransientRetry<T>(
  fn: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: Error }> {
  const asError = (err: unknown): Error =>
    err instanceof Error ? err : new Error(String(err));
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    if (!isTransientError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  try {
    return { ok: true, value: await fn() };
  } catch (retryErr) {
    if (!isTransientError(retryErr)) throw retryErr;
    return { ok: false, error: asError(retryErr) };
  }
}
