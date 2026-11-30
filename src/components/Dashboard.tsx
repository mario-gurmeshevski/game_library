"use client";

import { useCallback, useEffect, useState } from "react";
import { animate, motion, useReducedMotion, type Variants } from "motion/react";
import { getJson } from "@/lib/apiClient";
import type { MetaResponse, StatsResponse } from "@/lib/types";
import { formatSize, pct } from "@/lib/types";
import PlatformTable from "./PlatformTable";

/**
 * One-shot count-up for the numeric tiles. animate() fires onUpdate inside rAF callbacks,
 * so the setState never happens synchronously in the effect body; reduced-motion renders the final value.
**/
function CountUp({ value }: { value: number }) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const controls = animate(0, value, {
      duration: 0.6,
      ease: "easeOut",
      onUpdate: (v) => setDisplay(Math.round(v)),
    });
    return () => controls.stop();
  }, [value, reduced]);

  if (reduced) return <>{value.toLocaleString()}</>;
  return <>{display.toLocaleString()}</>;
}

const tileStagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06 } },
};

const tileItem: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: "easeOut" } },
};

export default function Dashboard() {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    /**
     * Stats owns the retry UI below, so only its failure sets loadError; a failed /api/meta just degrades the Library tile to "-".
     * allSettled keeps the two endpoints independent - getJson throws on any non-ok response,
     * which is what makes a 500 from /api/stats reach the Retry button instead of leaving "Loading statistics…" forever.
    **/
    const [metaRes, statsRes] = await Promise.allSettled([
      getJson<MetaResponse>("/api/meta"),
      getJson<StatsResponse>("/api/stats"),
    ]);
    if (metaRes.status === "fulfilled") {
      setMeta(metaRes.value);
    } else {
      console.error("Failed to load metadata", metaRes.reason);
    }
    if (statsRes.status === "fulfilled") {
      setStats(statsRes.value);
      setLoadError(false);
    } else {
      console.error("Failed to load statistics", statsRes.reason);
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    /**
     * Fetch-on-mount is what effects are for; awaiting the loader inside an async IIFE keeps every setState in the async continuation,
     * react-hooks/set-state-in-effect flags a bare loader call.
    **/
    (async () => {
      await load();
    })();
  }, [load]);

  const overall = stats?.overall;
  const tiles = [
    {
      label: "Collected",
      value: overall ? overall.have.toLocaleString() : "-",
      count: overall?.have,
      sub: overall ? `${pct(overall.have, overall.total)}% of the library` : "",
      accent: "text-emerald-300",
    },
    {
      label: "Wanted",
      value: overall ? overall.want.toLocaleString() : "-",
      count: overall?.want,
      sub: "games on the wishlist",
      accent: "text-amber-300",
    },
    {
      label: "To Delete",
      value: overall ? overall.delete.toLocaleString() : "-",
      count: overall?.delete,
      sub: stats ? `frees ${formatSize(stats.sizes.delete)}` : "",
      accent: "text-red-300",
    },
    {
      label: "Collection size",
      value: stats ? formatSize(stats.sizes.have) : "-",
      sub: stats ? `${formatSize(stats.sizes.want)} wanted` : "",
      accent: "text-zinc-100",
    },
    {
      label: "Library",
      value: meta ? meta.platforms.length.toLocaleString() : "-",
      count: meta ? meta.platforms.length : undefined,
      sub: meta ? `${meta.platforms.reduce((sum, p) => sum + p.gameCount, 0).toLocaleString()} entries` : "",
      accent: "text-zinc-100",
    },
  ];

  return (
    <div>
      <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Dashboard</h1>
      <p className="mt-1 text-sm text-zinc-500">Your collection at a glance.</p>

      <motion.div
        data-tour="dashboard-stats"
        className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-zinc-800 bg-zinc-800 lg:grid-cols-5"
        variants={tileStagger}
        initial="hidden"
        animate="show"
      >
        {tiles.map((tile) => (
          <motion.div key={tile.label} variants={tileItem} className="min-w-0 bg-[#0c0c0e] p-4 sm:p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{tile.label}</p>
            <p className={`mt-1.5 truncate text-2xl font-semibold tabular-nums sm:text-3xl ${tile.accent}`}>
              {tile.count != null ? <CountUp value={tile.count} /> : tile.value}
            </p>
            <p className="mt-1 truncate text-xs text-zinc-500">{tile.sub}</p>
          </motion.div>
        ))}
      </motion.div>

      <motion.div
        data-tour="dashboard-platforms"
        className="mt-10"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, delay: 0.2 }}
      >
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">Platforms</h2>
        <div className="mt-3">
          {stats ? (
            <PlatformTable platforms={stats.platforms} />
          ) : loadError ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-zinc-800 py-16 text-sm">
              <p className="text-red-400">Could not load statistics - the server may be unreachable.</p>
              <button
                type="button"
                onClick={load}
                className="rounded-lg px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-zinc-800 py-16 text-center text-sm text-zinc-500">
              Loading statistics…
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
