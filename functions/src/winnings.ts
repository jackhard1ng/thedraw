/**
 * What a player has won, and where each prize is right now. Read-only.
 *
 * This is a statement of the ledger, not a balance: nothing here can be
 * withdrawn, because every prize goes straight to the winner's own Stripe
 * account. The ledger is closed to clients, so this callable returns only the
 * caller's own prize rows.
 */
import { onCall } from 'firebase-functions/v2/https';
import { db, getPrivate, requireAuth, Timestamp } from './shared';
import { HOST_OWED } from './hostprizes';
import { accountPayoutsEnabled, stripeEnabled } from './lib/stripe';

/** Marker completion.ts writes until a real Stripe transfer exists. */
const PENDING = 'pending-onboarding';

export const myWinnings = onCall<Record<string, never>>(async (req) => {
  const uid = requireAuth(req.auth);
  const snap = await db.collection('ledger').where('toUserId', '==', uid).get();
  const rows = snap.docs
    .map((d) => ({
      id: d.id,
      ...(d.data() as {
        type: string;
        amountCents: number;
        tournamentId: string | null;
        stripeRef: string;
        timestamp?: Timestamp;
      }),
    }))
    .filter((r) => r.type === 'payout' || r.type === 'hostPrize');

  const eventIds = [...new Set(rows.map((r) => r.tournamentId).filter((x): x is string => !!x))];
  const events = eventIds.length
    ? await db.getAll(...eventIds.map((id) => db.doc(`tournaments/${id}`)))
    : [];
  const names = new Map(events.map((s) => [s.id, (s.data()?.name as string | undefined) ?? 'Event']));

  const prizes = rows
    .map((r) => ({
      id: r.id,
      tournamentId: r.tournamentId,
      eventName: names.get(r.tournamentId ?? '') ?? 'Event',
      amountCents: r.amountCents,
      sent: r.stripeRef !== PENDING && r.stripeRef !== HOST_OWED,
      fromHost: r.type === 'hostPrize',
      wonAt: r.timestamp?.toMillis() ?? null,
    }))
    .sort((a, b) => (b.wonAt ?? 0) - (a.wonAt ?? 0));

  const totalCents = prizes.reduce((a, p) => a + p.amountCents, 0);
  const waitingCents = prizes.filter((p) => !p.sent && !p.fromHost).reduce((a, p) => a + p.amountCents, 0);

  const hostOwesCents = prizes.filter((p) => !p.sent && p.fromHost).reduce((a, p) => a + p.amountCents, 0);

  // Only ask Stripe when it changes what the player sees: money is waiting.
  const priv = await getPrivate(uid);
  const payoutsStarted = !!priv.stripeConnectId;
  let payoutsReady = priv.connectOnboarded;
  if (waitingCents > 0 && payoutsStarted && stripeEnabled()) {
    try {
      payoutsReady = await accountPayoutsEnabled(priv.stripeConnectId!);
    } catch (err) {
      console.error(`payout status check failed for ${uid}: ${(err as Error).message}`);
    }
  }

  const pending = await pendingWins(uid);
  return { pending, totalCents, waitingCents, hostOwesCents, payoutsStarted, payoutsReady, prizes };
});

/**
 * A win that's been reported but not confirmed yet. Shown right away with the
 * time it becomes final, because the winner looks before the loser answers.
 * One-match events only: in a bigger event the money waits on later rounds.
 */
async function pendingWins(uid: string) {
  const entries = await db.collection('entries').where('userIds', 'array-contains', uid).where('status', '==', 'active').get();
  const found = await Promise.all(
    entries.docs.map(async (d) => {
      const e = d.data() as { tournamentId: string; userIds: string[] };
      const t = (await db.doc(`tournaments/${e.tournamentId}`).get()).data() as
        | { name: string; status: string; entryFeeCents: number; maxEntries: number }
        | undefined;
      if (t?.status !== 'inProgress' || t.maxEntries !== 2 || !t.entryFeeCents) return null;
      const m = (await db.doc(`matches/${e.tournamentId}_r1_m0`).get()).data() as
        | { status: string; result: { winnerEntryId: string | null; disputed?: boolean; confirmDeadline?: Timestamp } }
        | undefined;
      if (m?.status !== 'awaitingConfirmation' || m.result.winnerEntryId !== d.id) return null;
      return {
        matchId: `${e.tournamentId}_r1_m0`,
        eventName: t.name,
        amountCents: Math.floor((t.entryFeeCents * 2) / e.userIds.length),
        confirmsAt: m.result.disputed ? null : m.result.confirmDeadline?.toMillis() ?? null,
      };
    }),
  );
  return found.filter((x): x is NonNullable<typeof x> => x !== null);
}
