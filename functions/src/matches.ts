/**
 * Match scheduling + results (spec §5). The players are the committee (§4): the
 * server records well-formed results and advances the draw. Silence resolves —
 * an unconfirmed result confirms itself via the scheduler (§P1): 24 hours after a
 * match scored live, 24 hours after a score typed in. A loser who reports the
 * loss settles it on the spot.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, Timestamp, requireAuth, requireActive, writeReputation, mostPlayed, postUpdate, getUser } from './shared';
import { parseMargin, plausibleScore, loserOf } from './engine/scoring';
import { EXTENSION_DAYS, RESULT_CONFIRM_HOURS, MIN_DATES, OVERLAP_MS } from './engine/scheduling';
import { advanceWinner } from './lib/matchgen';
import { notify } from './lib/notify';
import { teeText } from './lib/when';
import { bookedTime, checkPhoto, saveConfirmation, USUAL_GIVE } from './lib/booking';
import { maybeCompleteTournament } from './completion';
import { isHoleGameEvent } from './tournaments';
import { settleNoShow } from './noshow';

interface MatchDoc {
  tournamentId: string;
  round: number;
  podIndex?: number;
  entryIds: [string, string];
  scheduling: {
    deadline: Timestamp | null;
    extensionsUsed: Record<string, boolean>;
    availabilityLog?: { entryId: string; dates: Timestamp[]; submittedAt: Timestamp }[];
    agreedTime?: Timestamp | null;
    /** The time they agreed on, before the course's exact one replaced it. */
    agreedAround?: Timestamp | null;
    /** Set in a bracket with a weekly tee time: it stands unless both agree on another by playBy. */
    defaultTime?: Timestamp | null;
    playBy?: Timestamp | null;
    placeId?: string | null;
  };
  result: any;
  status: string;
  scorekeeperUid?: string | null;
}

/** Which of the match's two entries `uid` plays for, or null. Either partner acts for a team. */
async function actorEntry(match: MatchDoc, uid: string): Promise<string | null> {
  for (const entryId of match.entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    if (e?.userIds.includes(uid)) return entryId;
  }
  return null;
}

function parseBracket(id: string): { round: number; index: number } | null {
  const m = id.match(/_r(\d+)_m(\d+)$/);
  return m ? { round: Number(m[1]), index: Number(m[2]) } : null;
}

// ---------------------------------------------------------------------------
export const submitAvailability = onCall<{ matchId: string; dates: number[] }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const entryId = await actorEntry(match, uid);
  if (!entryId) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (match.status !== 'scheduling') {
    throw new HttpsError('failed-precondition', 'This match isn’t being scheduled right now.');
  }
  const now = Date.now();
  const dates = [...new Set((req.data.dates ?? []).filter(Number.isFinite))].sort((a, b) => a - b);
  if (dates.some((ms) => ms <= now)) {
    throw new HttpsError('invalid-argument', 'One of those times has already passed. Pick times in the future.');
  }
  // With a set tee time to fall back on, one other time is worth sending.
  const min = match.scheduling.defaultTime ? 1 : MIN_DATES;
  if (dates.length < min || dates.length > 20) {
    throw new HttpsError('invalid-argument', min === 1 ? 'Pick a time you can play.' : `Pick at least ${min} times you can play.`);
  }
  const playBy = match.scheduling.playBy?.toMillis();
  if (playBy && dates.some((ms) => ms > playBy)) {
    throw new HttpsError('invalid-argument', `This round has to be played by ${teeText(playBy)}. Pick earlier times.`);
  }
  // Sending dates again replaces the earlier list, so a time that stopped
  // working can be taken back.
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as MatchDoc;
    const others = (cur.scheduling.availabilityLog ?? []).filter((l) => l.entryId !== entryId);
    tx.update(ref, {
      'scheduling.availabilityLog': [
        ...others,
        { entryId, dates: dates.map((ms) => Timestamp.fromMillis(ms)), submittedAt: Timestamp.now() },
      ],
    });
  });
  return { ok: true, status: match.status };
});

export const useExtension = onCall<{ matchId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const entryId = await actorEntry(match, uid);
  if (!entryId) throw new HttpsError('permission-denied', 'You are not in this match.');

  if (match.scheduling.defaultTime) {
    throw new HttpsError('failed-precondition', 'This event has a set tee time each week. Agree on another time that week, or play the set one.');
  }

  // One extension per tournament per captain (§5.3) — tracked on the entry.
  const eRef = db.doc(`entries/${entryId}`);
  const e = (await eRef.get()).data() as { extensionUsed?: boolean };
  if (e.extensionUsed) throw new HttpsError('failed-precondition', 'You have already used your extension this tournament.');

  const base = match.scheduling.deadline?.toMillis() ?? Date.now();
  const newDeadline = base + EXTENSION_DAYS * 86_400_000;
  await ref.update({
    'scheduling.deadline': Timestamp.fromMillis(newDeadline),
    [`scheduling.extensionsUsed.${entryId}`]: true,
  });
  await eRef.update({ extensionUsed: true });
  // The other side's clock just moved — tell them.
  const other = match.entryIds.find((x) => x && x !== entryId);
  if (other) {
    const oe = (await db.doc(`entries/${other}`).get()).data() as { captainId: string } | undefined;
    if (oe) {
      await notify({
        userId: oe.captainId,
        title: 'More time to schedule',
        body: `Your opponent used their one extension. The new deadline is ${new Date(newDeadline).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Chicago' })}.`,
        link: `/matches/${req.data.matchId}`,
      });
    }
  }
  return { ok: true };
});

/**
 * Put a tee time on the match. Used when a player accepts a time and when the
 * deadline picks one, so both leave the match in the same state: a scorekeeper,
 * and "committed" recorded once so attendance pairs 1:1 with the outcome.
 */
export async function lockMatchTime(
  matchId: string,
  at: number,
  extra: { placeId?: string | null; bookedBy?: string | null } = {},
) {
  const ref = db.doc(`matches/${matchId}`);
  const match = (await ref.get()).data() as MatchDoc;
  const sides = await Promise.all(
    match.entryIds.filter(Boolean).map(async (id) => (await db.doc(`entries/${id}`).get()).data() as { captainId: string; userIds: string[] }),
  );
  // Default scorekeeper = the player with more rounds played on the app (never
  // handicap); one-tap claimable by the other. Only set it once.
  const keeper = match.scorekeeperUid ?? (await mostPlayed(sides.map((e) => e.captainId ?? e.userIds[0])));
  await ref.update({
    'scheduling.agreedTime': Timestamp.fromMillis(at),
    'scheduling.agreedAround': null,
    ...(extra.placeId ? { 'scheduling.placeId': extra.placeId } : {}),
    ...(extra.bookedBy ? { 'scheduling.bookedBy': extra.bookedBy } : {}),
    status: 'scheduled',
    scorekeeperUid: keeper,
  });
}

/** "Dee Park booked the tee time." in the match's chat. */
async function matchUpdate(matchId: string, uid: string, did: string) {
  const { displayName } = await getUser(uid);
  await postUpdate(matchId, uid, displayName, `${displayName} ${did}.`);
}

export const setAgreedTime = onCall<{ matchId: string; agreedTime: number; placeId?: string | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const actor = await actorEntry(match, uid);
  if (!actor) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (match.status !== 'scheduling') throw new HttpsError('failed-precondition', 'This match already has a tee time.');
  const at = req.data.agreedTime;
  if (!Number.isFinite(at) || at <= Date.now()) {
    throw new HttpsError('invalid-argument', 'That time has already passed. Pick another one.');
  }
  const playBy = match.scheduling.playBy?.toMillis();
  if (playBy && at > playBy) throw new HttpsError('invalid-argument', `This round has to be played by ${teeText(playBy)}.`);
  // Locking a time commits both sides, so it has to be one the other side
  // offered (or within the hour of one).
  const other = match.entryIds.find((x) => x && x !== actor);
  const offered = (match.scheduling.availabilityLog ?? [])
    .filter((l) => l.entryId === other)
    .flatMap((l) => l.dates.map((d) => d.toMillis()));
  if (!offered.some((d) => Math.abs(d - at) <= OVERLAP_MS)) {
    throw new HttpsError('failed-precondition', 'Your opponent hasn’t said they can play then. Pick a time they offered.');
  }
  await lockMatchTime(req.data.matchId, at, { placeId: req.data.placeId, bookedBy: uid });
  await matchUpdate(req.data.matchId, uid, `picked ${teeText(at)}`);
  const oe = (await db.doc(`entries/${other}`).get()).data() as { userIds: string[] } | undefined;
  for (const u of oe?.userIds ?? []) {
    await notify({
      userId: u,
      title: 'Your match has a tee time',
      body: `Your opponent picked ${teeText(at)}, one of the times you offered. If that changed, say so in the match chat now.`,
      deadlineCritical: true,
      link: `/matches/${req.data.matchId}`,
    });
  }
  return { ok: true };
});

/** Where the match is played. Strokes fall by that course's hole ranking, so it's set before scoring starts. */
export const setMatchCourse = onCall<{ matchId: string; placeId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const actor = await actorEntry(match, uid);
  if (!actor) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (!['scheduling', 'scheduled'].includes(match.status) || (match.result?.holes ?? []).length > 0) {
    throw new HttpsError('failed-precondition', 'The course is set once scoring starts.');
  }
  const course = (await db.doc(`courses/${req.data.placeId}`).get()).data() as { name: string } | undefined;
  if (!course) throw new HttpsError('not-found', 'Course not found.');
  if (match.scheduling.placeId === req.data.placeId) return { ok: true };
  await ref.update({ 'scheduling.placeId': req.data.placeId, teeBooked: null });
  await matchUpdate(req.data.matchId, uid, `set the course to ${course.name}`);
  const other = match.entryIds.find((x) => x && x !== actor);
  const oe = other ? ((await db.doc(`entries/${other}`).get()).data() as { userIds: string[] } | undefined) : undefined;
  for (const u of oe?.userIds ?? []) {
    await notify({
      userId: u,
      title: `Course picked: ${course.name}`,
      body: 'Your opponent set the course for your match. If that doesn’t work, change it or say so in the match chat.',
      link: `/matches/${req.data.matchId}`,
    });
  }
  return { ok: true };
});

/**
 * Mark the tee time as booked (#3) — the explicit handoff for the one step the
 * app can't do: reserving the slot at the course. Either player can set it; the
 * other hears about it so nobody double-books or wonders if it's handled.
 */
export const markTeeBooked = onCall<{ matchId: string; booked: boolean; teeTime?: number; photo?: string | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const actor = await actorEntry(match, uid);
  if (!actor) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (match.status !== 'scheduled') throw new HttpsError('failed-precondition', 'Only a scheduled match can be marked booked.');
  const { photo } = req.data;
  checkPhoto(photo);
  const was = match.scheduling.agreedTime!.toMillis();
  let at = was;
  if (req.data.booked) {
    // Measured from what they agreed, so booking twice can't creep it further away.
    const around = (match.scheduling.agreedAround ?? match.scheduling.agreedTime!).toMillis();
    if (req.data.teeTime !== undefined && was <= Date.now()) throw new HttpsError('failed-precondition', 'The tee time has already passed.');
    at = req.data.teeTime === undefined ? was : bookedTime(req.data.teeTime, around, USUAL_GIVE);
    await ref.update({
      teeBooked: { by: uid, at: Timestamp.now() },
      'scheduling.agreedTime': Timestamp.fromMillis(at),
      'scheduling.agreedAround': Timestamp.fromMillis(around),
    });
  } else {
    await ref.update({ teeBooked: null });
  }
  await saveConfirmation(req.data.matchId, uid, req.data.booked ? photo : null);
  if (req.data.booked) {
    await matchUpdate(req.data.matchId, uid, `booked ${teeText(at)}`);
    const other = match.entryIds.find((e) => e && e !== actor);
    if (other) {
      const oe = (await db.doc(`entries/${other}`).get()).data() as { captainId: string } | undefined;
      if (oe) {
        await notify({
          userId: oe.captainId,
          title: 'Tee time booked',
          body: `Your opponent booked ${teeText(at)}. You’re set.`,
          link: `/matches/${req.data.matchId}`,
        });
      }
    }
  }
  return { ok: true };
});

/** A photo the phone already shrank: a JPEG data URL that fits in one document. */
const PHOTO_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const MAX_PHOTO_CHARS = 900_000;

export const submitResult = onCall<{
  matchId: string;
  winnerEntryId: string;
  margin: string;
  /** Photo of the paper card. Needed when you say you won. */
  photo?: string | null;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { matchId, winnerEntryId, photo } = req.data;
  const ref = db.doc(`matches/${matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const entryId = await actorEntry(match, uid);
  if (!entryId) throw new HttpsError('permission-denied', 'You are not in this match.');
  // Only before a result exists: a reported result can't be overwritten (that
  // would restart the clock or re-open a finished match). Dispute instead.
  if (!['scheduling', 'scheduled', 'awaitingResult'].includes(match.status)) {
    throw new HttpsError('failed-precondition', 'A result is already in. Confirm it or dispute it.');
  }
  const teeMs = match.scheduling.agreedTime?.toMillis();
  if (match.status === 'scheduling' || !teeMs) {
    throw new HttpsError('failed-precondition', 'Set the tee time first. You can report a result once the match is played.');
  }
  if (teeMs > Date.now()) {
    throw new HttpsError('failed-precondition', 'You can report a result after the tee time.');
  }
  if (!loserOf(match.entryIds, winnerEntryId)) {
    throw new HttpsError('invalid-argument', 'Winner must be one of the two competitors.');
  }
  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { formatId: string; marketId: string } | undefined;
  const format = t ? ((await db.doc(`formats/${t.formatId}`).get()).data() as { holes?: number } | undefined) : undefined;
  const margin = parseMargin(req.data.margin, format?.holes ?? 18);
  if (!margin) throw new HttpsError('invalid-argument', 'That isn’t a possible match score. Pick one like 3&2 or 1 up.');

  // Nobody lies to lose. When the loser reports it, there is nothing to wait for.
  const conceding = winnerEntryId !== entryId;
  if (photo && (!PHOTO_RE.test(photo) || photo.length > MAX_PHOTO_CHARS)) {
    throw new HttpsError('invalid-argument', 'That photo didn’t work. Try taking it again.');
  }
  if (!conceding && !photo) {
    throw new HttpsError('failed-precondition', 'Add a photo of the scorecard to report a win.');
  }
  if (photo) {
    const sides = await Promise.all(match.entryIds.map((id) => db.doc(`entries/${id}`).get()));
    await db.doc(`scorecardPhotos/${matchId}`).set({
      photo,
      by: uid,
      marketId: t?.marketId ?? '',
      memberIds: sides.flatMap((s) => (s.data()?.userIds ?? []) as string[]),
      at: Timestamp.now(),
    });
  }
  // Two phones reporting at once: only the first one counts.
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as MatchDoc;
    if (!['scheduled', 'awaitingResult'].includes(cur.status)) {
      throw new HttpsError('failed-precondition', 'A result is already in. Confirm it or dispute it.');
    }
    tx.update(ref, {
      'result.submittedBy': entryId,
      'result.submittedAt': Timestamp.now(),
      'result.winnerEntryId': winnerEntryId,
      'result.margin': margin,
      'result.hasPhoto': !!photo,
      'result.confirmDeadline': Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000),
      status: 'awaitingConfirmation',
    });
  });
  if (conceding) {
    await finalizeMatch(matchId, entryId);
    return { ok: true, status: 'complete' };
  }
  await askToConfirm(match, entryId, matchId, margin, RESULT_CONFIRM_HOURS);
  return { ok: true, status: 'awaitingConfirmation' };
});

/** Text the other side what was reported and how long they have to answer. */
export async function askToConfirm(match: { entryIds: string[] }, submittedBy: string, matchId: string, margin: string, hours: number) {
  const other = match.entryIds.find((e) => e && e !== submittedBy);
  if (!other) return;
  const oe = (await db.doc(`entries/${other}`).get()).data() as { userIds: string[] } | undefined;
  for (const userId of oe?.userIds ?? []) {
    await notify({
      userId,
      title: 'Confirm your match result',
      body: `The result reported is ${margin}, with you losing. Confirm or dispute it within ${hours} hours. After that it's final.`,
      deadlineCritical: true,
      link: `/matches/${matchId}`,
    });
  }
}

export const confirmResult = onCall<{ matchId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const entryId = await actorEntry(match, uid);
  if (!entryId) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (match.status !== 'awaitingConfirmation') {
    throw new HttpsError('failed-precondition', 'There is no result waiting for confirmation.');
  }
  if (match.result?.disputed) {
    throw new HttpsError('failed-precondition', 'This result is disputed. An organizer will rule on it.');
  }
  if (entryId === match.result?.submittedBy) {
    throw new HttpsError('failed-precondition', 'The other side confirms. You submitted it.');
  }
  await finalizeMatch(req.data.matchId, entryId);
  return { ok: true };
});

export const disputeResult = onCall<{ matchId: string; note: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const disputerEntry = await actorEntry(match, uid);
  if (!disputerEntry) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (match.status !== 'awaitingConfirmation') {
    throw new HttpsError('failed-precondition', 'There is no reported result to dispute yet. Talk it through in the match chat.');
  }
  if (disputerEntry === match.result?.submittedBy) {
    throw new HttpsError('failed-precondition', 'You reported this result. Your opponent confirms or disputes it.');
  }
  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { marketId: string; name: string } | undefined;
  await ref.update({ 'result.disputed': true });

  // Both sides hear it immediately: the disputer gets an acknowledgment, the
  // reported side learns their result is contested — no black holes.
  for (const entryId of match.entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { captainId: string } | undefined;
    if (!e) continue;
    await notify({
      userId: e.captainId,
      title: e.captainId === uid ? 'Dispute filed' : 'Result disputed',
      body:
        e.captainId === uid
          ? 'Your dispute went to the organizer with both records attached. The result is on hold until they rule.'
          : 'Your opponent disputed the reported result. An organizer will review both sides and rule; the result is on hold.',
      deadlineCritical: true,
      link: `/matches/${req.data.matchId}`,
    });
  }

  // Credibility snapshot: a dispute is one player's word against another's, so
  // the report carries both track records — matches played, prior disputes
  // filed, membership age. EVIDENCE for the organizer, never an auto-verdict:
  // the scorecard photo still rules, and a long record must not let a veteran
  // steamroll a newcomer.
  const snapshot: string[] = [];
  const playerIds: string[] = [];
  for (const entryId of match.entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { captainId: string } | undefined;
    if (!e) continue;
    playerIds.push(e.captainId);
    const u = (await db.doc(`users/${e.captainId}`).get()).data() as
      | { displayName: string; createdAt: Timestamp; handicap?: { source: string; verifiedAt: Timestamp | null } }
      | undefined;
    if (!u) continue;
    const [played, priorDisputes, inDisputes] = await Promise.all([
      db.collection('reputationEvents').where('userId', '==', e.captainId).where('type', '==', 'played').get(),
      db.collection('reports').where('reportedBy', '==', e.captainId).where('targetType', '==', 'match').get(),
      db.collection('reports').where('playerIds', 'array-contains', e.captainId).get(),
    ]);
    // One bad match can happen to anyone. The same player in disputes with several people is the pattern to see.
    const against = new Set(inDisputes.docs.flatMap((d) => (d.data() as { playerIds: string[] }).playerIds).filter((p) => p !== e.captainId));
    const months = Math.max(0, Math.round((Date.now() - u.createdAt.toMillis()) / (30 * 86_400_000)));
    const hcpTag =
      u.handicap?.source === 'ghin' && u.handicap.verifiedAt
        ? 'GHIN-verified'
        : u.handicap?.source === 'thirdParty' && u.handicap.verifiedAt
          ? 'linked index'
          : 'self-declared index';
    snapshot.push(
      `${u.displayName}${e.captainId === uid ? ' (disputing)' : ''}: ${played.size} matches played, member ${months} mo, ${priorDisputes.size} prior dispute${priorDisputes.size === 1 ? '' : 's'} filed, disputes with ${against.size} different opponent${against.size === 1 ? '' : 's'} before this, ${hcpTag}`,
    );
  }

  // Route to the market organizer with the scorecard + credibility attached (§5).
  await db.collection('reports').add({
    reportedBy: uid,
    targetType: 'match',
    playerIds,
    targetId: req.data.matchId,
    marketId: t?.marketId ?? '',
    reason: `Disputed result: ${String(req.data.note).slice(0, 500)}`,
    context: snapshot.join(' · ') || null,
    createdAt: FieldValue.serverTimestamp(),
    status: 'open',
  });
  return { ok: true };
});

/**
 * Finalize a confirmed (or auto-confirmed) match: freeze the result, eliminate
 * the loser, advance the winner (bracket) and record reputation. `confirmedBy`
 * is the entry that confirmed, or null for an auto-confirm.
 */
export async function finalizeMatch(matchId: string, confirmedBy: string | null) {
  const ref = db.doc(`matches/${matchId}`);
  // Claim it: a confirm tap and the auto-confirm job can land together, and
  // only one of them may record the result.
  const match = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as MatchDoc | undefined;
    if (!cur || cur.status === 'complete' || !cur.result?.winnerEntryId) return null;
    if (cur.result.noShow) return cur; // ends as a forfeit, not a result
    tx.update(ref, {
      status: 'complete',
      'result.confirmedBy': confirmedBy,
      'result.confirmedAt': Timestamp.now(),
    });
    return cur;
  });
  if (!match) return;
  const winner = match.result.winnerEntryId as string;
  const loser = loserOf(match.entryIds, winner);
  if (match.result.noShow) return forfeitMatch(matchId, loser, winner, 'Didn’t show up.', 'noShow');
  if (loser) await db.doc(`entries/${loser}`).update({ status: 'eliminated' });

  // Reputation: everyone who showed up played. And both sides are TOLD the
  // result is final — especially the auto-confirm case, where silence did it.
  const now = Date.now();
  const auto = confirmedBy === null;
  for (const entryId of match.entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of e?.userIds ?? []) {
      // Counted together once it's over, so a match still to come never reads as a miss.
      await writeReputation(u, 'committed', matchId, now);
      await writeReputation(u, 'played', matchId, now);
      const won = entryId === winner;
      await notify({
        userId: u,
        title: won ? 'Result final: you win' : 'Result final',
        body: `${match.result?.margin ? `${match.result.margin}. ` : ''}${auto && !match.result?.resolvedByOrganizer ? 'Nobody disputed it in time, so it stands. ' : ''}${won ? 'On to the next round if there is one.' : 'Tough one. Your record and the bracket are updated.'}`,
        link: `/matches/${matchId}`,
      });
    }
  }

  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { bracketRounds?: number; structure: string } | undefined;

  if (match.podIndex === undefined && t?.structure === 'bracket') {
    const parsed = parseBracket(matchId);
    if (parsed && t.bracketRounds && parsed.round < t.bracketRounds) {
      await advanceWinner(match.tournamentId, parsed.round, parsed.index, winner);
    }
  }
  // For pods and stroke play, completion is decided by tallying, not advancement.
  await maybeCompleteTournament(match.tournamentId);
}

/**
 * Forfeit finalizer — used by the deterministic deadline machinery (§P1). The
 * advancing entry moves on; the non-responder is eliminated and takes a
 * forfeitNonResponse reputation mark (which expires in ~1 year).
 */
export async function forfeitMatch(
  matchId: string,
  forfeitedEntryId: string | null,
  advancingEntryId: string,
  reason: string,
  mark: 'forfeitNonResponse' | 'noShow' = 'forfeitNonResponse',
) {
  const ref = db.doc(`matches/${matchId}`);
  const match = (await ref.get()).data() as MatchDoc | undefined;
  if (!match || ['complete', 'forfeited', 'voided'].includes(match.status)) return;

  await ref.update({
    status: 'forfeited',
    forfeitedBy: forfeitedEntryId,
    forfeitReason: reason,
    'result.winnerEntryId': advancingEntryId,
    'result.confirmedAt': Timestamp.now(),
  });
  const now = Date.now();
  if (forfeitedEntryId) {
    await db.doc(`entries/${forfeitedEntryId}`).update({ status: 'forfeited' });
    const fe = (await db.doc(`entries/${forfeitedEntryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of fe?.userIds ?? []) {
      // Walking away from a set tee time counts as a round missed.
      if (match.status !== 'scheduling') await writeReputation(u, 'committed', matchId, now);
      await writeReputation(u, mark, matchId, now);
      await notify({
        userId: u,
        title: 'Match forfeited',
        body: `${reason} You're out of this event, and it stays on your record for a year.`,
        deadlineCritical: true,
        link: `/matches/${matchId}`,
      });
    }
  }
  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { bracketRounds?: number; structure: string } | undefined;
  const parsedRound = parseBracket(matchId);
  const isFinal = !(match.podIndex === undefined && t?.structure === 'bracket' && parsedRound && t.bracketRounds && parsedRound.round < t.bracketRounds);
  {
    const ae = (await db.doc(`entries/${advancingEntryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of ae?.userIds ?? []) {
      await notify({
        userId: u,
        title: isFinal ? 'You win by forfeit' : 'You advance',
        body: `Your opponent forfeited (${reason.toLowerCase()}). ${isFinal ? 'The result is yours. Any winnings follow automatically.' : 'Watch for your next-round pairing.'}`,
        deadlineCritical: true,
        link: `/matches/${matchId}`,
      });
    }
  }

  if (match.podIndex === undefined && t?.structure === 'bracket') {
    const parsed = parsedRound;
    if (parsed && t.bracketRounds && parsed.round < t.bracketRounds) {
      await advanceWinner(match.tournamentId, parsed.round, parsed.index, advancingEntryId);
    }
  }
  await maybeCompleteTournament(match.tournamentId);
}

// ---------------------------------------------------------------------------
// Stroke-play scorecards (gross foursome, multi-round stroke play).
// ---------------------------------------------------------------------------
export const submitRoundScore = onCall<{
  tournamentId: string;
  round: number;
  gross: number;
  scorecardPhotoUrl?: string;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { tournamentId, round, gross } = req.data;
  const entry = await db.collection('entries').where('tournamentId', '==', tournamentId).where('userIds', 'array-contains', uid).limit(1).get();
  if (entry.empty) throw new HttpsError('permission-denied', 'You are not in this tournament.');
  const entryId = entry.docs[0].id;
  const id = `${tournamentId}_${entryId}_${round}`;
  const ref = db.doc(`scorecards/${id}`);
  const cardSnap = await ref.get();
  if (!cardSnap.exists) throw new HttpsError('not-found', 'No scorecard for that round.');
  // Only an open card: re-submitting a posted, disputed, final or DNF card would
  // restart the clock and sidestep a dispute entirely.
  if ((cardSnap.data() as { status: string }).status !== 'awaitingResult') {
    throw new HttpsError('failed-precondition', 'This card is already posted. Confirm or dispute it instead.');
  }
  if (await isHoleGameEvent(tournamentId)) {
    throw new HttpsError('failed-precondition', 'This game is decided hole by hole, so scores go in on the live card.');
  }
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as { startsAt?: Timestamp; formatId: string };
  if (t.startsAt && t.startsAt.toMillis() > Date.now()) {
    throw new HttpsError('failed-precondition', 'You can post a score after the tee time.');
  }
  const holes = ((await db.doc(`formats/${t.formatId}`).get()).data() as { holes?: number } | undefined)?.holes ?? 18;
  if (!Number.isInteger(gross) || !plausibleScore(gross, holes)) {
    throw new HttpsError('invalid-argument', `That doesn't look like a score for ${holes} holes. Enter your total strokes.`);
  }
  // Net = gross − the playing handicap FROZEN at draw time. Null handicap
  // (gross format, or a course without tee data) means this card is gross-only.
  const frozenCh = (cardSnap.data() as { courseHandicap: number | null }).courseHandicap;
  await ref.update({
    gross,
    net: frozenCh != null ? gross - frozenCh : null,
    submittedBy: uid,
    scorecardPhotoUrl: req.data.scorecardPhotoUrl ?? null,
    confirmDeadline: Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000),
    status: 'awaitingConfirmation',
  });
  return { ok: true, status: 'awaitingConfirmation' };
});

/**
 * The marker/player rule for stroke cards. Whoever POSTED a card can never
 * attest it. A card's own player may attest (or dispute) it only when someone
 * else — the group's scorekeeper — posted it: that's golf's "marker keeps the
 * card, player signs it." Anyone else in the field may attest as a witness.
 */
async function canAttestCard(
  uid: string,
  sc: { tournamentId: string; entryId: string; submittedBy?: string | null },
): Promise<string | null> {
  const mine = await db
    .collection('entries')
    .where('tournamentId', '==', sc.tournamentId)
    .where('userIds', 'array-contains', uid)
    .limit(1)
    .get();
  if (mine.empty) return 'Only players in this event can confirm or dispute a card.';
  if (sc.submittedBy && sc.submittedBy === uid) return 'You posted this card. Someone else in the group confirms it.';
  if (mine.docs[0].id === sc.entryId) {
    const own = (await db.doc(`entries/${sc.entryId}`).get()).data() as { userIds?: string[] } | undefined;
    // An auto-posted card (the DNF sweep) has no marker behind it — the
    // player can't vouch for their own; someone else in the field does.
    if (!sc.submittedBy || sc.submittedBy === 'auto' || (own?.userIds ?? []).includes(sc.submittedBy)) {
      return 'You posted your own card. A playing partner confirms it.';
    }
  }
  return null;
}

export const confirmRoundScore = onCall<{ scorecardId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`scorecards/${req.data.scorecardId}`);
  const sc = (await ref.get()).data() as
    | { userId: string; status: string; tournamentId: string; entryId: string; submittedBy?: string | null; noShow?: boolean }
    | undefined;
  if (!sc) throw new HttpsError('not-found', 'Scorecard not found.');
  if (sc.status !== 'awaitingConfirmation') {
    throw new HttpsError('failed-precondition', 'This card is not awaiting confirmation.');
  }
  const why = await canAttestCard(uid, sc);
  if (why) throw new HttpsError('failed-precondition', why);
  if (sc.noShow) {
    // Only the missing player can wave their own day to answer.
    const theirs = (await db.doc(`entries/${sc.entryId}`).get()).data() as { userIds: string[] };
    if (!theirs.userIds.includes(uid)) throw new HttpsError('failed-precondition', 'They have a day to answer. Nothing for you to confirm.');
    await settleNoShow(ref, sc.entryId, uid);
  } else {
    await ref.update({ status: 'complete', confirmedBy: uid, confirmedAt: Timestamp.now() });
  }
  await maybeCompleteTournament(sc.tournamentId);
  return { ok: true };
});

/**
 * Dispute a playing partner's submitted stroke-play card BEFORE it locks —
 * parity with the match-play dispute, and the gap that let a bad card ride to
 * auto-confirm on money events. Setting the card to `disputed` holds the whole
 * event: completeStrokePlay counts only `complete` + `dnf` as settled, so a
 * disputed card keeps the field short and NO payout moves until an organizer
 * rules (resolveScoreDispute). Neither sweep touches a disputed card.
 */
export const disputeRoundScore = onCall<{ scorecardId: string; note: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`scorecards/${req.data.scorecardId}`);
  const sc = (await ref.get()).data() as
    | { tournamentId: string; entryId: string; userId: string; gross: number; status: string; submittedBy?: string | null }
    | undefined;
  if (!sc) throw new HttpsError('not-found', 'Scorecard not found.');
  if (sc.status !== 'awaitingConfirmation') {
    throw new HttpsError('failed-precondition', 'Only a submitted card still awaiting confirmation can be disputed.');
  }
  // Same marker/player rule as confirming: the poster can't dispute their own
  // posting; the player CAN dispute a card the scorekeeper posted for them.
  const why = await canAttestCard(uid, sc);
  if (why) throw new HttpsError('failed-precondition', why.replace('confirms', 'confirms or disputes'));

  const t = (await db.doc(`tournaments/${sc.tournamentId}`).get()).data() as
    | { marketId: string; name: string; entryFeeCents: number }
    | undefined;
  const isMoney = (t?.entryFeeCents ?? 0) > 0;

  await ref.update({
    status: 'disputed',
    disputedBy: uid,
    disputeNote: String(req.data.note).slice(0, 500),
    disputedAt: Timestamp.now(),
  });

  // The scorer's side hears it's contested and held; the disputer gets an ack.
  const scorerEntry = (await db.doc(`entries/${sc.entryId}`).get()).data() as { userIds: string[] } | undefined;
  for (const u of scorerEntry?.userIds ?? []) {
    if (u === uid) continue;
    await notify({
      userId: u,
      title: 'Scorecard disputed',
      body: isMoney
        ? 'A playing partner flagged your card. Payout for this event is on hold until an organizer rules.'
        : 'A playing partner flagged your card. An organizer will review it.',
      deadlineCritical: isMoney,
      link: `/tournaments/${sc.tournamentId}/leaderboard`,
    });
  }
  await notify({
    userId: uid,
    title: 'Dispute filed',
    body: 'Your flag went to the organizer with the card attached. The result is on hold until they rule.',
    link: `/tournaments/${sc.tournamentId}/leaderboard`,
  });

  // Credibility snapshot for the organizer — evidence, never an auto-verdict.
  const snapshot: string[] = [];
  for (const [label, userId] of [['scorer', sc.userId], ['disputing', uid]] as const) {
    const u = (await db.doc(`users/${userId}`).get()).data() as
      | { displayName: string; createdAt: Timestamp; handicap?: { source: string; verifiedAt: Timestamp | null } }
      | undefined;
    if (!u) continue;
    const played = await db.collection('reputationEvents').where('userId', '==', userId).where('type', '==', 'played').get();
    const months = Math.max(0, Math.round((Date.now() - u.createdAt.toMillis()) / (30 * 86_400_000)));
    const hcpTag = u.handicap?.source === 'ghin' && u.handicap.verifiedAt ? 'GHIN-verified' : 'self/linked';
    snapshot.push(`${u.displayName} (${label}): ${played.size} played, member ${months} mo, ${hcpTag}`);
  }

  // Route to the market organizer — parity with match disputes.
  await db.collection('reports').add({
    reportedBy: uid,
    targetType: 'scorecard',
    targetId: req.data.scorecardId,
    marketId: t?.marketId ?? '',
    reason: `Disputed ${isMoney ? 'MONEY ' : ''}scorecard (reported gross ${sc.gross}): ${String(req.data.note).slice(0, 500)}`,
    context: snapshot.join(' · ') || null,
    createdAt: FieldValue.serverTimestamp(),
    status: 'open',
  });
  return { ok: true };
});
