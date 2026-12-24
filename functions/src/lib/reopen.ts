/** Scheduling fields for a match that lost its tee time: two more days, or the next weekly tee time. */
import { Timestamp } from '../shared';
import { roundSlot } from '../engine/roundslots';

export function reopenSlot(m: { scheduling: { defaultTime?: Timestamp | null } }, now: number) {
  const set = m.scheduling.defaultTime?.toMillis();
  if (!set) return { 'scheduling.deadline': Timestamp.fromMillis(now + 2 * 86_400_000) };
  const s = roundSlot(set, 2, now); // the week after the one that fell through
  return {
    'scheduling.deadline': Timestamp.fromMillis(s.deadline),
    'scheduling.defaultTime': Timestamp.fromMillis(s.defaultTime),
    'scheduling.playBy': Timestamp.fromMillis(s.playBy),
    deadlineReminderSent: false,
  };
}
