/**
 * Showing up. Free events lose far more people than paid ones, so a hosted
 * event with a tee time asks everyone to confirm and gives unused spots away:
 *
 *   - 72 hours out: everyone is asked "still playing?". 48 hours out: one reminder.
 *   - 36 hours out: anyone who hasn't answered loses the spot.
 *   - Every spot that opens goes to the next person on the waitlist.
 *   - A no-show on the day sits out events with prize money for 60 days.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import {
  db,
  FieldValue,
  Timestamp,
  requireAuth,
  requireActive,
  requireOrganizer,
  removeThreadMembers,
  writeReputation,
} from './shared';
import { spotsUsed, type Hold } from './lib/holds';
import { enterFor } from './tournaments';
import { maybeCompleteTournament } from './completion';
import { notify } from './lib/notify';

const HOUR = 3_600_000;
const ASK_H = 72;
const REMIND_H = 48;
const RELEASE_H = 36;
/** Nobody loses a spot without having had this long to answer. */
const MIN_NOTICE_H = 12;

interface EventDoc {
  name: string;
  marketId: string;
  status: string;
  formatId: string;
  entryFeeCents: number;
  entryIds: string[];
  maxEntries: number;
  waitlist?: string[];
  holds?: Hold[];
  confirmRequired?: boolean;
  startsAt?: Timestamp;
}
interface EntryDoc {
  tournamentId: string;
  userIds: string[];
  status: string;
  confirmed?: boolean;
  askedAt?: Timestamp;
  reminded?: boolean;
  noShow?: boolean;
}

export const confirmAttendance = onCall<{ entryId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`entries/${req.data.entryId}`);
  const e = (await ref.get()).data() as EntryDoc | undefined;
  if (!e || !e.userIds.includes(uid)) throw new HttpsError('permission-denied', 'Not your entry.');
  if (e.status !== 'active') throw new HttpsError('failed-precondition', 'This spot was already released.');
  await ref.update({ confirmed: true });
  return { ok: true };
});

export const joinWaitlist = onCall<{ tournamentId: string; leave?: boolean }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const ref = db.doc(`tournaments/${req.data.tournamentId}`);
  if (req.data.leave) {
    await ref.update({ waitlist: FieldValue.arrayRemove(uid) });
    return { ok: true };
  }
  const t = (await ref.get()).data() as EventDoc | undefined;
  if (!t || t.status !== 'open') throw new HttpsError('failed-precondition', 'Registration is closed.');
  if (t.entryFeeCents > 0) throw new HttpsError('failed-precondition', 'Paid events don’t have a waitlist.');
  const f = (await db.doc(`formats/${t.formatId}`).get()).data() as { teamSize: number } | undefined;
  if ((f?.teamSize ?? 1) > 1) throw new HttpsError('failed-precondition', 'Team events don’t have a waitlist.');
  if (spotsUsed(t, Date.now()) < t.maxEntries) throw new HttpsError('failed-precondition', 'There’s a spot open. Enter now.');
  await ref.update({ waitlist: FieldValue.arrayUnion(uid) });
  return { ok: true };
});

/** Fill open spots from the waitlist, first come first served. */
export async function fillFromWaitlist(tournamentId: string) {
  const ref = db.doc(`tournaments/${tournamentId}`);
  for (let guard = 0; guard < 200; guard++) {
    const t = (await ref.get()).data() as EventDoc | undefined;
    const next = t?.waitlist?.[0];
    if (!t || !next || t.status !== 'open' || spotsUsed(t, Date.now()) >= t.maxEntries) return;
    await ref.update({ waitlist: FieldValue.arrayRemove(next) });
    try {
      await enterFor(next, { tournamentId });
    } catch (e) {
      console.error(`waitlist: could not enter ${next}: ${(e as Error).message}`);
      continue;
    }
    await notify({
      userId: next,
      title: `You’re in: ${t.name}`,
      body: 'A spot opened and it’s yours. If you can’t make it, withdraw now so the next person can play.',
      deadlineCritical: true,
      link: `/tournaments/${tournamentId}`,
    });
  }
}

export async function attendanceSweep(now: number) {
  const open = await db.collection('tournaments').where('status', '==', 'open').where('confirmRequired', '==', true).get();
  for (const d of open.docs) {
    const t = d.data() as EventDoc;
    const left = ((t.startsAt?.toMillis() ?? Infinity) - now) / HOUR;
    if (left > ASK_H || left < 0) continue;
    const link = `/tournaments/${d.id}`;
    const entries = await db.collection('entries').where('tournamentId', '==', d.id).where('status', '==', 'active').get();
    for (const s of entries.docs) {
      const e = s.data() as EntryDoc;
      if (e.confirmed) continue;
      const tell = (title: string, body: string) =>
        Promise.all(e.userIds.map((userId) => notify({ userId, title, body, deadlineCritical: true, link })));
      if (!e.askedAt) {
        await tell(`Still playing? ${t.name}`, 'Tap to confirm your spot. If you don’t, it goes to someone on the waitlist.');
        await s.ref.update({ askedAt: Timestamp.fromMillis(now) });
      } else if (left <= RELEASE_H && now - e.askedAt.toMillis() >= MIN_NOTICE_H * HOUR) {
        // Re-check at write time: they may have confirmed a second ago.
        const gone = await db.runTransaction(async (tx) => {
          const cur = (await tx.get(s.ref)).data() as EntryDoc;
          if (cur.confirmed || cur.status !== 'active') return false;
          tx.update(s.ref, { status: 'withdrawn', withdrawnReason: 'notConfirmed' });
          tx.update(d.ref, { entryIds: FieldValue.arrayRemove(s.id) });
          return true;
        });
        if (!gone) continue;
        await removeThreadMembers(d.id, e.userIds);
        await tell(`Your spot was released: ${t.name}`, 'You didn’t confirm in time, so it went back to the field. You can enter again if there’s room.');
      } else if (left <= REMIND_H && !e.reminded) {
        await tell(`Last call: ${t.name}`, 'Confirm you’re playing or your spot goes to someone else.');
        await s.ref.update({ reminded: true });
      }
    }
    await fillFromWaitlist(d.id);
  }
}

/** The host marks who didn't turn up. Stroke play only: a match has its own forfeit ruling. */
export const markNoShow = onCall<{ entryId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`entries/${req.data.entryId}`);
  const e = (await ref.get()).data() as EntryDoc | undefined;
  if (!e) throw new HttpsError('not-found', 'Entry not found.');
  const t = (await db.doc(`tournaments/${e.tournamentId}`).get()).data() as EventDoc;
  await requireOrganizer(uid, t.marketId);
  if (t.status !== 'inProgress') throw new HttpsError('failed-precondition', 'You can mark no-shows once the event is underway.');
  if (t.startsAt && t.startsAt.toMillis() > Date.now()) throw new HttpsError('failed-precondition', 'It hasn’t started yet.');
  const cards = await db.collection('scorecards').where('entryId', '==', req.data.entryId).get();
  if (cards.empty) throw new HttpsError('failed-precondition', 'For a match, rule a forfeit under Verify / rule.');
  if (cards.docs.some((c) => c.data().status !== 'awaitingResult' || (c.data().holes ?? []).some((h: number) => h > 0))) {
    throw new HttpsError('failed-precondition', 'This player already has a score.');
  }
  const first = await db.runTransaction(async (tx) => {
    if (((await tx.get(ref)).data() as EntryDoc).noShow) return false;
    tx.update(ref, { noShow: true });
    cards.docs.forEach((c) => tx.update(c.ref, { status: 'dnf' }));
    return true;
  });
  if (!first) return { ok: true };
  for (const u of e.userIds) {
    // Counts against how often they show up, like a missed match does.
    await writeReputation(u, 'committed', null, Date.now());
    await writeReputation(u, 'noShow', null, Date.now());
    await notify({
      userId: u,
      title: `Marked as a no-show: ${t.name}`,
      body: 'You can’t enter events with prize money for 60 days. If this is a mistake, message the host in the event chat.',
      link: `/tournaments/${e.tournamentId}`,
    });
  }
  await maybeCompleteTournament(e.tournamentId);
  return { ok: true };
});
