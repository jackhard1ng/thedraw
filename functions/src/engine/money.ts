/**
 * Money — integer cents only, never a float (spec §3). Server copy of the same
 * math the client uses for display; the server is authoritative for anything
 * that moves money. Balances are always summed from the append-only ledger.
 */
export type Cents = number;

/** "$34", or "$22.50" when a tie leaves cents. */
export const dollars = (c: Cents) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;

/** Largest-remainder split so the shares sum EXACTLY to the pool — no lost penny. */
export function splitPurse(poolCents: Cents, shares: number[]): Cents[] {
  // Whole-dollar pots pay whole-dollar prizes.
  const unit = poolCents % 100 === 0 ? 100 : 1;
  const raw = shares.map((s) => (poolCents * s) / 100 / unit);
  const floored = raw.map((r) => Math.floor(r));
  let remainder = poolCents / unit - floored.reduce((a, b) => a + b, 0);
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
 * The fee per PLAYER: a base plus the event's percentage of their share of the
 * entry, rounded to a whole dollar, never over $20. At the standard 6%:
 *   one match (two sides):  $2 on $20, $4 on $50, $7 on $100
 *   three or more entries:  $3 on $20, $5 on $50, $8 on $100
 * A team entry pays it once per partner, since each winning partner is paid
 * separately and each payout has a cost.
 */
export const MATCH_BASE_FEE_CENTS = 100;
export const TOURNAMENT_BASE_FEE_CENTS = 200;
export const MAX_FEE_CENTS_PER_PLAYER = 2000;

/** "$X entry — $Y prize fund, $Z tournament administration" (§7.3). */
/** `maxEntries` decides match or tournament: it's published, so the fee can't move as the field fills. */
export function itemizeEntry(
  entryFeeCents: Cents,
  adminFeePercent: number,
  { teamSize, maxEntries }: { teamSize: number; maxEntries: number },
) {
  // The $20 cap is because running a $500 match is the same work as a $50 one.
  // A 0% event is genuinely free of fees.
  const base = maxEntries > 2 ? TOURNAMENT_BASE_FEE_CENTS : MATCH_BASE_FEE_CENTS;
  const perPlayer = Math.min(
    MAX_FEE_CENTS_PER_PLAYER,
    Math.round((base + ((entryFeeCents / teamSize) * adminFeePercent) / 100) / 100) * 100,
  );
  const adminCents =
    adminFeePercent > 0 && entryFeeCents > 0
      ? Math.min(entryFeeCents, perPlayer * teamSize)
      : 0;
  const prizeCents = entryFeeCents - adminCents;
  return { entryFeeCents, prizeCents, adminCents };
}
