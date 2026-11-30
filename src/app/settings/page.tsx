import type { Metadata } from "next";
import SettingsView from "@/components/SettingsView";

export const metadata: Metadata = {
  title: "Settings · Game Library",
};

export default function SettingsPage() {
  return <SettingsView />;
}
