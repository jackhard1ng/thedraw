/**
 * Money — spec §3 hard rules.
 *
 *   - All money is integer CENTS. Never a float. Never parseFloat on a currency.
 *   - All movements are ledger rows. There is no mutable balance field.
 *
 * These helpers are the only sanctioned way to move between a user-entered
 * dollar string and the integer cents that live in Firestore.
 */
import type { Cents, LedgerRow } from '@/types/models';

/** The only stakes there are, per player. Mirrors functions/src/engine/money.ts. */
export const STAKES_CENTS = [2000, 5000, 10000, 20000];
/** The top stake needs a verified GHIN handicap. */
export const VERIFIED_STAKE_CENTS = 20000;

/** From the USGA's amateur status rules, checked December 2026. */
export const AMATEUR_NOTE =
  'Keeping amateur status? The USGA lets amateurs take prize money only up to $1,000, and only in games with no strokes and no lowest handicap to get in. Check its rules before you play for money.';

/** Parse a user-typed dollar amount ("25", "25.50", "$25") into integer cents. */
export function dollarsToCents(input: string | number): Cents {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('non-finite dollar amount');
    return Math.round(input * 100);
  }
  const cleaned = input.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) {
    throw new Error(`invalid dollar amount: ${input}`);
  }
  const [whole, frac = ''] = cleaned.split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return cents;
}

/** Render integer cents for display: 3400 -> "$34", 2250 -> "$22.50". */
export function formatCents(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const cents2 = abs % 100 ? `.${String(abs % 100).padStart(2, '0')}` : '';
  return `${sign}$${Math.floor(abs / 100)}${cents2}`;
}

/**
 * Split a purse across a payout table, integer-cents safe. The largest-remainder
 * method keeps the sum exactly equal to the pool — no penny is invented or lost.
 */
export function splitPurse(
  poolCents: Cents,
  shares: number[], // sharePercent values, expected to sum to 100
): Cents[] {
  // Whole-dollar pots pay whole-dollar prizes.
  const unit = poolCents % 100 === 0 ? 100 : 1;
  const raw = shares.map((s) => (poolCents * s) / 100 / unit);
  const floored = raw.map((r) => Math.floor(r));
  let remainder = poolCents / unit - floored.reduce((a, b) => a + b, 0);
  // hand out leftover pennies to the largest fractional parts, biggest first
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floored];
  for (const { i } of order) {
    if (remainder <= 0) break;
    out[i] += 1;
    remainder -= 1;
  }
  return out.map((n) => n * unit);
}

/**
 * The fee per PLAYER, added on top of the stake so the whole stake goes to the
 * prizes: a base plus the event's percentage of their stake, rounded to a whole
 * dollar, never under $3 or over $20. At the standard 6%:
 *   one match (two sides):  $3 on $20, $4 on $50, $7 on $100
 *   three or more entries:  $4 on $20, $6 on $50, $9 on $100
 * The $3 floor keeps a $20 match above what Stripe charges to run it.
 * A team entry pays the fee once per partner, since each winning partner is
 * paid separately and each payout has a cost.
 */
export const MATCH_BASE_FEE_CENTS = 100;
export const TOURNAMENT_BASE_FEE_CENTS = 300;
export const MIN_FEE_CENTS_PER_PLAYER = 300;
export const MAX_FEE_CENTS_PER_PLAYER = 2000;

/**
 * The admin-fee itemization required by §7.3 — always disclosed at the point of
 * payment. `entryFeeCents` is the stake; the card is charged `chargeCents`.
 */
/** `maxEntries` decides match or tournament: it's published, so the fee can't move as the field fills. */
export function itemizeEntry(
  entryFeeCents: Cents,
  adminFeePercent: number,
  { teamSize, maxEntries }: { teamSize: number; maxEntries: number },
) {
  // The $20 cap is because running a $500 match is the same work as a $50 one.
  // A 0% event is genuinely free of fees.
  const base = maxEntries > 2 ? TOURNAMENT_BASE_FEE_CENTS : MATCH_BASE_FEE_CENTS;
  const rounded =
    Math.round((base + ((entryFeeCents / teamSize) * adminFeePercent) / 100) / 100) * 100;
  const perPlayer = Math.min(
    MAX_FEE_CENTS_PER_PLAYER,
    Math.max(MIN_FEE_CENTS_PER_PLAYER, rounded),
  );
  const adminCents = adminFeePercent > 0 && entryFeeCents > 0 ? perPlayer * teamSize : 0;
  const chargeCents = entryFeeCents + adminCents;
  return {
    entryFeeCents,
    prizeCents: entryFeeCents,
    adminCents,
    chargeCents,
    line: `${formatCents(chargeCents)} to enter: ${formatCents(
      entryFeeCents,
    )} to the prizes, ${formatCents(adminCents)} fee`,
  };
}

/** Sum ledger rows for a user — this is how a "balance" is ever computed (§3). */
export function balanceForUser(rows: LedgerRow[], userId: string): Cents {
  return rows.reduce((acc, r) => {
    if (r.toUserId === userId) return acc + r.amountCents;
    if (r.fromUserId === userId) return acc - r.amountCents;
    return acc;
  }, 0);
}
