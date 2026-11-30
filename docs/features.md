# Features

- **Datfile import**: Logiqx-style `.dat` files from [Redump](https://redump.org/), [No-Intro](https://datomatic.no-intro.org/), [TOSEC](https://www.tosecdev.org/), FinalBurn Neo, and MAME import automatically on startup — any system, not just PlayStation. Uploads through the app's UI (≤ 128 MB per file) work too and take effect immediately, no restart needed

- **Status tracking**: every game carries a **Have** / **Want** / **To-delete** mark (`delete` = owned but queued for deletion), toggled inline on its row

- **Dashboard stats**: completion stats for the Games category — totals, Have/Want/To-delete counts, summed sizes of marked games, and a per-platform table (owned / total and wanted)

- **Search & filters**: free-text name search plus filters for platform, region (including PC storefronts like Steam / Epic Games / GOG), category (Games, Demos, Bonus Discs, … — straight from the datfiles), genre, status, and player count. The browser opens on the **Games** category; Demos, Bonus Discs and the rest appear when you switch the category filter. Filters are shareable — the page URL carries them

- **Sorting**: by name, release date (unknown dates sort last), size, rating (unrated games sort last), or last-updated — the sort dropdown's options; status and platform sorting exist in the [API](api.md) only

- **Game data**: genre tags (Fighting, Action, RPG, …) show as badges in the list and can be edited per game with the **+ Tags** button (**Tags** once it has some). Max player counts power the multiplayer filter, and release dates power release-date sorting. Tags are auto-fetched from [IGDB](https://www.igdb.com/), [ScreenScraper](https://www.screenscraper.fr/), and [RAWG](https://rawg.io/) — each console only queries the providers that cover it (mapped by a live-syncable platform catalog), busy providers are routed around, and missing games are re-checked on every fetch; **Recheck all titles** re-verifies everything and fixes mistakes while hand-picked tags stay untouched (see [Providers](providers.md))

- **Localized-title matching & one rating per game**: dat titles in German, French, Italian, Spanish, Japanese, Russian and other languages are translated to English once — by OPUS-MT models running on your own machine, downloaded per language on the Settings page (off by default; French, German, Russian and Spanish recommended) and cached in the database — so providers can find them under their English name — the displayed game name is never changed. Titles that describe the same game share a single lookup instead of each fetching its own data: same-platform regional variants always, and the same title across different consoles too, so "007 - Everything or Nothing" shows one rating and one category set on every console it appears on. Handheld versions (GBA, DS, PSP, …) usually are a different game and keep their own lookups (see [Providers](providers.md))

- **Translation progress badge**: while any localized title still lacks its English translation, a chip in the top-right of the nav bar counts translated→total games; clicking it breaks the numbers down per language (`es→en 100→500`) and flags languages whose model isn't downloaded. It disappears once every language is covered

- **AI assistant**: a chat circle in the bottom-right corner recommends games from your collection in plain language ("a co-op game for 2 players", "a short PSP RPG"). It weighs each game's community rating (0-100, averaged from the player votes the providers returned - IGDB / ScreenScraper / RAWG, critics excluded), genres, player counts, dates and descriptions. Works with any OpenAI-compatible endpoint — a local server (Ollama, LM Studio) or a hosted API — configured on the Settings page, with an encrypted-at-rest API key and a kill-switch that removes the circle entirely (see [Configuration](configuration.md))

- **Descriptions**: IGDB summaries are captured by the genre fetch alongside tags, player counts, and release dates, and feed the AI assistant's recommendations; they cache and re-import like the other fields. Clicking a game's name expands the row — the same gesture that unwraps an over-long title — and shows its description when one is available, with a button that re-fetches it from IGDB (also refreshing the rating, player count and release date). A copy button copies the name exactly as the dat lists it, and the community rating shows as stars

- **Bulk marking**: paste a list of titles and match them against your collection — lines match case-insensitively with parenthesised metadata stripped, and ambiguous matches come back as choices for a review popup

- **Manual PC-game adds**: games Redump has no datfiles for (Steam, Epic Games, GOG, …) can be added by hand one at a time or pasted as a whole list copied from e.g. a Steam library; hand-added games live on a dat-less `pc` platform that re-imports never touch

- **Lists page**: dedicated **Owned** / **Wanted** / **To Delete** views spanning every category, grouped by console with per-console headers and a platform filter; the active view is shareable through the page URL (`?view=`)

- **Useful links**: a links board (the Links page) for anything worth keeping at hand — ROM hack pages, tools, storefronts — with titles, descriptions, and three fixed categories (Emulator, ROM, DAT Files)

- **Onboarding tour**: a step-by-step tour across all five pages starts on a first visit and can be replayed from Settings → **Replay onboarding**

- **Scale**: the list is virtualized with infinite scroll and comfortably handles tens of thousands of entries

- **Self-contained**: everything lives in one SQLite database next to your datfiles (`data/gamelist.db`), no external database to run — the compose stack is one app container plus a one-shot schema-sync job at startup

- **Resilience**: Have/Want marks and game data survive datfile updates — entries are matched by name across re-imports, and cached game data is restored without re-querying any provider (see [Datfiles](datfiles.md))
