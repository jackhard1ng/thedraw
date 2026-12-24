/**
 * Who pays for an entry. A single player pays for themselves. A 2v2 team has
 * one share per partner: each accepts and puts their own card down, so nobody
 * has to chase a friend for half.
 *
 * Shares live on the entry as `shares[uid]`. Singles, and team entries made
 * before shares existed, keep their payment on the entry itself and read here
 * as one share held by the captain.
 */
import { db, getPrivate, setPrivate, writeLedger } from './shared';
import {
  authorizeEntryFee,
  captureIntent,
  chargeSavedMethod,
  createSetupIntent,
  ensureCustomer,
  refundIntent,
  retrievePaymentIntent,
  retrieveSetupIntent,
  stripeEnabled,
  voidIntent,
} from './lib/stripe';

export interface Share {
  paymentStatus: string;
  paymentMode?: 'authorize' | 'setup';
  paymentIntentId?: string | null;
  setupIntentId?: string;
  paymentMethodId?: string;
}

export interface PayableEntry extends Share {
  captainId: string;
  shares?: Record<string, Share>;
}

export const READY = ['authorized', 'methodSaved', 'captured'];

export const sharesOf = (e: PayableEntry): [string, Share][] =>
  e.shares ? Object.entries(e.shares) : [[e.captainId, e]];

/** The entry's own status: ready only when every share is. */
export function overallStatus(shares: Record<string, Share>): string {
  const all = Object.values(shares).map((s) => s.paymentStatus);
  return all.every((s) => READY.includes(s)) ? 'authorized' : 'pendingAuthorization';
}

/** The fields to write for one player's share, wherever it is stored. */
export function sharePatch(e: PayableEntry, uid: string, part: Partial<Share>): Record<string, unknown> {
  return e.shares
    ? Object.fromEntries(Object.entries(part).map(([k, v]) => [`shares.${uid}.${k}`, v]))
    : { ...part };
}

/** Stripe idempotency keys were per entry before shares; keep those for singles. */
const keyFor = (entryId: string, e: PayableEntry, uid: string) => (e.shares ? `${entryId}-${uid}` : entryId);

const AUTH_HOLD_MAX_MS = 5 * 86_400_000;

/** Open one player's card form. Holds expire in about 7 days, so a far-off close saves the card instead. */
export async function openPayment(args: {
  uid: string;
  name: string;
  amountCents: number;
  closesMs: number;
  tournamentId: string;
  entryId: string;
}): Promise<{ share: Share; clientSecret: string | null; paymentMode: 'authorize' | 'setup' }> {
  const priv = await getPrivate(args.uid);
  const customerId = await ensureCustomer(priv.stripeCustomerId, { uid: args.uid, phone: priv.phone, name: args.name });
  if (customerId !== priv.stripeCustomerId) await setPrivate(args.uid, { stripeCustomerId: customerId });
  if (args.closesMs - Date.now() > AUTH_HOLD_MAX_MS) {
    const si = await createSetupIntent(customerId);
    return {
      share: { paymentStatus: 'pendingAuthorization', paymentMode: 'setup', setupIntentId: si.id },
      clientSecret: si.client_secret ?? null,
      paymentMode: 'setup',
    };
  }
  const pi = await authorizeEntryFee({
    amountCents: args.amountCents,
    customerId,
    tournamentId: args.tournamentId,
    entryId: args.entryId,
  });
  return {
    share: { paymentStatus: 'pendingAuthorization', paymentMode: 'authorize', paymentIntentId: pi.id },
    clientSecret: pi.client_secret ?? null,
    paymentMode: 'authorize',
  };
}

/** Ask Stripe whether the card form really went through. Null means it didn't. */
export async function checkPayment(s: Share): Promise<Partial<Share> | null> {
  if (s.paymentMode === 'setup' && s.setupIntentId) {
    const si = await retrieveSetupIntent(s.setupIntentId);
    if (si.status !== 'succeeded' || !si.payment_method) return null;
    return {
      paymentStatus: 'methodSaved',
      paymentMethodId: typeof si.payment_method === 'string' ? si.payment_method : si.payment_method.id,
    };
  }
  if (!s.paymentIntentId) return null;
  const pi = await retrievePaymentIntent(s.paymentIntentId);
  return pi.status === 'requires_capture' ? { paymentStatus: 'authorized' } : null;
}

/** Let go of every hold on an entry. Nothing was charged. */
export async function voidShares(entryId: string, e: PayableEntry) {
  if (!stripeEnabled()) return;
  for (const [, s] of sharesOf(e)) {
    if (!s.paymentIntentId || !['authorized', 'pendingAuthorization'].includes(s.paymentStatus)) continue;
    try {
      await voidIntent(s.paymentIntentId);
    } catch (err) {
      // The hold falls off on its own within days.
      console.error(`void failed for ${entryId}: ${(err as Error).message}`);
    }
  }
}

/**
 * Charge every share. If one card is declined the whole entry is off: partners
 * already charged get it back and the rest are let go. Throws `DeclinedShare`
 * naming whose card it was.
 */
export class DeclinedShare extends Error {
  constructor(
    public uid: string,
    cause: string,
  ) {
    super(cause);
  }
}

export async function captureShares(
  tournamentId: string,
  entryId: string,
  e: PayableEntry,
  perPlayer: { prizeCents: number; adminCents: number; chargeCents: number },
) {
  const ref = db.doc(`entries/${entryId}`);
  const list = sharesOf(e);
  // The holds are certain; saved cards can still be declined. Try those first
  // so a decline happens before a partner's hold is taken.
  const order = [...list].sort((a, b) => Number(a[1].paymentStatus === 'authorized') - Number(b[1].paymentStatus === 'authorized'));
  for (const [uid, s] of order) {
    if (s.paymentStatus === 'captured') continue; // retry-safe
    try {
      if (s.paymentStatus === 'authorized' && s.paymentIntentId) {
        await captureIntent(s.paymentIntentId, `capture-${keyFor(entryId, e, uid)}`);
      } else if (s.paymentStatus === 'methodSaved' && s.paymentMethodId) {
        const pi = await chargeSavedMethod({
          amountCents: perPlayer.chargeCents,
          customerId: (await getPrivate(uid)).stripeCustomerId as string,
          paymentMethodId: s.paymentMethodId,
          tournamentId,
          entryId: keyFor(entryId, e, uid),
        });
        s.paymentIntentId = pi.id;
      } else {
        throw new Error(`share is ${s.paymentStatus}`);
      }
    } catch (err) {
      await refundShares(entryId, e);
      await voidShares(entryId, e);
      throw new DeclinedShare(uid, (err as Error).message);
    }
    s.paymentStatus = 'captured';
    await ref.update(sharePatch(e, uid, { paymentStatus: 'captured', paymentIntentId: s.paymentIntentId ?? null }));
  }
  if (e.shares) {
    e.paymentStatus = 'captured';
    await ref.update({ paymentStatus: 'captured' });
  }
  // Only once every partner's money is in: a declined team never touches the ledger.
  for (const [uid, s] of list) {
    const row = { fromUserId: uid, toUserId: null, tournamentId, matchId: null, stripeRef: s.paymentIntentId ?? '' };
    const id = keyFor(entryId, e, uid);
    await writeLedger({ ...row, type: 'entryFee', amountCents: perPlayer.prizeCents, note: 'entry → prize fund' }, `entryfee_${id}`);
    await writeLedger({ ...row, type: 'adminFee', amountCents: perPlayer.adminCents, note: 'entry → administration' }, `adminfee_${id}`);
  }
}

/** Give back every captured share. Returns who got what back. `strict` stops on the first failure. */
export async function refundShares(entryId: string, e: PayableEntry, strict = false): Promise<{ uid: string; paymentIntentId: string }[]> {
  if (!stripeEnabled()) return [];
  const back: { uid: string; paymentIntentId: string }[] = [];
  for (const [uid, s] of sharesOf(e)) {
    if (s.paymentStatus !== 'captured' || !s.paymentIntentId) continue;
    try {
      await refundIntent(s.paymentIntentId, `refund-${keyFor(entryId, e, uid)}`);
      back.push({ uid, paymentIntentId: s.paymentIntentId });
    } catch (err) {
      if (strict) throw err;
      console.error(`refund failed for ${entryId}: ${(err as Error).message}`);
    }
  }
  return back;
}
