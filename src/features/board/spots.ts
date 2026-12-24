import { toDate } from '@/lib/format';
import type { PostWithId } from './useRoundPosts';

export interface Spot {
  /** Null while nobody has it. */
  name: string | null;
  index: number | null;
}

/**
 * A round as its spots, in order: the poster, whoever else is in, then the open
 * ones. Only the poster's name is on a post, so other players show as "Taken"
 * to anyone browsing.
 */
export function spotsOf(p: PostWithId, uid?: string): Spot[] {
  const mine = !!uid && p.createdBy === uid;
  const joined = !!uid && p.joinedUserIds.includes(uid);
  return Array.from({ length: p.slotsTotal }, (_, i) => {
    if (i >= p.slotsFilled) return { name: null, index: null };
    if (i === 0) return { name: mine ? 'You' : p.creatorName || 'Taken', index: mine ? null : (p.creatorIndex ?? null) };
    return { name: i === 1 && joined ? 'You' : 'Taken', index: null };
  });
}

const fmt = (d: Date, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'America/Chicago' }).format(d);
const clock = (d: Date) => fmt(d, { hour: 'numeric', minute: '2-digit' }).split(/\s/);
const day = (d: Date) => fmt(d, { weekday: 'short', month: 'short', day: 'numeric' });

/** The big time and the day under it: "9:20" and "AM, Sat, Jan 2". */
export function whenOf(p: PostWithId): { big: string; small: string } {
  const { mode, fixedTime, windowStart, flexibleDays } = p.timing;
  const at = toDate(mode === 'fixed' ? fixedTime : mode === 'window' ? windowStart : null);
  if (at) {
    const [time, half] = clock(at);
    return { big: time, small: mode === 'window' ? `${half} or later, ${day(at)}` : `${half}, ${day(at)}` };
  }
  if (flexibleDays?.length) {
    const names = flexibleDays.map((d) => d[0].toUpperCase() + d.slice(1, 3));
    return { big: names[0], small: names.length > 1 ? `or ${names.slice(1).join(', ')}` : 'Any time' };
  }
  return { big: 'Any', small: 'Pick a day together' };
}
