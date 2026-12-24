/**
 * A bracket's weekly tee time. Every round has a set time a week after the one
 * before, so a match always has somewhere to be: the two sides can agree on
 * another time that week, and if they don't, the set time stands.
 */
import { isDaylightTeeTime } from './scheduling';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The set time locks this long before it, so there's time to book the course. */
export const LOCK_BEFORE_MS = 2 * DAY;
/** The latest another time can be, which leaves room to pair up the next round. */
export const PLAY_BY_MS = 4 * DAY;
/** The draw has to be out this long before the first round. */
export const MIN_NOTICE_MS = 4 * DAY;

const centralHour = (ms: number) =>
  Number(new Date(ms).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Chicago' }));

/** The same clock time in Kansas City `weeks` later, through a clock change. */
export function weeksLater(ms: number, weeks: number): number {
  const at = ms + weeks * 7 * DAY;
  let drift = centralHour(ms) - centralHour(at);
  if (drift > 12) drift -= 24;
  if (drift < -12) drift += 24;
  return at + drift * HOUR;
}

export interface RoundSlot {
  defaultTime: number;
  /** Agree on another time before this, or the set time stands. */
  deadline: number;
  /** A time you agree on yourselves can't be later than this. */
  playBy: number;
}

/** This round's set time, pushed on a week at a time if it's too close to use. */
export function roundSlot(firstRoundAt: number, round: number, now: number): RoundSlot {
  let week = round - 1;
  while (weeksLater(firstRoundAt, week) - LOCK_BEFORE_MS < now + DAY) week += 1;
  const defaultTime = weeksLater(firstRoundAt, week);
  return { defaultTime, deadline: defaultTime - LOCK_BEFORE_MS, playBy: defaultTime + PLAY_BY_MS };
}

/** Why a first round can't start then, or null. */
export function badFirstRound(firstRoundAt: number, registrationCloses: number): string | null {
  if (!Number.isFinite(firstRoundAt)) return 'Pick the first round’s tee time.';
  if (firstRoundAt - registrationCloses < MIN_NOTICE_MS) return 'The first round has to be at least 4 days after entries close.';
  if (!isDaylightTeeTime(firstRoundAt)) return 'Pick a tee time between 5 AM and 8 PM.';
  return null;
}
