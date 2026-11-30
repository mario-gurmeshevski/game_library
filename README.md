# Game Library

A self-hosted game collection tracker built from [Redump](https://redump.org/), [No-Intro](https://datomatic.no-intro.org/), [TOSEC](https://www.tosecdev.org/), FinalBurn Neo and MAME datfiles. Drop `.dat` files into `data/`, start the container, and browse every entry — mark the games you **Have** and the ones you **Want**.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) (for the recommended container path)

- Datfiles for the systems you collect — free downloads from [Redump](https://redump.org/downloads/), [No-Intro](https://datomatic.no-intro.org/), [TOSEC](https://www.tosecdev.org/), FinalBurn Neo, or MAME (see [Datfiles](docs/datfiles.md))

- Node.js ≥ 22.13 (only needed for [local development](CONTRIBUTING.md) without Docker)

## Quick Start

1. **Download the compose file**:

   ```bash

   mkdir game-library && cd game-library

   curl -fO https://raw.githubusercontent.com/mario-gurmeshevski/game_library/main/docs/compose.ghcr.yaml

   ```

2. **Add datfiles**:

   ```bash

   mkdir data # drop your .dat / .xml files in here

   ```

   `data/` must be writable by uid 1000, the user both containers run as — see [Hosting → Troubleshooting](docs/hosting.md#troubleshooting).

3. **Start the container** (multi-arch images for `linux/amd64` and `linux/arm64` are published to GHCR for every release):

   ```bash

   docker compose -f compose.ghcr.yaml up -d

   ```

4. **Open the app** at <http://localhost:3000>. The datfiles in `data/` are imported on first start and the database is created next to them.

5. **Optional - connect game-data providers** on the app's [Settings page](http://localhost:3000/settings): free [IGDB](https://www.igdb.com/) and [ScreenScraper](https://www.screenscraper.fr/) accounts are the recommended pair and unlock genre tags, player counts, release dates, descriptions and ratings. [RAWG](https://rawg.io/) is not necessary - it only backfills titles the other two miss. Signup steps: [Providers](docs/providers.md).

   **Also recommended for the fetch**: enable **Title Translation** on the same page and download the French, German, Russian and Spanish models (~100-130 MB each, one-time). Localized dat titles ("007 - Le Monde ne Suffit Pas") can only match providers under their English name, and translation runs fully on your machine - no external service, no rate limits.

> Deploying on a server with a compose manager like [Dockge](https://github.com/louislam/dockge)? A ready-made compose file is provided — just use it there (the one from step 1) and you're set.

> Cloned this repository instead? `docs/compose.ghcr.yaml` is already in `docs/`, or skip the prebuilt image entirely and build from source with `docker compose up -d --build`, see [Hosting](docs/hosting.md).

> To publish on a different host port, set `PORT` in `.env` (default `3000`), see [Configuration](docs/configuration.md).

## Features

- **Datfile import**: Logiqx-style `.dat` files (Redump, No-Intro, TOSEC, FinalBurn Neo, MAME) import automatically on startup — any system, not just PlayStation

- **Status tracking**: Have / Want / To-delete marks with per-platform completion stats

- **Search & filters**: free-text search plus filters for platform, region, category (Games, Demos, …), genre, status, and player count

- **Game data**: genre tags (Fighting, Action, RPG, …), max player counts, and release dates auto-fetched from [IGDB](https://www.igdb.com/), [ScreenScraper](https://www.screenscraper.fr/), and [RAWG](https://rawg.io/), with genre tags editable per game and release-date sorting in the list

- **Title translation**: localized dat titles translate to English once - via small OPUS-MT models downloaded per language on the Settings page and running entirely on your machine (cached in the database, no external service to rate-limit) - so providers can find them under their English name. Off by default; French, German, Russian and Spanish are the recommended downloads

- **Bulk marking**: paste a list of titles and match them against your collection

- **Scale**: infinite-scroll list that comfortably handles tens of thousands of entries

- **Self-contained**: one app container plus a one-shot schema-sync job on startup; SQLite storage, no external database

- **Resilience**: your Have/Want marks and game data survive datfile updates (entries are matched by name)

See [Features](docs/features.md) for full details.

## Security

This app is designed for **trusted home networks**. It has no authentication — anyone who can reach the server can view and change your data, and the mutating APIs (dataset delete, genre wipe, settings) and the AI chat endpoint, which spends your configured API quota, are likewise open. Don't port-forward it to the internet — put it behind a reverse proxy with authentication if you need remote access. Credential values saved on the Settings page are stored in the SQLite database (inside `data/`): only the AI assistant's API key is encrypted (see [Configuration](docs/configuration.md)); the IGDB, ScreenScraper and RAWG credentials sit there as plain text, so treat `data/` as secret. The API returns them masked, and the Settings page's unhide toggle fetches the plaintext explicitly (`?reveal=1` — like everything else here, a shoulder-surfing guard, not access control).

## Documentation

- [Features](docs/features.md): full feature descriptions
- [Hosting](docs/hosting.md): prebuilt images, build from source, upgrades, backups
- [Datfiles](docs/datfiles.md): formats, sources, import lifecycle
- [Configuration](docs/configuration.md): `.env` variables and the Settings page
- [Providers](docs/providers.md): IGDB, ScreenScraper, and RAWG setup
- [Commands](docs/commands.md): npm scripts
- [API](docs/api.md): every JSON endpoint
- [Internals](docs/internals.md): stack, data flow, database, genre pipeline
- [CONTRIBUTING.md](CONTRIBUTING.md): development setup, Prisma, project layout

## License

[AGPL-3.0-only](LICENSE) — free to self-host, use, modify and redistribute under the AGPL's terms; if you run a modified version as a network service, its source must be made available to its users.
