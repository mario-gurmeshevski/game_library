/**
 * The three provider rate gates, created once here so every module shares the same instance.
 *
 * The gates live in this leaf module (not inside each provider client) so every consumer - the genre fetch's per-provider pipelines, the catalog sync,
 * the credential tests - shares one instance per provider: the pacing, and with it the quota burn, must hold no matter who is requesting.
 * Importing gates from the clients into health (while the clients import busy-error types from rateGate) would tangle the module graph.
 *
 * Keeping one gate per provider also keeps the Settings-page credential test on the account's real pacing:
 * it queues on the same ScreenScraper gate as a running genre fetch, so the probe never outpaces the pacing the account is already experiencing.
**/

import { createRateGate } from "./rateGate";

// IGDB allows 4 requests/second.
export const igdbGate = createRateGate(275);
// ScreenScraper community quotas: ~1 request/1.2s stays far under the account limits.
export const ssGate = createRateGate(1200);
// RAWG free plan ≈ 1,000 requests/hour.
export const rawgGate = createRateGate(3700);
