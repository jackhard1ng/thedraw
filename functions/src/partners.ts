/**
 * Bring a friend to a 2v2. The captain sends a link; the friend can open it
 * with no account, sees who invited them, signs up, and taps once to accept.
 *
 * In a tournament the invite holds the team's spot for up to two days (see
 * holds.ts). A free event enters the team the moment the friend accepts. On a paid one the captain pays their half first, then the
 * partner pays theirs (payMyShare in tournaments.ts).
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, getUser, requireAuth, requireActive } from './shared';
import { enterFor, entryProblems } from './tournaments';
import { placeHold } from './holds';
import { spotsUsed, type Hold } from './lib/holds';
import type { EligibilityRules } from './engine/eligibility';
import { notify } from './lib/notify';

interface Invite {
  tournamentId: string;
  captainId: string;
  captainName: string;
  teamName: string | null;
  partnerId: string | null;
  partnerName: string | null;
  status: 'open' | 'accepted';
  /** Set when the captain picked a player by name: only they can accept. */
  invitedId?: string | null;
}

async function openTeamEvent(tournamentId: string, captainId: string) {
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as
    | { name: string; status: string; formatId: string; entryFeeCents: number; entryIds: string[]; holds?: Hold[]; maxEntries: number; eligibility: EligibilityRules }
    | undefined;
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  if (t.status !== 'open') throw new HttpsError('failed-precondition', 'Registration is closed.');
  if (spotsUsed(t, Date.now(), captainId) >= t.maxEntries) throw new HttpsError('failed-precondition', 'The field filled up.');
  const f = (await db.doc(`formats/${t.formatId}`).get()).data() as { teamSize: number } | undefined;
  if ((f?.teamSize ?? 1) < 2) throw new HttpsError('failed-precondition', 'This event is for single players.');
  return t;
}

export const createPartnerInvite = onCall<{ tournamentId: string; teamName?: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { tournamentId } = req.data;
  const why = await entryProblems(uid, user, await openTeamEvent(tournamentId, uid));
  if (why.length > 0) throw new HttpsError('failed-precondition', why.join(' '));
  await placeHold(tournamentId, uid, user.displayName); // no hold is no reason not to invite
  const teamName = req.data.teamName?.trim().slice(0, 40) || null;

  // One live link per captain per event, so sharing twice sends the same link.
  const mine = await db
    .collection('partnerInvites')
    .where('captainId', '==', uid)
    .where('tournamentId', '==', tournamentId)
    .get();
  const live = mine.docs.find((d) => (d.data() as Invite).status === 'open' && !(d.data() as Invite).invitedId);
  if (live) {
    if (teamName) await live.ref.update({ teamName });
    return { inviteId: live.id };
  }
  const ref = await db.collection('partnerInvites').add({
    tournamentId,
    captainId: uid,
    captainName: user.displayName,
    teamName,
    partnerId: null,
    partnerName: null,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
  return { inviteId: ref.id };
});

/** Ask a player who already has an account to join a free team. They're entered when they accept. */
export async function askPartner(uid: string, tournamentId: string, partnerId: string, teamName?: string): Promise<string> {
  const user = await requireActive(uid);
  if (partnerId === uid) throw new HttpsError('invalid-argument', 'Pick a partner other than yourself.');
  const t = await openTeamEvent(tournamentId, uid);
  const partner = await getUser(partnerId);
  const [x, y] = await Promise.all([db.doc(`blocks/${uid}_${partnerId}`).get(), db.doc(`blocks/${partnerId}_${uid}`).get()]);
  if (x.exists || y.exists || partner.status === 'banned') throw new HttpsError('permission-denied', 'You can’t enter with this player.');
  // Say so now, before anyone is asked to join a team that can't enter.
  const mine = await entryProblems(uid, user, t);
  if (mine.length > 0) throw new HttpsError('failed-precondition', mine.join(' '));
  const theirs = await entryProblems(partnerId, partner, t);
  if (theirs.length > 0) throw new HttpsError('failed-precondition', `${partner.displayName} can’t enter yet. ${theirs.join(' ')}`);
  await placeHold(tournamentId, uid, user.displayName);
  // One doc per pair per event, so asking again doesn't pile up invites.
  const ref = db.doc(`partnerInvites/${tournamentId}_${uid}_${partnerId}`);
  const cur = (await ref.get()).data() as Invite | undefined;
  if (cur?.status === 'open') return ref.id;
  await ref.set({
    tournamentId,
    captainId: uid,
    captainName: user.displayName,
    teamName: teamName?.trim().slice(0, 40) || null,
    invitedId: partnerId,
    invitedName: partner.displayName,
    partnerId: null,
    partnerName: null,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
  await notify({
    userId: partnerId,
    title: `${user.displayName} wants you as a partner`,
    body: `They picked you for ${t.name}. You're both entered as soon as you accept.`,
    deadlineCritical: true,
    link: `/tournaments/${tournamentId}?invite=${ref.id}`,
  });
  return ref.id;
}

export const acceptPartnerInvite = onCall<{ inviteId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const ref = db.doc(`partnerInvites/${req.data.inviteId}`);
  const inv = (await ref.get()).data() as Invite | undefined;
  if (!inv || (inv as { friend?: boolean }).friend) throw new HttpsError('not-found', 'This invite link is no longer valid.');
  if (inv.captainId === uid) throw new HttpsError('failed-precondition', 'This is your own invite. Send it to your partner.');
  if (inv.invitedId && inv.invitedId !== uid) throw new HttpsError('permission-denied', 'This invite is for someone else.');
  const t = await openTeamEvent(inv.tournamentId, inv.captainId);
  const [x, y] = await Promise.all([
    db.doc(`blocks/${uid}_${inv.captainId}`).get(),
    db.doc(`blocks/${inv.captainId}_${uid}`).get(),
  ]);
  if (x.exists || y.exists) throw new HttpsError('permission-denied', 'You can’t join this team.');

  // First person to accept is the partner, even if two tap at once.
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as Invite;
    if (cur.status !== 'open') {
      throw new HttpsError('failed-precondition', cur.partnerId === uid ? 'You already accepted.' : 'Someone else already took this spot.');
    }
    tx.update(ref, { status: 'accepted', partnerId: uid, partnerName: user.displayName });
  });

  const free = t.entryFeeCents === 0;
  if (free) {
    try {
      await enterFor(inv.captainId, {
        tournamentId: inv.tournamentId,
        partnerId: uid,
        teamName: inv.teamName ?? undefined,
      });
    } catch (e) {
      await ref.update({ status: 'open', partnerId: null, partnerName: null });
      throw e;
    }
  }
  await notify({
    userId: inv.captainId,
    title: `${user.displayName} is your partner`,
    body: free
      ? `Your team is entered in ${t.name}.`
      : `Pay your half to hold your team's spot in ${t.name}. Then ${user.displayName} pays theirs.`,
    deadlineCritical: !free,
    link: `/tournaments/${inv.tournamentId}`,
  });
  return { entered: free };
});
