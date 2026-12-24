/**
 * Not turning up. Whoever is there says so, and the missing player gets a day
 * to say it's wrong before it counts. Then their stake stays in the pot, the
 * no-show goes on their record, and prize events are closed to them for 60 days.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireActive, requireAuth, writeReputation } from './shared';
import { RESULT_CONFIRM_HOURS } from './engine/scheduling';
import { notify } from './lib/notify';

/** How long to wait at the first tee before calling it. */
export const WAIT_MINUTES = 15;

const membersOf = async (entryId: string) =>
  ((await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined)?.userIds ?? [];

/** Group games: the scorekeeper marked this player as not there. */
export async function claimNoShow(
  cardRef: FirebaseFirestore.DocumentReference,
  entryId: string,
  tournamentId: string,
  by: string,
  deadline: Timestamp,
) {
  await cardRef.update({ status: 'awaitingConfirmation', noShow: true, submittedBy: by, confirmDeadline: deadline });
  for (const userId of await membersOf(entryId)) {
    await notify({
      userId,
      title: 'Your group says you didn’t show up',
      body: `If you were there, say so on the scorecard within ${RESULT_CONFIRM_HOURS} hours. Otherwise it goes on your record and your stake stays in the pot.`,
      deadlineCritical: true,
      link: `/tournaments/${tournamentId}/scorecard`,
    });
  }
}

/** Nobody said otherwise, or an organizer agreed. */
export async function settleNoShow(cardRef: FirebaseFirestore.DocumentReference, entryId: string, by: string | null) {
  const first = await db.runTransaction(async (tx) => {
    if ((await tx.get(cardRef)).data()?.status === 'dnf') return false;
    tx.update(cardRef, { status: 'dnf', noShow: true, confirmedBy: by, confirmedAt: Timestamp.now() });
    tx.update(db.doc(`entries/${entryId}`), { noShow: true });
    return true;
  });
  if (!first) return;
  // Out of the first round is out of the event, so later rounds don't wait on them.
  const { tournamentId } = (await cardRef.get()).data() as { tournamentId: string };
  const rest = await db.collection('scorecards').where('tournamentId', '==', tournamentId).where('entryId', '==', entryId).where('status', '==', 'awaitingResult').get();
  await Promise.all(rest.docs.map((d) => d.ref.update({ status: 'dnf' })));
  for (const u of await membersOf(entryId)) {
    await writeReputation(u, 'committed', null, Date.now());
    await writeReputation(u, 'noShow', null, Date.now());
  }
}

/** Matches: "my opponent didn't show up". They lose unless they answer in time. */
export const reportNoShow = onCall<{ matchId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`matches/${req.data.matchId}`);
  const m = (await ref.get()).data() as { entryIds: string[] } | undefined;
  if (!m) throw new HttpsError('not-found', 'Match not found.');
  const sides = await Promise.all(m.entryIds.map(async (id) => ({ id, users: id ? await membersOf(id) : [] })));
  const mine = sides.find((s) => s.users.includes(uid));
  const other = sides.find((s) => s.id && s !== mine);
  if (!mine || !other) throw new HttpsError('permission-denied', 'You are not in this match.');
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as {
      status: string;
      scheduling: { agreedTime: Timestamp | null };
      result?: { holes?: unknown[] | null };
    };
    if (cur.status !== 'scheduled') throw new HttpsError('failed-precondition', 'You can only say this for a match with a tee time and no result.');
    if ((cur.scheduling.agreedTime?.toMillis() ?? Infinity) + WAIT_MINUTES * 60_000 > Date.now()) {
      throw new HttpsError('failed-precondition', `Give them ${WAIT_MINUTES} minutes past the tee time first.`);
    }
    if ((cur.result?.holes ?? []).length > 0) {
      throw new HttpsError('failed-precondition', 'This match already has scores, so finish it or report the result.');
    }
    tx.update(ref, {
      'result.submittedBy': mine.id,
      'result.submittedAt': Timestamp.now(),
      'result.winnerEntryId': mine.id,
      'result.margin': null,
      'result.noShow': true,
      'result.confirmDeadline': Timestamp.fromMillis(Date.now() + RESULT_CONFIRM_HOURS * 3_600_000),
      status: 'awaitingConfirmation',
    });
  });
  for (const userId of other.users) {
    await notify({
      userId,
      title: 'Your opponent says you didn’t show up',
      body: `If you were there, dispute it within ${RESULT_CONFIRM_HOURS} hours. Otherwise you lose the match and it goes on your record.`,
      deadlineCritical: true,
      link: `/matches/${req.data.matchId}`,
    });
  }
  return { ok: true };
});
