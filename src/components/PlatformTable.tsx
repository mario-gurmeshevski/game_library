"use client";

import Link from "next/link";
import { pct, type PlatformStats } from "@/lib/types";

export default function PlatformTable({ platforms }: { platforms: PlatformStats[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800">
      {platforms.map((p, i) => (
        <Link
          key={p.slug}
          href={`/games?platform=${p.slug}`}
          className={`flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-zinc-900/70 sm:px-5 ${
            i > 0 ? "border-t border-zinc-800/70" : ""
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-zinc-200">{p.name}</p>
            <div className="mt-2 h-1 w-full max-w-xs overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-emerald-400/80"
                style={{ width: `${pct(p.have, p.total)}%` }}
              />
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm tabular-nums text-zinc-300">
              {p.have.toLocaleString()}
              <span className="text-zinc-500"> / {p.total.toLocaleString()}</span>
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              {pct(p.have, p.total)}% · {p.want.toLocaleString()} wanted
            </p>
          </div>
        </Link>
      ))}
    </div>
  );
}
