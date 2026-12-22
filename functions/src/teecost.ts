/**
 * Splitting a tee time someone paid for up front. The Draw never touches green
 * fees: this is a shared tab, not a payment. It says who paid the course, what
 * each player owes them and how to pay them back, and keeps it in view until
 * it's settled.
 *
 * It's meant to be used BEFORE paying: post the price, everyone says they're
 * good for it, then book.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, requireAuth, requireActive } from './shared';
import { notify } from './lib/notify';

type Scope = 'post' | 'match';
type Share = 'asked' | 'agreed' | 'paid' | 'settled';

interface Tab {
  payerId: string;
  payerName: string;
  perPlayerCents: number;
  payTo: string;
  memberIds: string[];
  shares: Record<string, Share>;
}

async function groupOf(scope: Scope, id: string): Promise<string[]> {
  if (scope === 'post') {
    const p = (await db.doc(`roundPosts/${id}`).get()).data() as
      | { createdBy: string; joinedUserIds: string[]; status: string }
      | undefined;
    if (!p || p.status === 'cancelled') throw new HttpsError('not-found', 'Round not found.');
    return [p.createdBy, ...p.joinedUserIds];
  }
  if (scope === 'match') {
    const m = (await db.doc(`matches/${id}`).get()).data() as { entryIds: string[] } | undefined;
    if (!m) throw new HttpsError('not-found', 'Match not found.');
    const es = await Promise.all(m.entryIds.filter(Boolean).map((e) => db.doc(`entries/${e}`).get()));
    return es.flatMap((e) => (e.data()?.userIds as string[] | undefined) ?? []);
  }
  throw new HttpsError('invalid-argument', 'Unknown round.');
}

const pageOf = (scope: Scope, id: string) => (scope === 'post' ? `/post/${id}` : `/matches/${id}`);
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

export const setTeeCost = onCall<{ scope: Scope; id: string; perPlayerCents: number; payTo: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { scope, id, perPlayerCents } = req.data;
  if (!Number.isInteger(perPlayerCents) || perPlayerCents < 100 || perPlayerCents > 100_000) {
    throw new HttpsError('invalid-argument', 'Enter a price per player between $1 and $1,000.');
  }
  const payTo = String(req.data.payTo ?? '').trim().slice(0, 80);
  if (!payTo) throw new HttpsError('invalid-argument', 'Say how to pay you back, like a Venmo name or cash.');
  const group = await groupOf(scope, id);
  if (!group.includes(uid)) throw new HttpsError('permission-denied', 'You are not in this round.');

  const ref = db.doc(`teeCosts/${scope}_${id}`);
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(ref)).data() as Tab | undefined;
    if (old && old.payerId !== uid) {
      throw new HttpsError('failed-precondition', `${old.payerName} is already covering this tee time.`);
    }
    // Someone who left after agreeing stays on the tab until it's settled.
    const kept = old ? old.memberIds.filter((u) => old.shares[u] && old.shares[u] !== 'asked') : [];
    const others = [...new Set([...group, ...kept])].filter((u) => u !== uid);
    const samePrice = old?.perPlayerCents === perPlayerCents;
    const shares: Record<string, Share> = {};
    for (const u of others) {
      const was = old?.shares[u];
      // A new price needs a new yes, unless they've already paid.
      shares[u] = was && (samePrice || was === 'paid' || was === 'settled') ? was : 'asked';
    }
    tx.set(ref, {
      payerId: uid,
      payerName: user.displayName,
      perPlayerCents,
      payTo,
      memberIds: [uid, ...others],
      shares,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  for (const userId of group.filter((u) => u !== uid)) {
    await notify({
      userId,
      title: `Tee time: ${dollars(perPlayerCents)} each`,
      body: `${user.displayName} is paying the course up front. Say you're good for your share so they can book.`,
      deadlineCritical: true,
      link: pageOf(scope, id),
    });
  }
  return { ok: true };
});

/** A player moves their own share to agreed or paid. Only the person owed can settle it. */
export const markTeeShare = onCall<{ scope: Scope; id: string; userId: string; share: 'agreed' | 'paid' | 'settled' }>(
  async (req) => {
    const uid = requireAuth(req.auth);
    const { scope, id, userId, share } = req.data;
    if (!['agreed', 'paid', 'settled'].includes(share)) throw new HttpsError('invalid-argument', 'Unknown step.');
    const ref = db.doc(`teeCosts/${scope}_${id}`);
    const { tab, name } = await db.runTransaction(async (tx) => {
      const t = (await tx.get(ref)).data() as Tab | undefined;
      if (!t || !(userId in t.shares)) throw new HttpsError('not-found', 'No share to update.');
      const allowed = share === 'settled' ? uid === t.payerId : uid === userId;
      if (!allowed) throw new HttpsError('permission-denied', 'That isn’t yours to change.');
      if (t.shares[userId] === 'settled') throw new HttpsError('failed-precondition', 'This share is already settled.');
      const who = (await tx.get(db.doc(`users/${userId}`))).data() as { displayName: string } | undefined;
      tx.update(ref, { [`shares.${userId}`]: share });
      return { tab: t, name: who?.displayName ?? 'A player' };
    });
    if (share !== 'settled') {
      await notify({
        userId: tab.payerId,
        title: share === 'agreed' ? `${name} is good for ${dollars(tab.perPlayerCents)}` : `${name} says they paid you`,
        body: share === 'agreed' ? 'They agreed to pay you back for the tee time.' : 'Check that it arrived, then mark it as received.',
        link: pageOf(scope, id),
      });
    }
    return { ok: true };
  },
);
