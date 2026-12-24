/** How each game reads: the rules in a sentence or two, and what each pot pays. */
import { SIDE_POT_PERCENT, type SidePots } from './holegames';
import { splitPurse } from './money';
import type { Format } from '@/types/models';

/** Why match play is the one we suggest. */
export const WHY_MATCH_PLAY = 'One bad hole only costs you that hole, so it suits every handicap.';

const RULES = {
  skins:
    'Each hole is worth a skin. The lowest score on the hole wins it, and a tie means nobody does. The skins pot is split evenly between all the skins won.',
  nassau:
    'Three bets in one match: the front nine, the back nine and the full 18. Win more holes than your opponent to win each one. A tied bet goes back to you both.',
  sixes:
    'For three players. Every hole is worth six points: 4 for the lowest score, 2 for second and 0 for third, and ties share. Most points after 18 holes gets the pot.',
  dropThree: 'Play 18 holes, then throw out your three worst. The lowest total on the other 15 gets the pot.',
  bestBall:
    'Two against two, hole by hole. Everyone plays their own ball, and each team counts its better score. The lower one wins the hole.',
};

/** Every game's rules, for the How it works page. */
export const GAME_RULES: [name: string, rule: string][] = [
  ['Match play', 'You against one opponent, hole by hole. The lower score wins the hole and ties are halved. Whoever wins more holes wins. "3&2" means you were 3 up with 2 to play, so it ended there. This is the game we recommend, above all if you play off 15 or higher: a 10 on one hole only loses you that hole.'],
  ['2v2 best ball', RULES.bestBall],
  ['Two-player scramble', 'You and your partner both hit, pick the better shot, and both play from there until the ball is in the hole.'],
  ['Lowest score', 'Count every stroke. The lowest total wins. Leagues and one-day events are usually played this way. One very high hole can put you out of it, so it suits lower handicaps better.'],
  ['Skins', RULES.skins],
  ['Nassau', RULES.nassau],
  ['Split Sixes', RULES.sixes],
  ['Throw Out Three', RULES.dropThree],
];

export function gameRules(format: Pick<Format, 'scoring' | 'bestBall'> | undefined): string | null {
  if (!format) return null;
  if (format.bestBall) return RULES.bestBall;
  return (RULES as Record<string, string>)[format.scoring] ?? null;
}

/** The pots a game pays, in cents. Null when it pays by finishing place instead. */
export function potLines(scoring: string | undefined, pool: number, side: SidePots | null | undefined): { label: string; cents: number }[] | null {
  const split = (parts: [label: string, percent: number][]) => {
    const cents = splitPurse(pool, parts.map(([, p]) => p));
    return parts.map(([label], i) => ({ label, cents: cents[i] }));
  };
  if (scoring === 'nassau') return split([['Front nine', 100 / 3], ['Back nine', 100 / 3], ['Full 18', 100 / 3]]);
  if (scoring === 'sixes') return split([['Most points', 100]]);
  if (scoring === 'dropThree') return split([['Lowest 15 holes', 100]]);
  if (scoring !== 'skins') return null;
  const extra: [string, number][] = [
    ...(side?.lowRound ? [['Low round', SIDE_POT_PERCENT] as [string, number]] : []),
    ...(side?.closestHole ? [[`Closest to the pin, hole ${side.closestHole}`, SIDE_POT_PERCENT] as [string, number]] : []),
  ];
  return split([['Skins', 100 - SIDE_POT_PERCENT * extra.length], ...extra]);
}

/** What happens to ties and unwon pots, for under the numbers. */
export function potNote(scoring: string | undefined, side: SidePots | null | undefined): string {
  if (scoring === 'nassau') return 'A tied bet goes back to you both.';
  if (scoring === 'skins') {
    return side?.lowRound || side?.closestHole
      ? `If nobody wins one of these, its money goes into the others.${side.lowRound ? ' The low round needs a score on every hole.' : ''}`
      : 'If nobody wins a skin, everyone gets a full refund.';
  }
  return 'Players who tie split it.';
}
