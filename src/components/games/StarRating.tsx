"use client";

import { LuStar } from "react-icons/lu";

interface Props {
  // Community rating on GameDTO's 0-100 scale; null ratings are filtered out by the caller.
  rating: number;
}

const STAR_SLOTS = [0, 1, 2, 3, 4];

/**
 * 5-star display on the rating/20 scale: 100 → 5, 92 → 4.6, 90 → 4.5, 80 → 4.
 * Two identical star rows are stacked and the colored overlay is clipped to rating% of the row width,
 * so a rating fills any fraction of a star instead of rounding to halves.
**/
function StarRating({ rating }: Props) {
  const stars = rating / 20;
  // rating/20 can need 2 decimals (93 → 4.65); trim trailing zeros so the label stays exact (92 → "4.6", 80 → "4").
  const starsLabel = stars.toFixed(2).replace(/\.?0+$/, "");
  const label = `${starsLabel} / 5 stars (rating ${rating}/100)`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="relative inline-flex"
    >
      <span className="flex text-zinc-600" aria-hidden>
        {STAR_SLOTS.map((i) => (
          <LuStar key={i} className="h-3 w-3 fill-current" />
        ))}
      </span>
      <span
        className="absolute inset-y-0 left-0 flex overflow-hidden text-amber-400"
        style={{ width: `${rating}%` }}
        aria-hidden
      >
        {STAR_SLOTS.map((i) => (
          <LuStar key={i} className="h-3 w-3 shrink-0 fill-current" />
        ))}
      </span>
    </span>
  );
}

export default StarRating;
