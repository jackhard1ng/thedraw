/**
 * Skins, for the live board. Mirrors functions/src/engine/skins.ts, which
 * decides the payout; change both.
 */
import { strokeAllocation } from '@/lib/matchplay';

export interface SkinsCard {
  entryId: string;
  /** Gross per hole; 0 = picked up or not played. */
  holes: number[];
  /** Playing handicap frozen at the draw, or null when there are no strokes. */
  courseHandicap: number | null;
}

/** Strokes each player gets per hole: the difference from the lowest handicap in the game. */
export function skinsStrokes(cards: SkinsCard[], holeOrder: number[] | null, totalHoles: number): Map<string, number[]> {
  const low = Math.min(...cards.map((c) => c.courseHandicap ?? 0));
  return new Map(
    cards.map((c) => {
      const diff = c.courseHandicap == null ? 0 : Math.round(((c.courseHandicap - low) * totalHoles) / 18);
      return [c.entryId, strokeAllocation(diff, holeOrder, totalHoles)];
    }),
  );
}

/** The winner of each hole, or null when it was tied or nobody has a score yet. */
export function skinsByHole(cards: SkinsCard[], holeOrder: number[] | null, totalHoles: number): (string | null)[] {
  const strokes = skinsStrokes(cards, holeOrder, totalHoles);
  return Array.from({ length: totalHoles }, (_, i) => {
    const nets = cards
      .filter((c) => (c.holes[i] ?? 0) > 0)
      .map((c) => ({ id: c.entryId, net: c.holes[i] - strokes.get(c.entryId)![i] }))
      .sort((a, b) => a.net - b.net);
    if (nets.length === 0) return null;
    return nets.length === 1 || nets[0].net < nets[1].net ? nets[0].id : null;
  });
}

/** Skins won per entry, only for entries that won at least one. */
export function countSkins(holes: (string | null)[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of holes) if (id) out.set(id, (out.get(id) ?? 0) + 1);
  return out;
}
