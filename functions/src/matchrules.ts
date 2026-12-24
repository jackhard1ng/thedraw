/**
 * Match rules: what the two sides are playing by, settled before the first tee.
 *
 * Every match starts on standard rules. Either side can suggest a change and
 * the other has to agree, so nobody can switch the rules on anyone. Live
 * scoring opens once both sides have agreed, and the rules lock at the first
 * score. If a match is reported without agreeing, standard rules applied.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, getUser, requireAuth, requireActive } from './shared';
import { isGhinVerified } from './tournaments';
import { notify } from './lib/notify';

export type StrokeRule = 'full' | 'half' | 'none';
/** A tee as it was rated when the two sides agreed, so later edits to the course change nothing. */
export interface TeePick {
  name: string;
  yardage: number;
  rating: number;
  slope: number;
  women: boolean;
}
export interface TeePicks {
  /** The course they were picked at. A match moved elsewhere goes back to the same tees. */
  placeId: string;
  byEntry: Record<string, TeePick>;
}
export interface MatchRules {
  strokes: StrokeRule;
  gimmes: 'conceded' | 'leather' | 'none';
  lie: 'down' | 'up';
  tees: string;
  /** Each side's own tee, when they play different ones to even out a gap. */
  teePicks?: TeePicks | null;
  /** Entry ids that have agreed to exactly this version. */
  agreed: string[];
  version: number;
}

export const STANDARD: Omit<MatchRules, 'agreed' | 'version'> = {
  strokes: 'full',
  gimmes: 'conceded',
  lie: 'down',
  tees: 'Same tees for everyone',
};

interface MatchDoc {
  tournamentId: string;
  entryIds: string[];
  status: string;
  rules?: MatchRules;
  /** What the event was created with; the starting point before the two sides agree. */
  eventStrokes?: 'full' | 'none';
  scheduling?: { placeId?: string | null };
  result?: { holes?: unknown[] | null };
}

export const bothAgreed = (m: { entryIds: string[]; rules?: MatchRules }) =>
  !!m.rules && m.entryIds.every((e) => m.rules!.agreed.includes(e));

export const teesInPlay = (m: { rules?: MatchRules; scheduling?: { placeId?: string | null } }) =>
  m.rules?.teePicks && m.rules.teePicks.placeId === m.scheduling?.placeId ? m.rules.teePicks.byEntry : null;

type Rated = Omit<TeePick, 'women'>;

/** Turn "Blue for them, White for me" into rated tees, or say why it can't be done. */
async function rateTees(m: MatchDoc, asked: Record<string, { name: string; women?: boolean }>): Promise<TeePicks> {
  const t = (await db.doc(`tournaments/${m.tournamentId}`).get()).data() as { maxEntries: number } | undefined;
  const sides = await Promise.all(m.entryIds.map(async (id) => (await db.doc(`entries/${id}`).get()).data() as { userIds: string[] }));
  if (t?.maxEntries !== 2 || sides.some((s) => s.userIds.length !== 1)) {
    throw new HttpsError('failed-precondition', 'Picking a tee for each player only works in a one on one match.');
  }
  const placeId = m.scheduling?.placeId;
  if (!placeId) throw new HttpsError('failed-precondition', 'Agree on a course before you pick tees.');
  const course = (await db.doc(`courses/${placeId}`).get()).data() as
    | { teesChecked?: boolean; teeSets: Rated[] | null; womensTees?: Rated[] | null }
    | undefined;
  if (!course?.teesChecked) {
    throw new HttpsError('failed-precondition', 'The tee ratings for this course haven’t been checked yet, so they can’t decide strokes.');
  }
  const byEntry: Record<string, TeePick> = {};
  for (const id of m.entryIds) {
    const women = asked[id]?.women === true;
    const tee = ((women ? course.womensTees : course.teeSets) ?? []).find((x) => x.name === asked[id]?.name);
    if (!tee) throw new HttpsError('invalid-argument', 'Pick a tee for both players.');
    byEntry[id] = { name: tee.name, yardage: tee.yardage, rating: tee.rating, slope: tee.slope, women };
  }
  return { placeId, byEntry };
}

async function sideOf(uid: string, m: MatchDoc) {
  for (const id of m.entryIds) {
    if (!id) continue;
    const e = (await db.doc(`entries/${id}`).get()).data() as { userIds: string[] } | undefined;
    if (e?.userIds.includes(uid)) return id;
  }
  throw new HttpsError('permission-denied', 'You are not in this match.');
}

function assertOpen(m: MatchDoc) {
  if (!['scheduling', 'scheduled'].includes(m.status) || m.entryIds.some((e) => !e)) {
    throw new HttpsError('failed-precondition', 'The rules are set for this match.');
  }
  if ((m.result?.holes ?? []).length > 0) {
    throw new HttpsError('failed-precondition', 'The match has started, so the rules are locked.');
  }
}

async function tellOther(m: MatchDoc, mine: string, matchId: string, title: string, body: string) {
  const other = m.entryIds.find((e) => e !== mine)!;
  const e = (await db.doc(`entries/${other}`).get()).data() as { userIds: string[] } | undefined;
  for (const userId of e?.userIds ?? []) {
    await notify({ userId, title, body, link: `/matches/${matchId}` });
  }
}

export const proposeMatchRules = onCall<{
  matchId: string;
  strokes: StrokeRule;
  gimmes: MatchRules['gimmes'];
  lie: MatchRules['lie'];
  tees: string;
  teePicks?: Record<string, { name: string; women?: boolean }> | null;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { matchId, strokes, gimmes, lie } = req.data;
  const tees = String(req.data.tees ?? '').trim().slice(0, 80) || STANDARD.tees;
  if (
    !['full', 'half', 'none'].includes(strokes) ||
    !['conceded', 'leather', 'none'].includes(gimmes) ||
    !['down', 'up'].includes(lie)
  ) {
    throw new HttpsError('invalid-argument', 'Pick one answer for each rule.');
  }
  const ref = db.doc(`matches/${matchId}`);
  const first = (await ref.get()).data() as MatchDoc | undefined;
  if (!first) throw new HttpsError('not-found', 'Match not found.');
  const mine = await sideOf(uid, first);
  // In a bigger event the other players have a stake in this result too, so
  // two people can't trade away the strokes everyone entered under.
  if (strokes !== (first.eventStrokes ?? 'full')) {
    const t = (await db.doc(`tournaments/${first.tournamentId}`).get()).data() as
      | { maxEntries: number; entryFeeCents: number }
      | undefined;
    if (!t || t.maxEntries > 2) {
      throw new HttpsError('failed-precondition', 'Strokes are set by the event, the same for everyone in it.');
    }
    if (strokes !== 'none' && t.entryFeeCents === 0) {
      throw new HttpsError('failed-precondition', 'Free events are played without strokes.');
    }
    if (strokes !== 'none' && t.entryFeeCents > 0) {
      const sides = await Promise.all(first.entryIds.map(async (id) => (await db.doc(`entries/${id}`).get()).data() as { userIds: string[] }));
      const players = await Promise.all(sides.flatMap((s) => s.userIds).map((u) => getUser(u)));
      if (!players.every(isGhinVerified)) {
        throw new HttpsError('failed-precondition', 'Playing for money with strokes needs a verified GHIN handicap for everyone in the match.');
      }
    }
  }
  const teePicks = req.data.teePicks ? await rateTees(first, req.data.teePicks) : null;
  await db.runTransaction(async (tx) => {
    const m = (await tx.get(ref)).data() as MatchDoc;
    assertOpen(m);
    if (teePicks && m.scheduling?.placeId !== teePicks.placeId) {
      throw new HttpsError('failed-precondition', 'The course just changed. Pick your tees again.');
    }
    tx.update(ref, {
      rules: { strokes, gimmes, lie, tees, teePicks, agreed: [mine], version: (m.rules?.version ?? 0) + 1 },
    });
  });
  await tellOther(first, mine, matchId, 'Agree on your match rules', 'Your opponent picked the rules. Look them over and agree, or suggest a change.');
  return { ok: true };
});

/** `version` is what the player had on screen: agreeing never covers a change they didn't see. */
export const agreeMatchRules = onCall<{ matchId: string; version: number }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const first = (await ref.get()).data() as MatchDoc | undefined;
  if (!first) throw new HttpsError('not-found', 'Match not found.');
  const mine = await sideOf(uid, first);
  const done = await db.runTransaction(async (tx) => {
    const m = (await tx.get(ref)).data() as MatchDoc;
    assertOpen(m);
    const cur = m.rules ?? { ...STANDARD, strokes: m.eventStrokes ?? 'full', agreed: [], version: 0 };
    if (cur.version !== req.data.version) {
      throw new HttpsError('failed-precondition', 'The rules just changed. Read them again before you agree.');
    }
    const agreed = [...new Set([...cur.agreed, mine])];
    tx.update(ref, { rules: { ...cur, agreed } });
    return bothAgreed({ entryIds: m.entryIds, rules: { ...cur, agreed } });
  });
  await tellOther(
    first,
    mine,
    req.data.matchId,
    done ? 'Match rules agreed' : 'Agree on your match rules',
    done ? 'Both sides agreed. You’re ready to play.' : 'Your opponent agreed to the rules. Look them over and agree too.',
  );
  return { ok: true };
});

/**
 * The two handicaps a match is scored with. Mirrored in src/lib/matchRules.ts,
 * which draws the live card, so change both.
 *
 * A two-player team uses 35% of the lower index plus 15% of the higher, the
 * usual scramble allowance. Adding both indexes together would hand the weaker
 * team far too many strokes.
 */
export function matchHandicaps(
  sides: { id: string; combinedIndex: number; indexes?: number[] }[],
  allowance: { type?: string; low?: number; high?: number } | null | undefined,
  strokes: StrokeRule,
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
