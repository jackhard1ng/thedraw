import { toDate } from '@/lib/format';
import { giveText, wantedTime } from '@/lib/roundWhen';
import type { User } from '@/types/models';
import type { PostWithId } from './useRoundPosts';

export interface Spot {
  /** Null while nobody has it. */
  name: string | null;
  /** Whose profile it opens. */
  uid?: string | null;
  index: number | null;
}

/**
 * A round as its spots, in order: the poster, whoever else is in, then the open
 * ones. Only the poster's name is on a post. Members look the others up, and
 * visitors see "Taken".
 */
export function spotsOf(p: PostWithId, uid?: string, users: Record<string, User> = {}): Spot[] {
  const first = (name: string) => name.split(' ')[0];
  const friends = (n: number, of: string | null): Spot[] =>
    Array.from({ length: Math.max(0, n) }, () => ({ name: of === 'You' ? 'Your friend' : of ? `${first(of)}’s friend` : 'Taken', index: null }));
  const mine = !!uid && p.createdBy === uid;
  const host = mine ? 'You' : (p.creatorName ?? null);
  const { hostFriends } = friendsIn(p);
  // Everyone stands next to the friends they brought, so a 2v2 reads as two pairs.
  const taken: Spot[] = [
    { uid: p.createdBy, name: host ?? 'Taken', index: mine ? null : (p.creatorIndex ?? null) },
    ...friends(hostFriends, host),
    ...p.joinedUserIds.flatMap((who): Spot[] => {
      const them = users[who];
      const name = who === uid ? 'You' : (them?.displayName ?? null);
      return [
        { uid: name ? who : null, name: name ?? 'Taken', index: who === uid ? null : (them?.handicap?.index ?? null) },
        ...friends(p.guests?.[who] ?? 0, name),
      ];
    }),
  ];
  return Array.from({ length: p.slotsTotal }, (_, i) => taken[i] ?? { name: null, index: null });
}

/** How many friends came with the poster, and how many with the players who joined. */
export function friendsIn(p: PostWithId) {
  const guests = Object.values(p.guests ?? {}).reduce((a, b) => a + b, 0);
  return { guests, hostFriends: Math.max(0, p.slotsFilled - 1 - p.joinedUserIds.length - guests) };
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
    const give = p.booking !== 'booked' && p.timing.giveMinutes ? ` ± ${giveText(p.timing.giveMinutes)}` : '';
    return { big: time, small: mode === 'window' ? `${half} or later, ${day(at)}` : `${half}${give}, ${day(at)}` };
  }
  if (flexibleDays?.length) {
    const names = flexibleDays.map((d) => d[0].toUpperCase() + d.slice(1, 3));
    return { big: names[0], small: [names.length > 1 && `or ${names.slice(1).join(', ')}`, wantedTime(p.timing) ?? 'any time'].filter(Boolean).join(', ') };
  }
  return { big: 'Any', small: 'Pick a day together' };
}
