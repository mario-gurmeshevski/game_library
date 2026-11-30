# Configuration

## `.env` file

| Variable       | Default                   | Description                                                                      |
| -------------- | ------------------------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL` | `file:./data/gamelist.db` | SQLite database location (Prisma connection string). Read outside Docker only — by the CLI scripts and `prisma db push`; a container's database path is fixed inside the image at `/app/data/gamelist.db` |
| `PORT`         | `3000`                    | Host port the container publishes (`"${PORT:-3000}:3000"` in `compose.yaml`)     |

Copy `.env.example` to `.env` for overrides — the defaults work out of the box. In a container deployment `PORT` is the only variable that reaches the stack (through compose's `${PORT:-3000}` interpolation): the app container reads neither `.env` nor `DATABASE_URL`. The two `tsx` scripts do not load `.env` either, so a custom `DATABASE_URL` must be exported in the shell for them.

## Settings Page

The **Settings** page is split into three tabs. **Accounts** holds the game-data providers (IGDB, ScreenScraper, RAWG) and the AI assistant; **Translation** holds the local translation models and translation's opt-in switch (see [Title Translation](#title-translation)); **Preferences** holds display toggles — currently *Show English names*, which reveals a localized title's cached English translation in a game row's expanded view (display-only; the stored name never changes). Everything is configured at runtime — not in `.env` — and values are stored in the database inside the `data/` volume (surviving redeploys) and apply immediately, no restart needed. Each provider's signup steps are in [Providers](providers.md).

The Settings page header shows the app version (`Game Library v…`) — the `package.json` version baked into the build, also served on `GET /api/meta` as `version` — so you can confirm which build a deployment is actually running.

Saved secrets are masked on read (`••••`); the page's unhide toggle reveals the plaintext (`?reveal=1`). The app has no authentication anywhere, so the mask is a shoulder-surfing guard, not access control.

## AI Assistant

The AI assistant is a chat circle in the bottom-right corner that recommends games from your library ("a co-op game for 2 players", "something like Zelda"). Any **OpenAI-compatible** endpoint works:

| Setting      | Example                                      | Notes                                                        |
| ------------ | -------------------------------------------- | ------------------------------------------------------------ |
| Endpoint URL | `http://localhost:11434/v1` (Ollama, LM Studio — outside Docker; see below when the app runs in a container) or `https://api.openai.com/v1` (hosted APIs, OpenRouter, Groq, …) | A full `…/chat/completions` URL also works                   |
| Model        | `llama3.1`, `gpt-4o-mini`, …                 | Required — **Test connection** names up to five of the endpoint's model ids when the one you entered isn't among them |
| API key      | `sk-…`                                       | Optional for local servers; **stored encrypted** in the database |

**Inside Docker, `localhost` is the app container itself**, so an Ollama or LM Studio running on the host is unreachable at `http://localhost:11434/v1`. Use `http://host.docker.internal:11434/v1` instead — built in on Docker Desktop (macOS / Windows); on Linux add `extra_hosts: ["host.docker.internal:host-gateway"]` to the `game-library` service in the compose file — or the host's LAN IP, which also covers a server on another machine.

Setup: fill the fields under **AI Assistant** on the Settings page — everything saves itself a moment after you stop typing. The chat circle appears once an endpoint and model are set. The **enabled** toggle on the same card is a kill-switch — turning it off removes the chat circle entirely.

### Recommended models

The assistant's job is small — a compact catalog slice plus a short chat history, with strict "recommend only from the catalog" rules — so a small **non-thinking** instruct model is all it takes, and bigger or reasoning-heavy models add latency without improving answers. Five current picks (local via Ollama or LM Studio):

|             Model              |                  Ollama command                     | RAM at 4-bit |                            Best when                                |
| ------------------------------ | --------------------------------------------------- | ------------ | ------------------------------------------------------------------- |
| Gemma 3 4B                     | `ollama pull gemma3:4b`                             |     ~3 GB    | Best overall balance of quality, speed, and instruction following   |
| Ministral 3 3B Instruct        | `ollama pull ministral-3:3b-instruct-2512-q4_K_M`   |     ~3 GB    | Best for strict prompts and reliable structured responses           |
| Llama 3.2 3B                   | `ollama pull llama3.2:3b`                           |     ~2 GB    | Best when memory use and broad compatibility matter most            |
| Granite 4 3B                   | `ollama pull granite4:3b`                           |     ~2 GB    | Best for RAG-style tasks and answering from supplied catalog data   |
| Phi-4-mini (3.8B)              | `ollama pull phi4-mini`                             |     ~3 GB    | Best for more complex requests while staying relatively lightweight |

**Avoid thinking/hybrid models** (Qwen 3.x default variants, DeepSeek-R1 distills, …): they generate 30–90s of hidden reasoning before every answer, which will trip reverse-proxy timeouts (504) and the app's own 90-second budget on slower hardware. If a reply ever feels slow, check whether the model you pulled is a thinking variant and switch to its plain instruct sibling.

Hosted APIs work too, and the *small* tiers (gpt-4o-mini, Gemini Flash, Claude Haiku class) are more than enough — a frontier model adds cost, not value, for catalog-grounded recommendations. Switching models later is a one-field edit on the Settings page.

### API-key encryption

Only the AI assistant's API key is encrypted: it is stored in the database as AES-256-GCM ciphertext, and the master key lives in `data/ai-secret.key` (created automatically on first save, mode `0600`). This protects the key when the SQLite file alone is leaked or shared — a database backup without the `data/` directory is useless to an attacker. It is *not* protection against someone with the whole `data/` directory: there is no user passphrase to derive the key from, so keep the volume itself private. Losing the key file simply degrades the saved API key to "unset" (logged server-side) — clear and re-enter it on the Settings page. The IGDB, ScreenScraper and RAWG credentials are stored as plain text.

### Where the AI's game knowledge comes from

Recommendations draw on each game's name, platform, genre tags, player count, release date, status, **community rating** (0-100 average of player scores from the providers, used to prefer better games when several fit), and **description**. Descriptions (IGDB summaries) and ratings are captured by the same fetch as genres — run **Games → Manage → Game data → Fetch game data** once after upgrading to backfill them for an existing library. The fetch re-asks IGDB once per already-cached title for its summary, then caches it like the other fields (surviving re-imports).

## Title Translation

Localized dat titles (German, French, Italian, Spanish, Japanese, Russian, …) are translated to English so IGDB, ScreenScraper and RAWG can find them under their English name. Translation runs **entirely on this machine** with small OPUS-MT models — no external translation service is called, so there is nothing to rate-limit and no account to create.

Translation is **off by default**. One-time setup on the Settings page's **Title Translation** card:

1. Download the languages your dats contain — **French, German, Russian and Spanish** (marked *Recommended*) cover most libraries. Each is a one-time ~100–130 MB download, cached in `data/models/` inside the normal `data/` volume (surviving redeploys). Portuguese uses the multilingual Romance model; Greek, Hebrew and Norwegian have no model and their titles simply stay untranslated.
2. Flip the **enabled** switch - it saves itself.

The source language never needs guessing: the dat's region settles it (France → French, Japan → Japanese, …) and non-Latin scripts map deterministically (Cyrillic → Russian or Ukrainian, kana → Japanese, …). Only titles that miss a full provider pass under their own name are ever translated, each title is translated exactly once (cached in the database), and a language whose model is not downloaded is skipped uncached — its titles translate automatically once the model appears. After the initial download everything runs offline: fetch runs never touch the network for translation. To deploy fully offline, pre-populate `data/models/` from any online instance.

The displayed game name is never changed — translations only feed provider searches and the same-game grouping (see [Providers](providers.md)).

## Enabling Game-Data Auto-Fetch

Game data lookups work with any one of IGDB, ScreenScraper or RAWG configured (IGDB alone is the usual choice; consoles only query the providers that cover them, see [Providers](providers.md)). One-time setup:

1. Open `http://<host>:<port>/settings`.

2. Paste the credentials for at least one provider (where to get them: [Providers](providers.md)).

3. Press **Test connection** to check them (changes save themselves - nothing to click).

4. Verify: `curl http://<host>:<port>/api/genres` — the flag of the provider you configured should be `true`: `configured` (IGDB), `screenscraperConfigured`, or `rawgConfigured`.

Without any provider credentials the app works normally; the "Fetch game data" button is just disabled.

## Running the Fetch

Open **Games → Manage → Game data** tab → **Fetch game data**. It runs in batches of 100 titles at the providers' rate limits — the job runs on the server, so the page can be closed; come back to see progress. For very large backfills there is also a headless runner:

```bash

npm run fetch-genres # same pipeline as the UI button

```

The headless runner works from a source checkout on the host — it needs `npm install` and `npm run db:generate` and reads `data/gamelist.db` directly — not inside the container. [Commands](commands.md) lists its `-- --recheck` and `-- --sync-catalog` flags.
