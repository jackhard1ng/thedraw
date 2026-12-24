/**
 * A rough handicap from scores a player types in, for people without a GHIN.
 * It borrows the method every handicap uses (113 / slope x (score - rating),
 * then the average of the better ones), but nobody checks the scores and big
 * holes aren't capped, so it is never treated as a real handicap.
 * Mirrored in functions/src/engine/roughhandicap.ts, which has the final say.
 */
export const MIN_SCORES = 3;
export const MAX_SCORES = 20;

/** How many of the best count, and the head start taken off a short list. */
export function bestOf(n: number): { best: number; adjust: number } {
  if (n <= 3) return { best: 1, adjust: -2 };
  if (n === 4) return { best: 1, adjust: -1 };
  if (n === 5) return { best: 1, adjust: 0 };
  if (n === 6) return { best: 2, adjust: -1 };
  if (n <= 8) return { best: 2, adjust: 0 };
  if (n <= 11) return { best: 3, adjust: 0 };
  if (n <= 14) return { best: 4, adjust: 0 };
  if (n <= 16) return { best: 5, adjust: 0 };
  if (n <= 18) return { best: 6, adjust: 0 };
  if (n === 19) return { best: 7, adjust: 0 };
  return { best: 8, adjust: 0 };
}

export interface RatedScore {
  score: number;
  rating: number;
  slope: number;
}

/** Null until there are enough scores. Lower is better, and below 0 is a plus handicap. */
export function roughHandicap(scores: RatedScore[]): number | null {
  if (scores.length < MIN_SCORES) return null;
  const { best, adjust } = bestOf(Math.min(scores.length, MAX_SCORES));
  const diffs = scores
    .slice(0, MAX_SCORES)
    .map((s) => (113 / s.slope) * (s.score - s.rating))
    .sort((a, b) => a - b)
    .slice(0, best);
  const index = diffs.reduce((a, b) => a + b, 0) / best + adjust;
  return Math.max(-10, Math.min(54, Math.round(index * 10) / 10)) + 0;
}

/** One line of the calculator. `placeId` is null for a course we don't list. */
export interface RoughRound {
  placeId: string | null;
  tee: string | null;
  women: boolean;
  /** Only for a course we don't list: we go by par. */
  par: number;
  score: number;
}
