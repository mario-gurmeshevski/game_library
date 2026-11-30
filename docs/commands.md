# Commands

## npm Scripts

| Script                   | Description                                                                  |
| ------------------------ | ---------------------------------------------------------------------------- |
| `npm run dev`            | Dev server with hot reload                                                   |
| `npm run build`          | Production build (also type-checks)                                          |
| `npm run start`          | Start the production server                                                  |
| `npm run lint`           | ESLint (flat config, `eslint.config.mjs`)                                    |
| `npm run import`         | Import/sync datfiles from `./data` (`-- --force` to reimport unchanged ones) |
| `npm run fetch-genres`   | Headless game-data backfill                                                  |
| `npm run db:generate`    | Generate the Prisma clients into `src/generated/`                            |
| `npm run db:push`        | Apply `prisma/schema.prisma` to the local database                           |
| `npm run deploy`         | Build image + (re)start container                                            |
| `npm run docker:build`   | Build the Docker image                                                       |
| `npm run docker:rebuild` | Rebuild without cache                                                        |
| `npm run docker:up`      | Start the container without rebuilding                                       |
| `npm run docker:down`    | Stop and remove the container                                                |
| `npm run docker:restart` | Restart all services (picks up new `.dat` / `.xml` files)                    |
| `npm run docker:logs`    | Follow container logs                                                        |

## Notes

- Only `npm run db:push` (through `prisma.config.ts`) loads `.env`. The two `tsx` scripts read `DATABASE_URL` from the shell environment and fall back to `file:./data/gamelist.db`, so export a custom value for it to apply to them.

- The `tsx` scripts run from a source checkout against the local `data/gamelist.db` — they need `npm install` and `npm run db:generate` first, and cannot run inside the container.

- `npm run import` exits cleanly when `data/` holds no datfiles, and logs and skips a corrupt file instead of failing.

- `npm run fetch-genres` refreshes the provider platform catalog at start when it is missing, older than 7 days, or incomplete — even without `--sync-catalog`.

- `npm run docker:restart` runs `docker compose restart` with no service name, so it restarts the one-shot `migrate` service along with the app; `docker compose restart game-library` restarts the app alone.
