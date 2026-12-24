/**
 * Live scoring (§4 "Phase 4"): a scorekeeper enters hole-by-hole gross during
 * the round, everyone watches the leaderboard/match card update, and at the end
 * the card closes into the EXISTING confirm/dispute flow. Two surfaces, one idea:
 *
 *   stroke play  — a scoreGroup (a foursome) is assigned at close; the keeper
 *                  fills each entry's scorecard.holes; finalizeGroup sets gross
 *                  and moves each card to awaitingConfirmation.
 *   match play   — the match IS the group; the keeper fills result.holes;
 *                  finalizeMatchScores derives the net winner + margin and moves
 *                  the result to awaitingConfirmation.
 *
 * There is NO new money path here. Finalize hands off to the confirmation engine
 * that already settles, pays, and now holds-on-dispute.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireAuth, requireActive } from './shared';
import { notify } from './lib/notify';
import type { SidePots } from './engine/holegames';
import { netMatchState, type HoleEntry } from './engine/scoring';
import { EARLY_START_MS, RESULT_CONFIRM_HOURS } from './engine/scheduling';
import { askToConfirm, finalizeMatch } from './matches';
import { isHoleGameEvent } from './tournaments';
import { maybeCompleteTournament } from './completion';
import { bothAgreed, matchHandicaps, teesInPlay, type MatchRules } from './matchrules';
import { claimNoShow } from './noshow';


async function playerInEntries(uid: string, entryIds: string[]): Promise<boolean> {
  for (const eid of entryIds) {
    if (!eid) continue;
    const e = (await db.doc(`entries/${eid}`).get()).data() as { userIds?: string[] } | undefined;
    if (e?.userIds?.includes(uid)) return true;
  }
  return false;
}

/** Scoring opens a little before the tee time, never days ahead of it. */
function assertStarted(teeAt: Timestamp | null | undefined) {
  if (teeAt && teeAt.toMillis() - EARLY_START_MS > Date.now()) {
    throw new HttpsError('failed-precondition', 'Scoring opens 30 minutes before the tee time.');
  }
}

async function entryOf(uid: string, entryIds: string[]): Promise<string | null> {
  for (const eid of entryIds) {
    if (!eid) continue;
    const e = (await db.doc(`entries/${eid}`).get()).data() as { userIds?: string[] } | undefined;
    if (e?.userIds?.includes(uid)) return eid;
  }
  return null;
}

function validStrokes(n: unknown): boolean {
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 20;
}

// ---- scorekeeper selection (default + one-tap claim) ----------------------
export const claimScorekeeper = onCall<{ scope: 'group' | 'match'; id: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { scope, id } = req.data;
  const ref = db.doc(`${scope === 'match' ? 'matches' : 'scoreGroups'}/${id}`);
  const doc = (await ref.get()).data() as { entryIds: string[] } | undefined;
  if (!doc) throw new HttpsError('not-found', `${scope === 'match' ? 'Match' : 'Group'} not found.`);
  if (!(await playerInEntries(uid, doc.entryIds))) {
    throw new HttpsError('permission-denied', 'Only a player in this group can keep score.');
  }
  await ref.update({ scorekeeperUid: uid });
  return { ok: true };
});

// ---- stroke play: live holes + finalize -----------------------------------
export const saveStrokeHole = onCall<{ groupId: string; hole: number; scores: Record<string, number> }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const gRef = db.doc(`scoreGroups/${req.data.groupId}`);
  const g = (await gRef.get()).data() as
    | { tournamentId: string; round: number; entryIds: string[]; holeCount: number; scorekeeperUid: string; status: string }
    | undefined;
  if (!g) throw new HttpsError('not-found', 'Group not found.');
  if (g.status !== 'live') throw new HttpsError('failed-precondition', 'This group is closed.');
  if (g.scorekeeperUid !== uid) throw new HttpsError('permission-denied', 'Only the group scorekeeper can enter scores.');
  const hole = req.data.hole;
  if (!Number.isInteger(hole) || hole < 1 || hole > g.holeCount) {
    throw new HttpsError('invalid-argument', `Pick a hole from 1 to ${g.holeCount}.`);
  }
  assertStarted(((await db.doc(`tournaments/${g.tournamentId}`).get()).data() as { startsAt?: Timestamp } | undefined)?.startsAt);
  for (const entryId of g.entryIds) {
    const strokes = req.data.scores?.[entryId];
    if (strokes == null) continue; // partial groups are fine (someone picks up)
    if (!validStrokes(strokes)) throw new HttpsError('invalid-argument', 'Strokes must be 1–20.');
    const cardRef = db.doc(`scorecards/${g.tournamentId}_${entryId}_${g.round}`);
    const card = (await cardRef.get()).data() as { holes: number[] | null; status: string } | undefined;
    if (!card) continue;
    if (card.status !== 'awaitingResult') continue; // posted, disputed, final or DNF — not editable
    const holes =
      Array.isArray(card.holes) && card.holes.length === g.holeCount ? [...card.holes] : new Array(g.holeCount).fill(0);
    holes[hole - 1] = strokes; // 0 = not yet played; real holes are always ≥1
    await cardRef.update({ holes });
  }
  return { ok: true };
});

/**
 * Who's closest to the pin. The marker on the green moves from group to group,
 * so any group's scorekeeper can change it until every card is in.
 */
export const setClosest = onCall<{ tournamentId: string; entryId: string | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { tournamentId, entryId } = req.data;
  const tRef = db.doc(`tournaments/${tournamentId}`);
  const t = (await tRef.get()).data() as ClosestGame | undefined;
  if (!t?.sidePots?.closestHole) throw new HttpsError('failed-precondition', 'This game has no closest to the pin prize.');
  if (t.status !== 'inProgress') throw new HttpsError('failed-precondition', 'This game isn’t being played right now.');
  assertStarted(t.startsAt);
  const groups = (await db.collection('scoreGroups').where('tournamentId', '==', tournamentId).get()).docs.map((d) => d.data() as { scorekeeperUid: string; status: string });
  if (!groups.some((g) => g.status === 'live' && g.scorekeeperUid === uid)) {
    throw new HttpsError('permission-denied', 'Only a scorekeeper whose group is still scoring can set this.');
  }
  if (entryId !== null) {
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { tournamentId: string; status: string } | undefined;
    if (e?.tournamentId !== tournamentId || e.status === 'withdrawn') throw new HttpsError('invalid-argument', 'Pick someone in this game.');
  }
  await tRef.update({ closestEntryId: entryId });
  return { ok: true };
});

interface ClosestGame {
  sidePots?: SidePots | null;
  closestEntryId?: string | null;
  status: string;
  startsAt?: Timestamp;
}

/** The last group in has to say who won it, or that nobody hit the green. */
async function assertClosestNamed(tournamentId: string, groupId: string, unknown: boolean) {
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as ClosestGame | undefined;
  if (!t?.sidePots?.closestHole || t.closestEntryId || unknown) return;
  const groups = await db.collection('scoreGroups').where('tournamentId', '==', tournamentId).get();
  if (groups.docs.some((d) => d.id !== groupId && d.data().status === 'live')) return;
  throw new HttpsError('failed-precondition', `Say who was closest to the pin on hole ${t.sidePots.closestHole} before you finish.`);
}

/**
 * Close the group's card. A player with holes missing has no total to compare,
 * so the scorekeeper either fills them in or says the player picked up.
 */
export const finalizeGroup = onCall<{
  groupId: string;
  pickedUp?: string[];
  /** Players who never turned up. They get a day to say otherwise. */
  noShow?: string[];
  closestUnknown?: boolean;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const gRef = db.doc(`scoreGroups/${req.data.groupId}`);
  const g = (await gRef.get()).data() as
    | { tournamentId: string; round: number; entryIds: string[]; holeCount: number; scorekeeperUid: string; status: string }
    | undefined;
  if (!g) throw new HttpsError('not-found', 'Group not found.');
  if (g.scorekeeperUid !== uid) throw new HttpsError('permission-denied', 'Only the group scorekeeper can close the card.');
  if (g.status !== 'live') return { ok: true }; // idempotent
  const byHole = await isHoleGameEvent(g.tournamentId);
  const cards = await Promise.all(
    g.entryIds.map(async (entryId) => {
      const snap = await db.doc(`scorecards/${g.tournamentId}_${entryId}_${g.round}`).get();
      const holes = (snap.data() as { holes: number[] | null } | undefined)?.holes ?? [];
      return { entryId, missing: Array.from({ length: g.holeCount }, (_, i) => i + 1).filter((h) => !(holes[h - 1] > 0)) };
    }),
  );
  const blank = (c: { missing: number[] }) => c.missing.length === g.holeCount;
  const nameOf = async (entryId: string) =>
    ((await db.doc(`entries/${entryId}`).get()).data() as { displayNames?: string[] } | undefined)?.displayNames?.join(' / ') ?? 'A player';
  const mine = await entryOf(uid, g.entryIds);
  const noShow = new Set(req.data.noShow ?? []);
  for (const id of noShow) {
    const c = cards.find((x) => x.entryId === id);
    if (!c || id === mine) throw new HttpsError('invalid-argument', 'Pick someone else in your group.');
    if (!blank(c)) throw new HttpsError('failed-precondition', `${await nameOf(id)} has scores on the card, so they can’t be marked as a no-show.`);
  }
  // The only one there doesn't have to play eighteen holes alone to win.
  const alone =
    cards.length > 1 &&
    cards.length - noShow.size === 1 &&
    (await db.collection('scoreGroups').where('tournamentId', '==', g.tournamentId).get()).size === 1;
  if (cards.every(blank) && !alone) {
    throw new HttpsError('failed-precondition', 'Enter some holes before finishing.');
  }
  for (const c of cards) {
    if (!blank(c) || noShow.has(c.entryId) || alone) continue;
    throw new HttpsError('failed-precondition', `${await nameOf(c.entryId)} has no scores. Enter them, or say they didn’t show up.`);
  }
  await assertClosestNamed(g.tournamentId, gRef.id, req.data.closestUnknown === true);
  const pickedUp = new Set(req.data.pickedUp ?? []);
  if (!byHole) {
    for (const c of cards) {
      if (c.missing.length === 0 || pickedUp.has(c.entryId) || noShow.has(c.entryId) || (alone && blank(c))) continue;
      const who = await nameOf(c.entryId);
      throw new HttpsError(
        'failed-precondition',
        `${who} is missing hole${c.missing.length === 1 ? '' : 's'} ${c.missing.join(', ')}. Fill them in, or mark that they picked up.`,
      );
    }
  }
  const deadline = Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000);
  for (const { entryId, missing } of cards) {
    const cardRef = db.doc(`scorecards/${g.tournamentId}_${entryId}_${g.round}`);
    const card = (await cardRef.get()).data() as
      | { holes: number[] | null; courseHandicap: number | null; status: string }
      | undefined;
    if (!card) continue;
    if (noShow.has(entryId)) {
      if (card.status === 'awaitingResult') await claimNoShow(cardRef, entryId, g.tournamentId, uid, deadline);
      continue;
    }
    if (alone && missing.length === g.holeCount) {
      await cardRef.update({ status: 'complete', walkover: true, submittedBy: uid });
      continue;
    }
    if (!byHole && missing.length > 0 && card.status === 'awaitingResult') {
      await cardRef.update({ status: 'dnf' });
      continue;
    }
    if (card.status !== 'awaitingResult' && card.status !== 'awaitingConfirmation') continue;
    const played = (Array.isArray(card.holes) ? card.holes : []).filter((s) => s > 0);
    if (played.length === 0) continue; // nothing entered — the DNF sweep handles it
    const gross = played.reduce((a, b) => a + b, 0);
    await cardRef.update({
      gross,
      net: card.courseHandicap != null ? gross - card.courseHandicap : null,
      submittedBy: uid,
      confirmDeadline: deadline,
      status: 'awaitingConfirmation',
    });
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of e?.userIds ?? []) {
      if (u === uid) continue;
      await notify({
        userId: u,
        title: 'Confirm your card',
        body: `The scorekeeper posted your round (${gross}). Confirm or dispute it within ${RESULT_CONFIRM_HOURS} hours. After that it's final.`,
        link: `/tournaments/${g.tournamentId}/scorecard`,
      });
    }
  }
  await gRef.update({ status: 'closed' });
  await maybeCompleteTournament(g.tournamentId); // everyone may have picked up
  return { ok: true };
});

/**
 * Paper fallback (stroke): the scorekeeper enters each player's FINAL total from
 * a paper card instead of hole-by-hole — for a dead phone, bad signal, or a
 * group that just prefers paper. Same destination as finalizeGroup: each card
 * goes to awaitingConfirmation and the normal confirm/dispute flow takes over.
 */
export const postGroupTotals = onCall<{ groupId: string; totals: Record<string, number> }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const gRef = db.doc(`scoreGroups/${req.data.groupId}`);
  const g = (await gRef.get()).data() as
    | { tournamentId: string; round: number; entryIds: string[]; scorekeeperUid: string; status: string }
    | undefined;
  if (!g) throw new HttpsError('not-found', 'Group not found.');
  if (g.scorekeeperUid !== uid) throw new HttpsError('permission-denied', 'Only the group scorekeeper can post totals.');
  if (await isHoleGameEvent(g.tournamentId)) {
    throw new HttpsError('failed-precondition', 'This game is decided hole by hole, so enter each hole instead of a total.');
  }
  assertStarted(((await db.doc(`tournaments/${g.tournamentId}`).get()).data() as { startsAt?: Timestamp } | undefined)?.startsAt);
  if (g.status !== 'live') return { ok: true }; // idempotent
  const deadline = Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000);
  for (const entryId of g.entryIds) {
    const gross = req.data.totals?.[entryId];
    if (gross == null) continue; // allow partial posting (someone picked up)
    if (!Number.isInteger(gross) || gross <= 0 || gross > 200) {
      throw new HttpsError('invalid-argument', 'Each total must be a whole number of strokes.');
    }
    const cardRef = db.doc(`scorecards/${g.tournamentId}_${entryId}_${g.round}`);
    const card = (await cardRef.get()).data() as { courseHandicap: number | null; status: string } | undefined;
    if (!card) continue;
    if (card.status !== 'awaitingResult' && card.status !== 'awaitingConfirmation') continue;
    await cardRef.update({
      gross,
      net: card.courseHandicap != null ? gross - card.courseHandicap : null,
      submittedBy: uid,
      confirmDeadline: deadline,
      status: 'awaitingConfirmation',
    });
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of e?.userIds ?? []) {
      if (u === uid) continue;
      await notify({
        userId: u,
        title: 'Confirm your card',
        body: `The scorekeeper posted your total (${gross}) from the paper card. Confirm or dispute it within ${RESULT_CONFIRM_HOURS} hours. After that it's final.`,
        link: `/tournaments/${g.tournamentId}/scorecard`,
      });
    }
  }
  await gRef.update({ status: 'closed' });
  return { ok: true };
});

/** Save one hole: both scores, or `wonBy` when the other side conceded it. */
export const saveMatchHole = onCall<{ matchId: string; hole: number; scores: Record<string, number>; wonBy?: string | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const m = (await ref.get()).data() as
    | { entryIds: [string, string]; scorekeeperUid?: string | null; status: string; result: { holes?: HoleEntry[] | null }; rules?: MatchRules; scheduling: { agreedTime: Timestamp | null } }
    | undefined;
  if (!m) throw new HttpsError('not-found', 'Match not found.');
  if (m.scorekeeperUid !== uid) throw new HttpsError('permission-denied', 'Only the match scorekeeper can enter scores.');
  if (m.status !== 'scheduled') throw new HttpsError('failed-precondition', 'Scores open once the tee time is set, until the result is in.');
  if (!bothAgreed(m)) throw new HttpsError('failed-precondition', 'Both sides need to agree on the match rules before scoring starts.');
  assertStarted(m.scheduling.agreedTime);
  const hole = req.data.hole;
  // Up to 9 extra holes for a sudden-death playoff after an all-square round.
  if (!Number.isInteger(hole) || hole < 1 || hole > 27) throw new HttpsError('invalid-argument', 'Invalid hole.');
  const scores: Record<string, number> = {};
  const wonBy = req.data.wonBy ?? null;
  if (wonBy && !m.entryIds.includes(wonBy)) throw new HttpsError('invalid-argument', 'Pick one of the two sides.');
  for (const eid of m.entryIds) {
    const s = req.data.scores?.[eid];
    if (s == null) continue;
    if (!validStrokes(s)) throw new HttpsError('invalid-argument', 'Strokes must be 1–20.');
    scores[eid] = s;
  }
  if (!wonBy && Object.keys(scores).length < 2) {
    throw new HttpsError('invalid-argument', 'Enter both scores, or mark the hole as conceded.');
  }
  const mySide = await entryOf(uid, m.entryIds);
  if (!mySide) throw new HttpsError('permission-denied', 'Only a player in this match can enter scores.');
  // In a transaction: two quick saves on a slow signal must not drop a hole.
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as { status: string; result: { holes?: HoleEntry[] | null } };
    if (cur.status !== 'scheduled') throw new HttpsError('failed-precondition', 'The result is already in.');
    const holes = cur.result?.holes ?? [];
    const was = holes.find((h) => h.hole === hole);
    // Saving the same thing again keeps the other side's yes. Anything else needs a new one.
    const same = !!was && (was.winnerEntryId ?? null) === wonBy && m.entryIds.every((id) => was.scores[id] === scores[id]);
    if (same && was.by === mySide) return;
    tx.update(ref, {
      'result.holes': [
        ...holes.filter((h) => h.hole !== hole),
        // Typing in what the other side already had is agreeing with it.
        { hole, scores, winnerEntryId: wonBy, by: same && was.by ? was.by : mySide, check: same && was.by ? 'ok' : null },
      ],
    });
  });
  return { ok: true };
});

/**
 * The side that didn't type the scores in says whether they're right: every
 * hole so far, or one that's wrong. With only two people there, this is what
 * stands in for a witness, so it's asked while both still remember the hole.
 */
export const checkMatchHoles = onCall<{ matchId: string; wrongHole?: number | null; rightHole?: number | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const m = (await ref.get()).data() as { entryIds: [string, string] } | undefined;
  if (!m) throw new HttpsError('not-found', 'Match not found.');
  const mySide = await entryOf(uid, m.entryIds);
  if (!mySide) throw new HttpsError('permission-denied', 'You are not in this match.');
  const wrong = req.data.wrongHole ?? null;
  const right = req.data.rightHole ?? null; // taking back a "wrong"
  const by = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as { status: string; scorekeeperUid?: string | null; result: { holes?: HoleEntry[] | null } };
    if (cur.status !== 'scheduled') throw new HttpsError('failed-precondition', 'The result is already in.');
    const holes = cur.result?.holes ?? [];
    const theirs = (h: HoleEntry) => !!h.by && h.by !== mySide;
    if (wrong !== null && !holes.some((h) => h.hole === wrong && theirs(h))) {
      throw new HttpsError('failed-precondition', 'The other side hasn’t entered that hole.');
    }
    tx.update(ref, {
      'result.holes': holes.map((h) =>
        !theirs(h) ? h : wrong !== null ? (h.hole === wrong ? { ...h, check: 'wrong' } : h) : h.check === 'wrong' && h.hole !== right ? h : { ...h, check: 'ok' },
      ),
    });
    return cur.scorekeeperUid;
  });
  if (wrong !== null && by && by !== uid) {
    await notify({
      userId: by,
      title: `Hole ${wrong} doesn’t match`,
      body: 'Your opponent has a different score. Sort it out now and save the hole again.',
      deadlineCritical: true,
      link: `/matches/${req.data.matchId}`,
    });
  }
  return { ok: true };
});

export const finalizeMatchScores = onCall<{ matchId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const m = (await ref.get()).data() as
    | {
        tournamentId: string;
        entryIds: [string, string];
        scorekeeperUid?: string | null;
        status: string;
        result: { holes?: HoleEntry[] };
        scheduling: { placeId: string | null };
        rules?: MatchRules;
        eventStrokes?: 'full' | 'none';
      }
    | undefined;
  if (!m) throw new HttpsError('not-found', 'Match not found.');
  if (m.scorekeeperUid !== uid) throw new HttpsError('permission-denied', 'Only the match scorekeeper can submit the result.');
  if (m.status !== 'scheduled') throw new HttpsError('failed-precondition', 'This match is not open for scoring.');
  const holes = Array.isArray(m.result?.holes) ? m.result.holes : [];
  if (holes.length === 0) throw new HttpsError('failed-precondition', 'Enter some holes before finishing.');

  const t = (await db.doc(`tournaments/${m.tournamentId}`).get()).data() as { formatId: string } | undefined;
  const fmt = t
    ? ((await db.doc(`formats/${t.formatId}`).get()).data() as { holes?: number; handicapAllowance: unknown } | undefined)
    : undefined;
  const totalHoles = fmt?.holes ?? 18;
  const sides = await Promise.all(
    m.entryIds.map(async (id) => {
      const e = (await db.doc(`entries/${id}`).get()).data() as { combinedIndex: number; indexes?: number[] } | undefined;
      return { id, combinedIndex: e?.combinedIndex ?? 0, indexes: e?.indexes };
    }),
  );
  const strokes = m.rules?.strokes ?? m.eventStrokes ?? 'full';
  const ha = fmt?.handicapAllowance as { type?: string; low?: number; high?: number } | null | undefined;
  const chByEntry = matchHandicaps(sides, ha, strokes, teesInPlay(m));
  const scratch = ha?.type === 'none' || strokes === 'none';
  let holeHandicapOrder: number[] | null = null;
  if (m.scheduling?.placeId && !scratch) {
    const course = (await db.doc(`courses/${m.scheduling.placeId}`).get()).data() as
      | { holeHandicapOrder: number[] | null }
      | undefined;
    holeHandicapOrder = course?.holeHandicapOrder ?? null;
  }
  const state = netMatchState(holes, m.entryIds, chByEntry, holeHandicapOrder, totalHoles);
  if (!state.winnerEntryId || !state.margin) {
    if (state.allSquareAfterRegulation) {
      throw new HttpsError('failed-precondition', 'All square after the round. Play extra holes (sudden death), enter them, then finish.');
    }
    throw new HttpsError('failed-precondition', 'The match isn’t decided yet. Enter more holes.');
  }
  // The scorekeeper's own entry is the "submitter"; the OTHER side confirms —
  // so a keeper can never self-confirm (the §4 marker still holds).
  const keeperEntry = await entryOf(uid, m.entryIds);
  if (!keeperEntry) throw new HttpsError('permission-denied', 'Only a player in this match can finish it.');
  const { margin, winnerEntryId } = state;
  const winning = winnerEntryId === keeperEntry;
  const off = holes.find((h) => h.check === 'wrong');
  if (winning && off) {
    throw new HttpsError('failed-precondition', `Your opponent says hole ${off.hole} is wrong. Fix it together, or report the result with a photo of the card.`);
  }
  // Every hole has a yes from the other side, so there's nothing left to ask.
  const allAgreed = holes.every((h) => (h.by === keeperEntry ? h.check === 'ok' : !!h.by));
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as { status: string };
    if (cur.status !== 'scheduled') throw new HttpsError('failed-precondition', 'The result is already in.');
    tx.update(ref, {
      'result.submittedBy': keeperEntry,
      'result.submittedAt': Timestamp.now(),
      'result.winnerEntryId': winnerEntryId,
      'result.margin': margin,
      'result.confirmDeadline': Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000),
      status: 'awaitingConfirmation',
    });
  });
  // A scorekeeper posting their own loss has already confirmed it.
  if (!winning) {
    await finalizeMatch(req.data.matchId, keeperEntry);
    return { ok: true, margin, final: true };
  }
  if (allAgreed) {
    await finalizeMatch(req.data.matchId, winnerEntryId === m.entryIds[0] ? m.entryIds[1] : m.entryIds[0]);
    return { ok: true, margin, final: true };
  }
  await askToConfirm(m, keeperEntry, req.data.matchId, margin, RESULT_CONFIRM_HOURS);
  return { ok: true, margin, final: false };
});
