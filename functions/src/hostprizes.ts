/**
 * Prize money the host puts up out of pocket, for an event that's free to
 * enter. It never passes through The Draw: the host pays winners directly, and
 * this keeps the record of who is owed what until the host marks it sent.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, requireAuth, requireOrganizer, Timestamp } from './shared';
import { dollars } from './engine/money';
import { notify } from './lib/notify';

export const HOST_OWED = 'host-owed';
const HOST_PAID = 'host-paid';

async function assertHost(uid: string, tournamentId: string) {
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as { marketId: string; name: string } | undefined;
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  await requireOrganizer(uid, t.marketId);
  return t;
}

export const hostPrizes = onCall<{ tournamentId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await assertHost(uid, req.data.tournamentId);
  const snap = await db.collection('ledger').where('tournamentId', '==', req.data.tournamentId).where('type', '==', 'hostPrize').get();
  const prizes = await Promise.all(
    snap.docs.map(async (d) => {
      const r = d.data() as { toUserId: string; amountCents: number; stripeRef: string };
      const u = (await db.doc(`users/${r.toUserId}`).get()).data() as { displayName?: string } | undefined;
      return { id: d.id, name: u?.displayName ?? 'Player', amountCents: r.amountCents, paid: r.stripeRef === HOST_PAID };
    }),
  );
  return { prizes: prizes.sort((a, b) => b.amountCents - a.amountCents) };
});

export const markHostPrizePaid = onCall<{ prizeId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`ledger/${req.data.prizeId}`);
  const r = (await ref.get()).data() as
    | { type: string; tournamentId: string; toUserId: string; amountCents: number; stripeRef: string }
    | undefined;
  if (!r || r.type !== 'hostPrize') throw new HttpsError('not-found', 'Prize not found.');
  const t = await assertHost(uid, r.tournamentId);
  if (r.stripeRef === HOST_PAID) return { ok: true };
  await ref.update({ stripeRef: HOST_PAID, settledAt: Timestamp.now() });
  await notify({
    userId: r.toUserId,
    title: `${dollars(r.amountCents)} sent`,
    body: `The host of ${t.name} says your prize is paid. If it didn’t arrive, message them in the event chat.`,
    deadlineCritical: true,
    link: '/winnings',
  });
  return { ok: true };
});
