/**
 * The rules two sides agree on before a match. The server owns them
 * (functions/src/matchrules.ts); this holds the wording and a mirror of the
 * stroke math for the live card.
 */
import type { Course, Match, MatchRuleChoices, MatchRules, TeePick } from '@/types/models';

export const STANDARD_RULES: MatchRuleChoices = {
  strokes: 'full',
  gimmes: 'conceded',
  lie: 'down',
  tees: 'Same tees for everyone',
};

export const RULE_OPTIONS = {
  strokes: { full: 'Full strokes', half: 'Half strokes', none: 'No strokes' },
  gimmes: { conceded: 'Only if your opponent gives it', leather: 'Inside the leather is good', none: 'Putt everything out' },
  lie: { down: 'Play it as it lies', up: 'Move it in your own fairway' },
} as const;

export const rulesOf = (m: Pick<Match, 'rules' | 'eventStrokes'>): MatchRules =>
  m.rules ?? { ...STANDARD_RULES, strokes: m.eventStrokes ?? 'full', agreed: [], version: 0 };

export const bothAgreed = (m: Pick<Match, 'rules' | 'entryIds'>) =>
  !!m.rules && m.entryIds.every((e) => m.rules!.agreed.includes(e));

/** The tee each side plays, unless the match has moved to another course since. Mirrors the server. */
export const teesInPlay = (m: Pick<Match, 'rules' | 'scheduling'>) =>
  m.rules?.teePicks && m.rules.teePicks.placeId === m.scheduling.placeId ? m.rules.teePicks.byEntry : null;

/** Every rated tee at a course. Women's ratings are listed apart, the way the card prints them. */
export const ratedTees = (c: Pick<Course, 'teeSets' | 'womensTees'> | null): TeePick[] => [
  ...(c?.teeSets ?? []).map(({ name, yardage, rating, slope }) => ({ name, yardage, rating, slope, women: false })),
  ...(c?.womensTees ?? []).map(({ name, yardage, rating, slope }) => ({ name, yardage, rating, slope, women: true })),
];
export const teeKey = (t: TeePick) => `${t.women ? 'w' : 'm'}:${t.name}`;
export const teeName = (t: TeePick) => `${t.name}${t.women ? " (women's)" : ''}`;

/** What a player should shoot from a tee: course handicap plus course rating. */
const target = (index: number, t: TeePick) => (index * t.slope) / 113 + t.rating;

/** The two tees that leave the smallest gap between these players. Longer tees win a tie. */
export function levelTees(mine: { index: number; tees: TeePick[] }, theirs: { index: number; tees: TeePick[] }): [TeePick, TeePick] | null {
  let best: { pair: [TeePick, TeePick]; gap: number; yards: number } | null = null;
  for (const a of mine.tees) {
    for (const b of theirs.tees) {
      const gap = Math.round(Math.abs(target(mine.index, a) - target(theirs.index, b)));
      const yards = a.yardage + b.yardage;
      if (!best || gap < best.gap || (gap === best.gap && yards > best.yards)) best = { pair: [a, b], gap, yards };
    }
  }
  return best?.pair ?? null;
}

/** Mirrors matchHandicaps in functions/src/matchrules.ts. Change both. */
export function matchHandicaps(
  sides: { id: string; combinedIndex: number; indexes?: number[] }[],
  allowance: { type?: string; low?: number; high?: number } | null | undefined,
  strokes: MatchRules['strokes'],
  tees?: Record<string, { rating: number; slope: number }> | null,
): Record<string, number> {
  const off = allowance?.type === 'none' || strokes === 'none';
  const level = !!tees && sides.every((s) => tees[s.id]);
  const raw = sides.map((s) => {
    if (off) return 0;
    if (allowance?.type === 'scramble2') {
      const pair = s.indexes?.length === 2 ? [...s.indexes].sort((a, b) => a - b) : [s.combinedIndex / 2, s.combinedIndex / 2];
      return (allowance.low ?? 0.35) * pair[0] + (allowance.high ?? 0.15) * pair[1];
    }
    // From different tees the longer, harder set is worth more, so compare what
    // each side should shoot: their course handicap plus the course rating.
    if (level) return ((s.combinedIndex ?? 0) * tees![s.id].slope) / 113 + tees![s.id].rating;
    return s.combinedIndex ?? 0;
  });
  const low = Math.min(...raw);
  const share = strokes === 'half' ? 0.5 : 1;
  // Round the gap once, not each handicap: 24.3 against +1.4 is 25.7, so 26.
  const gap = (d: number) => Math.round(Number(d.toFixed(4)));
  return Object.fromEntries(sides.map((s, i) => [s.id, Math.round(gap(raw[i] - low) * share)]));
}
