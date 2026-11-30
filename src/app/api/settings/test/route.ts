import { NextResponse } from "next/server";
import { testAiEndpoint } from "@/lib/ai/ai";
import { testIgdbCredentials } from "@/lib/providers/igdb";
import { effectiveCredentialValues, parseCredentialInput } from "@/lib/settings";
import { testRawgKey } from "@/lib/providers/rawg";
import { testScreenscraperCredentials } from "@/lib/providers/screenscraper";
import type { ProviderTestResult } from "@/lib/types";

/**
 * Validate credentials without saving: typed-in form values win over saved overrides - exactly what a save of those fields would run with.
 * Runs all provider checks; the response is always 200 because a failed check is a result, not a transport error.
 * A provider without any credentials is reported as skipped, not failed.
**/
export async function POST(request: Request) {
  let submitted: Partial<Record<string, string>> = {};
  try {
    const body = (await request.json()) as unknown;
    const parsed = parseCredentialInput(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    submitted = parsed.value;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const values = await effectiveCredentialValues(submitted);

  // The three provider checks are independent - run them concurrently so the worst case is the slowest single provider, not the sum of all three.
  const notConfigured = (error: string): ProviderTestResult => ({
    ok: false,
    skipped: true,
    error,
  });
  const [igdb, screenscraper, rawg, ai] = await Promise.all([
    values.IGDB_CLIENT_ID && values.IGDB_CLIENT_SECRET
      ? testIgdbCredentials(values.IGDB_CLIENT_ID, values.IGDB_CLIENT_SECRET)
      : Promise.resolve(notConfigured("Client id and secret are both required")),
    values.SCREENSCRAPER_USER &&
    values.SCREENSCRAPER_PASSWORD &&
    values.SCREENSCRAPER_DEVID &&
    values.SCREENSCRAPER_DEV_PASSWORD
      ? testScreenscraperCredentials({
          ssid: values.SCREENSCRAPER_USER,
          sspassword: values.SCREENSCRAPER_PASSWORD,
          devid: values.SCREENSCRAPER_DEVID,
          devpassword: values.SCREENSCRAPER_DEV_PASSWORD,
        })
      : Promise.resolve(notConfigured("All four fields are required")),
    values.RAWG_API_KEY
      ? testRawgKey(values.RAWG_API_KEY)
      : Promise.resolve(notConfigured("API key is required")),
    values.AI_ENDPOINT_URL && values.AI_MODEL
      ? testAiEndpoint(
          values.AI_ENDPOINT_URL,
          values.AI_MODEL,
          values.AI_API_KEY,
        )
      : Promise.resolve(notConfigured("Endpoint URL and model are required")),
  ]);

  return NextResponse.json({ igdb, screenscraper, rawg, ai });
}
