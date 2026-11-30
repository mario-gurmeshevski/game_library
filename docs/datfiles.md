# Datfiles

A "datfile" is an XML catalog of a system's known ROM/disc images — file names, sizes, and checksums. Game Library reads the **Logiqx** format used by [Redump](https://redump.org/), [No-Intro](https://datomatic.no-intro.org/), [TOSEC](https://www.tosecdev.org/), **FinalBurn Neo** and **MAME** dats; one datfile becomes one *dataset* (platform) with one game row per entry. A platform is identified by the dat's header `<name>` alone (there is no vendor detection): two datfiles whose header names match are the same platform, and importing the second replaces the first's games.

## Where to Get Them

- **Redump** (<https://redump.org/downloads/>) — optical-disc systems (PlayStation, PS2, PS3, Xbox, GameCube, Wii, Saturn, Dreamcast, …). Download the datfiles for the systems you collect.

- **No-Intro** (<https://datomatic.no-intro.org/>) — cartridge and digital systems (NES, SNES, N64, DS, Switch, …). Pick a system, export the standard datfile.

- **TOSEC** (<https://www.tosecdev.org/>) — the oldest, widest catalog: computers, consoles and handhelds, with many homebrew/pD entries.

- **FinalBurn Neo** — arcade set (`FBNeo` dats) and some cartridge systems.

- **MAME** (<https://www.progettosnaps.net/dats/>) — full arcade catalog (one "Arcade" dat with every playable machine).

Only the metadata is used — no ROMs are needed or read.

## Formats

All five flavors are Logiqx-style XML; the parser (`src/lib/import/datfile.ts`) handles the differences:

|               | Redump / No-Intro               | TOSEC                                                                                                                | FinalBurn Neo                                                           | MAME                                                           |
| ------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Entry element | `<game>`                        | `<game>`                                                                                                             | `<game>`                                                                | `<machine>`                                                    |
| Game name     | `<description>` equals the name | `<description>` equals the name                                                                                      | `name` is a short set id ("1941"); the real title is in `<description>` | like FBNeo: set id ("005") in `name`, title in `<description>` |
| Regions       | `(USA)`, `(Japan)` in the name  | the **year** leads the name — "Title `(1996)(Publisher)(US)`" — the region is recovered by scanning the other groups | none in the name; recovered from description groups — comma style `(Jpn, v2.6)` and space-separated MAME style `(900227 World)` — and rom file names | none; recovered from the description like FBNeo |
| Checksums     | crc + md5 + sha1 (sha256 too on No-Intro)                      | crc + md5 + sha1                                                                                                     | crc                                                                     | crc + sha1                                                     |
| BIOS sets     | n/a                             | n/a                                                                                                                  | `isbios="yes"` — skipped on import                                      | `isbios` / `isdevice` machines — skipped on import             |

Categories (`Games`, `Demos`, `Bonus Discs`, …) come from the dat itself and feed the category filter. An entry whose dat gives no category (FBNeo, MAME, and most No-Intro entries) or exactly `Games` gets `Hacks`, `Bootlegs`, `Prototypes`, `Homebrew` and `Demos` inferred instead — from the description's bracket tags (`[Hack]`, `[Bootleg]`), paren words ("(bootleg)", "(prototype, rev 1)") and `<manufacturer>` (`hack`, `bootleg`, …); a dat category other than `Games` is never overridden. Entries without any of these signals land in `Games`.

The parser also captures each entry's stated **release year** (FBNeo/MAME `<year>`, TOSEC's `(1996)` name group — only a bare four-digit group counts, so `(2007-05)` yields none; placeholders like `19??` are ignored) and **manufacturer**. They are not displayed — they feed provider candidate scoring, so a ScreenScraper result dated far from the dat's own year is rejected as a different game (see [Internals](internals.md)). Of each entry's roms it also keeps the first real rom's file name, byte size, CRC and MD5 (`.cue`/`.m3u` companions skipped) for ScreenScraper's rom lookup.

> **Note:** Regions for entries whose first parenthesised group is not a real region (TOSEC years, odd Redump groups like "(Demo)") are recovered by scanning the entry's other texts. Every import (Docker startup or CLI) re-derives the rows and reimports a platform whose stored values no longer match what the current logic produces — so parser changes land automatically on the next start, no `--force` needed.

## Import Lifecycle

1. **Startup** (Docker): the entrypoint imports every `*.dat` / `*.xml` in `data/` (top level only — subfolders are ignored) before starting the server. A corrupt datfile is logged and skipped; the server still starts.

2. **Upload**: Games → **Manage** → **Consoles** tab → **Add datfiles…** (≤ 128 MB per file). The file is parsed, imported, and saved into `data/` under a `<slug>-prefixed` name — replacing any earlier file for the same platform — so the startup import agrees with the database.

3. **CLI**: `npm run import` from a checkout (add `-- --force` to reimport unchanged files; see [Commands](commands.md)).

Every import is idempotent and atomic per platform:

- A dat whose version **and** row count already match the database is skipped — unless its stored rows differ from what the current parser derives, in which case it is re-imported (so parser changes land on the next start without `--force`).

- An updated dat re-imports in one transaction: game rows are rebuilt, and **statuses (Have/Want) and genre tags carry over** for every entry whose `(platform, name)` key still exists — renames lose their status.

- Game data (genre tags, release dates, player counts, ratings, descriptions) also comes back automatically from the cached `GenreLookup` table (no provider requests) — except where you manually cleared it, which also drops the cache entry so the data stays gone.

Deleting a dataset (Games → **Manage** → **Consoles** → **Remove**, then **Confirm removal**) removes its games, tags, and datfiles from `data/`.
