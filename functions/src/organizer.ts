/**
 * Organizer actions (spec §5 Roles). An organizer is a club handicap committee,
 * framed that way in the UI. They verify handicaps, adjust the Tour Index (our
 * competition handicap — never their GHIN), resolve disputes, and moderate.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, FieldValue, Timestamp, requireAuth, requireOrganizer, getUser, writeLedger } from './shared';
import { itemizeEntry } from './engine/money';
import { refundShares, type PayableEntry } from './entrypay';
import { finalizeMatch } from './matches';
import { maybeCompleteTournament } from './completion';
import { parseMargin, loserOf } from './engine/scoring';
import { notify } from './lib/notify';
import { settleNoShow } from './noshow';
import { isHoleGameEvent } from './tournaments';

export const verifyHandicap = onCall<{ userId: string; source: 'ghin' | 'thirdParty' | 'self'; note?: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const target = await getUser(req.data.userId);
  await requireOrganizer(uid, target.marketId);
  // An organizer may NOT verify their own handicap — self-verification is the
  // cheapest sandbag (declare a soft 14, stamp it verified, farm net money).
  if (req.data.userId === uid) {
    throw new HttpsError('permission-denied', 'You can’t verify your own handicap. Another organizer or an admin must.');
  }
  // Stamping "GHIN-verified" requires a GHIN number actually on file — the
  // badge is meaningless (and the anti-sandbag gate defeated) if any click
  // makes source 'ghin'. The organizer confirms the number against the public
  // GHIN lookup out of band; this at least forces the number to exist.
  if (req.data.source === 'ghin' && !target.handicap?.ghinNumber) {
    throw new HttpsError('failed-precondition', 'This player has no GHIN number on file. They must add one before you can verify a GHIN source.');
  }
  await db.doc(`users/${req.data.userId}`).update({
    'handicap.source': req.data.source,
    'handicap.verifiedAt': FieldValue.serverTimestamp(),
    'handicap.verifiedBy': uid,
  });
  // Close any open request this verification answers, and tell the player —
  // the green badge is the key that unlocks money events.
  const open = await db
    .collection('verificationRequests')
    .where('userId', '==', req.data.userId)
    .where('status', '==', 'open')
    .get();
  await Promise.all(open.docs.map((d) => d.ref.update({ status: 'resolved', resolvedBy: uid })));
  await notify({
    userId: req.data.userId,
    title: 'Handicap verified',
    body: 'An organizer verified your index. The green badge is on your card and money events are open to you.',
    link: '/me',
  });
  return { ok: true };
});

export const adjustTourIndex = onCall<{ userId: string; tourIndex: number; note: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const target = await getUser(req.data.userId);
  await requireOrganizer(uid, target.marketId);
  if (!req.data.note?.trim()) throw new HttpsError('invalid-argument', 'A note is required. Always explain a Tour Index change.');
  // Never modifies their GHIN/external index — a separate competition handicap.
  await db.doc(`users/${req.data.userId}`).update({ tourIndex: req.data.tourIndex });
  await db.collection('users').doc(req.data.userId).collection('tourIndexLog').add({
    tourIndex: req.data.tourIndex,
    note: req.data.note.slice(0, 500),
    by: uid,
    at: FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

/** A match an organizer may rule on: disputed, or overdue with no result. */
function rulable(m: { status: string; result?: { disputed?: boolean }; unreported?: boolean }): boolean {
  if (m.status === 'complete' || m.status === 'forfeited' || m.status === 'voided') return false;
  return !!m.result?.disputed || !!m.unreported;
}

/** A market organizer may PLAY in events — but never referee their own match. */
async function assertNotCompetitor(uid: string, entryIds: string[]) {
  for (const entryId of entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    if (e?.userIds.includes(uid)) {
      throw new HttpsError('permission-denied', 'You are a competitor in this match. A different organizer or admin must rule.');
    }
  }
}

/**
 * Void an unplayed / unresolvable single-match event and refund every captured
 * entry in full — the fair outcome when a money match never happened (both
 * no-showed, weather, mutual cancel). Brackets can't be voided match-by-match;
 * rule a winner there instead.
 */
export const voidUnplayedMatch = onCall<{ matchId: string; note?: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const match = (await db.doc(`matches/${req.data.matchId}`).get()).data() as
    | { tournamentId: string; entryIds: [string, string]; status: string; result?: { disputed?: boolean }; unreported?: boolean }
    | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { marketId: string } | undefined;
  if (!t) throw new HttpsError('not-found', 'Event not found.');
  await requireOrganizer(uid, t.marketId);
  if (!rulable(match)) throw new HttpsError('failed-precondition', 'Only a disputed or overdue match can be voided.');
  await assertNotCompetitor(uid, match.entryIds);
  await voidMatch(req.data.matchId, uid, `An organizer voided it${req.data.note ? ` (${String(req.data.note).slice(0, 140)})` : ''}.`);
  return { ok: true };
});

/** Call a single match off and give everyone their money back, fee included. `by` is null when a deadline did it. */
export async function voidMatch(matchId: string, by: string | null, why: string) {
  const mRef = db.doc(`matches/${matchId}`);
  const match = (await mRef.get()).data() as { tournamentId: string };
  const tRef = db.doc(`tournaments/${match.tournamentId}`);
  const t = (await tRef.get()).data() as { marketId: string; name: string; entryIds: string[]; entryFeeCents: number; adminFeePercent: number; maxEntries: number; formatId: string };
  const entriesSnap = await db.collection('entries').where('tournamentId', '==', match.tournamentId).get();
  const live = entriesSnap.docs.filter((d) => (d.data() as { status: string }).status !== 'withdrawn');
  if (live.length !== 2) {
    throw new HttpsError('failed-precondition', 'Only a single-match event can be voided. Rule a winner for a bracket match.');
  }
  const format = (await db.doc(`formats/${t.formatId}`).get()).data() as { teamSize?: number } | undefined;
  const teamCharge = itemizeEntry(t.entryFeeCents ?? 0, t.adminFeePercent ?? 0, {
    teamSize: format?.teamSize ?? 1,
    maxEntries: t.maxEntries,
  }).chargeCents;
  for (const d of live) {
    const e = d.data() as PayableEntry & { userIds: string[] };
    for (const back of await refundShares(d.id, e, true)) {
      await writeLedger(
        { type: 'refund', amountCents: e.shares ? teamCharge / Object.keys(e.shares).length : teamCharge, fromUserId: null, toUserId: back.uid, tournamentId: match.tournamentId, matchId: matchId, stripeRef: back.paymentIntentId, note: 'match voided, full refund' },
        `voidrefund_${d.id}${e.shares ? `_${back.uid}` : ''}`,
      );
    }
    await d.ref.update({ paymentStatus: t.entryFeeCents > 0 && e.paymentStatus === 'captured' ? 'refunded' : e.paymentStatus });
    for (const u of e.userIds) {
      await notify({
        userId: u,
        title: t.entryFeeCents > 0 ? 'Match voided and refunded' : 'Match voided',
        body: `${t.name}: ${why} ${t.entryFeeCents > 0 ? 'Both players were refunded in full, fee included.' : 'Nothing goes on either record.'}`,
        deadlineCritical: true,
        link: `/matches/${matchId}`,
      });
    }
  }
  await mRef.update({ status: 'voided', 'result.disputed': false, unreported: false, voidedBy: by });
  await tRef.update({ status: 'cancelled' });
  const reports = await db.collection('reports').where('targetType', '==', 'match').where('targetId', '==', matchId).where('status', '==', 'open').get();
  await Promise.all(reports.docs.map((r) => r.ref.update({ status: 'resolved' })));
}

export const resolveDispute = onCall<{ matchId: string; winnerEntryId: string; margin: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const mRef = db.doc(`matches/${req.data.matchId}`);
  const match = (await mRef.get()).data() as
    | { tournamentId: string; entryIds: [string, string]; status: string; result?: { disputed?: boolean; noShow?: boolean; submittedBy?: string | null }; unreported?: boolean }
    | undefined;
  if (!match) throw new HttpsError('not-found', 'Match not found.');
  const t = (await db.doc(`tournaments/${match.tournamentId}`).get()).data() as { marketId: string } | undefined;
  await requireOrganizer(uid, t?.marketId ?? '');
  // Only a match that actually needs a ruling: a disputed result, or one that
  // went unreported past its tee time. Never a finished match — rewriting a
  // winner after payout would move nothing and corrupt the record.
  if (!rulable(match)) {
    throw new HttpsError('failed-precondition', 'This match doesn’t need a ruling (it isn’t disputed or overdue).');
  }
  await assertNotCompetitor(uid, match.entryIds);
  const margin = parseMargin(req.data.margin);
  const forfeit = !!match.result?.noShow && req.data.winnerEntryId === match.result.submittedBy;
  if ((!margin && !forfeit) || !loserOf(match.entryIds, req.data.winnerEntryId)) {
    throw new HttpsError('invalid-argument', 'Provide a valid winner and margin.');
  }
  await mRef.update({
    'result.winnerEntryId': req.data.winnerEntryId,
    'result.margin': forfeit ? null : margin,
    'result.disputed': false,
    // Agreeing with whoever said the other side never came makes it a forfeit.
    'result.noShow': forfeit,
    // Permanent marker so the match page can say "ruled by an organizer" —
    // clearing `disputed` alone would erase the history from view.
    'result.resolvedByOrganizer': true,
  });
  await finalizeMatch(req.data.matchId, null);
  // Close any open dispute reports for this match.
  const reports = await db.collection('reports').where('targetType', '==', 'match').where('targetId', '==', req.data.matchId).where('status', '==', 'open').get();
  await Promise.all(reports.docs.map((d) => d.ref.update({ status: 'resolved' })));
  // Both competitors hear the ruling — finalizeMatch already announced the
  // final result; this names it as an organizer ruling, not an agreement.
  for (const entryId of match.entryIds) {
    if (!entryId) continue;
    const e = (await db.doc(`entries/${entryId}`).get()).data() as { userIds: string[] } | undefined;
    for (const u of e?.userIds ?? []) {
      await notify({
        userId: u,
        title: 'Dispute ruled',
        body: `An organizer reviewed the dispute and finalized the result (${forfeit ? 'no-show' : margin}). The ruling is on the match page.`,
        deadlineCritical: true,
        link: `/matches/${req.data.matchId}`,
      });
    }
  }
  return { ok: true };
});

/**
 * Rule a disputed stroke-play scorecard (§5) — the stroke-play counterpart to
 * resolveDispute. The organizer sets the authoritative gross; net is recomputed
 * from the handicap frozen at the draw. Marking the card `complete` releases the
 * hold the dispute placed on the event, so maybeCompleteTournament can finish
 * and payouts proceed.
 */
export const resolveScoreDispute = onCall<{
  scorecardId: string;
  gross?: number;
  /** The corrected card. Needed when the game is decided hole by hole; 0 is a hole they picked up on. */
  holes?: number[];
  /** They really weren't there. */
  noShow?: boolean;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`scorecards/${req.data.scorecardId}`);
  const sc = (await ref.get()).data() as
    | { tournamentId: string; entryId: string; userId: string; courseHandicap: number | null; status: string; disputedBy?: string; noShow?: boolean }
    | undefined;
  if (!sc) throw new HttpsError('not-found', 'Scorecard not found.');
  if (sc.status !== 'disputed') throw new HttpsError('failed-precondition', 'That card is not under dispute.');
  const t = (await db.doc(`tournaments/${sc.tournamentId}`).get()).data() as { marketId: string; name: string; formatId: string } | undefined;
  await requireOrganizer(uid, t?.marketId ?? '');
  // An organizer may compete in the market's events, but never referee one they
  // are playing in.
  const mine = await db.collection('entries').where('tournamentId', '==', sc.tournamentId).where('userIds', 'array-contains', uid).limit(1).get();
  if (!mine.empty) {
    throw new HttpsError('permission-denied', 'You are competing in this event. A different organizer must rule.');
  }
  let ruling = 'as a no-show';
  if (req.data.noShow) {
    if (!sc.noShow) throw new HttpsError('failed-precondition', 'This card has scores, so rule on the score.');
    await settleNoShow(ref, sc.entryId, uid);
    await ref.update({ resolvedByOrganizer: true });
  } else {
    const byHole = await isHoleGameEvent(sc.tournamentId);
    const { holes } = req.data;
    const count = t ? ((await db.doc(`formats/${t.formatId}`).get()).data() as { holes?: number } | undefined)?.holes ?? 18 : 18;
    if (holes && (holes.length !== count || holes.some((h) => !Number.isInteger(h) || h < 0 || h > 20) || !holes.some((h) => h > 0))) {
      throw new HttpsError('invalid-argument', `Enter a score for each of the ${count} holes, or 0 for one they picked up on.`);
    }
    if (byHole && !holes) throw new HttpsError('invalid-argument', 'This game is decided hole by hole, so correct the holes.');
    const gross = byHole ? holes!.reduce((a, b) => a + b, 0) : req.data.gross;
    if (!Number.isInteger(gross) || (gross as number) <= 0) {
      throw new HttpsError('invalid-argument', 'Enter the ruled gross score as a whole number.');
    }
    ruling = `at ${gross}`;
    await ref.update({
      gross,
      ...(holes ? { holes } : {}),
      net: sc.courseHandicap != null ? (gross as number) - sc.courseHandicap : null,
      noShow: false,
      status: 'complete',
      confirmedBy: uid,
      confirmedAt: Timestamp.now(),
      resolvedByOrganizer: true,
    });
  }
  // Close open dispute reports for this card.
  const reports = await db.collection('reports').where('targetType', '==', 'scorecard').where('targetId', '==', req.data.scorecardId).where('status', '==', 'open').get();
  await Promise.all(reports.docs.map((d) => d.ref.update({ status: 'resolved' })));
  // Tell the scorer's side and the disputer the card was ruled.
  const scorerEntry = (await db.doc(`entries/${sc.entryId}`).get()).data() as { userIds: string[] } | undefined;
  const audience = new Set<string>([...(scorerEntry?.userIds ?? []), ...(sc.disputedBy ? [sc.disputedBy] : [])]);
  for (const u of audience) {
    await notify({
      userId: u,
      title: 'Dispute ruled',
      body: `An organizer ruled the disputed card ${ruling}. ${t?.name ?? 'The event'} can now settle.`,
      deadlineCritical: true,
      link: `/tournaments/${sc.tournamentId}/leaderboard`,
    });
  }
  // Releasing the hold may complete the event and move payouts.
  await maybeCompleteTournament(sc.tournamentId);
  return { ok: true };
});

export const restrictUser = onCall<{ userId: string; status: 'active' | 'restricted' | 'banned' }>(async (req) => {
  const uid = requireAuth(req.auth);
  const actor = await getUser(uid);
  const target = await getUser(req.data.userId);
  // Restrict is organizer-level; a full ban is admin-only (§5 Roles).
  if (req.data.status === 'banned' && actor.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only an admin can ban.');
  }
  await requireOrganizer(uid, target.marketId);
  await db.doc(`users/${req.data.userId}`).update({ status: req.data.status });
  return { ok: true };
});

export const reviewEventRequest = onCall<{ requestId: string; decision: 'approved' | 'declined' }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`eventRequests/${req.data.requestId}`);
  const r = (await ref.get()).data() as { marketId?: string } | undefined;
  if (!r) throw new HttpsError('not-found', 'Request not found.');
  await requireOrganizer(uid, r.marketId ?? (await getUser(uid)).marketId);
  await ref.update({ status: req.data.decision, reviewedBy: uid, reviewedAt: Timestamp.now() });
  return { ok: true };
});
