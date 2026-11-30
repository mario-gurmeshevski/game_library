import { NextResponse } from "next/server";
import {
  credentialFields,
  credentialValues,
  parseCredentialInput,
  saveCredentialOverrides,
} from "@/lib/settings";
/** 
 * Effective credential fields (masked previews) plus their origin. `?reveal=1` additionally returns the plaintext values for the page's unhide  toggle
 * the app has no authentication anywhere, so the mask is a shoulder-surfing guard, not access control.
**/
export async function GET(request: Request) {
  const fields = await credentialFields();
  if (new URL(request.url).searchParams.has("reveal")) {
    return NextResponse.json({ fields, values: await credentialValues() });
  }
  return NextResponse.json({ fields });
}

/**
 * Save changed fields. Non-empty values become overrides; empty values delete the override so the field reads as unset.
 * Changes apply immediately - credentials are resolved per request.
**/
export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseCredentialInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  await saveCredentialOverrides(parsed.value);
  const fields = await credentialFields();
  return NextResponse.json({ fields });
}
