/**
 * Central console catalog: every console/handheld the providers support, grouped by brand in display order.
 *
 * One entry per console cross-walks the three metadata providers:
 * - `igdb` — IGDB platform id (verified against the live POST /v4/platforms list, 220 platforms)
 * - `ss` — ScreenScraper system id (verified against the live systemesListe.php response)
 * - `rawg` — RAWG platform name candidates, matched lowercased against RAWG's live /platforms index
 *   (RAWG only resolves modern platforms - most retro entries deliberately stay null and search unconstrained).
 *
 * `slugs` are the dat platform slugs the import derives from dat header names via slugifyName ("Sony - PlayStation 2" -> "sony-playstation-2"),
 * first slug = canonical, rest = dat variants (No-Intro vs Redump wording, FinalBurn Neo per-system dats, short forms).
 * A console with no entry for a provider searches that provider unconstrained - which is why ids must come from the live provider lists, never guessed.
 *
 * General-purpose computers are out of scope (they are not consoles), with one exception: MSX, whose FinalBurn Neo dat exists.
 * Arcade lives under the Arcade & Emulators brand at the end.
 *
 * `handheld: true` marks the portables (built-in screen, played in hand): the genre pipeline shares one provider lookup per title across non-handheld platforms,
 * but handheld versions usually are a genuinely different game and keep their own lookups (see genres/titleSharing.ts).
**/

export interface ConsoleEntry {
  brand: string;
  name: string;
  slugs: string[];
  igdb: number | null;
  ss: number | null;
  rawg: readonly string[] | null;
  /// True for portable systems; absence means console-style (or computer/arcade).
  handheld?: boolean;
}

// Consumed by providerCatalog's matcher (candidate names per slug); everything else reads the derived maps below.
export const CONSOLES: readonly ConsoleEntry[] = [
  { brand: "Sony", name: "PlayStation", slugs: ["sony-playstation"], igdb: 7, ss: 57, rawg: ["playstation", "playstation 1", "ps1"] },
  { brand: "Sony", name: "PlayStation 2", slugs: ["sony-playstation-2"], igdb: 8, ss: 58, rawg: ["playstation 2", "ps2"] },
  { brand: "Sony", name: "PlayStation 3", slugs: ["sony-playstation-3"], igdb: 9, ss: 59, rawg: ["playstation 3", "ps3"] },
  { brand: "Sony", name: "PlayStation 4", slugs: ["sony-playstation-4"], igdb: 48, ss: 60, rawg: ["playstation 4", "ps4"] },
  { brand: "Sony", name: "PlayStation 5", slugs: ["sony-playstation-5"], igdb: 167, ss: 284, rawg: ["playstation 5", "ps5"] },
  { brand: "Sony", name: "PlayStation Portable", slugs: ["sony-playstation-portable"], igdb: 38, ss: 61, rawg: ["psp"], handheld: true },
  { brand: "Sony", name: "PlayStation Vita", slugs: ["sony-playstation-vita"], igdb: 46, ss: 62, rawg: ["ps vita", "psvita", "vita"], handheld: true },

  { brand: "Nintendo", name: "Nintendo Entertainment System", slugs: ["nintendo-entertainment-system", "finalburn-neo-nes-games"], igdb: 18, ss: 3, rawg: ["nes", "nintendo entertainment system"] },
  { brand: "Nintendo", name: "Family Computer", slugs: ["nintendo-family-computer"], igdb: 99, ss: 3, rawg: null },
  { brand: "Nintendo", name: "Family Computer Disk System", slugs: ["nintendo-family-computer-disk-system", "finalburn-neo-fds-games"], igdb: 51, ss: 106, rawg: null },
  { brand: "Nintendo", name: "Super Nintendo Entertainment System", slugs: ["super-nintendo-entertainment-system"], igdb: 19, ss: 4, rawg: ["snes", "super nintendo"] },
  { brand: "Nintendo", name: "Super Famicom", slugs: ["nintendo-super-famicom"], igdb: 58, ss: 4, rawg: null },
  { brand: "Nintendo", name: "Nintendo 64", slugs: ["nintendo-64"], igdb: 4, ss: 14, rawg: ["nintendo 64", "n64"] },
  { brand: "Nintendo", name: "Nintendo 64DD", slugs: ["nintendo-64dd"], igdb: 416, ss: 122, rawg: null },
  { brand: "Nintendo", name: "Nintendo GameCube", slugs: ["nintendo-gamecube"], igdb: 21, ss: 13, rawg: ["gamecube", "nintendo gamecube"] },
  { brand: "Nintendo", name: "Wii", slugs: ["nintendo-wii"], igdb: 5, ss: 16, rawg: ["wii"] },
  { brand: "Nintendo", name: "Wii U", slugs: ["nintendo-wii-u"], igdb: 41, ss: 18, rawg: ["wii u"] },
  { brand: "Nintendo", name: "Nintendo Switch", slugs: ["nintendo-switch"], igdb: 130, ss: 225, rawg: ["nintendo switch", "switch"] },
  { brand: "Nintendo", name: "Nintendo Switch 2", slugs: ["nintendo-switch-2"], igdb: 508, ss: 296, rawg: null },
  { brand: "Nintendo", name: "Game Boy", slugs: ["nintendo-game-boy"], igdb: 33, ss: 9, rawg: ["game boy", "gameboy"], handheld: true },
  { brand: "Nintendo", name: "Game Boy Color", slugs: ["nintendo-game-boy-color"], igdb: 22, ss: 10, rawg: ["game boy color", "gameboy color"], handheld: true },
  { brand: "Nintendo", name: "Game Boy Advance", slugs: ["nintendo-game-boy-advance"], igdb: 24, ss: 12, rawg: ["game boy advance", "gameboy advance"], handheld: true },
  { brand: "Nintendo", name: "Nintendo DS", slugs: ["nintendo-nintendo-ds"], igdb: 20, ss: 15, rawg: ["nintendo ds"], handheld: true },
  { brand: "Nintendo", name: "Nintendo DSi", slugs: ["nintendo-nintendo-dsi"], igdb: 159, ss: 15, rawg: ["nintendo dsi"], handheld: true },
  { brand: "Nintendo", name: "Nintendo 3DS", slugs: ["nintendo-nintendo-3ds"], igdb: 37, ss: 17, rawg: ["nintendo 3ds", "3ds"], handheld: true },
  { brand: "Nintendo", name: "New Nintendo 3DS", slugs: ["nintendo-new-nintendo-3ds"], igdb: 137, ss: 17, rawg: null, handheld: true },
  { brand: "Nintendo", name: "Virtual Boy", slugs: ["nintendo-virtual-boy"], igdb: 87, ss: 11, rawg: null, handheld: true },
  { brand: "Nintendo", name: "Pokémon mini", slugs: ["nintendo-pokemon-mini", "nintendo-pok-mon-mini"], igdb: 166, ss: 211, rawg: null, handheld: true },
  { brand: "Nintendo", name: "Game & Watch", slugs: ["nintendo-game-watch"], igdb: 307, ss: 52, rawg: null, handheld: true },
  { brand: "Nintendo", name: "Satellaview", slugs: ["nintendo-satellaview"], igdb: 306, ss: 107, rawg: null },
  { brand: "Nintendo", name: "e-Reader / Card-e Reader", slugs: ["nintendo-e-reader-card-e-reader"], igdb: 510, ss: 119, rawg: null },

  { brand: "Sega", name: "SG-1000", slugs: ["sega-sg-1000", "finalburn-neo-sega-sg-1000-games"], igdb: 84, ss: 109, rawg: null },
  { brand: "Sega", name: "Master System / Mark III", slugs: ["sega-master-system", "finalburn-neo-master-system-games"], igdb: 64, ss: 2, rawg: ["master system", "sega master system"] },
  { brand: "Sega", name: "Mega Drive / Genesis", slugs: ["sega-mega-drive-genesis", "finalburn-neo-megadrive-games"], igdb: 29, ss: 1, rawg: ["genesis", "sega mega drive", "sega genesis", "megadrive"] },
  { brand: "Sega", name: "Mega-CD", slugs: ["sega-mega-cd"], igdb: 78, ss: 20, rawg: ["sega cd", "sega mega-cd", "megacd"] },
  { brand: "Sega", name: "32X", slugs: ["sega-32x"], igdb: 30, ss: 19, rawg: null },
  { brand: "Sega", name: "Sega CD 32X", slugs: ["sega-cd-32x"], igdb: 482, ss: null, rawg: null },
  { brand: "Sega", name: "Sega Saturn", slugs: ["sega-saturn"], igdb: 32, ss: 22, rawg: ["saturn", "sega saturn"] },
  { brand: "Sega", name: "Dreamcast", slugs: ["sega-dreamcast"], igdb: 23, ss: 23, rawg: ["dreamcast", "sega dreamcast"] },
  { brand: "Sega", name: "Game Gear", slugs: ["sega-game-gear", "finalburn-neo-game-gear-games"], igdb: 35, ss: 21, rawg: null, handheld: true },
  { brand: "Sega", name: "Sega Pico", slugs: ["sega-pico"], igdb: 339, ss: 250, rawg: null },
  { brand: "Sega", name: "Advanced Pico Beena", slugs: ["sega-advanced-pico-beena"], igdb: 507, ss: null, rawg: null, handheld: true },

  { brand: "Microsoft", name: "Xbox", slugs: ["microsoft-xbox"], igdb: 11, ss: 32, rawg: ["xbox"] },
  { brand: "Microsoft", name: "Xbox 360", slugs: ["microsoft-xbox-360"], igdb: 12, ss: 33, rawg: ["xbox 360"] },
  { brand: "Microsoft", name: "Xbox One", slugs: ["microsoft-xbox-one"], igdb: 49, ss: 34, rawg: ["xbox one"] },
  // ScreenScraper has no 9th-gen Xbox system (systemesinfos.php) - ss stays null.
  { brand: "Microsoft", name: "Xbox Series X|S", slugs: ["microsoft-xbox-series"], igdb: 169, ss: null, rawg: ["xbox series s/x", "xbox series x"] },

  { brand: "NEC", name: "PC Engine / TurboGrafx-16", slugs: ["nec-pc-engine-turbografx-16", "finalburn-neo-turbografx-16-games"], igdb: 86, ss: 31, rawg: ["turbografx", "pc engine"] },
  { brand: "NEC", name: "PC Engine CD / TurboGrafx CD", slugs: ["nec-pc-engine-cd-turbografx-cd"], igdb: 150, ss: 114, rawg: null },
  { brand: "NEC", name: "PC Engine SuperGrafx", slugs: ["nec-pc-engine-supergrafx", "finalburn-neo-suprgrafx-games"], igdb: 128, ss: 105, rawg: null },
  { brand: "NEC", name: "PC-FX", slugs: ["nec-pc-fx"], igdb: 274, ss: 72, rawg: null },

  { brand: "SNK", name: "Neo Geo AES", slugs: ["snk-neo-geo-aes"], igdb: 80, ss: 142, rawg: null },
  { brand: "SNK", name: "Neo Geo MVS", slugs: ["snk-neo-geo-mvs"], igdb: 79, ss: 68, rawg: null },
  { brand: "SNK", name: "Neo Geo CD", slugs: ["snk-neo-geo-cd"], igdb: 136, ss: 70, rawg: ["neo geo cd"] },
  { brand: "SNK", name: "Neo Geo Pocket", slugs: ["snk-neo-geo-pocket", "finalburn-neo-neo-geo-pocket-games"], igdb: 119, ss: 25, rawg: ["neo geo pocket"], handheld: true },
  { brand: "SNK", name: "Neo Geo Pocket Color", slugs: ["snk-neo-geo-pocket-color"], igdb: 120, ss: 82, rawg: null, handheld: true },
  { brand: "SNK", name: "Hyper Neo Geo 64", slugs: ["snk-hyper-neo-geo-64"], igdb: 135, ss: null, rawg: null },

  { brand: "Atari", name: "Atari 2600", slugs: ["atari-2600"], igdb: 59, ss: 26, rawg: ["atari 2600"] },
  { brand: "Atari", name: "Atari 5200", slugs: ["atari-5200"], igdb: 66, ss: 40, rawg: ["atari 5200"] },
  { brand: "Atari", name: "Atari 7800", slugs: ["atari-7800"], igdb: 60, ss: 41, rawg: ["atari 7800"] },
  { brand: "Atari", name: "Atari Lynx", slugs: ["atari-lynx"], igdb: 61, ss: 28, rawg: ["atari lynx"], handheld: true },
  { brand: "Atari", name: "Atari Jaguar", slugs: ["atari-jaguar"], igdb: 62, ss: 27, rawg: null },
  { brand: "Atari", name: "Atari Jaguar CD", slugs: ["atari-jaguar-cd"], igdb: 410, ss: 171, rawg: null },
  { brand: "Atari", name: "Atari XE Game System", slugs: ["atari-xe-game-system", "atari-xegs"], igdb: null, ss: null, rawg: ["atari xegs"] },

  // Mame covers every arcade board SS models separately (CPS, Naomi pre-GD, Model 2/3, ...).
  { brand: "Arcade & Emulators", name: "Arcade (FinalBurn Neo / MAME)", slugs: ["finalburn-neo-arcade-games", "mame"], igdb: 52, ss: 75, rawg: null },
  { brand: "Arcade & Emulators", name: "Sega Naomi", slugs: ["arcade-sega-naomi"], igdb: null, ss: 56, rawg: null },
  { brand: "Arcade & Emulators", name: "Sega Naomi 2", slugs: ["arcade-sega-naomi-2"], igdb: null, ss: 230, rawg: null },

  { brand: "Amstrad", name: "Amstrad GX4000", slugs: ["amstrad-gx4000"], igdb: 506, ss: 87, rawg: null },
  { brand: "Apple", name: "Apple Pippin", slugs: ["apple-pippin", "bandai-pippin-atmark"], igdb: 476, ss: null, rawg: null },
  { brand: "Bandai", name: "Playdia", slugs: ["bandai-playdia"], igdb: 308, ss: null, rawg: null },
  { brand: "Bandai", name: "WonderSwan", slugs: ["bandai-wonderswan"], igdb: 57, ss: 45, rawg: null, handheld: true },
  { brand: "Bandai", name: "WonderSwan Color", slugs: ["bandai-wonderswan-color"], igdb: 123, ss: 46, rawg: null, handheld: true },
  { brand: "Bandai", name: "SwanCrystal", slugs: ["bandai-swancrystal"], igdb: 124, ss: null, rawg: null, handheld: true },
  { brand: "Bally", name: "Bally Astrocade", slugs: ["bally-astrocade"], igdb: 91, ss: 44, rawg: null },
  { brand: "Bit Corp", name: "Gamate", slugs: ["bit-corp-gamate"], igdb: 378, ss: 266, rawg: null, handheld: true },
  { brand: "Casio", name: "Casio Loopy", slugs: ["casio-loopy"], igdb: 380, ss: 98, rawg: null },
  { brand: "Casio", name: "Casio PV-1000", slugs: ["casio-pv-1000"], igdb: null, ss: 74, rawg: null },
  { brand: "Coleco", name: "ColecoVision", slugs: ["coleco-colecovision"], igdb: 68, ss: 48, rawg: null },
  { brand: "Commodore", name: "Amiga CD32", slugs: ["commodore-amiga-cd32"], igdb: 114, ss: 130, rawg: null },
  { brand: "Commodore", name: "Amiga CDTV", slugs: ["commodore-cdtv"], igdb: 158, ss: 129, rawg: null },
  { brand: "Creatronic", name: "Mega Duck / Cougar Boy", slugs: ["creatronic-mega-duck-cougar-boy", "mega-duck"], igdb: 408, ss: 90, rawg: null, handheld: true },
  { brand: "Emerson", name: "Arcadia 2001", slugs: ["emerson-arcadia-2001"], igdb: 473, ss: 94, rawg: null },
  { brand: "Entex", name: "Adventure Vision", slugs: ["entex-adventure-vision"], igdb: null, ss: 78, rawg: null },
  { brand: "Epoch", name: "Cassette Vision", slugs: ["epoch-cassette-vision"], igdb: 375, ss: 300, rawg: null },
  { brand: "Epoch", name: "Super Cassette Vision", slugs: ["epoch-super-cassette-vision"], igdb: 376, ss: 67, rawg: null },
  { brand: "Epoch", name: "Game Pocket Computer", slugs: ["epoch-game-pocket-computer"], igdb: null, ss: 95, rawg: null, handheld: true },
  { brand: "Fairchild", name: "Channel F", slugs: ["fairchild-channel-f"], igdb: 127, ss: 80, rawg: null },
  { brand: "Funtech", name: "Super A'Can", slugs: ["funtech-super-acan"], igdb: 480, ss: 100, rawg: null },
  { brand: "Game Park", name: "GP32", slugs: ["gamepark-gp32"], igdb: null, ss: 101, rawg: null, handheld: true },
  { brand: "GCE", name: "Vectrex", slugs: ["gce-vectrex", "vectrex"], igdb: 70, ss: 102, rawg: null },
  { brand: "Interton", name: "VC 4000", slugs: ["interton-vc-4000"], igdb: 138, ss: 281, rawg: null },
  { brand: "LeapFrog", name: "Leapster", slugs: ["leapfrog-leapster"], igdb: 412, ss: null, rawg: null, handheld: true },
  { brand: "LeapFrog", name: "Leapster Explorer / LeadPad Explorer", slugs: ["leapfrog-leapster-explorer-leadpad-explorer"], igdb: 413, ss: null, rawg: null, handheld: true },
  { brand: "LeapFrog", name: "LeapTV", slugs: ["leapfrog-leaptv"], igdb: 414, ss: null, rawg: null },
  { brand: "Magnavox", name: "Odyssey", slugs: ["magnavox-odyssey"], igdb: 88, ss: null, rawg: null },
  { brand: "Magnavox", name: "Odyssey 2 / Videopac G7000", slugs: ["magnavox-odyssey-2", "philips-videopac-g7000"], igdb: 133, ss: 104, rawg: null },
  { brand: "Mattel", name: "Intellivision", slugs: ["mattel-intellivision", "intellivision"], igdb: 67, ss: 115, rawg: null },
  { brand: "Mattel", name: "Intellivision Amico", slugs: ["intellivision-amico"], igdb: 382, ss: null, rawg: null },
  { brand: "Mattel", name: "HyperScan", slugs: ["mattel-hyperscan", "hyperscan"], igdb: 407, ss: null, rawg: null },
  { brand: "MSX", name: "MSX", slugs: ["finalburn-neo-msx-1-games", "msx"], igdb: 27, ss: 113, rawg: null },
  { brand: "Milton Bradley", name: "Microvision", slugs: ["milton-bradley-microvision"], igdb: 89, ss: null, rawg: null, handheld: true },
  { brand: "Nokia", name: "N-Gage", slugs: ["nokia-n-gage", "n-gage"], igdb: 42, ss: 30, rawg: null, handheld: true },
  { brand: "OUYA", name: "OUYA", slugs: ["ouya"], igdb: 72, ss: null, rawg: null },
  { brand: "Panasonic", name: "3DO Interactive Multiplayer", slugs: ["panasonic-3do-interactive-multiplayer", "panasonic-3do"], igdb: 50, ss: 29, rawg: ["3do"] },
  { brand: "Panic", name: "Playdate", slugs: ["panic-playdate", "playdate"], igdb: 381, ss: null, rawg: null, handheld: true },
  { brand: "Pioneer", name: "LaserActive", slugs: ["pioneer-laseractive", "laseractive"], igdb: 487, ss: null, rawg: null },
  { brand: "Radofin", name: "1292 Advanced Programmable Video System", slugs: ["1292-advanced-programmable-video-system"], igdb: 139, ss: null, rawg: null },
  { brand: "Tomy", name: "Tomy Tutor / Pyuta", slugs: ["tomy-tutor"], igdb: 481, ss: 317, rawg: null },
  { brand: "Tiger", name: "Game.com", slugs: ["tiger-game-com", "tiger-electronics-game-com"], igdb: 379, ss: 121, rawg: null, handheld: true },
  { brand: "Tiger", name: "R-Zone", slugs: ["tiger-r-zone"], igdb: 475, ss: null, rawg: null, handheld: true },
  { brand: "VTech", name: "V.Smile", slugs: ["vtech-v-smile"], igdb: 439, ss: 120, rawg: null },
  { brand: "VTech", name: "V.Smile Pro", slugs: ["vtech-v-smile-pro"], igdb: null, ss: 308, rawg: null },
  { brand: "Watara", name: "Supervision", slugs: ["watara-supervision"], igdb: 415, ss: 207, rawg: null, handheld: true },
  { brand: "Zeebo", name: "Zeebo", slugs: ["zeebo"], igdb: 240, ss: null, rawg: null },
];

// Dat-slug → IGDB platform id. Consoles with no IGDB platform are omitted - their titles search unconstrained.
export const IGDB_IDS: Record<string, number> = {};
for (const entry of CONSOLES) {
  if (entry.igdb == null) continue;
  for (const slug of entry.slugs) IGDB_IDS[slug] = entry.igdb;
}

/**
 * Dat-slug → ScreenScraper system id. Ids verified against the live systemesListe.php response (FBNeo's arcade dat maps to the "Mame" system,
 * whose emulator aliases include fba/fbneo); additions cross-checked against the public systemesinfos.php pages.
 * Consoles SS does not model (it has no 9th-gen Xbox platform - systemesinfos.php lists only Xbox/360/One) are omitted,
 * so those titles search unconstrained - the only option the API offers for them.
**/
export const SS_IDS: Record<string, number> = {};
for (const entry of CONSOLES) {
  if (entry.ss == null) continue;
  for (const slug of entry.slugs) SS_IDS[slug] = entry.ss;
}

// Dat-slug → RAWG platform name candidates (lowercase; matched against RAWG's live /platforms index).
export const RAWG_NAMES: Record<string, string[]> = {};
for (const entry of CONSOLES) {
  if (entry.rawg == null) continue;
  for (const slug of entry.slugs) RAWG_NAMES[slug] = [...entry.rawg];
}

/**
 * Dat-slugs of the handheld entries (canonical slug and dat variants alike). Platforms outside the catalog (the manual pc platform, computers, unrecognized dats)
 * are not handhelds: their titles share lookups across platforms like console titles do.
**/
export const HANDHELD_SLUGS: ReadonlySet<string> = new Set(
  CONSOLES.flatMap((entry) => (entry.handheld ? entry.slugs : [])),
);

export function isHandheldPlatform(slug: string): boolean {
  return HANDHELD_SLUGS.has(slug);
}
