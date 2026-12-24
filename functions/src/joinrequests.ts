/**
 * Asking to join a round or game whose host picks who plays, which today means
 * a member hosting at a private club. A yes on a round puts the player in. A yes
 * on a paid game lets them enter, since they still have to pay.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, Timestamp, requireAuth, requireActive } from './shared';
import { addToRound, assertNotBlocked } from './board';
import { requestId, type Hosting, type RequestScope } from './hosting';
import { notify } from './lib/notify';

interface Target {
  createdBy: string;
  status: string;
  hosting?: Hosting | null;
  title?: string | null; // a round
  name?: string; // a game
  slotsTotal?: number;
  slotsFilled?: number;
  timing?: { fixedTime: Timestamp | null };
  maxEntries?: number;
  entryIds?: string[];
  registrationCloses?: Timestamp;
}

interface JoinRequest {
  scope: RequestScope;
  targetId: string;
  hostId: string;
  userId: string;
  status: 'waiting' | 'accepted' | 'declined';
}

const linkTo = (scope: RequestScope, id: string) => (scope === 'post' ? `/post/${id}` : `/tournaments/${id}`);
const nameOf = (t: Target) => t.name || t.title || 'your round';

async function openTarget(scope: RequestScope, id: string): Promise<Target> {
  const t = (await db.doc(`${scope === 'post' ? 'roundPosts' : 'tournaments'}/${id}`).get()).data() as Target | undefined;
  if (!t) throw new HttpsError('not-found', 'This round is gone.');
  const full = scope === 'post' ? t.slotsFilled! >= t.slotsTotal! : (t.entryIds?.length ?? 0) >= t.maxEntries!;
  if (full) throw new HttpsError('failed-precondition', 'This one is full.');
  const ends = scope === 'post' ? t.timing?.fixedTime : t.registrationCloses;
  if (t.status !== 'open' || (ends && ends.toMillis() <= Date.now())) {
    throw new HttpsError('failed-precondition', 'This one is closed.');
  }
  return t;
}

export const askToJoin = onCall<{ scope: RequestScope; id: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await requireActive(uid);
  const { scope, id } = req.data;
  if ((scope !== 'post' && scope !== 'event') || !id) throw new HttpsError('invalid-argument', 'Pick a round to join.');
  const t = await openTarget(scope, id);
  if (!t.hosting?.hostMustApprove) throw new HttpsError('failed-precondition', 'You can join this one without asking.');
  if (t.createdBy === uid) throw new HttpsError('failed-precondition', 'You’re the host.');
  await assertNotBlocked(uid, t.createdBy);

  const ref = db.doc(`joinRequests/${requestId(scope, id, uid)}`);
  const created = await db.runTransaction(async (tx) => {
    // One ask each: a no stays a no.
    if ((await tx.get(ref)).exists) return false;
    tx.set(ref, {
      scope,
      targetId: id,
      hostId: t.createdBy,
      userId: uid,
      userName: me.displayName,
      userIndex: me.handicap.index,
      status: 'waiting',
      createdAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
  if (created) {
    await notify({
      userId: t.createdBy,
      title: `${me.displayName} wants to join ${nameOf(t)}`,
      body: 'Look at their profile, then say yes or no.',
      deadlineCritical: true,
      link: linkTo(scope, id),
    });
  }
  return { ok: true };
});

export const answerJoinRequest = onCall<{ requestId: string; accept: boolean }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`joinRequests/${req.data.requestId}`);
  const r = (await ref.get()).data() as JoinRequest | undefined;
  if (!r) throw new HttpsError('not-found', 'That request is gone.');
  if (r.hostId !== uid) throw new HttpsError('permission-denied', 'Only the host can answer this.');
  if (r.status !== 'waiting') throw new HttpsError('failed-precondition', 'You already answered this one.');
  const accept = req.data.accept === true;
  const t = accept ? await openTarget(r.scope, r.targetId) : null;
  if (accept && r.scope === 'post') await addToRound(r.userId, r.targetId, true);
  await ref.update({ status: accept ? 'accepted' : 'declined', answeredAt: FieldValue.serverTimestamp() });
  await notify({
    userId: r.userId,
    title: accept ? (r.scope === 'post' ? 'You’re in' : 'The host said yes') : 'The host said no this time',
    body: accept
      ? r.scope === 'post'
        ? 'The host said yes. Work out the details in the group chat.'
        : `Enter ${nameOf(t!)} to take your spot. It’s not yours until you do.`
      : 'There are more rounds on the board.',
    deadlineCritical: accept,
    link: accept ? linkTo(r.scope, r.targetId) : '/',
  });
  return { ok: true };
});
