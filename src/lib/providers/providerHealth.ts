/**
 * Per-provider health: the "is this source busy?" answer the fetch router needs.
 *
 * A provider is busy when its circuit is open, which happens for two reasons:
 * it answered with ProviderBusyError (429 / ScreenScraper 430-431) - the circuit reopens after the server's Retry-After when one was sent,
 * else DEFAULT_BUSY_MS;
 * it failed TRANSIENT_FAILURES_TO_BUSY times in a row on timeouts/5xx/network blips - three straight is a provider (or the network path to it) that is effectively down,
 * not one flaky request.
 *
 * Busy is deliberately not fatal: the router sends titles to their other available providers and benches this one until `openUntil` passes.
 * When every source a title could use is busy, the title parks on the bus and the next fetch run retries it.
 *
 * Per-process state, like the gates and the job itself - a restart simply starts with every circuit closed.
**/

import { SOURCE_ORDER, type SourceKey } from "../genres/lookupState";
import { isTransientError, ProviderBusyError } from "./rateGate";

const DEFAULT_BUSY_MS = 60_000;
const TRANSIENT_FAILURES_TO_BUSY = 3;

interface SourceHealth {
  openUntil: number;
  consecutiveTransient: number;
}

const health: Record<SourceKey, SourceHealth> = {
  igdb: { openUntil: 0, consecutiveTransient: 0 },
  ss: { openUntil: 0, consecutiveTransient: 0 },
  rawg: { openUntil: 0, consecutiveTransient: 0 },
};

export function isProviderBusy(source: SourceKey, now = Date.now()): boolean {
  return health[source].openUntil > now;
}

export function busySources(now = Date.now()): SourceKey[] {
  return SOURCE_ORDER.filter((source) => isProviderBusy(source, now));
}

/**
 * Record a failed request against its source. Busy errors open the circuit immediately for theadvertised delay;
 * transient errors only open it on a streak (one timeout is a blip, three is anoutage).
 * Hard errors (bad credentials, unparsable requests) leave the circuit closed - thosesurface as job errors instead, because routing around them would hide a real problem.
**/
export function noteProviderFailure(
  source: SourceKey,
  err: unknown,
  now = Date.now(),
): void {
  const state = health[source];
  if (err instanceof ProviderBusyError) {
    state.openUntil = now + (err.retryAfterMs ?? DEFAULT_BUSY_MS);
    state.consecutiveTransient = 0;
    return;
  }
  if (isTransientError(err)) {
    state.consecutiveTransient += 1;
    if (state.consecutiveTransient >= TRANSIENT_FAILURES_TO_BUSY) {
      state.openUntil = now + DEFAULT_BUSY_MS;
      state.consecutiveTransient = 0;
    }
  }
}

// Any answered request proves the provider is reachable again; a fresh streak must start over.
export function noteProviderSuccess(source: SourceKey): void {
  health[source].consecutiveTransient = 0;
}
