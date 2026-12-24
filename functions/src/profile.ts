/**
 * Keeping your own index current. GHIN revises twice a month, and until now an
 * index was frozen at onboarding — the card a stranger reads went stale.
 *
 * The rule that keeps this honest:
 *   - RAISING the index (gaining strokes) on a verified handicap drops the badge
 *     back to "pending" and files a re-verification request for the organizer.
 *   - LOWERING it (giving strokes) keeps the badge — nobody sandbags by getting
 *     better.
 * Entries already made keep the index frozen at entry, and an organizer's Tour
 * Index still overrides at the next entry. Source and GHIN number are kept.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, requireAuth, requireActive } from './shared';
import { MAX_SCORES, MIN_SCORES, roughHandicap, type RatedScore } from './engine/roughhandicap';

export const updateMyIndex = onCall<{ index: number }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const next = req.data.index;
  if (typeof next !== 'number' || !Number.isFinite(next) || next < -10 || next > 54) {
    throw new HttpsError('invalid-argument', 'Enter an index between +10 and 54.');
  }
  const index = Math.round(next * 10) / 10;
  const prev = user.handicap.index;
  const reverify = !!user.handicap.verifiedAt && index > prev;

  await db.doc(`users/${uid}`).update({
    'handicap.index': index,
    'handicap.rough': null, // they typed this one themselves
    'handicap.updatedAt': FieldValue.serverTimestamp(),
    ...(reverify ? { 'handicap.verifiedAt': null, 'handicap.verifiedBy': null } : {}),
  });

  if (reverify) {
    const open = await db
      .collection('verificationRequests')
      .where('userId', '==', uid)
      .where('status', '==', 'open')
      .limit(1)
      .get();
    if (open.empty) {
      await db.collection('verificationRequests').add({
        userId: uid,
        marketId: user.marketId,
        displayName: user.displayName,
        ghinNumber: user.handicap.ghinNumber ?? null,
        sourceUrl: user.handicap.sourceUrl ?? null,
        note: `Index raised ${prev.toFixed(1)} → ${index.toFixed(1)}. Re-verify.`,
        status: 'open',
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  }
  return { ok: true, index, reverify };
});

/**
 * Say where your handicap comes from after sign-up. Any change clears the badge,
 * because an organizer checked the old record and not this one.
 */
export const setHandicapSource = onCall<{
  source: 'ghin' | 'thirdParty' | 'self';
  ghinNumber?: string;
  sourceUrl?: string;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { source } = req.data;
  if (!['ghin', 'thirdParty', 'self'].includes(source)) {
    throw new HttpsError('invalid-argument', 'Pick where your handicap is from.');
  }
  const ghinNumber = source === 'ghin' ? String(req.data.ghinNumber ?? '').replace(/\D/g, '') : null;
  if (ghinNumber !== null && (ghinNumber.length < 5 || ghinNumber.length > 11)) {
    throw new HttpsError('invalid-argument', 'That doesn’t look like a GHIN number. It’s the number on your GHIN app or card.');
  }
  const sourceUrl = source === 'thirdParty' ? String(req.data.sourceUrl ?? '').trim().slice(0, 300) : null;
  if (sourceUrl !== null && !/^https:\/\/\S+\.\S+/.test(sourceUrl)) {
    throw new HttpsError('invalid-argument', 'Paste a link that starts with https://');
  }
  const cur = user.handicap;
  if (cur.source === source && (cur.ghinNumber ?? null) === ghinNumber && (cur.sourceUrl ?? null) === sourceUrl) {
    return { ok: true };
  }
  await db.doc(`users/${uid}`).update({
    'handicap.source': source,
    'handicap.rough': null,
    'handicap.ghinNumber': ghinNumber,
    'handicap.sourceUrl': sourceUrl,
    'handicap.verifiedAt': null,
    'handicap.verifiedBy': null,
    'handicap.updatedAt': FieldValue.serverTimestamp(),
  });
  // An organizer working an open request should see the new record.
  const open = await db
    .collection('verificationRequests')
    .where('userId', '==', uid)
    .where('status', '==', 'open')
    .get();
  await Promise.all(open.docs.map((d) => d.ref.update({ ghinNumber, sourceUrl })));
  return { ok: true };
});

/**
 * Set your handicap from recent scores. We work it out here, from the ratings on
 * file, so "rough estimate from 8 scores" on a profile is true. It counts for
 * games without strokes: who can join, and which games suit you. Paid strokes
 * still need a verified GHIN.
 */
export const saveRoughHandicap = onCall<{
  rounds: { placeId: string | null; tee: string | null; women: boolean; par: number; score: number }[];
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  if (user.handicap.verifiedAt) {
    throw new HttpsError('failed-precondition', 'You already have a verified handicap, so you don’t need an estimate.');
  }
  const rounds = req.data.rounds;
  if (!Array.isArray(rounds) || rounds.length < MIN_SCORES || rounds.length > MAX_SCORES) {
    throw new HttpsError('invalid-argument', `Enter ${MIN_SCORES} to ${MAX_SCORES} scores.`);
  }
  type Tee = { name: string; rating: number; slope: number };
  const ids = [...new Set(rounds.map((r) => r?.placeId).filter((id): id is string => typeof id === 'string' && /^[\w-]+$/.test(id)))];
  const courses = new Map(
    await Promise.all(
      ids.map(async (id) => {
        const c = (await db.doc(`courses/${id}`).get()).data() as
          | { teesChecked?: boolean; teeSets: Tee[] | null; womensTees?: Tee[] | null }
          | undefined;
        return [id, c] as const;
      }),
    ),
  );
  const rated: RatedScore[] = [];
  const kept = rounds.map((r) => {
    const score = r?.score;
    if (!Number.isInteger(score) || score < 50 || score > 200) {
      throw new HttpsError('invalid-argument', 'Enter each 18-hole score as a number from 50 to 200.');
    }
    if (!r.placeId) {
      if (!Number.isInteger(r.par) || r.par < 54 || r.par > 75) {
        throw new HttpsError('invalid-argument', 'Enter the course’s par, from 54 to 75.');
      }
      rated.push({ score, rating: r.par, slope: 113 });
      return { placeId: null, tee: null, women: false, par: r.par, score };
    }
    const c = courses.get(r.placeId);
    const women = r.women === true;
    const tee = c?.teesChecked ? ((women ? c.womensTees : c.teeSets) ?? []).find((t) => t.name === r.tee) : undefined;
    if (!tee) throw new HttpsError('invalid-argument', 'Pick a course and tees from the list for each score.');
    rated.push({ score, rating: tee.rating, slope: tee.slope });
    return { placeId: r.placeId, tee: tee.name, women, par: 72, score };
  });
  const index = roughHandicap(rated)!;

  const batch = db.batch();
  batch.update(db.doc(`users/${uid}`), {
    'handicap.index': index,
    'handicap.source': 'self',
    'handicap.ghinNumber': null,
    'handicap.sourceUrl': null,
    'handicap.verifiedAt': null,
    'handicap.verifiedBy': null,
    'handicap.rough': rounds.length,
    'handicap.updatedAt': FieldValue.serverTimestamp(),
  });
  // The scores stay private. Keeping them lets a player add the next one.
  batch.set(db.doc(`users/${uid}/private/rough`), { rounds: kept, updatedAt: FieldValue.serverTimestamp() });
  await batch.commit();
  return { ok: true, index };
});
