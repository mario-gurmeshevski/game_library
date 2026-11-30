import { Suspense } from "react";
import type { Metadata } from "next";
import ListsView from "@/components/ListsView";

export const metadata: Metadata = {
  title: "Lists · Game Library",
};

export default function ListsPage() {
  return (
    <Suspense
      fallback={<div className="py-16 text-center text-sm text-zinc-500">Loading…</div>}
    >
      <ListsView />
    </Suspense>
  );
}
