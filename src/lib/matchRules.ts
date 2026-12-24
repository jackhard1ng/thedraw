/**
 * The rules two sides agree on before a match. The server owns them
 * (functions/src/matchrules.ts); this holds the wording and a mirror of the
 * stroke math for the live card.
 */
import type { Match, MatchRuleChoices, MatchRules } from '@/types/models';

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

/** Mirrors matchHandicaps in functions/src/matchrules.ts. Change both. */
export function matchHandicaps(
  sides: { id: string; combinedIndex: number; indexes?: number[] }[],
  allowance: { type?: string; low?: number; high?: number } | null | undefined,
  strokes: MatchRules['strokes'],
): Record<string, number> {
  const off = allowance?.type === 'none' || strokes === 'none';
  const raw = sides.map((s) => {
    if (off) return 0;
    if (allowance?.type === 'scramble2') {
      const pair = s.indexes?.length === 2 ? [...s.indexes].sort((a, b) => a - b) : [s.combinedIndex / 2, s.combinedIndex / 2];
      return (allowance.low ?? 0.35) * pair[0] + (allowance.high ?? 0.15) * pair[1];
    }
    return s.combinedIndex ?? 0;
  });
  const low = Math.min(...raw);
  const share = strokes === 'half' ? 0.5 : 1;
  // Round the gap once, not each handicap: 24.3 against +1.4 is 25.7, so 26.
  const gap = (d: number) => Math.round(Number(d.toFixed(4)));
  return Object.fromEntries(sides.map((s, i) => [s.id, Math.round(gap(raw[i] - low) * share)]));
}
