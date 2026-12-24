/** Counting held spots. See ../holds.ts for the rules around them. */
import type { Timestamp } from '../shared';

export interface Hold {
  by: string;
  byName: string;
  until: Timestamp;
  /** Used, let go, or run out. */
  over?: boolean;
}
interface Field {
  entryIds: string[];
  holds?: Hold[];
}

export const liveHolds = (t: Field, now: number) => (t.holds ?? []).filter((h) => !h.over && h.until.toMillis() > now);

/** Spots nobody else can take. `for_` is the holder whose spot is about to be used. */
export const spotsUsed = (t: Field, now: number, for_?: string | null) =>
  t.entryIds.length + liveHolds(t, now).filter((h) => h.by !== for_).length;

/** Fewer than this in a handicap group isn't a contest. */
const LEAST_IN_GROUP = 4;

/**
 * Join a handicap group that came up short to the one next to it, so nobody
 * takes first prize for being the only one there. Low handicaps are rare, so
 * the lowest group is usually the one this happens to.
 */
export function mergeSmallGroups(groups: { min: number; max: number }[], indexes: number[]) {
  const out = groups.map((g) => ({ ...g }));
  const size = (i: number) => indexes.filter((x) => (i === 0 || x >= out[i].min) && (i === out.length - 1 || x < out[i + 1].min)).length;
  for (let i = 0; i < out.length && out.length > 1; ) {
    if (size(i) >= LEAST_IN_GROUP) {
      i++;
      continue;
    }
    const at = i === 0 ? 0 : i - 1; // the lowest group moves up, the rest move down
    out.splice(at, 2, { min: out[at].min, max: out[at + 1].max });
    i = at;
  }
  return out;
}

/**
 * Put friends in the same playing group by trading the friend with someone
 * already there. Groups keep their size, and a pair already together stays put.
 */
export function groupFriends<T extends { id: string; userIds: string[] }>(groups: T[][], pairs: [string, string][]): T[][] {
  const out = groups.map((g) => [...g]);
  const settled = new Set<string>();
  const find = (uid: string) => {
    const gi = out.findIndex((g) => g.some((e) => e.userIds.includes(uid)));
    return gi < 0 ? null : { gi, i: out[gi].findIndex((e) => e.userIds.includes(uid)) };
  };
  for (const [a, b] of pairs) {
    const x = find(a);
    const y = find(b);
    if (!x || !y) continue;
    if (x.gi !== y.gi) {
      const swap = out[x.gi].findIndex((e, i) => i !== x.i && !settled.has(e.id));
      if (swap < 0 || settled.has(out[y.gi][y.i].id)) continue;
      [out[x.gi][swap], out[y.gi][y.i]] = [out[y.gi][y.i], out[x.gi][swap]];
      settled.add(out[x.gi][x.i].id).add(out[x.gi][swap].id);
    } else {
      settled.add(out[x.gi][x.i].id).add(out[y.gi][y.i].id);
    }
  }
  return out;
}
