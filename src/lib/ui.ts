/**
 * Shared Tailwind class strings for form controls and button variants.
 *
 * They must stay byte-identical across the app, so they live in one place.
 * Import instead of redeclaring - if a control genuinely needs different sizing, give it its own local constant rather than forking these.
 *
 * Composition rule: sizing/layout/behavior classes (height, width, padding, active: presses, disabled: opacity) stay local to the component because they differ per control;
 * color+ring looks come from the ring* variants below so the palette can't drift between panels.
**/

export const selectClass =
  "h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-base text-zinc-300 outline-none transition-colors focus:border-emerald-500/60 md:h-10 md:w-auto md:text-sm";

export const inputClass =
  "h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-base text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors focus:border-emerald-500/60 md:h-10 md:text-sm";

export const textareaClass =
  "w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-base text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors focus:border-emerald-500/60 md:text-sm";

export const searchClass =
  "h-10 min-w-[200px] flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-base text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors focus:border-emerald-500/60 md:text-sm";

// Primary emerald call-to-action button (panel submit buttons).
export const primaryButtonClass =
  "h-11 shrink-0 rounded-lg bg-emerald-500/20 px-4 text-sm font-medium text-emerald-300 ring-1 ring-emerald-500/40 transition-colors hover:bg-emerald-500/30 active:bg-emerald-500/30 disabled:opacity-50 md:h-10";

// Low-emphasis bordered button (row actions in the links table).
export const ghostButtonClass =
  "rounded-md px-3 py-2 text-xs font-medium text-zinc-400 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 hover:text-zinc-200 active:bg-zinc-800 disabled:opacity-50 md:py-1.5";

// Ring-button color variants - compose with a local sizing base.

// Active action: emerald highlight with hover feedback (panel action buttons).
export const ringEmerald =
  "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30";

// Active state that shouldn't react to hover (toggles showing "on", e.g. Manage).
export const ringEmeraldSteady =
  "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40";

// Standard idle button (toggles, secondary actions).
export const ringNeutral =
  "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200";

// Idle variant while another action owns the screen (uses zinc-300 text).
export const ringNeutralSoft =
  "text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-800";

// Toggle stuck "on" without emerald (open disclosure sections) - emerald stays reserved for primary actions.
export const ringNeutralSteady =
  "bg-zinc-800/60 text-zinc-200 ring-1 ring-zinc-700";

// Placeholder look for buttons whose preconditions aren't met yet.
export const ringDisabled =
  "pointer-events-none text-zinc-500 ring-1 ring-zinc-800";

// Armed destructive action (confirm-style red).
export const ringDanger =
  "bg-red-500/20 text-red-300 ring-1 ring-red-500/40 hover:bg-red-500/30";
