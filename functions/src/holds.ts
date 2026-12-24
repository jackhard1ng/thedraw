/**
 * Holding a spot for a friend. Someone who's in an event keeps one more spot
 * for a friend and sends them a link; in a team event, inviting a partner keeps
 * the team's spot the same way.
 *
 * A held spot is one nobody else can use, so there are limits: one per player
 * per event and never renewed, two days at most, and no more than a quarter of
 * the field held at once. When it runs out, the next person can have it.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, Timestamp, requireAuth, requireActive } from './shared';
import { fillFromWaitlist } from './attendance';
import { liveHolds, spotsUsed, type Hold } from './lib/holds';
import { notify } from './lib/notify';

const HOLD_HOURS = 48;
/** Too short to be any use to the friend. */
const LEAST_HOURS = 2;
/** Attendance answers are due this long before the tee time, so held spots are too. */
const BEFORE_TEE_HOURS = 36;
const HOUR = 3_600_000;

interface EventDoc {
  name: string;
  status: string;
  entryIds: string[];
  maxEntries: number;
  isInstant?: boolean;
  hosting?: { hostMustApprove?: boolean } | null;
  registrationCloses: Timestamp;
  startsAt?: Timestamp;
  holds?: Hold[];
}

/** Keep a spot for `by`. Returns when it runs out, or says why it can't be kept. */
export async function placeHold(tournamentId: string, by: string, byName: string): Promise<{ until: number } | { why: string }> {
  const ref = db.doc(`tournaments/${tournamentId}`);
  return db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data() as EventDoc | undefined;
    const now = Date.now();
    if (!t || t.status !== 'open') return { why: 'Entries are closed.' };
    if (t.isInstant || t.hosting?.hostMustApprove) return { why: 'Spots can’t be held in this game. Send your friend the link.' };
    const had = (t.holds ?? []).find((h) => h.by === by);
    if (had) {
      const live = liveHolds(t, now).includes(had);
      return live ? { until: had.until.toMillis() } : { why: 'You already held a spot in this event. Your friend can still enter if there’s room.' };
    }
    if (spotsUsed(t, now) >= t.maxEntries) return { why: 'There’s no spot left to hold.' };
    if (liveHolds(t, now).length >= Math.max(1, Math.floor(t.maxEntries / 4))) {
      return { why: 'Too many spots are being held right now. Your friend can enter with the link.' };
    }
    const until = Math.min(
      now + HOLD_HOURS * HOUR,
      t.registrationCloses.toMillis(),
      t.startsAt ? t.startsAt.toMillis() - BEFORE_TEE_HOURS * HOUR : Infinity,
    );
    if (until < now + LEAST_HOURS * HOUR) return { why: 'It’s too close to the start to hold a spot. Your friend can enter with the link.' };
    tx.update(ref, { holds: FieldValue.arrayUnion({ by, byName, until: Timestamp.fromMillis(until) }) });
    return { until };
  });
}

/** Let go of a held spot early. It stays on the list, so it can't be taken out again. */
export async function dropHold(tournamentId: string, by: string) {
  const ref = db.doc(`tournaments/${tournamentId}`);
  return db.runTransaction(async (tx) => {
    const holds = ((await tx.get(ref)).data() as EventDoc | undefined)?.holds ?? [];
    if (!holds.some((h) => h.by === by && !h.over)) return false;
    tx.update(ref, { holds: holds.map((h) => (h.by === by ? { ...h, over: true } : h)) });
    return true;
  });
}

export const holdSpot = onCall<{ tournamentId: string; release?: boolean }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { tournamentId } = req.data;
  if (req.data.release) {
    if (await dropHold(tournamentId, uid)) await fillFromWaitlist(tournamentId);
    return { inviteId: null, until: null };
  }
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as { formatId: string } | undefined;
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  const f = (await db.doc(`formats/${t.formatId}`).get()).data() as { teamSize: number } | undefined;
  if ((f?.teamSize ?? 1) > 1) throw new HttpsError('failed-precondition', 'Invite your partner instead. That holds your team’s spot.');
  const mine = await db.collection('entries').where('tournamentId', '==', tournamentId).where('userIds', 'array-contains', uid).get();
  if (!mine.docs.some((d) => d.data().status === 'active')) throw new HttpsError('failed-precondition', 'Enter first, then hold a spot for a friend.');

  const held = await placeHold(tournamentId, uid, user.displayName);
  if ('why' in held) throw new HttpsError('failed-precondition', held.why);
  // Only the holder can list their own invites, so the link stays between them and their friend.
  const sent = await db.collection('partnerInvites').where('captainId', '==', uid).where('tournamentId', '==', tournamentId).get();
  const cur = sent.docs.find((d) => d.data().friend);
  if (cur) return { inviteId: cur.id, until: held.until };
  const ref = await db.collection('partnerInvites').add({
    friend: true,
    tournamentId,
    captainId: uid,
    captainName: user.displayName,
    teamName: null,
    partnerId: null,
    partnerName: null,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
  return { inviteId: ref.id, until: held.until };
});

/** Spots nobody came for go to the waitlist, and whoever held one hears about it. */
export async function holdSweep(now: number) {
  const open = await db.collection('tournaments').where('status', '==', 'open').get();
  for (const d of open.docs) {
    const t = d.data() as EventDoc;
    const ended = (t.holds ?? []).filter((h) => !h.over && h.until.toMillis() <= now);
    for (const h of ended) {
      if (!(await dropHold(d.id, h.by))) continue;
      await notify({
        userId: h.by,
        title: `Your held spot is open again: ${t.name}`,
        body: 'Your friend didn’t enter in time. They can still get in if there’s room.',
        link: `/tournaments/${d.id}`,
      });
    }
    if (ended.length) await fillFromWaitlist(d.id);
  }
}
