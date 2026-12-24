/**
 * Shared server helpers: app init, auth guards, derived stats, ledger writer.
 * Everything money- or bracket-touching runs here behind Auth; the Admin SDK
 * bypasses firestore.rules by design (§3), so these guards ARE the enforcement.
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

if (!getApps().length) initializeApp();
export const db = getFirestore();
export { FieldValue, Timestamp };

export function requireAuth(auth: { uid: string } | undefined): string {
  if (!auth?.uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  return auth.uid;
}

export interface UserDoc {
  marketId: string;
  displayName: string;
  age?: number; // legacy docs only — exact age now lives in private/data
  isAdult?: boolean;
  role: 'member' | 'organizer' | 'admin';
  organizerMarkets: string[];
  canCreatePaidEvents: boolean;
  status: 'active' | 'restricted' | 'banned';
  createdAt: Timestamp;
  handicap: {
    index: number;
    source: 'ghin' | 'thirdParty' | 'self';
    ghinNumber?: string | null;
    sourceUrl?: string | null;
    verifiedAt: Timestamp | null;
  };
  tourIndex?: number | null; // committee competition handicap (overrides at entry)
}

export async function getUser(uid: string): Promise<UserDoc> {
  const snap = await db.doc(`users/${uid}`).get();
  if (!snap.exists) throw new HttpsError('failed-precondition', 'Finish onboarding first.');
  return snap.data() as UserDoc;
}

/**
 * PII + billing live in users/{uid}/private/data (rules: owner-readable,
 * owner may write contact fields only) — the public users doc is readable by
 * every signed-in member, so phone numbers and Stripe ids must not sit on it.
 * Reads fall back to the legacy users-doc fields so accounts created before
 * the privacy split keep working.
 */
export interface PrivateData {
  phone: string;
  age: number | null;
  fcmTokens: string[];
  stripeCustomerId: string | null;
  stripeConnectId: string | null;
  connectOnboarded: boolean;
}

export async function getPrivate(uid: string): Promise<PrivateData> {
  const [priv, user] = await Promise.all([
    db.doc(`users/${uid}/private/data`).get(),
    db.doc(`users/${uid}`).get(),
  ]);
  const p = (priv.data() ?? {}) as Partial<PrivateData>;
  const u = (user.data() ?? {}) as Partial<PrivateData> & { age?: number };
  return {
    phone: p.phone ?? u.phone ?? '',
    age: p.age ?? u.age ?? null,
    fcmTokens: p.fcmTokens ?? u.fcmTokens ?? [],
    stripeCustomerId: p.stripeCustomerId ?? u.stripeCustomerId ?? null,
    stripeConnectId: p.stripeConnectId ?? u.stripeConnectId ?? null,
    connectOnboarded: p.connectOnboarded ?? u.connectOnboarded ?? false,
  };
}

export async function setPrivate(uid: string, patch: Partial<PrivateData>) {
  await db.doc(`users/${uid}/private/data`).set(patch, { merge: true });
}

/**
 * Chat privacy: threads/{threadId}.memberIds is what firestore.rules checks
 * before letting anyone read or post in a thread. Functions maintain it at
 * every membership change — a thread with no doc is readable by no one.
 */
export async function addThreadMembers(threadId: string, uids: string[]) {
  if (uids.length === 0) return;
  const ref = db.doc(`threads/${threadId}`);
  await ref.set({ memberIds: FieldValue.arrayUnion(...uids) }, { merge: true });
  if (!(await ref.get()).data()?.kind) {
    const label = await threadLabel(threadId);
    if (label) await ref.set(label, { merge: true });
  }
}

/**
 * A line in the chat for something that happened: who joined, the time that was
 * agreed. The news itself goes out as a notification, so this one is quiet.
 */
export async function postUpdate(threadId: string, by: string, byName: string, text: string) {
  await db.collection(`threads/${threadId}/messages`).add({
    authorId: by,
    authorName: byName,
    text,
    kind: 'update',
    createdAt: Timestamp.now(),
  });
}

/** What a group chat is about, so a player's list of messages can name it. */
export async function threadLabel(
  threadId: string,
): Promise<{ kind: 'round' | 'match' | 'event' | 'league'; title: string; link: string } | null> {
  const post = (await db.doc(`roundPosts/${threadId}`).get()).data() as
    | { title?: string | null; creatorName?: string | null; course?: { placeId?: string | null } }
    | undefined;
  if (post) {
    const placeId = post.course?.placeId;
    const course = placeId ? ((await db.doc(`courses/${placeId}`).get()).data() as { name?: string } | undefined)?.name : null;
    const whose = post.creatorName ? `${post.creatorName}’s round` : 'Round';
    return { kind: 'round', title: post.title || (course ? `${whose} at ${course}` : whose), link: `/post/${threadId}` };
  }
  const match = (await db.doc(`matches/${threadId}`).get()).data() as { tournamentId: string } | undefined;
  if (match) {
    const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { name?: string } | undefined;
    return { kind: 'match', title: t?.name ? `Your match in ${t.name}` : 'Your match', link: `/matches/${threadId}` };
  }
  const event = (await db.doc(`tournaments/${threadId}`).get()).data() as { name?: string } | undefined;
  if (event) return { kind: 'event', title: event.name ?? 'Event', link: `/tournaments/${threadId}` };
  const league = (await db.doc(`tourSeries/${threadId}`).get()).data() as { name?: string } | undefined;
  if (league) return { kind: 'league', title: league.name ?? 'League', link: '/tour' };
  return null;
}

export async function removeThreadMembers(threadId: string, uids: string[]) {
  if (uids.length === 0) return;
  await db
    .doc(`threads/${threadId}`)
    .set({ memberIds: FieldValue.arrayRemove(...uids) }, { merge: true });
}

export async function requireActive(uid: string): Promise<UserDoc> {
  const u = await getUser(uid);
  if (u.status === 'banned') throw new HttpsError('permission-denied', 'Account banned.');
  return u;
}

/** An organizer for `marketId`, or an admin (cross-market). */
export async function requireOrganizer(uid: string, marketId: string): Promise<UserDoc> {
  const u = await requireActive(uid);
  const ok = u.role === 'admin' || (u.role === 'organizer' && u.organizerMarkets.includes(marketId));
  if (!ok) throw new HttpsError('permission-denied', 'Organizer only.');
  return u;
}

/** Free events are promotions The Draw runs itself. Everyone else's events have a stake. */
export function requirePromoter(user: UserDoc) {
  if (user.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Free events are promotions run by The Draw. Set a stake to create this one.');
  }
}

/**
 * Derived stats (§4 — attendance, event count, etc. are NEVER stored). Computed
 * on demand from reputationEvents, competitive entries, and attested rounds.
 */
export async function deriveStats(uid: string, now: number) {
  const [reps, entries, rounds, user] = await Promise.all([
    db.collection('reputationEvents').where('userId', '==', uid).get(),
    db.collection('entries').where('userIds', 'array-contains', uid).get(),
    db.collection('rounds').where('userId', '==', uid).where('source', 'in', ['attested', 'tournament']).get(),
    getUser(uid),
  ]);
  const committed = reps.docs.filter((d) => d.data().type === 'committed').length;
  const played = reps.docs.filter((d) => d.data().type === 'played').length;
  const eventsCompleted = entries.docs.filter((d) => {
    const s = d.data().status;
    return s === 'eliminated' || s === 'active';
  }).length;
  return {
    eventsCompleted,
    attestedRounds: rounds.size,
    attendanceRate: committed === 0 ? 1 : played / committed,
    accountAgeDays: user.createdAt ? (now - user.createdAt.toMillis()) / 86_400_000 : 0,
    // Card details are collected inline at entry (Stripe Elements), so a
    // missing saved card is never a reason to block an entry.
    hasPaymentMethod: true,
  };
}

/** Append a ledger row. There is no balance field anywhere — this is the record. */
export async function writeLedger(row: {
  type: string;
  amountCents: number;
  fromUserId: string | null;
  toUserId: string | null;
  tournamentId: string | null;
  matchId: string | null;
  stripeRef: string;
  note: string;
  /** Times a transfer was turned down for uncleared funds; see settlePendingPayouts. */
  settleAttempt?: number;
}, id?: string) {
  if (!Number.isInteger(row.amountCents)) {
    throw new HttpsError('internal', 'Ledger amounts must be integer cents.');
  }
  // A deterministic id makes a retried step overwrite its own row instead of
  // double-booking it (completion payouts pass one).
  const doc = { ...row, timestamp: FieldValue.serverTimestamp() };
  if (id) await db.doc(`ledger/${id}`).set(doc);
  else await db.collection('ledger').add(doc);
}

/** Record a reputation event (~1yr expiry; old flakes shouldn't follow forever). */
export async function writeReputation(
  userId: string,
  type: string,
  matchId: string | null,
  now: number,
) {
  await db.collection('reputationEvents').add({
    userId,
    type,
    matchId,
    timestamp: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(now + 365 * 86_400_000),
  });
}

/**
 * Pick the default scorekeeper from a set of users: the one with the most rounds
 * PLAYED on the app (experience with the flow), ties broken by list order. Never
 * handicap — keeping score is a reliability job, not a skill one. Any player can
 * still override with one tap (claimScorekeeper).
 */
export async function mostPlayed(uids: string[]): Promise<string | null> {
  const list = uids.filter(Boolean);
  if (list.length === 0) return null;
  let best = list[0];
  let bestN = -1;
  for (const u of list) {
    const snap = await db
      .collection('reputationEvents')
      .where('userId', '==', u)
      .where('type', '==', 'played')
      .get();
    if (snap.size > bestN) {
      bestN = snap.size;
      best = u;
    }
  }
  return best;
}
