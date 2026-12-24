/**
 * Asking golfers you know into a round. Only people you've shared a game with,
 * or who follow you, so nobody gets invitations from strangers. One per person
 * per round.
 *
 * roundInvites/{postId}_{to} is what the invited player's list reads. They can
 * delete it to say no, and nobody is told.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireAuth, requireActive, postUpdate } from './shared';
import { sharesAGame } from './messages';
import { notify } from './lib/notify';
import { teeText } from './lib/when';

const MOST = 10;

export const inviteToRound = onCall<{ postId: string; userIds: string[] }>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await requireActive(uid);
  const { postId } = req.data;
  const ids = [...new Set(req.data.userIds ?? [])].filter((u) => typeof u === 'string' && !!u && !u.includes('/') && u !== uid);
  if (!postId || String(postId).includes('/') || ids.length === 0 || ids.length > MOST) {
    throw new HttpsError('invalid-argument', `Pick up to ${MOST} golfers.`);
  }
  const post = (await db.doc(`roundPosts/${postId}`).get()).data() as
    | {
        createdBy: string;
        joinedUserIds: string[];
        status: string;
        title: string | null;
        slotsTotal: number;
        slotsFilled: number;
        timing: { fixedTime: Timestamp | null };
        course: { placeId: string | null };
      }
    | undefined;
  if (!post) throw new HttpsError('not-found', 'This round is gone.');
  const group = [post.createdBy, ...post.joinedUserIds];
  if (!group.includes(uid)) throw new HttpsError('permission-denied', 'Join the round first.');
  const at = post.timing.fixedTime?.toMillis();
  if (post.status !== 'open' || post.slotsFilled >= post.slotsTotal || (at && at <= Date.now())) {
    throw new HttpsError('failed-precondition', 'This round has no open spots.');
  }

  const course = post.course.placeId
    ? ((await db.doc(`courses/${post.course.placeId}`).get()).data() as { name?: string } | undefined)?.name
    : null;
  const where = [course, at ? teeText(at) : null].filter(Boolean).join(', ');
  const invited: string[] = [];
  for (const to of ids) {
    if (group.includes(to)) continue;
    const them = (await db.doc(`users/${to}`).get()).data() as { displayName: string; status: string } | undefined;
    if (!them || them.status === 'banned') continue;
    const [a, b, follows] = await Promise.all([
      db.doc(`blocks/${uid}_${to}`).get(),
      db.doc(`blocks/${to}_${uid}`).get(),
      db.doc(`follows/${to}_${uid}`).get(),
    ]);
    if (a.exists || b.exists || (!follows.exists && !(await sharesAGame(uid, to)))) continue;
    try {
      await db.doc(`roundInvites/${postId}_${to}`).create({ postId, to, by: uid, byName: me.displayName, at: Timestamp.now() });
    } catch {
      continue; // someone already asked them
    }
    invited.push(them.displayName);
    await notify({
      userId: to,
      title: `${me.displayName} invited you to a round`,
      body: `${where || 'You’d pick the course and time together'}. Have a look and join if it suits you.`,
      link: `/post/${postId}`,
    });
  }
  if (invited.length) await postUpdate(postId, uid, me.displayName, `${me.displayName} invited ${invited.join(', ')}.`);
  return { invited: invited.length };
});
