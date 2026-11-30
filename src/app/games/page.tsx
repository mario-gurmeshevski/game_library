import { Suspense } from "react";
import type { Metadata } from "next";
import GamesBrowser from "@/components/games/GamesBrowser";

export const metadata: Metadata = {
  title: "Games · Game Library",
};

export default function GamesPage() {
  return (
    <Suspense
      fallback={<div className="py-16 text-center text-sm text-zinc-500">Loading…</div>}
    >
      <GamesBrowser />
    </Suspense>
  );
}
