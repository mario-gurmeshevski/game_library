/**
 * Credential settings storage. Values saved on the Settings page live in the Setting table and take effect immediately (credentials are resolved per request).
 * This is the only source for API credentials - nothing is read from the environment.
 **/

import { prisma } from "./prisma";
import { decryptSecret, encryptSecret } from "./secretBox";
import type { CredentialField } from "./types";

const CREDENTIAL_KEYS = [
  "IGDB_CLIENT_ID",
  "IGDB_CLIENT_SECRET",
  "SCREENSCRAPER_USER",
  "SCREENSCRAPER_PASSWORD",
  "SCREENSCRAPER_DEVID",
  "SCREENSCRAPER_DEV_PASSWORD",
  "RAWG_API_KEY",
  // AI assistant (OpenAI-compatible endpoint; local servers need no API key).
  "AI_ENABLED",
  "AI_ENDPOINT_URL",
  "AI_MODEL",
  "AI_API_KEY",
  // Title translation opt-in switch (matching/translation.ts); absent row = disabled.
  "TRANSLATE_ENABLED",
  // Display preference: show a localized title's cached English translation in a row's expanded view (api/games attaches englishName only when this reads "true").
  "SHOW_ENGLISH_NAME",
] as const;

export type CredentialKey = (typeof CREDENTIAL_KEYS)[number];

// Values shown masked on the Settings page (shoulder-surfing guard). Non-secret values stay readable.
const SECRET_KEYS: ReadonlySet<CredentialKey> = new Set([
  "IGDB_CLIENT_SECRET",
  "SCREENSCRAPER_PASSWORD",
  "SCREENSCRAPER_DEV_PASSWORD",
  "RAWG_API_KEY",
  "AI_API_KEY",
] satisfies CredentialKey[]);

/**
 * Values stored encrypted at rest (see secretBox.ts).
 * Only the AI key is encrypted so far; migrating the provider credentials is a possible follow-up since encryptSecret/decryptSecret are key-agnostic.
**/
const ENCRYPTED_KEYS: ReadonlySet<CredentialKey> = new Set([
  "AI_API_KEY",
] satisfies CredentialKey[]);

const MAX_VALUE_LENGTH = 500;

const isCredentialKey = (value: string): value is CredentialKey =>
  (CREDENTIAL_KEYS as readonly string[]).includes(value);

/**
 * Cached override read. resolveCredentials() runs several times per request in the genre pipeline (source-configured checks, per-lookup credentials),
 * and each uncached read is a Setting table round-trip. The app is single-process and saveCredentialOverrides() clears the cache,
 * so saves still take effect immediately - the cache only collapses repeated reads. Encrypted values are decrypted here once, so every consumer sees plaintext;
 * an undecryptable value (master key lost) is logged and treated as unset rather than breaking the whole Settings page over one key.
**/
let overridesCache: Promise<Map<string, string>> | null = null;

function getCredentialOverrides(): Promise<Map<string, string>> {
  overridesCache ??= prisma.setting
    .findMany({ where: { key: { in: [...CREDENTIAL_KEYS] } } })
    .then(async (rows) => {
      const out = new Map<string, string>();
      for (const row of rows) {
        let value = row.value.trim();
        try {
          value = await decryptSecret(value);
        } catch (err) {
          console.error(
            `Failed to decrypt setting ${row.key}, treating it as unset:`,
            err instanceof Error ? err.message : err,
          );
          value = "";
        }
        out.set(row.key, value);
      }
      return out;
    })
    .catch((err) => {
      // A failed read must not poison the cache.
      overridesCache = null;
      throw err;
    });
  return overridesCache;
}

// Effective value per key: the saved value when present, else "". Values are trimmed so stray quotes/whitespace never reach the APIs verbatim.
export async function resolveCredentials<T extends CredentialKey>(
  keys: readonly T[],
): Promise<{ [K in T]: string }> {
  const overrides = await getCredentialOverrides();
  const out = {} as { [K in T]: string };
  for (const key of keys) {
    out[key] = overrides.get(key) ?? "";
  }
  return out;
}

/**
 * Masked previews for GET /api/settings. The mask is a shoulder-surfing guard, not access control - the app has no authentication anywhere,
 * and the Settings page can fetch the plaintext via ?reveal=1 (credentialValues) for its unhide toggle.
 * The AI key among them is additionally encrypted at rest in the Setting table (secretBox.ts); the provider secrets are stored as plain text.
 * Non-secret keys return their real value in `masked` (despite the name) so the Settings page can show the saved endpoint/model instead of bullets.
 * The UI can still edit and clear fields: untouched inputs match the baseline and are omitted from PUT (which keeps the saved values), and clearing sends "" which deletes the override.
**/
export async function credentialFields(): Promise<Record<CredentialKey, CredentialField>> {
  const overrides = await getCredentialOverrides();
  const out = {} as Record<CredentialKey, CredentialField>;
  for (const key of CREDENTIAL_KEYS) {
    const value = overrides.get(key) ?? "";
    if (!value) {
      out[key] = { masked: "", source: "none" };
    } else if (SECRET_KEYS.has(key)) {
      out[key] = { masked: "••••", source: "settings" };
    } else {
      out[key] = { masked: value, source: "settings" };
    }
  }
  return out;
}

// Plaintext values for the Settings page's unhide toggle (?reveal=1 on GET /api/settings).
export async function credentialValues(): Promise<Record<CredentialKey, string>> {
  const overrides = await getCredentialOverrides();
  const out = {} as Record<CredentialKey, string>;
  for (const key of CREDENTIAL_KEYS) {
    out[key] = overrides.get(key) ?? "";
  }
  return out;
}

/**
 * Effective values for the test endpoint: what's typed in the form wins over what's saved - i.e. exactly what a save of those fields would run with.
 * An explicitly cleared field (sent as "") must count as typed, or Test would pass on the saved value that Save is about to delete.
**/
export async function effectiveCredentialValues(
  submitted: Partial<Record<CredentialKey, string>>,
): Promise<Record<CredentialKey, string>> {
  const overrides = await getCredentialOverrides();
  const out = {} as Record<CredentialKey, string>;
  for (const key of CREDENTIAL_KEYS) {
    out[key] = (submitted[key] ?? overrides.get(key) ?? "").trim();
  }
  return out;
}

/**
 * Shared runner for the Settings page's provider test buttons: turns a throwing probe into the uniform { ok, error } shape the test endpoint returns,
 * keeping the Error message when there is one.
**/
export async function runCredentialTest(
  probe: () => Promise<unknown>,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await probe();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

type ParseCredentialResult =
  | { ok: false; error: string }
  | { ok: true; value: Partial<Record<CredentialKey, string>> };

export function parseCredentialInput(body: unknown): ParseCredentialResult {
  if (typeof body !== "object" || body === null) return { ok: false, error: "Invalid body" };
  const raw = (body as { fields?: unknown }).fields;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Expected a `fields` object" };
  }
  const value: Partial<Record<CredentialKey, string>> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!isCredentialKey(key)) return { ok: false, error: `Unknown settings key: ${key}` };
    if (typeof entry !== "string") return { ok: false, error: `Value for ${key} must be a string` };
    const trimmed = entry.trim();
    if (trimmed.length > MAX_VALUE_LENGTH) {
      return { ok: false, error: `Value for ${key} is too long (max ${MAX_VALUE_LENGTH} chars)` };
    }
    if (/[\r\n\u0000-\u001f]/.test(trimmed)) {
      return { ok: false, error: `Value for ${key} contains control characters` };
    }
    value[key] = trimmed;
  }
  return { ok: true, value };
}

// Persist the given fields: non-empty values are saved (encrypted for ENCRYPTED_KEYS), empty values unset the field (its provider treats it as missing).
export async function saveCredentialOverrides(
  fields: Partial<Record<CredentialKey, string>>,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const [key, value] of Object.entries(fields) as [CredentialKey, string][]) {
      if (value) {
        const stored = ENCRYPTED_KEYS.has(key)
          ? await encryptSecret(value)
          : value;
        await tx.setting.upsert({ where: { key }, create: { key, value: stored }, update: { value: stored } });
      } else {
        await tx.setting.deleteMany({ where: { key } });
      }
    }
  });
  // Credentials "take effect immediately" - drop the cached overrides so the next resolve reads the freshly saved values.
  overridesCache = null;
}
