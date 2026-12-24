/**
 * A match that couldn't be finished: rain, dark, someone hurt. One side says
 * so and the other agrees; nobody can call off a match they're losing alone.
 * A single match is off and everyone is refunded. A bracket match needs a
 * winner, so it goes back to picking a time and carries on from the same hole.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, Timestamp, requireAuth, requireActive, postUpdate } from './shared';
import { reopenSlot } from './lib/reopen';
import { notify } from './lib/notify';
import { voidMatch } from './organizer';

interface MatchDoc {
  tournamentId: string;
  entryIds: [string, string];
  status: string;
  scheduling: { agreedTime: Timestamp | null; defaultTime?: Timestamp | null };
  stopAskedBy?: string | null;
}

export const stopMatch = onCall<{ matchId: string; answer?: 'yes' | 'no' }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const m = (await ref.get()).data() as MatchDoc | undefined;
  if (!m) throw new HttpsError('not-found', 'Match not found.');
  const sides = await Promise.all(
    m.entryIds.map(async (id) => ({ id, userIds: ((await db.doc(`entries/${id}`).get()).data() as { userIds: string[] } | undefined)?.userIds ?? [] })),
  );
  const mine = sides.find((s) => s.userIds.includes(uid));
  if (!mine) throw new HttpsError('permission-denied', 'You are not in this match.');
  if (m.status !== 'scheduled') throw new HttpsError('failed-precondition', 'This match isn’t being played.');
  if ((m.scheduling.agreedTime?.toMillis() ?? Infinity) > Date.now()) throw new HttpsError('failed-precondition', 'You haven’t teed off yet. Cancel the tee time instead.');
  const others = sides.filter((s) => s.id !== mine.id).flatMap((s) => s.userIds);
  const link = `/matches/${req.data.matchId}`;

  // Two answers can land together, so the ask is read and cleared in one step.
  const step = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as MatchDoc;
    if (cur.status !== 'scheduled') throw new HttpsError('failed-precondition', 'This match isn’t being played.');
    if (!req.data.answer) {
      if (cur.stopAskedBy && cur.stopAskedBy !== mine.id) return 'agreed';
      tx.update(ref, { stopAskedBy: mine.id });
      return cur.stopAskedBy ? 'again' : 'asked';
    }
    if (!cur.stopAskedBy) throw new HttpsError('failed-precondition', 'Nobody has asked to stop.');
    if (req.data.answer === 'no') {
      tx.update(ref, { stopAskedBy: null });
      return 'no';
    }
    if (cur.stopAskedBy === mine.id) throw new HttpsError('failed-precondition', 'The other side has to agree.');
    return 'agreed';
  });
  if (step === 'again') return { stopped: false };
  if (step === 'asked') {
    await postUpdate(req.data.matchId, uid, user.displayName, `${user.displayName} asked to stop the match.`);
    await Promise.all(others.map((userId) => notify({ userId, title: `${user.displayName} wants to stop here`, body: 'They say the match can’t be finished. Agree or keep playing.', deadlineCritical: true, link })));
    return { stopped: false };
  }
  if (step === 'no') {
    await Promise.all(others.map((userId) => notify({ userId, title: 'The match is still on', body: `${user.displayName} wants to finish it. If you can’t agree, talk it over in the match chat.`, link })));
    return { stopped: false };
  }

  const t = (await db.doc(`tournaments/${m.tournamentId}`).get()).data() as { maxEntries: number };
  if (t.maxEntries === 2) {
    await voidMatch(req.data.matchId, uid, 'You both agreed it couldn’t be finished.');
    await ref.update({ stopAskedBy: null });
    return { stopped: true };
  }
  await ref.update({
    status: 'scheduling',
    stopAskedBy: null,
    teeBooked: null,
    unplayedNudgeSent: FieldValue.delete(),
    'scheduling.agreedTime': null,
    'scheduling.agreedAround': null,
    'scheduling.availabilityLog': [],
    ...reopenSlot(m, Date.now()),
    // Without a set weekly time, they get a week to find another day.
    ...(m.scheduling.defaultTime ? {} : { 'scheduling.deadline': Timestamp.fromMillis(Date.now() + 7 * 86_400_000) }),
  });
  await postUpdate(req.data.matchId, uid, user.displayName, 'Both sides agreed to finish on another day.');
  await Promise.all(others.map((userId) => notify({ userId, title: 'Pick a day to finish', body: 'You both agreed to stop. The holes you played still count.', deadlineCritical: true, link })));
  return { stopped: true };
});
