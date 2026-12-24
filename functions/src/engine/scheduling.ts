/**
 * Scheduling + forfeit machinery (spec §5) — fully deterministic (§P1). Every
 * rule produces an outcome when both parties do nothing; no admin decides.
 *
 *   1. Match posts → both captains have 48h to submit 3+ available dates.
 *   2. Failure to submit = automatic forfeit.
 *      Two dates match when their times are within an hour of each other.
 *   3. Both submitted, no overlap → one self-serve extension each (+3 days).
 *   4. Both extensions used, still no overlap → escalate to organizer (rare).
 *
 * These are pure helpers; the scheduled Cloud Function applies them at deadline.
 */
export const AVAILABILITY_WINDOW_HOURS = 48;
export const EXTENSION_DAYS = 3;
/** A score typed in after the round: the other side gets a day to look at it. */
export const RESULT_CONFIRM_HOURS = 24;
/** A match scored hole by hole in the app, where both sides watched it happen. */
export const LIVE_CONFIRM_HOURS = 2;
export const MIN_DATES = 3;
/** Two offered times this close together count as the same tee time. */
export const OVERLAP_MS = 60 * 60_000;
/** Groups get sent off early; scoring opens a little before the tee time. */
export const EARLY_START_MS = 30 * 60_000;

/** First and last tee times a course would sell, on the hour, Central. */
export const FIRST_TEE_HOUR = 5;
export const LAST_TEE_HOUR = 20;

export function isDaylightTeeTime(ms: number): boolean {
  const hour = Number(
    new Date(ms).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Chicago' }),
  );
  return hour >= FIRST_TEE_HOUR && hour < LAST_TEE_HOUR;
}

/** The earliest upcoming time that works for both lists, or null. */
export function findOverlap(a: number[], b: number[], now = Date.now()): number | null {
  const both = a
    .flatMap((x) => b.filter((y) => Math.abs(x - y) <= OVERLAP_MS).map((y) => Math.max(x, y)))
    .filter((t) => t > now);
  return both.length ? Math.min(...both) : null;
}

export interface AvailabilityEntry {
  entryId: string;
  dates: number[];
}

export type SchedulingOutcome =
  | { kind: 'scheduleReady'; at: number }
  | { kind: 'forfeit'; forfeitedEntryId: string; advancingEntryId: string; reason: string }
  | { kind: 'doubleNonResponse'; advancingEntryId: string; reason: string }
  | { kind: 'noOverlap' }; // needs an extension or escalation, no auto-forfeit

/**
 * Resolve a match at its scheduling deadline. `higherSeedEntryId` is the better
 * seed, used as the deterministic tiebreak when neither side responded.
 */
export function resolveAtDeadline(
  entryIds: [string, string],
  log: AvailabilityEntry[],
  higherSeedEntryId: string,
  now = Date.now(),
  /** The round's set tee time. With one, nobody forfeits for staying quiet. */
  defaultTime: number | null = null,
): SchedulingOutcome {
  const [a, b] = entryIds;
  if (defaultTime != null) {
    const datesOf = (id: string) => log.find((l) => l.entryId === id)?.dates ?? [];
    return { kind: 'scheduleReady', at: findOverlap(datesOf(a), datesOf(b), now) ?? defaultTime };
  }
  const subA = log.find((l) => l.entryId === a && l.dates.length >= MIN_DATES);
  const subB = log.find((l) => l.entryId === b && l.dates.length >= MIN_DATES);

  if (subA && subB) {
    const overlap = findOverlap(subA.dates, subB.dates, now);
    return overlap != null ? { kind: 'scheduleReady', at: overlap } : { kind: 'noOverlap' };
  }
  if (subA && !subB) {
    return { kind: 'forfeit', forfeitedEntryId: b, advancingEntryId: a, reason: 'No availability submitted.' };
  }
  if (!subA && subB) {
    return { kind: 'forfeit', forfeitedEntryId: a, advancingEntryId: b, reason: 'No availability submitted.' };
  }
  // Neither responded → deterministic walkover to the higher seed.
  return {
    kind: 'doubleNonResponse',
    advancingEntryId: higherSeedEntryId,
    reason: 'Neither side submitted availability; higher seed advances.',
  };
}
