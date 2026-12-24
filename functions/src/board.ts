/**
 * Phase 1 — the board. Join/leave stay server-authoritative so slot counts and
 * blocks can't be forged past the security rules; report/block/delete route
 * moderation and honor the actual-deletion requirement (§5).
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { db, FieldValue, Timestamp, requireAuth, requireActive, getUser, addThreadMembers, removeThreadMembers, postUpdate } from './shared';
import { assertAccepted, assertOpenCourse, type Hosting } from './hosting';
import { notify } from './lib/notify';
import { MAX_INDEX_SPREAD } from './draw';

interface PostDoc {
  status: string;
  title: string | null;
  slotsTotal: number;
  slotsFilled: number;
  joinedUserIds: string[];
  /** Friends each joiner is bringing, who have no account in the round. */
  guests?: Record<string, number>;
  createdBy: string;
  creatorName?: string | null;
  creatorIndex?: number | null;
  handicapPref?: string;
  hosting: Hosting | null;
  timing: { mode: string; fixedTime: Timestamp | null };
  course: { placeId: string | null };
}

const whenText = (ms: number) =>
  new Date(ms).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'America/Chicago',
  });

/** "Saturday skins", or the tee time when the host gave it no title. */
const nameOf = (p: PostDoc) =>
  p.title || (p.timing.fixedTime ? `your ${whenText(p.timing.fixedTime.toMillis())} round` : 'your round');

const teedOff = (p: PostDoc) => !!p.timing.fixedTime && p.timing.fixedTime.toMillis() <= Date.now();

export async function assertNotBlocked(uid: string, hostId: string) {
  const [aBlocksB, bBlocksA] = await Promise.all([
    db.doc(`blocks/${uid}_${hostId}`).get(),
    db.doc(`blocks/${hostId}_${uid}`).get(),
  ]);
  if (aBlocksB.exists || bBlocksA.exists) {
    throw new HttpsError('permission-denied', 'You cannot join this round.');
  }
}

export const joinRound = onCall<{ postId: string; bringing?: number }>(async (req) => {
  const uid = requireAuth(req.auth);
  if (!req.data.postId) throw new HttpsError('invalid-argument', 'postId required.');
  const bringing = req.data.bringing ?? 0;
  if (![0, 1, 2].includes(bringing)) throw new HttpsError('invalid-argument', 'You can bring up to two friends.');
  await addToRound(uid, req.data.postId, false, bringing);
  return { status: 'joined' };
});

/** Put a player in a round. `byHost` when the host just said yes to them. */
export async function addToRound(uid: string, postId: string, byHost: boolean, bringing = 0) {
  const me = await requireActive(uid);
  const postRef = db.doc(`roundPosts/${postId}`);

  const post = (await postRef.get()).data() as PostDoc | undefined;
  if (!post) throw new HttpsError('not-found', 'Post not found.');
  await assertNotBlocked(uid, post.createdBy);
  if (!byHost) await assertAccepted('post', postId, post, uid);

  const joined = await db.runTransaction(async (tx) => {
    const snap = await tx.get(postRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Post not found.');
    const p = snap.data() as PostDoc;
    if (p.createdBy === uid) throw new HttpsError('failed-precondition', 'You own this post.');
    if (p.status === 'cancelled' || p.status === 'completed') {
      throw new HttpsError('failed-precondition', 'This round is closed.');
    }
    if (p.joinedUserIds.includes(uid)) return null;
    if (teedOff(p)) throw new HttpsError('failed-precondition', 'This round has already teed off.');
    // Someone the host asked in themselves doesn't have to match the range.
    const invite = (await tx.get(db.doc(`roundInvites/${postId}_${uid}`))).data() as { by: string } | undefined;
    if (
      p.handicapPref === 'similar' &&
      p.creatorIndex != null &&
      invite?.by !== p.createdBy &&
      Math.abs(me.handicap.index - p.creatorIndex) > MAX_INDEX_SPREAD
    ) {
      throw new HttpsError(
        'failed-precondition',
        `The host asked for players within ${MAX_INDEX_SPREAD} of their handicap.`,
      );
    }
    if (p.slotsFilled >= p.slotsTotal) throw new HttpsError('failed-precondition', 'This round is full.');
    const slotsFilled = p.slotsFilled + 1 + bringing;
    if (slotsFilled > p.slotsTotal) {
      const open = p.slotsTotal - p.slotsFilled;
      throw new HttpsError('failed-precondition', `Only ${open} ${open === 1 ? 'spot is' : 'spots are'} open.`);
    }
    tx.update(postRef, {
      joinedUserIds: FieldValue.arrayUnion(uid),
      ...(bringing ? { [`guests.${uid}`]: bringing } : {}),
      slotsFilled,
      status: slotsFilled >= p.slotsTotal ? 'full' : 'open',
    });
    return { ...p, slotsFilled };
  });
  await addThreadMembers(postId, [uid]); // chat rules check this membership
  const withFriends = bringing ? ` with ${bringing === 1 ? 'a friend' : 'two friends'}` : '';
  if (joined) await postUpdate(postId, uid, me.displayName, `${me.displayName} joined${withFriends}.`);
  if (joined && !byHost) {
    const left = joined.slotsTotal - joined.slotsFilled;
    await notify({
      userId: joined.createdBy,
      title: `${me.displayName} joined ${nameOf(joined)}${withFriends}`,
      body: left === 0 ? `Your group is full.${joined.timing.fixedTime ? '' : ' Work out the course and time together.'}` : `${left} ${left === 1 ? 'spot' : 'spots'} still open.`,
      link: `/post/${postId}`,
    });
  }
}

export const leaveRound = onCall<{ postId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const { postId } = req.data;
  const postRef = db.doc(`roundPosts/${postId}`);
  const left = await db.runTransaction(async (tx) => {
    const snap = await tx.get(postRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Post not found.');
    const p = snap.data() as PostDoc;
    if (!p.joinedUserIds.includes(uid)) return null;
    if (p.status === 'completed' || teedOff(p)) {
      throw new HttpsError('failed-precondition', 'This round has already teed off.');
    }
    const slotsFilled = Math.max(1, p.slotsFilled - 1 - (p.guests?.[uid] ?? 0));
    tx.update(postRef, {
      joinedUserIds: FieldValue.arrayRemove(uid),
      [`guests.${uid}`]: FieldValue.delete(),
      slotsFilled,
      status: p.status === 'full' ? 'open' : p.status,
    });
    return p;
  });
  await removeThreadMembers(postId, [uid]);
  if (left && left.status !== 'cancelled') {
    const me = await getUser(uid);
    await postUpdate(postId, uid, me.displayName, `${me.displayName} left.`);
    await notify({
      userId: left.createdBy,
      title: `${me.displayName} left ${nameOf(left)}`,
      body: 'Their spot is open on the board again.',
      deadlineCritical: !!left.timing.fixedTime && left.timing.fixedTime.toMillis() - Date.now() < 48 * 3_600_000,
      link: `/post/${postId}`,
    });
  }
  return { status: 'left' };
});

/** The host's own post, still upcoming. */
async function hostedPost(uid: string, postId: string) {
  const ref = db.doc(`roundPosts/${postId}`);
  const p = (await ref.get()).data() as PostDoc | undefined;
  if (!p) throw new HttpsError('not-found', 'Post not found.');
  if (p.createdBy !== uid) throw new HttpsError('permission-denied', 'Only the host can change this round.');
  if (!['open', 'full'].includes(p.status) || teedOff(p)) {
    throw new HttpsError('failed-precondition', 'This round is over, so it can’t be changed.');
  }
  return { ref, p };
}

/** Takes the round off the board and tells everyone in it. A weekly game stops repeating too. */
export const cancelRound = onCall<{ postId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const { ref, p } = await hostedPost(uid, req.data.postId);
  await ref.update({ status: 'cancelled' });
  await postUpdate(req.data.postId, uid, p.creatorName ?? 'The host', `${p.creatorName ?? 'The host'} cancelled the round.`);
  for (const u of p.joinedUserIds) {
    await notify({
      userId: u,
      title: 'Round cancelled',
      body: `${p.creatorName ?? 'The host'} cancelled ${p.title || (p.timing.fixedTime ? `the ${whenText(p.timing.fixedTime.toMillis())} round` : 'the round')}. If you paid the course, ask them about a refund.`,
      deadlineCritical: true,
      link: '/',
    });
  }
  return { ok: true };
});

export const editRound = onCall<{
  postId: string;
  title?: string | null;
  description?: string | null;
  teeTime?: number;
  placeId?: string | null;
  slotsTotal?: number;
  handicapPref?: 'any' | 'similar';
}>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const d = req.data;
  const { ref, p: post } = await hostedPost(uid, d.postId);
  await assertOpenCourse(d.placeId, post.hosting);
  const text = (s: string | null | undefined, max: number) => (s ? String(s).trim().slice(0, max) || null : null);
  if (d.teeTime !== undefined && (!Number.isFinite(d.teeTime) || d.teeTime <= Date.now())) {
    throw new HttpsError('invalid-argument', 'Pick a tee time in the future.');
  }
  const { before, changes } = await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data() as PostDoc;
    const out: Record<string, unknown> = {};
    const said: string[] = [];
    if (d.title !== undefined) out.title = text(d.title, 80);
    if (d.description !== undefined) out.description = text(d.description, 1000);
    if (d.handicapPref === 'any' || d.handicapPref === 'similar') out.handicapPref = d.handicapPref;
    if (d.teeTime !== undefined && d.teeTime !== p.timing.fixedTime?.toMillis()) {
      if (p.timing.mode !== 'fixed') {
        throw new HttpsError('failed-precondition', 'Use “Confirm the tee time” to set a time on this round.');
      }
      out['timing.fixedTime'] = Timestamp.fromMillis(d.teeTime);
      said.push(`The tee time is now ${whenText(d.teeTime)}.`);
    }
    if (d.placeId !== undefined && d.placeId !== p.course.placeId) {
      out['course.placeId'] = d.placeId;
      out['course.mode'] = d.placeId ? 'specific' : 'flexible';
      const course = d.placeId
        ? ((await tx.get(db.doc(`courses/${d.placeId}`))).data() as { name: string } | undefined)
        : undefined;
      said.push(course ? `The course is now ${course.name}.` : 'The course changed.');
    }
    if (d.slotsTotal !== undefined) {
      if (!Number.isInteger(d.slotsTotal) || d.slotsTotal < 2 || d.slotsTotal > 4) {
        throw new HttpsError('invalid-argument', 'A group is 2 to 4 players.');
      }
      if (d.slotsTotal < p.slotsFilled) {
        throw new HttpsError('failed-precondition', `${p.slotsFilled} players are already in.`);
      }
      out.slotsTotal = d.slotsTotal;
      out.status = p.slotsFilled >= d.slotsTotal ? 'full' : 'open';
    }
    if (Object.keys(out).length) tx.update(ref, out);
    return { before: p, changes: said };
  });
  if (changes.length) {
    await postUpdate(d.postId, uid, before.creatorName ?? 'The host', changes.join(' '));
    for (const u of before.joinedUserIds) {
      await notify({
        userId: u,
        title: 'Your round changed',
        body: `${changes.join(' ')} If that doesn’t work for you, you can leave the round.`,
        deadlineCritical: true,
        link: `/post/${d.postId}`,
      });
    }
  }
  return { ok: true };
});

export const submitReport = onCall<{
  targetType: 'user' | 'post' | 'match';
  targetId: string;
  reason: string;
  context?: string;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { targetType, targetId, reason, context } = req.data;
  if (!targetId || !reason) throw new HttpsError('invalid-argument', 'targetId and reason required.');
  const ref = await db.collection('reports').add({
    reportedBy: uid,
    targetType,
    targetId,
    marketId: user.marketId,
    reason: String(reason).slice(0, 1000),
    context: context ? String(context).slice(0, 2000) : null,
    createdAt: FieldValue.serverTimestamp(),
    status: 'open',
  });

  // Close the loop — the reporter hears that it landed, not just a toast that
  // vanishes on navigation.
  await notify({
    userId: uid,
    title: 'Report received',
    body: 'Thanks. An organizer will review this. You won’t be identified to the person you reported.',
    link: '/inbox',
  });

  // Report volume is a signal (§5): multiple INDEPENDENT open reports against
  // one target surface to the organizer proactively, not in a queue.
  const open = await db
    .collection('reports')
    .where('targetType', '==', targetType)
    .where('targetId', '==', targetId)
    .where('status', '==', 'open')
    .get();
  const reporters = new Set(open.docs.map((d) => (d.data() as { reportedBy: string }).reportedBy));
  if (reporters.size >= 2) {
    const market = (await db.doc(`markets/${user.marketId}`).get()).data() as
      | { organizerIds: string[] }
      | undefined;
    await Promise.all(
      (market?.organizerIds ?? []).map((orgId) =>
        notify({
          userId: orgId,
          title: `${reporters.size} reports against one ${targetType}`,
          body: 'Multiple independent reports on the same target. Worth a look now.',
          deadlineCritical: true,
          link: '/organizer',
        }),
      ),
    );
  }

  return { reportId: ref.id };
});

export const blockUser = onCall<{ blockedId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  const { blockedId } = req.data;
  if (!blockedId || blockedId === uid) throw new HttpsError('invalid-argument', 'Invalid target.');
  await db.doc(`blocks/${uid}_${blockedId}`).set({
    blockerId: uid,
    blockedId,
    createdAt: FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

export const unblockUser = onCall<{ blockedId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const { blockedId } = req.data;
  await db.doc(`blocks/${uid}_${blockedId}`).delete();
  return { ok: true };
});

export const deleteAccount = onCall<Record<string, never>>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await getUser(uid); // ensure exists
  // Deleting can't be an escape hatch from a ban/restriction — a sanctioned
  // account stays sanctioned. (Reputation events are keyed to the uid and are
  // deliberately NOT deleted below, so a forfeit history survives too.)
  if (me.status === 'banned' || me.status === 'restricted') {
    throw new HttpsError('failed-precondition', 'A restricted or banned account can’t be deleted. Contact an organizer.');
  }

  const posts = await db.collection('roundPosts').where('createdBy', '==', uid).get();
  const rounds = await db.collection('rounds').where('userId', '==', uid).get();
  const roundInvites = await Promise.all(['by', 'to'].map((k) => db.collection('roundInvites').where(k, '==', uid).get()));
  const blocks = await db.collection('blocks').where('blockerId', '==', uid).get();
  const ledgerFrom = await db.collection('ledger').where('fromUserId', '==', uid).get();
  const ledgerTo = await db.collection('ledger').where('toUserId', '==', uid).get();

  // Deleting anonymizes the ledger, which would orphan a prize not yet sent.
  if (ledgerTo.docs.some((d) => d.data().type === 'payout' && d.data().stripeRef === 'pending-onboarding')) {
    throw new HttpsError('failed-precondition', 'You have winnings waiting. Set up payouts and receive them before deleting your account.');
  }

  if ([...ledgerTo.docs, ...ledgerFrom.docs].some((d) => d.data().stripeRef === 'host-owed')) {
    throw new HttpsError('failed-precondition', 'An event prize is still unpaid. Settle it before deleting your account.');
  }

  const batch = db.batch();
  posts.forEach((d) => batch.update(d.ref, { status: 'cancelled' }));
  rounds.forEach((d) => batch.delete(d.ref));
  blocks.forEach((d) => batch.delete(d.ref));
  // Ledger rows are RETAINED (tax/1099) but anonymized in place (§5).
  ledgerFrom.forEach((d) => batch.update(d.ref, { fromUserId: null, note: 'anonymized' }));
  ledgerTo.forEach((d) => batch.update(d.ref, { toUserId: null, note: 'anonymized' }));
  const [fbBy, fbAbout, invites, invited] = await Promise.all([
    db.collection('playerFeedback').where('byUserId', '==', uid).get(),
    db.collection('playerFeedback').where('aboutUserId', '==', uid).get(),
    db.collection('partnerInvites').where('captainId', '==', uid).get(),
    db.collection('partnerInvites').where('invitedId', '==', uid).get(),
  ]);
  const asks = await Promise.all(
    ['userId', 'hostId'].map((k) => db.collection('joinRequests').where(k, '==', uid).get()),
  );
  [...fbBy.docs, ...fbAbout.docs, ...invites.docs, ...invited.docs, ...asks.flatMap((a) => a.docs)].forEach((d) => batch.delete(d.ref));
  batch.delete(db.doc(`playerTrust/${uid}`));
  batch.delete(db.doc(`handicapFlags/${uid}`));
  batch.delete(db.doc(`photos/${uid}`));
  for (const d of (await db.collection('bookingPhotos').where('by', '==', uid).get()).docs) batch.delete(d.ref);
  for (const s of roundInvites) for (const d of s.docs) batch.delete(d.ref);
  batch.delete(db.doc(`users/${uid}/private/data`)); // PII goes with the account
  batch.delete(db.doc(`users/${uid}/private/rough`));
  batch.delete(db.doc(`users/${uid}`));
  await batch.commit();

  await getAuth().deleteUser(uid);
  return { ok: true };
});
