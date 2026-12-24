/**
 * Games settled from the hole-by-hole scores: skins, Nassau, Split Sixes and
 * Throw Out Three, plus the side pots a skins game can carry.
 *
 * A game is one or more pots. Each pot is a share of the money and the entries
 * that won it. A pot nobody won goes into the others, so the stakes always go
 * back out in full; if nobody won anything the caller refunds everyone.
 *
 * Mirrors functions/src/engine/holegames.ts, which decides the payout; change both.
 */
import { splitPurse } from '@/lib/money';
import { countSkins, skinsByHole, skinsStrokes, type SkinsCard } from '@/lib/skins';

export type HoleGame = 'skins' | 'nassau' | 'sixes' | 'dropThree';
const HOLE_GAMES: string[] = ['skins', 'nassau', 'sixes', 'dropThree'];
export const isHoleGame = (scoring: string | undefined): scoring is HoleGame => HOLE_GAMES.includes(scoring ?? '');

/** What a skins game plays for besides skins. */
export interface SidePots {
  lowRound: boolean;
  /** The hole with a closest to the pin prize, or null for none. */
  closestHole: number | null;
}
/** Each side pot takes this much of the money, and the skins get the rest. */
export const SIDE_POT_PERCENT = 25;

export interface Pot {
  key: 'skins' | 'lowRound' | 'closest' | 'front' | 'back' | 'total' | 'winner';
  percent: number;
  /** Shares of this pot by entry. Empty when nobody won it. */
  winners: Map<string, number>;
}

export interface Settled {
  pots: Pot[];
  /** Best first; equal results share a place. */
  ladder: string[][];
  /** What each entry's number is: skins, points, bets won, or strokes. */
  score: Map<string, number>;
}

/** Entries ranked by score, best first, ties together. */
function rank(score: Map<string, number>, lowWins = false): string[][] {
  const out: string[][] = [];
  for (const [id, n] of [...score].sort((a, b) => (lowWins ? a[1] - b[1] : b[1] - a[1]))) {
    const last = out[out.length - 1];
    if (last && score.get(last[0]) === n) last.push(id);
    else out.push([id]);
  }
  return out;
}
const shares = (ids: string[] | undefined) => new Map((ids ?? []).map((id) => [id, 1]));

/** Score per hole after strokes, or null where there's no score. */
function nets(cards: SkinsCard[], order: number[] | null, holes: number): Map<string, (number | null)[]> {
  const strokes = skinsStrokes(cards, order, holes);
  return new Map(
    cards.map((c) => [
      c.entryId,
      Array.from({ length: holes }, (_, i) => ((c.holes[i] ?? 0) > 0 ? c.holes[i] - strokes.get(c.entryId)![i] : null)),
    ]),
  );
}

/** Split Sixes: 4, 2 and 0 for first, second and third on a hole. Ties share. */
function sixes(net: Map<string, (number | null)[]>, holes: number): Map<string, number> {
  const points = new Map([...net.keys()].map((id) => [id, 0]));
  for (let i = 0; i < holes; i++) {
    const hole = [...net].map(([id, h]) => [id, h[i] ?? Infinity] as const).sort((a, b) => a[1] - b[1]);
    if (hole.every(([, n]) => n === Infinity)) continue;
    for (const [id, n] of hole) {
      const places = hole.flatMap(([, m], place) => (m === n ? [[4, 2, 0][place] ?? 0] : []));
      points.set(id, points.get(id)! + places.reduce((a, b) => a + b, 0) / places.length);
    }
  }
  return points;
}

/** Throw Out Three: the total without your three worst holes. More than three missing and you're out. */
function dropThree(net: Map<string, (number | null)[]>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, h] of net) {
    const kept = h.map((n) => n ?? Infinity).sort((a, b) => a - b).slice(0, Math.max(0, h.length - 3));
    const total = kept.reduce((a, b) => a + b, 0);
    if (Number.isFinite(total)) out.set(id, total);
  }
  return out;
}

export function settleHoleGame(
  game: HoleGame,
  cards: SkinsCard[],
  order: number[] | null,
  holes: number,
  side: SidePots | null = null,
  closestEntryId: string | null = null,
): Settled {
  if (cards.length === 0) return { pots: [], ladder: [], score: new Map() };
  const net = nets(cards, order, holes);

  if (game === 'nassau') {
    const byHole = skinsByHole(cards, order, holes);
    const half = holes / 2;
    const bet = (key: 'front' | 'back' | 'total', from: number, to: number): Pot => {
      const won = countSkins(byHole.slice(from, to));
      // Level, even at nothing each, is a push: both get their money back.
      const count = new Map(cards.map((c) => [c.entryId, won.get(c.entryId) ?? 0]));
      return { key, percent: 100 / 3, winners: shares(rank(count)[0]) };
    };
    const pots = [bet('front', 0, half), bet('back', half, holes), bet('total', 0, holes)];
    const score = new Map(cards.map((c) => [c.entryId, pots.filter((p) => p.winners.size === 1 && p.winners.has(c.entryId)).length]));
    return { pots, ladder: rank(score), score };
  }

  if (game === 'sixes' || game === 'dropThree') {
    const score = game === 'sixes' ? sixes(net, holes) : dropThree(net);
    const ladder = rank(score, game === 'dropThree');
    return { pots: [{ key: 'winner', percent: 100, winners: shares(ladder[0]) }], ladder, score };
  }

  const score = countSkins(skinsByHole(cards, order, holes));
  const pots: Pot[] = [];
  if (side?.lowRound) {
    // Only a full card counts, since a hole you picked up on has no score.
    const totals = new Map(
      [...net].flatMap(([id, h]) => (h.every((n) => n !== null) ? [[id, h.reduce<number>((a, b) => a + b!, 0)] as const] : [])),
    );
    pots.push({ key: 'lowRound', percent: SIDE_POT_PERCENT, winners: shares(rank(totals, true)[0]) });
  }
  if (side?.closestHole) {
    const inGame = cards.some((c) => c.entryId === closestEntryId);
    pots.push({ key: 'closest', percent: SIDE_POT_PERCENT, winners: shares(inGame ? [closestEntryId!] : []) });
  }
  pots.unshift({ key: 'skins', percent: 100 - SIDE_POT_PERCENT * pots.length, winners: score });
  return { pots, ladder: rank(score), score };
}

/** Cents per entry. The amounts always add up to the pool, or to nothing when no pot was won. */
export function payPots(pool: number, pots: Pot[]): Map<string, number> {
  const live = pots.filter((p) => p.winners.size > 0);
  const total = live.reduce((a, p) => a + p.percent, 0);
  // Added up across the pots before rounding, so players who won the same get the same.
  const percent = new Map<string, number>();
  for (const p of live) {
    const parts = [...p.winners.values()].reduce((a, n) => a + n, 0);
    for (const [id, n] of p.winners) percent.set(id, (percent.get(id) ?? 0) + (p.percent / total) * (n / parts) * 100);
  }
  const won = [...percent].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const cents = splitPurse(pool, won.map(([, share]) => share));
  return new Map(won.map(([id], i) => [id, cents[i]]));
}

const POT_NAME: Record<Pot['key'], string> = {
  skins: 'skins',
  lowRound: 'low round',
  closest: 'closest to the pin',
  front: 'front nine',
  back: 'back nine',
  total: 'full 18',
  winner: 'winner',
};
/** "2 skins, low round": what an entry won, for the records. */
export function potsWon(entryId: string, pots: Pot[]): string {
  return pots
    .filter((p) => p.winners.has(entryId))
    .map((p) => (p.key === 'skins' ? `${p.winners.get(entryId)} skin${p.winners.get(entryId) === 1 ? '' : 's'}` : POT_NAME[p.key]))
    .join(', ');
}
