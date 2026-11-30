"use client";

import type { ReactNode } from "react";

/**
 * The IGDB signup explainer shared by the Settings page and the genre panel's "not configured" hint, so the two copies can't drift apart.
 * `trailing` carries each page's ending - "paste them here" on Settings, "add them on the Settings page" in the genre panel.
**/
export default function IgdbSignupNote({ trailing }: { trailing: ReactNode }) {
  return (
    <>
      Create a free app at
      <a
        href="https://dev.twitch.tv/console"
        target="_blank"
        rel="noreferrer"
        className="text-emerald-400 hover:underline"
      >
        dev.twitch.tv/console
      </a>
      (requires two-factor auth on your Twitch account; the form&apos;s &quot;OAuth Redirect
      URLs&quot; field can be
      <code className="rounded bg-zinc-800 px-1 py-0.5">http://localhost</code> - it&apos;s never
      used){trailing}
    </>
  );
}
