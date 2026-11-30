"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LuGamepad2, LuHouse, LuLink, LuList, LuSettings } from "react-icons/lu";

const TABS = [
  { href: "/", label: "Home", icon: LuHouse },
  { href: "/games", label: "Games", icon: LuGamepad2 },
  { href: "/lists", label: "Lists", icon: LuList },
  { href: "/links", label: "Links", icon: LuLink },
  { href: "/settings", label: "Settings", icon: LuSettings },
];

export default function BottomNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800/70 bg-[#09090b]/95 backdrop-blur pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <div className="mx-auto grid max-w-5xl grid-cols-5">
        {TABS.map((tab) => {
          const active = tab.href === "/" ? pathname === "/" : pathname.startsWith(tab.href);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-13 flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium transition-colors active:bg-zinc-900 ${
                active ? "text-emerald-300" : "text-zinc-500"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden />
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
