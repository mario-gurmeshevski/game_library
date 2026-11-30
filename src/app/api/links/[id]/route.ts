import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseLinkPatch } from "@/lib/links";

function parseId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  return Number.isInteger(id) ? id : null;
}

function isNotFound(err: unknown): boolean {
  return (err as { code?: string }).code === "P2025";
}

const LINK_SELECT = { id: true, title: true, url: true, description: true, category: true } as const;

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const linkId = parseId(id);
  if (linkId == null) {
    return NextResponse.json({ error: "Invalid link id" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseLinkPatch(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const link = await prisma.usefulLink.update({
      where: { id: linkId },
      data: parsed.value,
      select: LINK_SELECT,
    });
    return NextResponse.json(link);
  } catch (err) {
    if (isNotFound(err)) {
      return NextResponse.json({ error: "Link not found" }, { status: 404 });
    }
    throw err;
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const linkId = parseId(id);
  if (linkId == null) {
    return NextResponse.json({ error: "Invalid link id" }, { status: 400 });
  }

  try {
    await prisma.usefulLink.delete({ where: { id: linkId } });
    return NextResponse.json({ id: linkId });
  } catch (err) {
    if (isNotFound(err)) {
      return NextResponse.json({ error: "Link not found" }, { status: 404 });
    }
    throw err;
  }
}
