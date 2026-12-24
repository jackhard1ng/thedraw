/**
 * Handicap helpers — spec §4/§5.
 *
 * We are NOT a handicap authority (§9). We accept external indexes and compute
 * only a Course Handicap for net play, plus the freshness signal that defuses
 * cheater accusations socially (§5 "Handicap verification").
 */
import type { Course, Handicap, HandicapSource, Ts } from '@/types/models';

export type Freshness = 'fresh' | 'stale' | 'expired';

/**
 * Tiers — the stable, legible layer over a drifting decimal (Jack's rule:
 * handicaps change, tiers mostly don't). DERIVED from the index at read time,
 * never stored, so it self-updates whenever the player edits their index. The
 * precise decimal still rules wherever it's load-bearing (strokes, bands,
 * leaderboards); the tier is for scanning — "he's a B player" at a glance.
 */
export interface Tier {
  key: 'a' | 'b' | 'c' | 'd';
  label: string;
  range: string;
}

// Four broad buckets — roughly 0–8 / 9–15 / 16–24 / 25+. Indexes are decimals,
// so the printed ranges are exact (an 8.4 is a B, not an A). Plus handicaps and
// scratch sit in A.
const TIERS: (Tier & { max: number })[] = [
  { key: 'a', label: 'A', range: '8.0 & under', max: 8 },
  { key: 'b', label: 'B', range: '8.1–15.0', max: 15 },
  { key: 'c', label: 'C', range: '15.1–24.0', max: 24 },
  { key: 'd', label: 'D', range: '24.1+', max: Infinity },
];

export const TIER_RANGES: readonly { key: Tier['key']; range: string }[] = TIERS;

export function tierFor(index: number): Tier {
  const t = TIERS.find((x) => index <= x.max) ?? TIERS[TIERS.length - 1];
  return { key: t.key, label: t.label, range: t.range };
}

/**
 * Golfers write a plus handicap as "+1.2" but it's stored NEGATIVE (a +1.2
 * plays 1.2 strokes BETTER than scratch). Print it the way a golfer reads it:
 * -1.2 → "+1.2", 0 → "0.0", 12.4 → "12.4". A bare "-1.2" reads as a bug and
 * kills a scratch player's flex.
 */
export function formatIndex(index: number): string {
  if (index < 0) return `+${Math.abs(index).toFixed(1)}`;
  return index.toFixed(1);
}

/** "5.2 to 21.2", or "15.1 and up" and "12.0 and under" when one end is open. */
export function rangeLabel([lo, hi]: [number, number]): string {
  if (hi >= 54) return `${formatIndex(lo)} and up`;
  if (lo <= -10) return `${formatIndex(hi)} and under`;
  return `${formatIndex(lo)} to ${formatIndex(hi)}`;
}

/** "Handicaps 10 to 18.9" for a handicap group, "Flight A" for a league's flight. */
export const flightLabel = (f: string) => (f.startsWith('Flight') ? f : /^[+\d]/.test(f) ? `Handicaps ${f}` : `Flight ${f}`);

/**
 * A starting handicap for someone who doesn't have one: how far over par they
 * usually shoot. Real handicaps use the better rounds, so this leans high, and
 * it only ever counts as an estimate.
 */
export function estimateIndex(usualScore: number): number {
  return Math.max(0, Math.min(54, Math.round(usualScore) - 72));
}

/** Parse a typed handicap: "+1.2" → -1.2, "1.2" → 1.2, "-1.2" → -1.2. */
export function parseIndex(raw: string): number {
  const s = raw.trim();
  if (!s) return NaN; // Number('') is 0, which would make a blank a scratch golfer
  if (s.startsWith('+')) return -Number(s.slice(1));
  return Number(s);
}

/** Money games with strokes need this: a GHIN handicap an organizer checked. */
export const isGhinVerified = (h: Pick<Handicap, 'source' | 'verifiedAt'> | null | undefined) =>
  h?.source === 'ghin' && !!h.verifiedAt;

/** Green under 30 days, amber 30-90, gray beyond (§5). */
export function freshness(verifiedAt: Ts | null, now = Date.now()): Freshness {
  if (!verifiedAt) return 'expired';
  const days = (now - verifiedAt.toMillis()) / 86_400_000;
  if (days < 30) return 'fresh';
  if (days <= 90) return 'stale';
  return 'expired';
}

export interface SourceBadge {
  label: string;
  tone: 'fresh' | 'stale' | 'expired';
}

/**
 * The badge shown beside a handicap. A claimed source alone earns nothing — the
 * green/yellow badge appears only once an organizer has set `verifiedAt` (§5).
 * An unverified GHIN/third-party claim reads as "pending" in gray, never as
 * "verified". `handicap` may be passed as just its source for the self case.
 */
export function sourceBadge(
  handicap: HandicapSource | Pick<Handicap, 'source' | 'verifiedAt' | 'rough'>,
): SourceBadge {
  const source = typeof handicap === 'string' ? handicap : handicap.source;
  const verifiedAt = typeof handicap === 'string' ? null : handicap.verifiedAt;

  if (source === 'self') {
    const rough = typeof handicap !== 'string' && handicap.rough;
    return { label: rough ? 'Rough estimate' : 'Self-declared', tone: 'expired' };
  }
  if (!verifiedAt) {
    return {
      label: source === 'ghin' ? 'GHIN pending' : 'Link pending',
      tone: 'expired',
    };
  }
  return source === 'ghin'
    ? { label: 'GHIN verified', tone: 'fresh' }
    : { label: 'Linked', tone: 'stale' };
}

/**
 * Course Handicap for net play (§4 dependency):
 *   Index × Slope/113 + (Rating − Par)
 * Requires a supported course with full tee-set data — net stroke play cannot
 * run without it. Returns null when the tee data is missing.
 */
export function courseHandicap(
  index: number,
  tee: { slope: number; rating: number; par: number } | null,
): number | null {
  if (!tee) return null;
  return Math.round(index * (tee.slope / 113) + (tee.rating - tee.par));
}

/**
 * Strokes given in a singles match = the difference of the two indexes
 * (rounded), allocated to the hardest holes off the scorecard's stroke index.
 * Match play needs no rating/slope — only the hole handicap order (§4).
 *
 * 19+ strokes (rare, open brackets only): one stroke on EVERY hole per full 18,
 * plus the remainder on the hardest holes — `perHoleBase` carries the everywhere
 * strokes and `holes` the remainder allocation.
 */
export function matchStrokeHoles(
  higherIndex: number,
  lowerIndex: number,
  holeHandicapOrder: number[] | null,
): { strokes: number; holes: number[]; perHoleBase: number } {
  const strokes = Math.max(0, Math.round(higherIndex - lowerIndex));
  const perHoleBase = Math.floor(strokes / 18);
  const remainder = strokes % 18;
  if (!holeHandicapOrder || holeHandicapOrder.length !== 18) {
    return { strokes, holes: [], perHoleBase };
  }
  // holeHandicapOrder[i] is the stroke index (1 = hardest) for hole i+1.
  const ranked = holeHandicapOrder
    .map((si, i) => ({ hole: i + 1, si }))
    .sort((a, b) => a.si - b.si);
  const holes = ranked.slice(0, remainder).map((h) => h.hole).sort((a, b) => a - b);
  return { strokes, holes, perHoleBase };
}

/** Whether this course can host a net event at all (§4). */
export function canHostNet(course: Pick<Course, 'tier' | 'teeSets'>): boolean {
  return course.tier === 'supported' && !!course.teeSets?.length;
}

/** "Index 12.4 (GHIN) · Tour Index 10" — display both, never blend (§5). */
export function indexLine(handicap: Handicap, tourIndex?: number | null): string {
  const src =
    handicap.source === 'ghin'
      ? 'GHIN'
      : handicap.source === 'thirdParty'
        ? 'Linked'
        : handicap.rough
          ? 'Rough'
          : 'Self';
  const base = `Index ${formatIndex(handicap.index)} (${src})`;
  return tourIndex != null ? `${base} · Tour Index ${formatIndex(tourIndex)}` : base;
}
