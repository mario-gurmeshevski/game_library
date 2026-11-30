# Contributing

## Development Setup

- Node.js ≥ 22.13

- A C toolchain (Python 3, make, g++) — `better-sqlite3` compiles from source whenever no prebuilt binary exists for your platform; the Docker image always builds it from source and installs these automatically.

- The same Node for `npm install` and `npm run dev` — `better-sqlite3` is a native addon bound to Node's ABI, so after switching Node versions run `npm rebuild better-sqlite3`, otherwise every database call fails with a `NODE_MODULE_VERSION` mismatch.

```bash

npm install

npm run db:generate    # Prisma clients → src/generated/ (gitignored)

cp .env.example .env   # sensible defaults; no secrets required

npm run db:push        # create data/gamelist.db from the schema

npm run import         # optional: import datfiles from ./data

npm run dev            # http://localhost:3000

```

`src/generated/` holds the generated Prisma client and is never committed — `npm run db:generate` recreates it (the Docker build and CI do this too).

## Prisma Workflow

One schema, one database: `prisma/schema.prisma` → `data/gamelist.db` (app data: platforms, games, tags, lookups, settings, links).

After changing the schema:

```bash

npm run db:generate # regenerate the client

npm run db:push     # apply to your local database

```

`prisma db push` (not migrate/deploy) is the project's migration story: the Docker `migrator` image runs the same push on the server's existing database at every deploy, extending it without data loss.

Everyday commands are listed in [Commands](docs/commands.md).

## Project Layout

```

src/
├── app/
│   ├── page.tsx, games/, lists/, links/, settings/   # pages
│   └── api/                                          # route handlers (see docs/api.md)
├── components/           # React components, grouped by area
│   ├── games/            # browser, filter bar, list, row, status toggle, star rating
│   ├── manage/           # consoles/PC/bulk-match/game-data panels
│   ├── nav/              # desktop header + mobile bottom nav + translation-status badge
│   ├── onboarding/       # first-run tour (OnboardingTour, tourSteps)
│   └── …                 # page-level views (dashboard, lists, links, settings, chat, platform table, translation models)
├── hooks/                # useGames (fetching + optimistic updates + infinite scroll), useSettings, useAction, useArmedConfirm
├── lib/
│   ├── import/           # datfile.ts (Logiqx/Redump/FBNeo XML parsing), platformImport.ts (upsert pipeline), datfileStore, nameMigration
│   ├── matching/         # gamename.ts (title normalization), bulkMatch.ts (pasted-list matching), region.ts (Redump region parsing), translation.ts + translationEngine.ts (OPUS-MT title translation), translationStatus.ts
│   ├── genres/           # genreFetch.ts (source chain, lookup cache, backfill batches), genreJob.ts (job loop + UI state), genrePool.ts, genres.ts, lookupState.ts, titleSharing.ts (one lookup per shared title)
│   ├── providers/        # igdb.ts / screenscraper.ts / rawg.ts (clients), providerCatalog.ts, providerHealth.ts, providerGates.ts, rateGate.ts (request pacing), titleMatch.ts, consoleCatalog.ts, catalogNames.ts, description.ts, ssQuota.ts, ssScoring.ts
│   ├── ai/               # ai.ts (chat client), aiCatalog.ts (library catalog for prompts)
│   ├── settings.ts       # credentials stored in the Setting table
│   ├── secretBox.ts      # AES-256-GCM box for the AI API key (data/ai-secret.key)
│   ├── platformGroups.ts, pc.ts, category.ts, links.ts   # console grouping, PC storefronts, dat category inference, useful links
│   ├── gameDto.ts, types.ts, apiClient.ts, errors.ts, ui.ts, version.ts   # shared DTOs, types, API helpers
│   └── prisma.ts         # client singleton (PRAGMA foreign_keys = ON)
├── scripts/             # import-dats, fetch-genres
└── generated/           # Prisma output (gitignored)

```

## Toolchain Pins Worth Knowing

- **TypeScript is pinned to `~6.0.3`**: `typescript-eslint` (via `eslint-config-next`) does not yet support TS 7, and TS 6 is the tooling-compatible line alongside TS 7's native compiler.

- **ESLint is `~10.16.0`**: `eslint-config-next` supports ESLint 10 from 16.4.0. The plugins it nests (`eslint-plugin-react`, `-jsx-a11y`, `-import`) still declare peer ranges that end at ESLint 9, so `npm install` prints `ERESOLVE overriding peer dependency` warnings for them - expected, and linting is unaffected.

## Known Tradeoffs

- Datfile XML parsing (`fast-xml-parser`) is synchronous — an upload or a first-time platform-delete request parses on the request thread. Parsed datfile headers are cached by (path, mtime, size), so the repeat cost is near zero; only the first parse of a new/changed file stalls.

- The fetch-on-mount effects in `Dashboard` / `ListsView` / `GamesBrowser` / `LinksView` await their loader inside an async IIFE, so no `setState` runs synchronously inside an effect (`react-hooks/set-state-in-effect` flags a bare loader call). Follow the same shape for new effects — suppression comments are not used (see `AGENTS.md`).

- `genreStatus`/pending scans are full-collection passes. They're mitigated by the persisted `Game.normalizedName` column, an adaptive TTL cache, single-flight dedup, a run-scoped pending queue, and the panel polling only the in-memory job counters (`GET /api/genres?job=1`) while a run is active — a status refresh after a large import still takes a moment.

- No test suite yet; CI runs lint + build as the correctness gate.

> **Note:** `AGENTS.md` at the repo root carries the coding conventions (comments, error handling, dependencies) — read it before contributing.
