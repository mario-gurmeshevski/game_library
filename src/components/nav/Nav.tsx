"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import TranslationStatusBadge from "./TranslationStatusBadge";

const LINKS = [
  { href: "/games", label: "Games" },
  { href: "/lists", label: "Lists" },
  { href: "/links", label: "Links" },
  { href: "/settings", label: "Settings" },
];

// Mobile uses BottomNav instead of these inline links.
export default function Nav() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-20 border-b border-zinc-800/70 bg-[#09090b]/90 backdrop-blur">
      <div className="no-scrollbar mx-auto flex h-14 max-w-5xl items-center justify-between gap-2 overflow-x-auto px-4 md:max-[1224px]:pr-32">
        <Link
          href="/"
          className="shrink-0 text-sm font-semibold tracking-tight text-zinc-100"
        >
          Game Library
        </Link>
        <nav className="hidden shrink-0 items-center gap-1 md:flex" aria-label="Main">
          {LINKS.map((link) => {
            const active = link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? "page" : undefined}
                className={
                  active
                    ? "rounded-md bg-zinc-800 px-2.5 py-2 text-sm font-medium text-zinc-100 sm:px-3"
                    : "rounded-md px-2.5 py-2 text-sm text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-200 sm:px-3"
                }
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <TranslationStatusBadge />
    </header>
  );
}
