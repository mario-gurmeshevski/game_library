"use client";

import type { ReactNode } from "react";
import { ringNeutral, ringNeutralSteady } from "@/lib/ui";

interface Props {
  label: string;
  open: boolean;
  onToggle: () => void;
  /**
   * Sizing/layout classes from the caller - per the lib/ui.ts composition rule this component owns only the color+ring look,
   * which changes with `open` (pressed while expanded, idle while closed).
  **/
  className?: string;
  // Locks the toggle while the revealed work runs, so it can't collapse mid-action and hide its results.
  disabled?: boolean;
  children: ReactNode;
}

/**
 * Quiet disclosure for a panel's secondary actions (rare or destructive controls): a neutral aria-expanded toggle whose revealed content is the children.
 * Hides controls without hiding capabilities - the children render only while open, so contained state (armed confirms, half-filled forms) resets on collapse.
**/
export default function CollapsibleSection({
  label,
  open,
  onToggle,
  className = "",
  disabled = false,
  children,
}: Props) {
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        disabled={disabled}
        className={`shrink-0 rounded-lg px-3 text-sm font-medium transition-colors active:bg-zinc-800 disabled:opacity-50 ${
          open ? ringNeutralSteady : ringNeutral
        } ${className}`}
      >
        {label}
      </button>
      {open && children}
    </>
  );
}
