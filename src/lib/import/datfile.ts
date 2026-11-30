/**
 * Redump and No-Intro, where name and description are identical:
 *   <datafile>
 *     <header><name>Sony - PlayStation</name><version>...</version></header>
 *     <game name="...">
 *       <category>Games</category>
 *       <description>...</description>
 *       <rom name="..." size="470999760" md5="..." sha1="..."/>
 *     </game>
 *   </datafile>
 *
 * FinalBurn Neo, where name is a short set id ("1941"), the human title lives in <description>, roms carry crc only, and BIOS sets have isbios="yes".
 *
 * TOSEC, structured like Redump except the entry name packs the metadata as "Title (year)(publisher)(region)" -
 * the region therefore hides in a later parenthesised group (recovered by the import's findRegion fallback).
 *
 * MAME, which catalogs machines instead of games: <machine name="005"> with the human title in <description>,
 * roms under the machine, and isbios / isdevice flags marking the non-playable sets.
**/

import { XMLParser } from "fast-xml-parser";

import { plausibleYear } from "../matching/region";

interface DatRom {
  name: string;
  size: number;
  crc?: string;
  md5?: string;
  sha1?: string;
}

interface DatGame {
  name: string;
  description: string;
  category: string;
  // FBNeo/MAME mark unofficial sets here ("hack", "bootleg (jeutel)"); feeds category inference for dats that carry no <category> per entry.
  manufacturer?: string;
  /**
   * Release year the dat states explicitly (FBNeo/MAME <year>, TOSEC packs it into the name instead -
   * recovered by the import via yearFromName). Null when the dat carries none or only a placeholder ("19??").
  **/
  year: number | null;
  roms: DatRom[];
  // FinalBurn Neo dats mark BIOS sets with isbios="yes"; never a real game.
  isBios?: boolean;
}

interface DatHeader {
  name: string;
  description?: string;
  version?: string;
  date?: string;
  author?: string;
}

export interface Datfile {
  header: DatHeader;
  games: DatGame[];
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

interface RawGame {
  "@_name"?: string;
  "@_isbios"?: string;
  category?: string | string[];
  description?: string | string[];
  manufacturer?: string | string[];
  year?: string | string[];
  rom?: unknown;
}

/** 
 * MAME <machine> entries: same shape as <game> plus the device flag. Devices (3003 of them in a full MAME dat) are not playable, 
 * so they join BIOS sets in the isBios skip; ismechanical (pinball and friends) stays - it plays.
**/
interface RawMachine extends RawGame {
  "@_isdevice"?: string;
}

function asString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function asRoms(rom: unknown): DatRom[] {
  const list = Array.isArray(rom) ? rom : rom ? [rom] : [];
  return list.flatMap((r) => {
    const rom = r as Record<string, unknown>;
    if (!rom || typeof rom["@_name"] !== "string") return [];
    const size = Number(rom["@_size"] ?? 0);
    return [
      {
        name: rom["@_name"],
        size: Number.isFinite(size) ? size : 0,
        crc: typeof rom["@_crc"] === "string" ? rom["@_crc"] : undefined,
        md5: typeof rom["@_md5"] === "string" ? rom["@_md5"] : undefined,
        sha1: typeof rom["@_sha1"] === "string" ? rom["@_sha1"] : undefined,
      },
    ];
  });
}

function toGame(g: RawGame): DatGame | null {
  if (!g || typeof g["@_name"] !== "string") return null;
  return {
    name: g["@_name"],
    description: asString(g.description) ?? g["@_name"],
    category: asString(g.category) ?? "Games",
    manufacturer: asString(g.manufacturer),
    year: plausibleYear(asString(g.year) ?? ""),
    roms: asRoms(g.rom),
    isBios: g["@_isbios"] === "yes" ? true : undefined,
  };
}

function toMachineGame(m: RawMachine): DatGame | null {
  const game = toGame(m);
  if (game == null) return null;
  return m["@_isdevice"] === "yes" ? { ...game, isBios: true } : game;
}

export function parseDatfile(xml: string): Datfile {
  const doc = xmlParser.parse(xml) as { datafile?: Record<string, unknown> };
  const datafile = doc.datafile ?? {};
  const rawHeader = (datafile.header ?? {}) as Record<string, unknown>;

  const header: DatHeader = {
    name: asString(rawHeader.name as string | string[]) ?? "Unknown",
    description: asString(rawHeader.description as string | string[]),
    version: asString(rawHeader.version as string | string[]),
    date: asString(rawHeader.date as string | string[]),
    author: asString(rawHeader.author as string | string[]),
  };

  const asList = (value: unknown) =>
    (Array.isArray(value) ? value : value ? [value] : []) as RawGame[];

  // MAME dats carry <machine> elements instead of <game>; a dat has one or the other, so concatenating covers both without double-counting.
  const games: DatGame[] = [...asList(datafile.game), ...asList(datafile.machine)]
    .map((entry) => toMachineGame(entry as RawMachine))
    .flatMap((game) => (game == null ? [] : [game]));

  return { header, games };
}

// Slug for a platform, e.g. "Sony - PlayStation 2" -> "sony-playstation-2".
export function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
