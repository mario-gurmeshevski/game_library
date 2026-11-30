import type { Metadata } from "next";
import LinksView from "@/components/LinksView";

export const metadata: Metadata = {
  title: "Links · Game Library",
};

export default function LinksPage() {
  return <LinksView />;
}
