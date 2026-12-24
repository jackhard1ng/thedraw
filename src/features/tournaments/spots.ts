import type { Tournament } from '@/types/models';

/** Spots being kept for someone's friend right now. */
export const heldSpots = (t: Pick<Tournament, 'holds'>) =>
  (t.holds ?? []).filter((h) => !h.over && h.until.toMillis() > Date.now());

/** Entered or held, so nobody else can take them. */
export const spotsTaken = (t: Pick<Tournament, 'holds' | 'entryIds'>) => (t.entryIds?.length ?? 0) + heldSpots(t).length;
