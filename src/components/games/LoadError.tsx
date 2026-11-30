"use client";

/**
 * Shared "a load failed - retry" block: used as the whole empty-state when a list fails to load,
 * and inline in a list footer when a later page fails, so the retry affordance is identical in both.
**/
export default function LoadError({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-sm">
      <p className="text-red-400">{error}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-lg px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
      >
        Retry
      </button>
    </div>
  );
}
