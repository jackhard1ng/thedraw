/** A bracket's round dates, for showing before entry. Mirrors functions/src/engine/roundslots.ts. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const hourIn = (ms: number) =>
  Number(new Date(ms).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Chicago' }));

/** The set tee time of each round, one a week at the same clock time. */
export function roundDates(firstRoundAt: number, rounds: number): number[] {
  return Array.from({ length: rounds }, (_, i) => {
    const at = firstRoundAt + i * 7 * DAY;
    let drift = hourIn(firstRoundAt) - hourIn(at);
    if (drift > 12) drift -= 24;
    if (drift < -12) drift += 24;
    return at + drift * HOUR;
  });
}
