import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseLinkInput } from "@/lib/links";

export async function GET() {
  const links = await prisma.usefulLink.findMany({
    orderBy: [{ category: "asc" }, { title: "asc" }],
    select: { id: true, title: true, url: true, description: true, category: true },
  });
  return NextResponse.json({ links });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseLinkInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const link = await prisma.usefulLink.create({
    data: parsed.value,
    select: { id: true, title: true, url: true, description: true, category: true },
  });
  return NextResponse.json(link, { status: 201 });
}
