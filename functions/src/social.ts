/**
 * Spectating + member event requests (spec §5). Following turns a series of
 * one-offs into a season; event requests give members the feeling of making
 * their own game while keeping the organizer-run tournament structure (§7 Path B).
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { db, FieldValue, requireAuth, requireActive } from './shared';
import { isStake } from './engine/money';

export const followUser = onCall<{ targetId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await requireActive(uid);
  if (req.data.targetId === uid) throw new HttpsError('invalid-argument', 'Cannot follow yourself.');
  await db.doc(`follows/${uid}_${req.data.targetId}`).set({
    followerId: uid,
    targetId: req.data.targetId,
    createdAt: FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

export const unfollowUser = onCall<{ targetId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  await db.doc(`follows/${uid}_${req.data.targetId}`).delete();
  return { ok: true };
});

/** Every start of every word in a name, so "dor" finds Marcus Dorsey. */
export function nameSearchKeys(name: string): string[] {
  const full = name.trim().toLowerCase().replace(/\s+/g, ' ');
  const starts = [full, ...full.split(' ').slice(1)];
  const keys = new Set<string>();
  for (const s of starts) for (let n = 2; n <= Math.min(s.length, 20); n++) keys.add(s.slice(0, n));
  return [...keys];
}

/** Keeps users.searchKeys in step with the name. */
export const onUserNamed = onDocumentWritten('users/{uid}', async (event) => {
  const after = event.data?.after.data() as { displayName?: string; searchKeys?: string[] } | undefined;
  if (!after?.displayName) return;
  const keys = nameSearchKeys(after.displayName);
  if (JSON.stringify(after.searchKeys) === JSON.stringify(keys)) return;
  await event.data!.after.ref.update({ searchKeys: keys });
});

/**
 * Partner search, the missing half of team entry. Matches the start of a first
 * or last name in the caller's market, returning just what a picker needs: id,
 * name, index, verified badge. Auth-gated like every users read; never returns
 * contact data (none lives on the users doc).
 */
export const searchPlayers = onCall<{ query: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const q = String(req.data.query ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 20);
  if (q.length < 2) return { results: [] };

  const snap = await db
    .collection('users')
    .where('marketId', '==', user.marketId)
    .where('searchKeys', 'array-contains', q)
    .limit(20)
    .get();
  const results = snap.docs
    .filter((d) => d.id !== uid && d.data().status !== 'banned')
    .map((d) => {
      const u = d.data() as { displayName: string; handicap: { index: number; verifiedAt: unknown } };
      return { uid: d.id, displayName: u.displayName, index: u.handicap.index, verified: !!u.handicap.verifiedAt };
    })
    .sort((x, y) => x.displayName.localeCompare(y.displayName));
  return { results: results.slice(0, 8) };
});

export const requestEvent = onCall<{
  formatId: string;
  proposedEntryCents: number;
  proposedField: number;
  preferredCourses: string[];
  preferredDates: number[];
  note?: string;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const d = req.data;
  if (!isStake(d.proposedEntryCents)) {
    throw new HttpsError('invalid-argument', 'Pick one of the set stakes: $20, $50, $100 or $200 a player.');
  }
  const ref = await db.collection('eventRequests').add({
    requestedBy: uid,
    marketId: user.marketId,
    formatId: d.formatId,
    proposedEntryCents: d.proposedEntryCents,
    proposedField: d.proposedField,
    preferredCourses: d.preferredCourses ?? [],
    preferredDates: (d.preferredDates ?? []).map((ms) => new Date(ms)),
    note: d.note ? d.note.slice(0, 1000) : null,
    status: 'open',
    reviewedBy: null,
    createdAt: FieldValue.serverTimestamp(),
  });
  return { requestId: ref.id };
});
