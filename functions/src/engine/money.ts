/**
 * Money — integer cents only, never a float (spec §3). Server copy of the same
 * math the client uses for display; the server is authoritative for anything
 * that moves money. Balances are always summed from the append-only ledger.
 */
export type Cents = number;

/** The stakes players can pick, per player. $200 is for verified handicaps only. */
export const STAKES_CENTS = [2000, 5000, 10000, 20000];
export const VERIFIED_STAKE_CENTS = 20000;
export const isStake = (entryFeeCents: Cents, teamSize = 1) => STAKES_CENTS.includes(entryFeeCents / teamSize);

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

/** `entryFeeCents` is the stake. The card is charged `chargeCents`: stake plus fee. */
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
  return { entryFeeCents, prizeCents: entryFeeCents, adminCents, chargeCents };
}
