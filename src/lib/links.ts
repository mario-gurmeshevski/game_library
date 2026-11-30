export const LINK_CATEGORIES = ["Emulator", "ROM", "DAT Files"] as const;
export type LinkCategory = (typeof LINK_CATEGORIES)[number];

export const LINK_CATEGORY_DEFAULT: LinkCategory = LINK_CATEGORIES[0];

function isLinkCategory(value: string): value is LinkCategory {
  return (LINK_CATEGORIES as readonly string[]).includes(value);
}

interface LinkInput {
  title: string;
  url: string;
  description: string | null;
  category: string;
}

type ParseLinkResult = { ok: true; value: LinkInput } | { ok: false; error: string };

function readString(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  if (value == null) return null;
  if (typeof value !== "string") return null;
  return value.trim();
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

type CheckResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Single source of truth for the per-field rules, shared by parseLinkInput (POST) and parseLinkPatch (PATCH) so the two validation paths cannot drift apart.
 * Each check takes the already-trimmed value (or null when absent/non-string readString maps both to null)
 * required-ness is the caller's concern: always required for POST, "key in body" for PATCH.
**/
function checkTitle(title: string | null): CheckResult<string> {
  if (!title) return { ok: false, error: "title is required" };
  if (title.length > 100) return { ok: false, error: "title must be at most 100 characters" };
  return { ok: true, value: title };
}

function checkUrl(url: string | null): CheckResult<string> {
  if (!url) return { ok: false, error: "url is required" };
  if (url.length > 500) return { ok: false, error: "url must be at most 500 characters" };
  if (!isHttpUrl(url)) return { ok: false, error: "url must be a valid http(s) URL" };
  return { ok: true, value: url };
}

function checkDescription(description: string | null): CheckResult<string | null> {
  if (description && description.length > 300) {
    return { ok: false, error: "description must be at most 300 characters" };
  }
  return { ok: true, value: description || null };
}

function checkCategory(category: string | null): CheckResult<string> {
  if (!category || !isLinkCategory(category)) {
    return { ok: false, error: `category must be one of: ${LINK_CATEGORIES.join(", ")}` };
  }
  return { ok: true, value: category };
}

/**
 * Validate a useful-link payload from an API request body. All fields are trimmed; description falls back to empty and category to the default when absent.
 * Category must be one of LINK_CATEGORIES.
**/
export function parseLinkInput(body: unknown): ParseLinkResult {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  const title = checkTitle(readString(record, "title"));
  if (!title.ok) return title;
  const url = checkUrl(readString(record, "url"));
  if (!url.ok) return url;
  const description = checkDescription(readString(record, "description"));
  if (!description.ok) return description;
  const category = checkCategory(readString(record, "category") || LINK_CATEGORY_DEFAULT);
  if (!category.ok) return category;

  return {
    ok: true,
    value: { title: title.value, url: url.value, description: description.value, category: category.value },
  };
}

type ParseLinkPatchResult = { ok: true; value: Partial<LinkInput> } | { ok: false; error: string };

/**
 * Validate a partial useful-link payload for PATCH: at least one recognized field, each provided field held to the same rules as parseLinkInput.
 * `description: null` (or an empty string) clears it; absent fields are left untouched.
**/
export function parseLinkPatch(body: unknown): ParseLinkPatchResult {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  const patch: Partial<LinkInput> = {};
  let provided = 0;

  if ("title" in record) {
    const title = checkTitle(readString(record, "title"));
    if (!title.ok) return title;
    patch.title = title.value;
    provided++;
  }

  if ("url" in record) {
    const url = checkUrl(readString(record, "url"));
    if (!url.ok) return url;
    patch.url = url.value;
    provided++;
  }

  if ("description" in record) {
    if (record.description == null) {
      patch.description = null;
    } else if (typeof record.description !== "string") {
      // Unlike POST (where readString silently drops a non-string), a typed description in a patch is a client error.
      return { ok: false, error: "description must be a string" };
    } else {
      const description = checkDescription(record.description.trim());
      if (!description.ok) return description;
      patch.description = description.value;
    }
    provided++;
  }

  if ("category" in record) {
    const category = checkCategory(readString(record, "category"));
    if (!category.ok) return category;
    patch.category = category.value;
    provided++;
  }

  if (provided === 0) {
    return { ok: false, error: "Provide at least one of: title, url, description, category" };
  }
  return { ok: true, value: patch };
}
