import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { errMessage } from "@/lib/errors";
import { parseDatfile, slugifyName } from "@/lib/import/datfile";
import { saveDatfileForSlug } from "@/lib/import/datfileStore";
import { MAX_DAT_BYTES, dataDir, importDatfile } from "@/lib/import/platformImport";
import type { PlatformUploadResult } from "@/lib/types";

const MAX_DAT_MB = MAX_DAT_BYTES / (1024 * 1024);

function failure(fileName: string, error: string): PlatformUploadResult {
  return { fileName, ok: false, error };
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart form data with a \"files\" field" }, { status: 400 });
  }

  const files = form.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: "No files uploaded" }, { status: 400 });
  }

  const results: PlatformUploadResult[] = [];

  for (const file of files) {
    const fileName = file.name || "datfile.dat";
    const lower = fileName.toLowerCase();
    if (!lower.endsWith(".dat") && !lower.endsWith(".xml")) {
      results.push(failure(fileName, "Not a .dat or .xml file"));
      continue;
    }
    if (file.size > MAX_DAT_BYTES) {
      results.push(failure(fileName, `File exceeds the ${MAX_DAT_MB} MB limit`));
      continue;
    }

    try {
      const xml = await file.text();
      const dat = parseDatfile(xml);
      if (dat.games.length === 0) {
        results.push(failure(fileName, "No games found in datfile"));
        continue;
      }

      /**
       * A dat whose header slugs onto a dat-less platform (the manually created PC platform) would let importDatfile delete that platform's
       * hand-added games before re-inserting the dat's entries - refuse the collision so the only way to lose manual games is removing them by hand.
      **/
      const clash = await prisma.platform.findUnique({
        where: { slug: slugifyName(dat.header.name) },
        select: { name: true, datVersion: true },
      });
      if (clash != null && clash.datVersion == null) {
        results.push(
          failure(
            fileName,
            `Rejected: its platform "${clash.name}" was created manually (PC games) - importing this datfile would delete its hand-added games. Remove that platform first via Manage → Consoles.`,
          ),
        );
        continue;
      }

      const result = await importDatfile(prisma, dat);
      /**
       * A failed save leaves the import live only in the database - the next container start would re-import the stale datfile on disk
       * and revert to the old platform version, so the caller must see it failed.
      **/
      if (!(await saveDatfileForSlug(result.slug, fileName, xml))) {
        console.error(`Failed to persist datfile ${fileName} to ${dataDir()}`);
        results.push(
          failure(
            fileName,
            `Imported into the database, but saving the datfile to ${dataDir()} failed - the import will not survive a container restart`,
          ),
        );
        continue;
      }
      results.push({ fileName, ok: true, ...result });
    } catch (err) {
      console.error(`Failed to import ${fileName}`, err);
      // The specific cause (e.g. the empty header-name refusal) is actionable - keep it on the result.
      results.push(failure(fileName, `Failed to parse or import datfile: ${errMessage(err)}`));
    }
  }

  const platforms = await prisma.platform.findMany({
    orderBy: { name: "asc" },
    select: { slug: true, name: true, gameCount: true, datVersion: true, datDate: true },
  });

  return NextResponse.json({ results, platforms });
}
