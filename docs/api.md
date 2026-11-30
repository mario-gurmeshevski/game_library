# API Reference

All endpoints live under `/api` and speak JSON. There is no authentication — the app targets trusted home networks (see the README's security notes). Enum-like filter values (`status`, `region`, `genre`, `players`) are rejected with `400`, and unknown ids return `404`; an unknown `platform` slug simply matches nothing, and unknown `sort` / `order` values or non-numeric paging fall back to their defaults.

The game status vocabulary is `none | have | want | delete` (`delete` = owned but queued for deletion).

## Games

### `GET /api/games`

Paginated, filterable game list.

| Query param | Values                                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `q`         | free-text name search (contains)                                                                                                                               |
| `platform`  | platform slug or `all`                                                                                                                                         |
| `region`    | `USA / Europe / Japan / Asia / World / Other`, a PC storefront (`Steam / Epic Games / GOG / Xbox / EA App / Ubisoft Connect / Battle.net / Itch.io`), or `all` |
| `category`  | free-form (from the datfiles or inferred for FBNeo/MAME, e.g. `Games`, `Demos`, `Hacks`, `Bootlegs`) or `all`                                                  |
| `genre`     | genre slug, `none` (untagged games), or `all`                                                                                                                  |
| `status`    | `none / have / want / delete / all`                                                                                                                            |
| `players`   | `1` = multiplayer (2+ players) only                                                                                                                            |
| `sort`      | `name / sizeBytes / status / updatedAt / platform / releaseDate / rating` (default `name`; unknown release dates and unrated games sort last)                  |
| `order`     | `asc / desc` (default `asc`)                                                                                                                                   |
| `page`      | ≥ 1 (default 1)                                                                                                                                                |
| `pageSize`  | 1–200 (default 100)                                                                                                                                            |

Response: `{ total, page, pageSize, games: GameDTO[] }` where `GameDTO` carries `id, name, category, region, regionGroup, sizeBytes, discNumber, status, maxPlayers, releaseDate, description, rating, genres[], platform { slug, name }` (`releaseDate` is `"YYYY[-MM[-DD]]"` or null; `maxPlayers` is null when unknown — never 0, so multiplayer = `maxPlayers >= 2`; `description` is the game summary shown when a row is expanded — the first one IGDB, ScreenScraper or RAWG reports, whitespace-collapsed and capped at 2000 characters — null when not fetched yet; `rating` is the 0-100 average of community scores from the providers, null when nobody voted; `englishName` — the cached English translation of a localized title — is attached only while the Settings → Preferences "Show English names" toggle is on and the title has a translation).

### `POST /api/games`

Manually add one game (PC games — storefronts Redump has no datfiles for). Body:

```json

{ "name": "Half-Life 2", "storefront": "Steam", "status": "have" }

```

- `name` is required; `storefront` must be a known PC store (optional — the store lands in the game's region fields, so the Region filter slices the PC platform by store); `status` defaults to `have`.

- Games live on the dat-less `pc` platform, created on first add. Dat re-imports never touch it, so hand-added games survive container restarts.

- `409` when the name already exists on the PC platform. Response: the created `GameDTO` (`201`).

### `PATCH /api/games/:id`

Update one game's status and/or genre tags, or repair its provider-fetched data. Body (status/genres, or description on its own):

```json

{ "status": "have", "genres": ["fighting", "action"] }

```

- `genres` must be an array of known genre slugs; `[]` clears the tags.

- Genre writes propagate to every same-name regional variant on the platform (they normalize to one title) and to the game's copies on other non-handheld consoles (the sharing groups described under [Providers → Lookup Behavior](providers.md#lookup-behavior)); handheld copies and copies that carry their own hand-pick are left alone. Manual picks are cached in `GenreLookup` so dat re-imports restore them; a manual clear (`"genres": []`) also drops the cached lookup — and reverts the copies that pick had reached — so re-imports don't resurrect the tags.

- `{ "description": null }` is the wrong-match repair: it clears the description **and rating** (and re-opens the cache entry) on every same-title variant, then immediately re-queries IGDB and writes back the fresh description, rating, player count, and release date when reported. Genre tags are never touched. When IGDB is unconfigured the cleared state stands and is retried by the next genre fetch; when the re-query itself fails the same applies and the response carries `refetchError` with the error text.

- Response: the updated `GameDTO` plus `updatedGameIds` — every game id the write touched.

### `DELETE /api/games/:id`

Delete a manually added game. Refused (`400`) for games on dat-backed platforms — those rows belong to their datfile and a re-import would resurrect a deleted entry; only hand-added games (PC platform) can be removed. Response: `{ ok: true }`, or `404` for unknown ids.

### `POST /api/games/bulk-match`

Match pasted titles against the imported catalog. Body:

```json

{ "platform": "sony-playstation", "titles": ["crash bandicoot"], "status": "have" }

```

- `platform` is a slug or `"all"`; `titles` is 1–100 strings (each cut to 200 characters, blank ones dropped); `status` is required — any status. An unknown platform slug is a `404`.

- Lines match case-insensitively with parenthesised metadata stripped and dat-style suffixed articles restored ("Way Out, A" and "A Way Out" are the same title), so pastes work whether copied from a Redump set or a store library; without a region on the line, all regional variants count. A line that spells out a row's full name is taken directly without the review popup — "Arkanoid (World, oldest rev)" marks exactly that revision, where the bare "Arkanoid" would offer every variant as choices. Unmatched titles get one IGDB canonicalization attempt when credentials are configured.

- Response: `{ results, igdbConfigured }` where each result carries the `query` line it answers and is `{ outcome: "matched", matchedName, platformName?, marked }`, `{ outcome: "not_found" }`, or `{ outcome: "needs_pick", options, preselect }` for ambiguous matches (the review popup resolves these).

- The title index is cached per platform for 60 s (invalidated on imports and platform deletes) so chunked requests don't rescan the catalog.

### `POST /api/games/bulk-match/apply`

Apply review-popup picks. Body: `{ "gameIds": [1, 2, 3], "status": "have" }` (1–5000 ids). Response: `{ marked }`.

### `POST /api/games/bulk-add`

Add a pasted list of titles to the PC platform (e.g. copied from a Steam library). Body:

```json

{ "names": ["Hollow Knight", "Celeste"], "storefront": "Steam", "status": "have" }

```

- `names` is 1–1000 non-empty strings; `storefront` and `status` follow the same rules as `POST /api/games`.

- Every line reports individually: duplicates against the library and against earlier lines of the same paste are skipped, not errors. Response (`201`): `{ added, results: [{ name, ok } | { name, ok: false, error }] }` in paste order.

## Platforms (Datasets)

### `POST /api/platforms`

Upload datfiles. multipart form data with one or more `files` entries (`.dat` / `.xml`, ≤ 128 MB each). Each file is parsed, imported (statuses and tags preserved by name), and persisted into the data directory for the Docker re-import. Response:

```json

{ "results": [{ "fileName": "…", "ok": true, "slug": "…", "name": "…",
                "status": "imported | updated | unchanged",
                "gameCount": 1234, "preserved": 12 }],
  "platforms": [PlatformMeta] }

```

Failures report per-file `{ fileName, ok: false, error }`, including the case where the import succeeded but persisting the datfile failed (the import would not survive a container restart), and dats whose platform slug collides with the manually created PC platform (refused — the import would delete its hand-added games).

### `DELETE /api/platforms/:slug`

Delete a platform, all of its games and tags, and its datfiles from the data directory. Response: the deleted platform's row, `{ id, slug, name, gameCount }`.

## Genres

### `GET /api/genres`

Status of tagging and the game-data job. A `job` query parameter (`GET /api/genres?job=1`) returns only `{ job }`, straight from memory with no table scan — that is what the panel polls while a run is active. Full response:

```json

{ "configured": true, "screenscraperConfigured": true, "rawgConfigured": false,
  "totalGames": 58671, "taggedGames": 967, "pendingLookups": 33977,
  "exhaustedLookups": 5, "parkedLookups": 0, "busLookups": 5,
  "catalog": { "syncedAt": "2026-09-10T09:00:00Z", "total": 52, "mapped": { "igdb": 40, "ss": 33, "rawg": 18 } },
  "job": GenreJobState }

```

`job` is `{ running, mode, processed, matched, missed, taggedGames, skipped, deferred, remaining, batch, startedAt, finishedAt, lastError, etaSeconds, busySources }` (`batch` is the 1-based number of the batch last processed) — `mode` distinguishes a plain fetch (`"fetch"`) from a full recheck (`"recheck"`), `missed` counts lookups that settled with no match and no skip (providers answered, or had nothing left to ask), `deferred` counts entries re-queued mid-run while a provider they needed was busy, and `busySources` lists providers whose circuit is open right now. The heavy counts are cached (3 s while a job runs, 15 s idle). `exhaustedLookups` counts titles every available provider genuinely answered "no match" for; `parkedLookups` counts titles benched after repeated provider timeouts/errors (no provider ever answered — they are not no-matches); `busLookups` is their sum — the titles every fetch run re-queries after the fresh work. `pendingLookups`, `exhaustedLookups`, `parkedLookups` and `busLookups` cover the "Games" category only; `totalGames` and `taggedGames` count every category.

### `POST /api/genres`

Body (all optional):

- `{}` — start the server-side fetch job (requires at least one provider configured): fresh pending lookups first, then the bus (exhausted misses + parked titles). Batches of 100 titles; "stop after batch" lands on that boundary. `400` when no provider is configured or a fetch is already running.

- `{ "recheck": true }` — start a full recheck instead: every non-manual lookup re-verified with fresh provider data, overwriting tags/players/dates/descriptions in place. Hand-picked tags (`GenreLookup.manual`) are skipped.

- `{ "clear": true }` — remove every genre tag, the entire lookup cache, and the per-game lookup fields (player counts, release dates, ratings, descriptions). Refused (`400`) while a job is running.

Response: `{ job }`, or `{ clearedGames, clearedLookups }` for clear.

### `DELETE /api/genres`

Ask the running job to stop after the current batch. Response: `{ job }`.

## Platform catalog

### `GET /api/catalog`

Stored provider mappings per platform (no provider traffic, except that the first request per server process may fetch RAWG's platform list when RAWG is configured and a catalog platform has no synced RAWG id): `{ syncedAt, total, mapped: { igdb, ss, rawg }, platforms: [{ slug, name, igdbId, ssId, rawgId, note, syncedAt }] }`. `mapped` counts platforms each provider covers; `note` explains anything less than a clean sync match ("ambiguous: …", "changed from 167").

### `POST /api/catalog`

Re-sync against the live provider platform lists (IGDB `/v4/platforms` paginated by offset, ScreenScraper `systemesListe.php`, RAWG `/platforms` paginated by cursor). Unconfigured providers are skipped; a configured provider that fails is reported, not fatal. Response:

```json

{ "syncedAt": "2026-09-10T09:00:00Z",
  "providers": { "igdb": { "status": "ok", "fetched": 220 }, "ss": { "status": "ok", "fetched": 262 }, "rawg": { "status": "skipped" } },
  "platforms": [{ "slug": "sony-playstation-5", "name": "Sony - PlayStation 5", "igdbId": 167, "ssId": 284, "rawgId": 187, "note": null }],
  "updatedPlatforms": 17 }

```

## Settings

### `GET /api/settings`

Credential fields with masked previews: `{ "fields": { "IGDB_CLIENT_SECRET": { "masked": "••••", "source": "settings" }, … } }` (`source` is `settings` or `none`). `?reveal=1` additionally returns `values` with the plaintext (the Settings page's unhide toggle) — the app has no authentication anywhere, so the mask is a shoulder-surfing guard, not access control. Only the secret keys (`IGDB_CLIENT_SECRET`, `SCREENSCRAPER_PASSWORD`, `SCREENSCRAPER_DEV_PASSWORD`, `RAWG_API_KEY`, `AI_API_KEY`) come back masked; every other key returns its real value in `masked`, and an unset field is `{ masked: "", source: "none" }`. Any `reveal` parameter (not only `=1`) returns the plaintext.

### `PUT /api/settings`

Save settings. Body: `{ "fields": { "IGDB_CLIENT_ID": "…", … } }` with any of these keys: `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET`, `SCREENSCRAPER_USER`, `SCREENSCRAPER_PASSWORD`, `SCREENSCRAPER_DEVID`, `SCREENSCRAPER_DEV_PASSWORD`, `RAWG_API_KEY`, `AI_ENABLED`, `AI_ENDPOINT_URL`, `AI_MODEL`, `AI_API_KEY`, `TRANSLATE_ENABLED`, `SHOW_ENGLISH_NAME`. An unknown key is a `400`, as is a non-string value, a value over 500 characters, or one containing control characters; values are trimmed. Fields absent from the body keep their saved value; an empty string clears it. Response: the masked field map (same shape as GET).

### `POST /api/settings/test`

Validate credentials without saving. Body: `{ "fields": { … } }` with the same keys as `PUT` — typed-in values win over saved ones (exactly what a save would run with). Response:

```json

{ "igdb":      { "ok": true },
  "screenscraper": { "ok": false, "skipped": true, "error": "All four fields are required" },
  "rawg":      { "ok": false, "skipped": true, "error": "API key is required" },
  "ai":        { "ok": true } }

```

The `ai` probe calls the endpoint's model list and fails — naming up to five available model ids — when the configured model isn't among them; a passing probe is just `{ "ok": true }`.

## Translation Models

The Settings page's Title Translation card manages the local OPUS-MT translation models (one per source language, all translating to English). Downloads are serialized server-side; only these two endpoints ever touch the network for translation.

### `GET /api/translation-models`

The catalog with each model's on-disk state:

```json

{ "models": [ { "lang": "fr", "label": "French", "modelId": "Xenova/opus-mt-fr-en",
                "sizeBytes": 113246208, "recommended": true,
                "downloaded": true, "sizeOnDisk": 112975104 }, … ] }

```

`sizeBytes` is the approximate one-time download footprint; `sizeOnDisk` (measured) is present only once downloaded. Models live under `data/models/`.

### `POST /api/translation-models`

Download one model. Body: `{ "lang": "fr" }`. Unknown languages are a `400`; a failed download is a `502` with the error text. Response: `{ "model": <updated status, same shape as the GET entries> }`. Re-downloading a complete model is a no-op.

## Translation Status

### `GET /api/translation-status`

Progress of the title-translation cache, polled by the nav-bar status badge. Counts Games-category titles whose dat region or script implies a non-English language, grouped by source language and classified against the `TranslatedTitle` cache (a row with text or `""` = translated; no row or a `null` row = pending):

```json

{ "enabled": true,
  "translatedGames": 140, "totalGames": 570, "pendingGames": 430,
  "languages": [ { "lang": "es", "label": "Spanish", "translated": 100, "total": 500,
                   "modelAvailable": true },
                 { "lang": "el", "label": "EL", "translated": 0, "total": 5,
                   "modelAvailable": false }, … ] }

```

Languages sort by outstanding games (pending desc, then total desc). `modelAvailable` is false when the language's model isn't downloaded (or doesn't exist — e.g. Greek, Hebrew, Norwegian): those titles can't translate until it is. The scan is full-table, so responses come from a short-lived server cache (3s while a genre fetch runs, 15s idle).

## AI Assistant

### `GET /api/ai/chat`

Whether the assistant is usable: `{ "available": true }` — enabled (Settings kill-switch — opt-out: with no `AI_ENABLED` value saved the assistant is enabled) **and** endpoint URL + model are set. The chat circle renders only while this is true.

### `POST /api/ai/chat`

Ask for recommendations. Body:

```json

{ "message": "a co-op game for 2 players",
  "history": [{ "role": "user", "content": "…" }, { "role": "assistant", "content": "…" }] }

```

- `message` is required (≤ 2000 chars); `history` is optional — entries of `{ role: "user"|"assistant", content }` up to 4000 chars each, cut to the last 8 when more are sent (the client keeps the transcript).

- The server builds a candidate catalog from the library (keyword-scored against the message, player-count aware, descriptions excerpted), sends it as context to the configured OpenAI-compatible endpoint, and returns `{ "reply": "…" }`.

- `400` when the assistant is disabled or unconfigured or the body is invalid; `502` with the provider's error when the endpoint call fails or exceeds the 90-second budget.

## Misc

### `GET /api/meta`

Filter-bar metadata plus the app version: `{ version, platforms: PlatformMeta[], categories: string[], regionGroups: string[], genres: GenreOption[] }` where `PlatformMeta` is `{ slug, name, gameCount, datVersion, datDate }`. `regionGroups` lists the real region groups plus the PC storefronts.

### `GET /api/stats?category=Games`

Completion stats, scoped to one category — `Games` unless `category` says otherwise, `all` for everything: `{ category, overall { total, have, want, delete }, sizes { have, want, delete }, platforms: PlatformStats[] }`. `sizes` sums the marked games' bytes across all platforms; each `PlatformStats` entry (`{ slug, name, total, have, want, delete }`) carries counts only, sorted owned-first.

### `GET /api/links`

Useful-links board (the Links page): `{ links: UsefulLinkDTO[] }`.

### `POST /api/links`

Create a link. Body: `{ "title": "…", "url": "https://…", "description": "…", "category": "ROM" }`. `title` (≤ 100 chars) and an http(s) `url` (≤ 500 chars) are required; `description` (≤ 300 chars) and `category` are optional — `category` must be one of `Emulator` (the default), `ROM`, `DAT Files`. Response: the created `UsefulLinkDTO` (`201`).

### `PATCH /api/links/:id`

Update any subset of a link's fields — same rules as `POST`, at least one field required (`400` otherwise); `description: null` or `""` clears it. Response: the updated `UsefulLinkDTO`.

### `DELETE /api/links/:id`

Delete a link. Response: `{ id }`.
