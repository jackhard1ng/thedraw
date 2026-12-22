/**
 * Private fair-play ratings. After playing together, each player answers two
 * questions about the others: did they play to their handicap, and would you
 * play them again?
 *
 * Nobody ever has to say "you're lying" to someone's face, and nobody is
 * publicly shamed by a sore loser:
 *   - Answers are never shown to anyone, organizers included. Only totals are.
 *   - One person counts once, however often they play someone.
 *   - A player's page only ever shows good news, in words, once five different
 *     people have answered.
 *   - When three or more different people, and at least half, say someone played
 *     better than their handicap, the organizer gets a note to review it. The
 *     organizer decides; nothing changes on its own.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, requireAuth, requireActive } from './shared';

const PUBLIC_MIN = 5;
const REVIEW_MIN = 3;

type Fit = 'better' | 'right' | 'worse';

/** Everyone who played in a finished match or board round. */
async function finishedGroup(scope: string, id: string): Promise<string[]> {
  if (scope === 'match') {
    const m = (await db.doc(`matches/${id}`).get()).data() as { status: string; entryIds: string[] } | undefined;
    if (!m) throw new HttpsError('not-found', 'Match not found.');
    if (m.status !== 'complete') throw new HttpsError('failed-precondition', 'You can answer once the match is final.');
    const es = await Promise.all(m.entryIds.filter(Boolean).map((e) => db.doc(`entries/${e}`).get()));
    return es.flatMap((e) => (e.data()?.userIds as string[] | undefined) ?? []);
  }
  if (scope === 'post') {
    const p = (await db.doc(`roundPosts/${id}`).get()).data() as
      | { status: string; createdBy: string; joinedUserIds: string[] }
      | undefined;
    if (!p) throw new HttpsError('not-found', 'Round not found.');
    if (p.status !== 'completed') throw new HttpsError('failed-precondition', 'You can answer once the round is over.');
    return [p.createdBy, ...p.joinedUserIds];
  }
  throw new HttpsError('invalid-argument', 'Unknown round.');
}

export const ratePlayer = onCall<{
  scope: 'match' | 'post';
  id: string;
  aboutId: string;
  fit: Fit;
  again: boolean;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { scope, id, aboutId, fit, again } = req.data;
  if (!['better', 'right', 'worse'].includes(fit) || typeof again !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Answer both questions.');
  }
  const group = await finishedGroup(scope, id);
  if (aboutId === uid || !group.includes(uid) || !group.includes(aboutId)) {
    throw new HttpsError('permission-denied', 'You can only answer about people you just played with.');
  }
  await db.doc(`playerFeedback/${scope}_${id}_${uid}_${aboutId}`).set({
    byUserId: uid,
    aboutUserId: aboutId,
    fit,
    again,
    createdAt: FieldValue.serverTimestamp(),
  });
  await retotal(aboutId);
  return { ok: true };
});

const words = (share: number) => (share >= 0.9 ? 'nearly everyone' : share >= 0.7 ? 'most' : null);

async function retotal(userId: string) {
  const snap = await db.collection('playerFeedback').where('aboutUserId', '==', userId).get();
  // Only each person's latest answer counts.
  const latest = new Map<string, { fit: Fit; again: boolean; at: number }>();
  for (const d of snap.docs) {
    const r = d.data() as { byUserId: string; fit: Fit; again: boolean; createdAt?: { toMillis(): number } };
    const at = r.createdAt?.toMillis() ?? 0;
    const seen = latest.get(r.byUserId);
    if (!seen || at >= seen.at) latest.set(r.byUserId, { fit: r.fit, again: r.again, at });
  }
  const all = [...latest.values()];
  const n = all.length;
  const better = all.filter((r) => r.fit === 'better').length;

  const trust = db.doc(`playerTrust/${userId}`);
  if (n >= PUBLIC_MIN) {
    await trust.set({
      handicapRight: words(all.filter((r) => r.fit === 'right').length / n),
      playAgain: words(all.filter((r) => r.again).length / n),
    });
  } else {
    await trust.delete();
  }

  const flag = db.doc(`handicapFlags/${userId}`);
  if (n >= REVIEW_MIN && better / n >= 0.5) {
    const u = (await db.doc(`users/${userId}`).get()).data() as { displayName: string; marketId: string } | undefined;
    if (u) await flag.set({ displayName: u.displayName, marketId: u.marketId, answers: n, better });
  } else {
    await flag.delete();
  }
}
