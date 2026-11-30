# Hosting

The app runs as a standalone Next.js container with a SQLite database, plus a one-shot `migrate` container that syncs the database schema (`prisma db push`) before the app starts. All state — datfiles, `gamelist.db` (your Have/Want statuses) — lives in the `data/` directory, bind-mounted into both containers.

## Prebuilt Images (GHCR)

Every release publishes `ghcr.io/mario-gurmeshevski/game_library` (the app) and `ghcr.io/mario-gurmeshevski/game_library` tagged `…-migrator` (the schema-sync image) for `linux/amd64` and `linux/arm64`. No build step needed:

```bash

mkdir game-library && cd game-library

# compose file from docs/compose.ghcr.yaml in this repository
curl -fO https://raw.githubusercontent.com/mario-gurmeshevski/game_library/main/docs/compose.ghcr.yaml

mkdir data # drop your .dat files in here

docker compose -f compose.ghcr.yaml up -d

```

Then open <http://localhost:3000>.

The compose file pulls `:latest` and `:latest-migrator`. For reproducible upgrades, pin a version tag instead: a `v1.2.3` git tag publishes `:1.2.3` and `:1.2.3-migrator` (image tags carry no `v`). `:main` / `:main-migrator` follow the `main` branch, and `:latest` moves only on `v*` tags.

## Build from Source

Clone the repository, drop `.dat` files into `data/`, then:

```bash

docker compose up -d --build # or: npm run deploy

```

Build on the machine that will run the container (or use the prebuilt multi-arch images) — a locally built image carries the building machine's architecture.

To run it on another machine, clone the repository there and repeat these steps, or use the prebuilt images above.

## Upgrades and Schema Migrations

With the prebuilt images, upgrades are `docker compose pull && docker compose up -d`:

```bash

docker compose -f compose.ghcr.yaml pull && docker compose -f compose.ghcr.yaml up -d

```

A build-from-source deployment upgrades with `git pull && docker compose up -d --build` instead — `pull` has nothing to fetch for locally built images.

Every deploy (and every `docker compose up`) runs the one-shot `migrate` container before the app starts, applying `prisma db push` to the existing `gamelist.db` — old databases pick up new models without losing data. A schema change that would require dropping data fails the deploy loudly instead.

> `docker compose restart game-library` does **not** re-run the migrate container; use `docker compose up -d`.

When a release intentionally drops columns or tables (dead-data cleanup), that deliberate failure must be bypassed **once** per existing database before the next deploy:

```bash

docker compose run --rm --entrypoint sh migrate -c "node ./node_modules/prisma/build/index.js db push --accept-data-loss"

```

`--entrypoint` is required: the migrator image's own entrypoint runs a plain `db push` and ignores anything appended after the service name, so without it the same data-loss refusal comes back.

Fresh databases (created from the current schema) never need this — plain `db push` keeps working for all non-destructive changes.

## Adding Datfiles on a Running Deployment

- **Through the app** (easiest): Games → **Manage** → **Consoles** tab → **Add datfiles…**. Takes effect immediately, no restart.

- **By file**: drop `.dat` / `.xml` files into `data/` (top level — subfolders are ignored) and restart so the startup importer picks them up:

  ```bash

  cp "Sony - PlayStation 2*.dat" data/

  docker compose restart game-library

  ```

Unchanged datfiles are skipped; updated ones are re-imported and your Have/Want marks and genre tags for entries that still exist are preserved, see [Datfiles](datfiles.md).

## Troubleshooting

**Have/Want buttons silently revert.** Both containers run as uid 1000 (`USER node` in the image, `user: "1000:1000"` on `migrate`), so `data/` must be writable by that uid. A `data/` owned by root or by a user with a different uid leaves SQLite able to read but not write, so every status update fails (and the migrate step cannot create the database):

```bash

ls -ln data             # owner should show 1000, not 0 (root)

chown -R 1000:1000 data # takes effect immediately, no restart needed

```

**Exposing the app beyond your LAN.** The app has no authentication — put it behind a reverse proxy with auth (e.g. Caddy/nginx + SSO, or a VPN like Tailscale/WireGuard) before making it reachable from outside, see the README's security notes.

## Backups

Everything worth backing up is in `data/`:

```bash

tar czf gamelist-backup-$(date +%F).tgz data

```

On a remote server, run it over SSH from the directory that holds `compose.yaml` — as root or as the owner of `data/`, so the mode-`0600` `ai-secret.key` is included — and copy the archive back:

```bash

ssh <user>@<server-ip> 'cd <compose-dir> && tar czf gamelist-backup-$(date +%F).tgz data'

scp <user>@<server-ip>:<compose-dir>/gamelist-backup-*.tgz .

```

Restore: extract the archive in the compose directory (overwrites `data/`), make sure it is still owned by uid 1000 (`chown -R 1000:1000 data`), then `docker compose restart game-library`.

## Housekeeping

Each deploy leaves the previous app image dangling. Occasionally:

```bash

docker image prune -f # remove unused images

```
