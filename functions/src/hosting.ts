/**
 * Private clubs. Public courses are open to every game and round. A private one
 * needs a member hosting: they bring the others as guests, say what the club
 * charges a guest, and approve each player before they're in.
 *
 * We take the host's word that they're a member. The club finds out at the bag
 * drop, and guests can report a host who isn't.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { db } from './shared';

export interface Hosting {
  isMemberHosted: boolean;
  hostMustApprove: boolean;
  guestFeeCents: number | null;
}
export interface HostingAsk {
  isMember: boolean;
  guestFeeCents: number | null;
}

const MAX_GUEST_FEE_CENTS = 100_000;

/** What to save on a game at this course: null at a public one, the host's terms at a private one. */
export function hostingFor(course: { name: string; accessType?: string }, ask: HostingAsk | null | undefined): Hosting | null {
  if (course.accessType !== 'private') return null;
  if (!ask?.isMember) {
    throw new HttpsError('failed-precondition', `${course.name} is a private club, so a member has to host.`);
  }
  const fee = ask.guestFeeCents;
  if (fee !== null && (!Number.isInteger(fee) || fee < 0 || fee > MAX_GUEST_FEE_CENTS)) {
    throw new HttpsError('invalid-argument', 'Enter the guest fee in whole dollars, up to $1,000.');
  }
  return { isMemberHosted: true, hostMustApprove: true, guestFeeCents: fee };
}

/** Moving a round that isn't member-hosted to a private club would skip the member and the approvals. */
export async function assertOpenCourse(placeId: string | null | undefined, hosting: Hosting | null) {
  if (!placeId || hosting?.isMemberHosted) return;
  const c = (await db.doc(`courses/${placeId}`).get()).data() as { name: string; accessType?: string } | undefined;
  if (c?.accessType === 'private') {
    throw new HttpsError('failed-precondition', `${c.name} is a private club. Post a new round there if you’re a member and want to host.`);
  }
}

export type RequestScope = 'post' | 'event';
export const requestId = (scope: RequestScope, id: string, uid: string) => `${scope}_${id}_${uid}`;

/** When the host picks who plays, only someone they've said yes to gets in. */
export async function assertAccepted(
  scope: RequestScope,
  id: string,
  target: { createdBy: string; hosting?: Hosting | null },
  uid: string,
) {
  if (!target.hosting?.hostMustApprove || target.createdBy === uid) return;
  const r = (await db.doc(`joinRequests/${requestId(scope, id, uid)}`).get()).data() as { status: string } | undefined;
  if (r?.status !== 'accepted') throw new HttpsError('failed-precondition', 'The host picks who plays here. Ask to join first.');
}
