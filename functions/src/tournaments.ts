/**
 * Tournament lifecycle (spec §4/§5/§7). Path B only — the single path through
 * which money moves. Legal hard lines are enforced HERE, in code, not left to
 * organizer discretion:
 *
 *   - Percentage purse only; shares sum to 100 (§7.2).
 *   - Pay at least two places for a cash purse (§4).
 *   - Organizer may not compete in an event they take a fee from (§7.4).
 *   - Authorize at registration, capture at close, void if under minEntries —
 *     nobody is charged for an event that didn't run (§4 entries).
 *   - No stored value: the platform never holds a balance (§7.1).
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import {
  db,
  FieldValue,
  Timestamp,
  requireAuth,
  requireActive,
  requireOrganizer,
  requirePromoter,
  getUser,
  type UserDoc,
  addThreadMembers,
  removeThreadMembers,
  deriveStats,
  mostPlayed,
} from './shared';
import {
  checkEligibility,
  DEFAULT_PAID_ELIGIBILITY,
  FREE_ELIGIBILITY,
  type EligibilityRules,
} from './engine/eligibility';
import { isStake, itemizeEntry, VERIFIED_STAKE_CENTS } from './engine/money';
import { isHoleGame } from './engine/holegames';
import { assertAccepted, type Hosting } from './hosting';
import { createBracketMatches, createPodMatches, createScorecards, netAllowanceFor } from './lib/matchgen';
import { makePods } from './engine/pods';
import { stripeEnabled } from './lib/stripe';
import {
  captureShares,
  checkPayment,
  DeclinedShare,
  openPayment,
  overallStatus,
  READY,
  refundShares,
  sharePatch,
  voidShares,
  type PayableEntry,
  type Share,
} from './entrypay';
import { dropHold } from './holds';
import { groupFriends, mergeSmallGroups, spotsUsed, type Hold } from './lib/holds';
import { fillFromWaitlist } from './attendance';
import { notify } from './lib/notify';
import { teeText } from './lib/when';
import { rangeLabel } from './engine/eligibility';
import { badFirstRound } from './engine/roundslots';

interface FormatDoc {
  handicapAllowance?: unknown;
  id: string;
  name: string;
  teamSize: number;
  scoring: string;
  advancement: string;
  rounds?: number;
  designatedCourses?: string[];
  eligibleForMoney: boolean;
  /** A game for exactly this many, like a Nassau or Split Sixes. */
  players?: number;
}

/** Whether anyone gets strokes, so a made-up handicap would be worth money. */
export function usesStrokes(
  format: { scoring: string; handicapAllowance?: unknown },
  strokes: string | undefined,
  net = false,
): boolean {
  if (strokes === 'none') return false;
  const allowance = format.handicapAllowance as { type?: string } | null | undefined;
  if (allowance?.type === 'none') return false;
  return net || format.scoring === 'matchPlay' || allowance != null;
}

export const isGhinVerified = (u: { handicap: { source: string; verifiedAt: unknown } }) =>
  u.handicap.source === 'ghin' && !!u.handicap.verifiedAt;

const GAP_MS = 4 * 3_600_000;

/** Nobody can be in two games at once: another one within 4 hours stops the entry. */
export async function assertFree(uid: string, startsAt: number, exceptId: string | null, who: 'you' | 'partner' = 'you') {
  const mine = await db.collection('entries').where('userIds', 'array-contains', uid).get();
  const ids = [
    ...new Set(
      mine.docs
        .map((d) => d.data() as { tournamentId: string; status: string })
        .filter((e) => e.status === 'active' && e.tournamentId !== exceptId)
        .map((e) => e.tournamentId),
    ),
  ];
  if (ids.length === 0) return;
  const games = await db.getAll(...ids.map((id) => db.doc(`tournaments/${id}`)));
  const clash = games.some((g) => {
    const t = g.data() as { status: string; startsAt?: Timestamp } | undefined;
    if (!t?.startsAt || !['open', 'filled', 'closing', 'inProgress'].includes(t.status)) return false;
    return Math.abs(t.startsAt.toMillis() - startsAt) < GAP_MS;
  });
  if (clash) {
    throw new HttpsError(
      'failed-precondition',
      who === 'you'
        ? 'You’re already in a game around that time. Leave that one first, or pick another time.'
        : 'Your partner is already in a game around that time.',
    );
  }
}

async function getFormat(formatId: string): Promise<FormatDoc> {
  const snap = await db.doc(`formats/${formatId}`).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Unknown format.');
  return { id: snap.id, ...(snap.data() as Omit<FormatDoc, 'id'>) };
}

function validatePayoutTable(table: { division: string; place: number; sharePercent: number }[], isPaid: boolean) {
  if (!isPaid) return;
  const sum = table.reduce((a, r) => a + r.sharePercent, 0);
  if (Math.round(sum) !== 100) {
    throw new HttpsError('invalid-argument', `Payout shares must sum to 100 (got ${sum}).`);
  }
  if (table.length < 2) {
    throw new HttpsError('invalid-argument', 'Pay at least two places.');
  }
}

// ---------------------------------------------------------------------------
export const createTournament = onCall(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await getUser(uid);
  const marketId = user.marketId;
  await requireOrganizer(uid, marketId);

  const d = req.data as {
    formatId: string;
    name: string;
    description: string;
    entryFeeCents: number;
    adminFeePercent: number;
    payoutTable: { division: 'gross' | 'net'; place: number; sharePercent: number }[];
    divisionMode: string;
    doubleDipRule: string;
    prizeType: string;
    sponsoredPrizes?: { place: number; description: string; value: string }[] | null;
    minEntries: number;
    maxEntries: number;
    registrationOpens: number;
    registrationCloses: number;
    eligibility?: Partial<EligibilityRules>;
    structure: 'bracket' | 'pods';
    roundDeadlineDays: number;
    placeId?: string | null; // designated course (enables net at that course)
    fromRequestId?: string;
    /** Whether handicaps count. 'none' plays everyone straight up. */
    strokes?: 'full' | 'none';
    /** One-day event: the first tee time. Players are asked to confirm before it. */
    startsAt?: number | null;
    /** A bracket with a set tee time every week: when round one is. */
    firstRoundAt?: number | null;
    /** Cash the host puts up, in cents, by place. Only for a free event. */
    hostPurse?: number[] | null;
    /** Why the host is putting up prizes, in their own words. */
    hostNote?: string | null;
    /** Split a free lowest-score event by handicap. Each group has its own winner and prizes. */
    handicapGroups?: [number, number][] | null;
  };

  const isPaid = d.entryFeeCents > 0;
  if (!Number.isInteger(d.entryFeeCents) || d.entryFeeCents < 0) {
    throw new HttpsError('invalid-argument', 'entryFeeCents must be a non-negative integer.');
  }
  if (!isPaid) requirePromoter(user);
  // Nobody gets strokes in a free event (Jack's rule). A handicap range keeps it
  // fair instead, and amateurs can only take prize money when it's played this way.
  const strokes = isPaid ? (d.strokes ?? 'full') : 'none';
  const range = d.eligibility?.indexRange;
  if (range && !(range.length === 2 && range.every((n) => typeof n === 'number' && n >= -10 && n <= 54) && range[0] < range[1])) {
    throw new HttpsError('invalid-argument', 'The lowest handicap has to be below the highest.');
  }
  const hostPurse = d.hostPurse ?? [];
  if (hostPurse.length > 0) {
    if (isPaid) throw new HttpsError('invalid-argument', 'Money you put up is for a free event.');
    if (hostPurse.length > 10 || hostPurse.some((c) => !Number.isInteger(c) || c < 100 || c > 100_000 || c % 100 !== 0)) {
      // $1,000 is also the most an amateur golfer may accept.
      throw new HttpsError('invalid-argument', 'Each prize must be a whole dollar amount from $1 to $1,000.');
    }
    if (hostPurse.some((c, i) => i > 0 && c > hostPurse[i - 1])) {
      throw new HttpsError('invalid-argument', 'A lower place can’t pay more than the one above it.');
    }
  }
  const groups = d.handicapGroups ?? [];
  if (groups.length > 0) {
    if (isPaid) throw new HttpsError('invalid-argument', 'Handicap groups are for free events.');
    if (range) throw new HttpsError('invalid-argument', 'Use a handicap range or handicap groups, not both.');
    const bad =
      groups.length < 2 ||
      groups.length > 4 ||
      groups.some((g) => g.length !== 2 || !g.every((n) => typeof n === 'number') || g[0] >= g[1]) ||
      groups[0][0] !== -10 ||
      groups[groups.length - 1][1] !== 54 ||
      groups.some((g, i) => i > 0 && Math.abs(g[0] - groups[i - 1][1] - 0.1) > 0.001);
    if (bad) throw new HttpsError('invalid-argument', 'The handicap groups have to cover everyone, with no gaps.');
  }
  if (d.startsAt != null && d.startsAt <= d.registrationCloses) {
    throw new HttpsError('invalid-argument', 'Entries have to close before the first tee time.');
  }
  if (isPaid) {
    // Paid events require the paid flag on the organizer AND the market switch.
    if (!user.canCreatePaidEvents) throw new HttpsError('permission-denied', 'Not permitted to create paid events.');
    const market = (await db.doc(`markets/${marketId}`).get()).data() as { paidEventsEnabled: boolean } | undefined;
    if (!market?.paidEventsEnabled) throw new HttpsError('failed-precondition', 'Paid events are not enabled for this market.');
    if (d.adminFeePercent < 0 || d.adminFeePercent > 30) {
      throw new HttpsError('invalid-argument', 'Admin fee must be 0–30%.');
    }
  }
  // A free event has no pot — its share grid is moot, so skip the sum check.
  // Prizes put up by the organizer/sponsor: shown before entry, never pooled.
  let sponsoredPrizes: { place: number; description: string; value: string }[] | null = null;
  if (Array.isArray(d.sponsoredPrizes) && d.sponsoredPrizes.length > 0) {
    if (d.sponsoredPrizes.length > 10) throw new HttpsError('invalid-argument', 'At most 10 prizes.');
    sponsoredPrizes = d.sponsoredPrizes.map((p, i) => {
      const description = String(p?.description ?? '').trim().slice(0, 80);
      if (!description) throw new HttpsError('invalid-argument', 'Each prize needs a description.');
      return { place: Number.isInteger(p?.place) && p.place > 0 ? p.place : i + 1, description, value: String(p?.value ?? '').trim().slice(0, 40) };
    });
  }

  const format = await getFormat(d.formatId);
  if (groups.length > 0 && (format.scoring === 'matchPlay' || isHoleGame(format.scoring) || format.advancement === 'roundRobin' || d.structure === 'pods')) {
    throw new HttpsError('invalid-argument', 'Handicap groups are for lowest-score events. For a bracket, make one event for each group.');
  }
  if (d.firstRoundAt != null) {
    const why = format.scoring !== 'matchPlay' || d.structure !== 'bracket' ? 'A weekly tee time is for match play brackets.' : badFirstRound(d.firstRoundAt, d.registrationCloses);
    if (why) throw new HttpsError('invalid-argument', why);
  }
  if (isPaid && !isStake(d.entryFeeCents, format.teamSize)) {
    throw new HttpsError('invalid-argument', 'Pick one of the set stakes: $20, $50, $100 or $200 a player.');
  }
  if (format.players && (d.minEntries !== format.players || d.maxEntries !== format.players)) {
    throw new HttpsError('invalid-argument', `${format.name} is for exactly ${format.players} players. Start it from “Start a game”.`);
  }
  // These work out their own split at the end, so there's no table to publish.
  if (isPaid && !isHoleGame(format.scoring)) validatePayoutTable(d.payoutTable, d.prizeType === 'cashPurse');
  if (strokes === 'none' && (d.divisionMode !== 'grossOnly' || d.payoutTable.some((r) => r.division === 'net'))) {
    throw new HttpsError('invalid-argument', isPaid ? 'A net prize needs strokes. Turn strokes on, or pay the lowest score only.' : 'Free events are played without strokes, so prizes go to the lowest score.');
  }
  if (isPaid && !format.eligibleForMoney) {
    throw new HttpsError('failed-precondition', 'This format is not eligible for money events.');
  }

  // A NET division needs a rated course, or its standings come up empty and
  // its published purse would quietly flow to the gross winner — the exact
  // player the net division exists to protect would fund the shark's prize.
  const hasNetRows = d.payoutTable.some((r) => r.division === 'net');
  if ((hasNetRows || d.divisionMode === 'netOnly') && format.scoring === 'strokePlay') {
    const netCourseId = format.designatedCourses?.[0] ?? d.placeId ?? null;
    const course = netCourseId
      ? ((await db.doc(`courses/${netCourseId}`).get()).data() as
          | { tier: string; teeSets: unknown[] | null }
          | undefined)
      : undefined;
    if (course?.tier !== 'supported' || !course.teeSets?.length) {
      throw new HttpsError(
        'failed-precondition',
        'A net division needs a designated course with slope/rating on file. Pick a supported course (or ask to have its tee data added), or make the event gross-only.',
      );
    }
  }

  // The index is LOAD-BEARING when it decides entry (a band), strokes (an
  // allowance or match play), or a net division — only then is verification
  // demanded. An open gross event welcomes players with no handicap record:
  // lowest score wins, there is nothing to fake (Jack's rule).
  const indexLoadBearing =
    (d.eligibility?.indexRange ?? null) != null ||
    d.divisionMode !== 'grossOnly' ||
    usesStrokes(format, strokes);

  const base = isPaid ? DEFAULT_PAID_ELIGIBILITY : FREE_ELIGIBILITY;
  const eligibility: EligibilityRules = {
    ...base,
    ...(d.eligibility ?? {}),
    // Last, so nothing above can loosen it: money on a handicap needs a checked one.
    ...(isPaid && !indexLoadBearing ? { requiresVerifiedIndex: false } : {}),
    ...(isPaid && (indexLoadBearing || d.entryFeeCents / format.teamSize >= VERIFIED_STAKE_CENTS)
      ? { requiresGhinVerified: true }
      : {}),
  };

  const ref = db.collection('tournaments').doc();
  await ref.set({
    marketId,
    formatId: d.formatId,
    createdBy: uid,
    name: d.name,
    description: d.description ?? '',
    entryFeeCents: d.entryFeeCents,
    adminFeePercent: d.adminFeePercent ?? 0,
    payoutTable: d.payoutTable,
    divisionMode: d.divisionMode,
    strokes,
    handicapAllowanceOverride: strokes === 'none' ? null : netAllowanceFor(format, d.divisionMode),
    doubleDipRule: d.doubleDipRule,
    prizeType: d.prizeType,
    sponsoredPrizes,
    minEntries: d.minEntries,
    maxEntries: d.maxEntries,
    registrationOpens: Timestamp.fromMillis(d.registrationOpens),
    registrationCloses: Timestamp.fromMillis(d.registrationCloses),
    eligibility,
    structure: d.structure,
    roundDeadlineDays: d.roundDeadlineDays ?? 7,
    placeId: d.placeId ?? null,
    ...(d.startsAt != null ? { startsAt: Timestamp.fromMillis(d.startsAt), confirmRequired: true } : {}),
    ...(d.firstRoundAt != null ? { firstRoundAt: Timestamp.fromMillis(d.firstRoundAt) } : {}),
    ...(hostPurse.length > 0 ? { hostPurse } : {}),
    ...(hostPurse.length > 0 && String(d.hostNote ?? '').trim() ? { hostNote: String(d.hostNote).trim().slice(0, 300) } : {}),
    // Firestore can't hold a list inside a list.
    ...(groups.length > 0 ? { handicapGroups: groups.map(([min, max]) => ({ min, max })) } : {}),
    status: 'draft',
    entryIds: [],
  });

  if (d.fromRequestId) {
    await db.doc(`eventRequests/${d.fromRequestId}`).update({
      status: 'approved',
      reviewedBy: uid,
      tournamentId: ref.id,
    });
  }
  await addThreadMembers(ref.id, [uid]); // organizer can talk to the field
  return { tournamentId: ref.id };
});

// ---------------------------------------------------------------------------
export const publishTournament = onCall<{ tournamentId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`tournaments/${req.data.tournamentId}`);
  const t = (await ref.get()).data();
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  await requireOrganizer(uid, t.marketId);
  if (t.status !== 'draft') throw new HttpsError('failed-precondition', 'Already published.');
  await ref.update({ status: 'open' });
  return { ok: true };
});

export const cancelTournament = onCall<{ tournamentId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const ref = db.doc(`tournaments/${req.data.tournamentId}`);
  const t = (await ref.get()).data();
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  await requireOrganizer(uid, t.marketId);
  // Only before the field locks: holds are voided and nobody is charged. Once
  // money is captured the event plays out (or an organizer voids a specific
  // unplayed match, which refunds) — cancelling here would strand captured money.
  if (t.status !== 'draft' && t.status !== 'open') {
    throw new HttpsError('failed-precondition', 'This event has already locked. Money is captured, so it can’t be cancelled here.');
  }
  await voidAllAuthorizations(req.data.tournamentId);
  await ref.update({ status: 'cancelled' });
  return { ok: true };
});

// ---------------------------------------------------------------------------
interface EntryRequest {
  tournamentId: string;
  partnerId?: string;
  teamId?: string;
  teamName?: string;
  /** A friend's link, which carries the spot they held. */
  inviteId?: string;
}

export const enterTournament = onCall<EntryRequest>(async (req) => {
  const uid = requireAuth(req.auth);
  const { tournamentId, partnerId, teamName } = req.data;
  // A free team has no card to ask for, so the partner is asked directly. On a
  // paid one, accepting is paying their own half (payMyShare).
  if (partnerId) {
    const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as { entryFeeCents: number } | undefined;
    if (t?.entryFeeCents === 0) {
      const { askPartner } = await import('./partners');
      const inviteId = await askPartner(uid, tournamentId, partnerId, teamName);
      return { entryId: null, clientSecret: null, paymentMode: null, invited: inviteId };
    }
  }
  return enterFor(uid, req.data);
});

/** Skins, Nassau and the like are decided hole by hole, so totals and missing holes work differently. */
export async function isHoleGameEvent(tournamentId: string): Promise<boolean> {
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as { formatId?: string } | undefined;
  if (!t?.formatId) return false;
  return isHoleGame(((await db.doc(`formats/${t.formatId}`).get()).data() as { scoring?: string } | undefined)?.scoring);
}

/** What one player puts in: a team's entry is quoted per side, and each partner pays half. */
const perPlayer = (t: { entryFeeCents: number; adminFeePercent: number; maxEntries: number }, teamSize: number) =>
  itemizeEntry(t.entryFeeCents / teamSize, t.adminFeePercent, { teamSize: 1, maxEntries: t.maxEntries });

/** Why this player can't enter, in words. Empty when they can. */
export async function entryProblems(id: string, u: UserDoc, t: { eligibility: EligibilityRules; entryFeeCents: number }): Promise<string[]> {
  const now = Date.now();
  return checkEligibility(
    {
      displayName: u.displayName,
      age: u.age,
      isAdult: u.isAdult,
      status: u.status,
      handicap: {
        index: u.handicap.index,
        source: u.handicap.source,
        verifiedAtMs: u.handicap.verifiedAt ? u.handicap.verifiedAt.toMillis() : null,
      },
      stripeCustomerId: null, // unused: cards are collected inline at entry
    },
    t.eligibility,
    t.entryFeeCents > 0,
    await deriveStats(id, now),
    now,
  ).reasons;
}

const FULL = 'Every spot is taken or being held for someone’s friend.';

/** Whose friend this link brings in. One link is one person. */
async function friendInvite(inviteId: string, tournamentId: string, uid: string): Promise<string | null> {
  const ref = db.doc(`partnerInvites/${inviteId}`);
  const inv = (await ref.get()).data() as { friend?: boolean; tournamentId: string; captainId: string; partnerId?: string | null } | undefined;
  if (!inv?.friend || inv.tournamentId !== tournamentId || inv.captainId === uid) return null;
  if (inv.partnerId && inv.partnerId !== uid) return null;
  const [x, y] = await Promise.all([db.doc(`blocks/${uid}_${inv.captainId}`).get(), db.doc(`blocks/${inv.captainId}_${uid}`).get()]);
  return x.exists || y.exists ? null : inv.captainId;
}

/** Enter `uid` as captain. Also used when a partner accepts an invite to a free event. */
export async function enterFor(uid: string, { tournamentId, partnerId, teamId, teamName, inviteId }: EntryRequest) {
  const user = await requireActive(uid);

  const tRef = db.doc(`tournaments/${tournamentId}`);
  const t = (await tRef.get()).data() as
    | {
        marketId: string;
        formatId: string;
        entryFeeCents: number;
        maxEntries: number;
        entryIds: string[];
        createdBy: string;
        adminFeePercent: number;
        status: string;
        registrationOpens: Timestamp;
        registrationCloses: Timestamp;
        eligibility: EligibilityRules;
        hosting?: Hosting | null;
      }
    | undefined;
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');

  const now = Date.now();
  if (t.status !== 'open') throw new HttpsError('failed-precondition', 'Registration is not open.');
  if (now < t.registrationOpens.toMillis() || now > t.registrationCloses.toMillis()) {
    throw new HttpsError('failed-precondition', 'Outside the registration window.');
  }
  // A team uses the spot its captain held; a friend uses the one on their link.
  const friendOf = inviteId ? await friendInvite(inviteId, tournamentId, uid) : null;
  const holder = friendOf ?? uid;
  if (spotsUsed(t, now, holder) >= t.maxEntries) throw new HttpsError('failed-precondition', FULL);

  // §7.4 — an organizer may not compete in an event THEY take a fee from.
  // Instant events are exempt (addendum §2): the template is the organizer's
  // act, the PLATFORM takes the fee, and the creator is just a player.
  if (t.createdBy === uid && t.adminFeePercent > 0 && !(t as { isInstant?: boolean }).isInstant) {
    throw new HttpsError('permission-denied', 'You cannot enter an event you take a fee from.');
  }

  if (((t as { hostPurse?: number[] }).hostPurse ?? []).length > 0) {
    const missed = await db.collection('reputationEvents').where('userId', '==', uid).where('type', '==', 'noShow').get();
    if (missed.docs.some((d) => (d.data().timestamp as Timestamp).toMillis() > now - 60 * 86_400_000)) {
      throw new HttpsError('failed-precondition', 'You missed an event without cancelling, so prize events are closed to you for 60 days.');
    }
  }

  const isPaid = t.entryFeeCents > 0;
  const startsAt = (t as { startsAt?: Timestamp }).startsAt?.toMillis();
  const problems = (id: string, u: UserDoc) => entryProblems(id, u, t);
  const mine = await problems(uid, user);
  if (mine.length > 0) throw new HttpsError('failed-precondition', mine.join(' '));
  if (startsAt) await assertFree(uid, startsAt, tournamentId);
  await assertAccepted('event', tournamentId, t, uid);

  const format = await getFormat(t.formatId);

  // Build the roster + frozen combined index. Display names are DENORMALIZED
  // here so public spectating pages (rules: entries are world-readable) never
  // need the auth-gated users collection, which carries phones and ages.
  // The EFFECTIVE index for strokes/seeding is the committee Tour Index when
  // an organizer has set one — that's the whole point of the tool: it corrects
  // a sandbagger's soft self-declared number for every downstream calculation,
  // not just the displayed badge.
  const effIndex = (u: { tourIndex?: number | null; handicap: { index: number } }) =>
    u.tourIndex != null ? u.tourIndex : u.handicap.index;

  const userIds = [uid];
  const displayNames = [user.displayName];
  // Per-player indexes frozen individually (§4) — team allowances like the
  // 35/15 scramble formula need WHO is the 6 and who is the 7, not their sum.
  const indexes = [effIndex(user)];
  let combinedIndex = effIndex(user);
  if (format.teamSize > 1) {
    if (!partnerId) throw new HttpsError('invalid-argument', 'This format needs a partner.');
    const partner = await getUser(partnerId);
    if (partnerId === uid) throw new HttpsError('invalid-argument', 'Pick a partner other than yourself.');
    if (partner.status === 'banned') throw new HttpsError('failed-precondition', 'Partner is not eligible.');
    const [x, y] = await Promise.all([db.doc(`blocks/${uid}_${partnerId}`).get(), db.doc(`blocks/${partnerId}_${uid}`).get()]);
    if (x.exists || y.exists) throw new HttpsError('permission-denied', 'You can’t enter with this player.');
    // The same rules for both: a partner's handicap moves the strokes too.
    const theirs = await problems(partnerId, partner);
    if (theirs.length > 0) {
      throw new HttpsError('failed-precondition', `${partner.displayName} can’t enter yet. ${theirs.join(' ')}`);
    }
    if (startsAt) await assertFree(partnerId, startsAt, tournamentId, 'partner');
    userIds.push(partnerId);
    displayNames.push(partner.displayName);
    indexes.push(effIndex(partner));
    combinedIndex = effIndex(user) + effIndex(partner); // frozen sum (§4)
  }

  const entryRef = db.collection('entries').doc();
  const players = format.teamSize > 1 && partnerId ? [uid, partnerId] : [uid];

  // Reserve the slot atomically; freeze the entry. The one-entry-per-player
  // check lives INSIDE the transaction (two quick taps can't both get in), and
  // a WITHDRAWN entry doesn't count — backing out of a card form must never
  // lock a player out of the game for good.
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(tRef);
    const cur = snap.data() as { entryIds: string[]; holds?: Hold[]; maxEntries: number; status: string };
    if (cur.status !== 'open') throw new HttpsError('failed-precondition', 'Registration is not open.');
    if (spotsUsed(cur, now, holder) >= cur.maxEntries) throw new HttpsError('failed-precondition', FULL);
    for (const p of players) {
      const dup = await tx.get(
        db.collection('entries').where('tournamentId', '==', tournamentId).where('userIds', 'array-contains', p),
      );
      if (dup.docs.some((d) => (d.data() as { status: string }).status !== 'withdrawn')) {
        throw new HttpsError('failed-precondition', p === uid ? 'You have already entered.' : 'Your partner is already entered.');
      }
    }
    tx.set(entryRef, {
      tournamentId,
      userIds,
      displayNames,
      teamId: teamId ?? null,
      teamName: teamName ?? null,
      captainId: uid,
      combinedIndex,
      indexes, // per-player, frozen — feeds team allowances (35/15 scramble)
      flight: null, // assigned + frozen at closeRegistration
      seed: 0,
      paymentIntentId: null,
      paymentStatus: isPaid ? 'pending' : 'captured',
      // One share per partner. Each pays their own; see entrypay.ts.
      ...(isPaid && players.length > 1
        ? { shares: Object.fromEntries(players.map((p) => [p, { paymentStatus: 'pending' }])) }
        : {}),
      status: 'active',
      // Friends who came together play in the same group.
      ...(friendOf ? { friendOf } : {}),
      createdAt: Timestamp.now(),
    });
    const usesHold = (friendOf || players.length > 1) && (cur.holds ?? []).some((h) => h.by === holder);
    tx.update(tRef, {
      entryIds: FieldValue.arrayUnion(entryRef.id),
      ...(usesHold ? { holds: cur.holds!.map((h) => (h.by === holder ? { ...h, over: true } : h)) } : {}),
    });
  });

  // Payment setup — only when payments are live. Two modes (§4 entries):
  //   authorize — close is soon: hold the card now, capture at close.
  //   setup     — close is >5 days out (card holds expire ~7d): save the
  //               method now, charge at close. Same promise either way:
  //               charged only if the event runs.
  // Either way the entry is NOT authorized until the player completes the
  // card form (confirmEntryPayment flips it) — no phantom "authorized" states.
  let clientSecret: string | null = null;
  let paymentMode: 'authorize' | 'setup' | null = null;
  if (isPaid) {
    if (!stripeEnabled()) {
      // Compensate: back out the entry rather than leaving a phantom.
      await backOutEntry(tournamentId, entryRef.id);
      throw new HttpsError('failed-precondition', 'Payments are not configured yet.');
    }
    // EVERYTHING that can fail is inside the try, so a failure backs the entry
    // out instead of leaving a 'pending' phantom that holds a seat.
    try {
      const opened = await openPayment({
        uid,
        name: user.displayName,
        amountCents: perPlayer(t, format.teamSize).chargeCents,
        closesMs: t.registrationCloses.toMillis(),
        tournamentId,
        entryId: entryRef.id,
      });
      clientSecret = opened.clientSecret;
      paymentMode = opened.paymentMode;
      await entryRef.update({
        ...sharePatch({ captainId: uid, paymentStatus: '', ...(players.length > 1 ? { shares: {} } : {}) }, uid, opened.share),
        paymentStatus: 'pendingAuthorization',
      });
    } catch (e) {
      await backOutEntry(tournamentId, entryRef.id);
      throw new HttpsError('internal', `Payment setup failed: ${(e as Error).message}`);
    }
  }

  // Field chat membership — rules gate the thread on this. A tour stop also
  // joins the SERIES thread: one persistent league room across all 18 weeks,
  // not a disposable chat per stop.
  await addThreadMembers(tournamentId, userIds);
  const seriesId = (t as { seriesId?: string }).seriesId;
  if (seriesId) await addThreadMembers(seriesId, userIds);

  if (friendOf) {
    await db.doc(`partnerInvites/${inviteId}`).update({ status: 'accepted', partnerId: uid, partnerName: user.displayName });
    await notify({
      userId: friendOf,
      title: `${user.displayName} took the spot you held`,
      body: `You're both in ${(t as { name?: string }).name ?? 'the event'}.`,
      link: `/tournaments/${tournamentId}`,
    });
  }

  // Reputation: committing to an event you entered.
  await maybeLockWhenFull(tournamentId); // free events fill right here (#2)
  return { entryId: entryRef.id, clientSecret, paymentMode };
}

// ---------------------------------------------------------------------------
// confirmEntryPayment — the client calls this after Stripe Elements succeeds.
// Verifies against Stripe (never trusts the client) and flips the entry to its
// real payment state. An entry left at pendingAuthorization lapses at close.
// ---------------------------------------------------------------------------
type EntryDoc = PayableEntry & {
  tournamentId: string;
  userIds: string[];
  displayNames: string[];
  status: string;
};

export const confirmEntryPayment = onCall<{ entryId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const eRef = db.doc(`entries/${req.data.entryId}`);
  const e = (await eRef.get()).data() as EntryDoc | undefined;
  if (!e) throw new HttpsError('not-found', 'Entry not found.');
  const share: Share | undefined = e.shares ? e.shares[uid] : e.captainId === uid ? e : undefined;
  if (!share) throw new HttpsError('permission-denied', 'Not your entry.');
  if (e.status !== 'active') throw new HttpsError('failed-precondition', 'This spot was already released.');
  if (share.paymentStatus !== 'pendingAuthorization') return { status: share.paymentStatus };

  const paid = await checkPayment(share);
  if (!paid) throw new HttpsError('failed-precondition', 'Payment was not completed. Try again.');

  // Two partners can finish at the same moment, so the team's own status is
  // worked out from both shares inside the transaction.
  const { teamReady } = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(eRef)).data() as EntryDoc | undefined;
    if (!cur || cur.status !== 'active') throw new HttpsError('failed-precondition', 'This spot was already released.');
    if (!cur.shares) {
      tx.update(eRef, { ...paid });
      return { teamReady: true };
    }
    const shares = { ...cur.shares, [uid]: { ...cur.shares[uid], ...paid } };
    const status = overallStatus(shares);
    tx.update(eRef, {
      ...sharePatch(cur, uid, paid),
      paymentStatus: status,
      // The partner's day to answer starts once the captain is really in.
      ...(uid === cur.captainId ? { askedAt: Timestamp.now() } : {}),
    });
    return { teamReady: status === 'authorized' };
  });

  if (e.shares) {
    const t = (await db.doc(`tournaments/${e.tournamentId}`).get()).data() as { name: string };
    const other = e.userIds.find((u) => u !== uid)!;
    const myName = e.displayNames[e.userIds.indexOf(uid)];
    await notify({
      userId: other,
      title: teamReady ? `Your team is in` : `${myName} wants you as a partner`,
      body: teamReady
        ? `You and ${myName} have both paid your half for ${t.name}.`
        : `${myName} put you on their team for ${t.name} and paid their half. Accept and pay yours within 24 hours, or say no.`,
      deadlineCritical: true,
      link: `/tournaments/${e.tournamentId}`,
    });
  }
  if (teamReady) await maybeLockWhenFull(e.tournamentId); // last paid seat → lock now (#2)
  return { status: paid.paymentStatus as string };
});

/** A partner accepting a paid team: opens the card form for their own half. */
export const payMyShare = onCall<{ entryId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const eRef = db.doc(`entries/${req.data.entryId}`);
  const e = (await eRef.get()).data() as EntryDoc | undefined;
  const share = e?.shares?.[uid];
  if (!e || !share) throw new HttpsError('permission-denied', 'Not your entry.');
  if (e.status !== 'active') throw new HttpsError('failed-precondition', 'This spot was already released.');
  if (READY.includes(share.paymentStatus)) throw new HttpsError('failed-precondition', 'You already paid your half.');
  if (!stripeEnabled()) throw new HttpsError('failed-precondition', 'Payments are not configured yet.');
  const t = (await db.doc(`tournaments/${e.tournamentId}`).get()).data() as {
    status: string;
    formatId: string;
    entryFeeCents: number;
    adminFeePercent: number;
    maxEntries: number;
    registrationCloses: Timestamp;
    startsAt?: Timestamp;
  };
  if (t.status !== 'open') throw new HttpsError('failed-precondition', 'Registration is closed.');
  if (t.startsAt) await assertFree(uid, t.startsAt.toMillis(), e.tournamentId);
  // A form they opened and closed before leaves nothing behind.
  await voidShares(eRef.id, { ...e, shares: { [uid]: share } });
  const opened = await openPayment({
    uid,
    name: user.displayName,
    amountCents: perPlayer(t, (await getFormat(t.formatId)).teamSize).chargeCents,
    closesMs: t.registrationCloses.toMillis(),
    tournamentId: e.tournamentId,
    entryId: eRef.id,
  });
  await eRef.update(sharePatch(e, uid, opened.share));
  return { entryId: eRef.id, clientSecret: opened.clientSecret, paymentMode: opened.paymentMode };
});

async function backOutEntry(tournamentId: string, entryId: string) {
  await db.doc(`tournaments/${tournamentId}`).update({ entryIds: FieldValue.arrayRemove(entryId) });
  await db.doc(`entries/${entryId}`).delete();
}

/** Either partner can pull the team out before entries close, including to say no to an invite. */
export const withdrawEntry = onCall<{ entryId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const eRef = db.doc(`entries/${req.data.entryId}`);
  const e = (await eRef.get()).data() as EntryDoc | undefined;
  if (!e) throw new HttpsError('not-found', 'Entry not found.');
  if (!e.userIds.includes(uid)) throw new HttpsError('permission-denied', 'Not your entry.');
  if (e.status !== 'active') return { ok: true };
  const t = (await db.doc(`tournaments/${e.tournamentId}`).get()).data() as { status: string; name: string } | undefined;
  if (t?.status !== 'open') throw new HttpsError('failed-precondition', 'Too late to withdraw.');

  await releaseEntry(req.data.entryId, e, {});
  if (e.captainId === uid) await dropHold(e.tournamentId, uid);
  const paid = Object.values(e.shares ?? {}).some((s) => READY.includes(s.paymentStatus));
  for (const other of e.userIds.filter((u) => u !== uid)) {
    // A partner who was never asked yet has nothing to hear about.
    if (e.shares && !paid) continue;
    await notify({
      userId: other,
      title: `Your team is out of ${t.name}`,
      body: `${e.displayNames[e.userIds.indexOf(uid)] ?? 'Your partner'} pulled out, so your spot was released.${e.shares ? ' You were not charged.' : ''} You can enter again with someone else.`,
      deadlineCritical: true,
      link: `/tournaments/${e.tournamentId}`,
    });
  }
  await fillFromWaitlist(e.tournamentId);
  return { ok: true };
});

/** Give the seat back and let go of every hold. */
export async function releaseEntry(entryId: string, e: PayableEntry & { tournamentId: string; userIds: string[] }, why: Record<string, unknown>) {
  await voidShares(entryId, e);
  await db.doc(`tournaments/${e.tournamentId}`).update({ entryIds: FieldValue.arrayRemove(entryId) });
  await db.doc(`entries/${entryId}`).update({ status: 'withdrawn', ...why });
  await removeThreadMembers(e.tournamentId, e.userIds);
}

// ---------------------------------------------------------------------------
// closeRegistration — capture or void, seed, and build the draw. Normally fired
// by the scheduler at registrationCloses; organizers may trigger it manually.
// ---------------------------------------------------------------------------
export const closeRegistration = onCall<{ tournamentId: string }>(async (req) => {
  const uid = requireAuth(req.auth);
  const tRef = db.doc(`tournaments/${req.data.tournamentId}`);
  const t = (await tRef.get()).data();
  if (!t) throw new HttpsError('not-found', 'Tournament not found.');
  await requireOrganizer(uid, t.marketId);
  await runClose(req.data.tournamentId);
  return { ok: true };
});

/**
 * Lock-when-full (#2): a 2-player money match (or any instant event) that fills
 * should run the moment everyone's in, not wait for the registration deadline.
 * Only closes when every seat is taken AND payment-ready, and only for instant
 * events (organizer tournaments keep their own close timing).
 */
async function maybeLockWhenFull(tournamentId: string) {
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as
    | { status: string; isInstant?: boolean; maxEntries: number }
    | undefined;
  if (!t || t.status !== 'open' || !t.isInstant) return;
  const snap = await db.collection('entries').where('tournamentId', '==', tournamentId).where('status', '==', 'active').get();
  if (snap.size < t.maxEntries) return;
  const ready = snap.docs.filter((d) =>
    READY.includes((d.data() as { paymentStatus: string }).paymentStatus),
  );
  if (ready.length < t.maxEntries) return;
  await runClose(tournamentId);
}

/** The close routine, callable from the scheduler too. */
export async function runClose(tournamentId: string) {
  const tRef = db.doc(`tournaments/${tournamentId}`);
  // CLAIM the close before touching money. Lock-when-full, a double-tapped
  // payment confirm, and the hourly scheduler can all fire at once; only the
  // one that flips open → closing proceeds. A close that crashed mid-way is
  // re-claimable after 10 minutes (every money step below is retry-safe).
  const STALE_MS = 10 * 60_000;
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(tRef);
    const cur = snap.data() as { status: string; closingAt?: Timestamp } | undefined;
    if (!cur) return false;
    const stale = cur.status === 'closing' && (cur.closingAt?.toMillis() ?? 0) < Date.now() - STALE_MS;
    if (cur.status !== 'open' && cur.status !== 'filled' && !stale) return false;
    tx.update(tRef, { status: 'closing', closingAt: Timestamp.now() });
    return true;
  });
  if (!claimed) return;
  const t = (await tRef.get()).data() as any;

  const entriesSnap = await db.collection('entries').where('tournamentId', '==', tournamentId).where('status', '==', 'active').get();
  let entries = entriesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

  const isPaid = t.entryFeeCents > 0;

  // Entries whose payment was never completed lapse at close — they were never
  // committed money, so they don't count toward the field and aren't seeded.
  // ANY status that isn't payment-ready lapses (incl. a 'pending' left by a
  // setup failure), so no seat counts a fee that was never collected.
  if (isPaid) {
    const lapsed = entries.filter((e) => !READY.includes(e.paymentStatus));
    for (const e of lapsed) {
      await voidShares(e.id, e);
      await db.doc(`entries/${e.id}`).update({ status: 'withdrawn', paymentStatus: 'lapsed' });
      await tRef.update({ entryIds: FieldValue.arrayRemove(e.id) });
      for (const u of e.userIds as string[]) {
        await notify({
          userId: u,
          title: `${t.name}: entry dropped`,
          body: e.shares
            ? 'Both partners have to pay their half before entries close, so your spot was released. You were not charged.'
            : 'Your card details were never completed, so your spot was released. You were not charged.',
          deadlineCritical: true,
          link: `/tournaments/${tournamentId}`,
        });
      }
    }
    entries = entries.filter((e) => READY.includes(e.paymentStatus));
  }

  // Under the floor → void everything. Nobody is charged (§4).
  if (entries.length < t.minEntries) {
    await voidAllAuthorizations(tournamentId);
    await tRef.update({ status: 'cancelled' });
    await Promise.all(
      entries.flatMap((e) =>
        (e.userIds as string[]).map((u) =>
          notify({ userId: u, title: `${t.name} cancelled`, body: "It didn't fill. Your hold was released and nothing was charged.", deadlineCritical: true, link: `/tournaments/${tournamentId}` }),
        ),
      ),
    );
    return;
  }

  const teamSize = (await getFormat(t.formatId)).teamSize;

  // Collect the money — capture holds, charge saved methods. Per-entry
  // isolation: one declined card drops THAT entry, never jams the event.
  if (isPaid && stripeEnabled()) {
    const paidOk: typeof entries = [];
    for (const e of entries) {
      try {
        // An entry with no shares is paid by one person, whatever its size.
        const cost = e.shares
          ? perPlayer(t, teamSize)
          : itemizeEntry(t.entryFeeCents, t.adminFeePercent, { teamSize, maxEntries: t.maxEntries });
        await captureShares(tournamentId, e.id, e, cost);
        paidOk.push(e);
      } catch (err) {
        await db.doc(`entries/${e.id}`).update({ status: 'withdrawn', paymentStatus: 'captureFailed' });
        await tRef.update({ entryIds: FieldValue.arrayRemove(e.id) });
        const whose = err instanceof DeclinedShare ? err.uid : e.captainId;
        for (const u of e.userIds as string[]) {
          await notify({
            userId: u,
            title: `${t.name}: card declined`,
            body:
              u === whose
                ? 'Your entry fee could not be collected, so your spot was released. Update your card and re-enter if registration reopens.'
                : 'Your partner’s card was declined, so your team’s spot was released. You get back anything you paid.',
            deadlineCritical: true,
            link: `/tournaments/${tournamentId}`,
          });
        }
        console.error(`capture failed for entry ${e.id}: ${(err as Error).message}`);
      }
    }
    entries = paidOk;

    // Declines dropped the field under the floor → refund everyone who WAS
    // charged and cancel. Nobody pays for an event that didn't run.
    if (entries.length < t.minEntries) {
      for (const e of entries) {
        await refundShares(e.id, e);
        await db.doc(`entries/${e.id}`).update({ paymentStatus: 'refunded' });
        for (const u of e.userIds as string[]) await notify({ userId: u, title: `${t.name} cancelled`, body: 'Too many payment failures left the field short. Your full payment was refunded, fee included.', deadlineCritical: true, link: `/tournaments/${tournamentId}` });
      }
      await tRef.update({ status: 'cancelled' });
      return;
    }
  }

  // Seed by combined index (lower = better = seed 1); registration order breaks ties.
  entries.sort((a, b) => a.combinedIndex - b.combinedIndex);
  const batch = db.batch();
  entries.forEach((e, i) => batch.update(db.doc(`entries/${e.id}`), { seed: i + 1 }));
  await batch.commit();

  const entriesBySeed = entries.map((e) => e.id);
  const format = (await db.doc(`formats/${t.formatId}`).get()).data() as any;

  // Branch on the FORMAT, not the structure flag — a stroke-play format must
  // never build a bracket even if an organizer left structure at its default.
  let bracketRounds = 0;
  if (format?.scoring === 'matchPlay' && t.structure !== 'pods') {
    const res = await createBracketMatches(tournamentId, entriesBySeed);
    bracketRounds = res.bracketRounds;
    // CARRY THE TEE TIME THROUGH (#1): a heads-up event where the creator
    // already picked a time + course is a "join my tee time" — don't force the
    // two players back into availability negotiation. Open the single match
    // already SCHEDULED at the event's time, with the default scorekeeper set.
    if (t.startsAt && entries.length === 2) {
      const mref = db.doc(`matches/${tournamentId}_r1_m0`);
      const keeper = (await mostPlayed(entries.map((e) => e.userIds[0]))) ?? entries[0].userIds[0];
      await mref.update({
        'scheduling.agreedTime': t.startsAt,
        'scheduling.placeId': t.placeId ?? null,
        'scheduling.bookedBy': t.createdBy,
        status: 'scheduled',
        scorekeeperUid: keeper,
      });
    }
  } else if (t.structure === 'pods' || format?.advancement === 'roundRobin') {
    const pods = makePods(entriesBySeed);
    await createPodMatches(tournamentId, pods);
  } else {
    // Stroke play (gross foursome, multi-round) — scorecards, no matches. The
    // stroke rule freezes here: gross formats get no strokes; net/allowance
    // formats (flat percent OR the 35/15 two-man scramble spec) get a playing
    // handicap from the designated course's tee data. When the format names no
    // designated courses, the event's own placeId serves — an instant scramble
    // at Swope gets real net scoring without a format edit.
    const rounds = format?.rounds ?? 1;
    const designated: string[] = format?.designatedCourses?.length
      ? format.designatedCourses
      : t.placeId
        ? Array.from({ length: rounds }, () => t.placeId as string)
        : [];

    // FLIGHTS — assigned + frozen HERE, as the entry schema always promised.
    // Bands come from the tour stop when one exists; otherwise a field of 8+
    // with a flighted format splits into even bands by frozen combined index.
    let bands: { name: string; min: number; max: number }[] | null = null;
    const stop = (await db.doc(`tourStops/${tournamentId}`).get()).data() as
      | { flights?: { min: number; max: number }[] }
      | undefined;
    const planned = (t as { handicapGroups?: { min: number; max: number }[] }).handicapGroups;
    if (planned?.length) {
      // A pair goes by the average of the two.
      const size = format?.teamSize ?? 1;
      const groups = mergeSmallGroups(planned, entries.map((e) => e.combinedIndex / size));
      if (groups.length < planned.length) await tRef.update({ handicapGroups: groups });
      bands = groups.map((g) => ({ name: rangeLabel([g.min, g.max]), min: g.min * size, max: g.max * size + 0.05 * size }));
    } else if (stop?.flights?.length) {
      bands = stop.flights.map((f, i) => ({
        name: String.fromCharCode(65 + i),
        min: f.min,
        max: f.max,
      }));
    } else if (format?.flightBy && format.flightBy !== 'none' && entries.length >= 8) {
      const n = entries.length >= 18 ? 3 : 2;
      const per = Math.ceil(entries.length / n);
      bands = Array.from({ length: n }, (_, i) => {
        const slice = entries.slice(i * per, (i + 1) * per); // sorted by index above
        return {
          name: String.fromCharCode(65 + i),
          min: i === 0 ? -20 : slice[0]?.combinedIndex ?? 99,
          max: i === n - 1 ? 99 : slice[slice.length - 1]?.combinedIndex ?? 99,
        };
      });
    }
    if (bands) {
      const fBatch = db.batch();
      for (const e of entries) {
        // Below every band's floor (a plus/scratch index under a stop's
        // configured min) belongs in the TOP flight, not the bottom — the
        // fallback must be the first band, never the last.
        const band =
          bands.find((b) => e.combinedIndex >= b.min && e.combinedIndex <= b.max) ??
          (e.combinedIndex < bands[0].min ? bands[0] : bands[bands.length - 1]);
        e.flight = band.name;
        fBatch.update(db.doc(`entries/${e.id}`), { flight: band.name });
      }
      await fBatch.commit();
    }

    // An instant net event overrides the format's (null) allowance with its
    // stored percent so the net division actually gets strokes.
    // A net event with strokes switched off plays straight up.
    const allowance = t.strokes === 'none' ? null : t.handicapAllowanceOverride ?? format?.handicapAllowance ?? null;
    await createScorecards(
      tournamentId,
      entries.map((e) => ({
        id: e.id,
        userIds: e.userIds,
        combinedIndex: e.combinedIndex,
        indexes: e.indexes,
      })),
      rounds,
      designated,
      allowance,
      t.roundDeadlineDays ?? 7,
      (t.startsAt as Timestamp | undefined)?.toMillis() ?? null,
    );

    // LIVE SCORING: assign playing groups for round 1 so ONE scorekeeper per
    // group enters holes live (saveStrokeHole), and everyone watches the
    // leaderboard. Default keeper = the first entry's captain; any member can
    // claim it. Groups of up to groupSize (default 4), by seed order.
    const groupSize = Math.max(2, format?.groupSize ?? 4);
    const holeCount = format?.holes ?? 18;
    const groupPlace = designated[0] ?? t.placeId ?? '';
    const gBatch = db.batch();
    // Even groups, so five players go 3 and 2 and nobody keeps their own score.
    const groupCount = Math.ceil(entries.length / groupSize);
    const pairs = entries.filter((e) => e.friendOf).map((e) => [e.friendOf, e.captainId] as [string, string]);
    const teeGroups = groupFriends(
      Array.from({ length: groupCount }, (_, gi) =>
        entries.slice(Math.ceil((gi * entries.length) / groupCount), Math.ceil(((gi + 1) * entries.length) / groupCount)),
      ),
      pairs,
    );
    for (const [gi, slice] of teeGroups.entries()) {
      // Default scorekeeper = the group member with the most rounds played on
      // the app (reliability with the flow, never handicap). One-tap claimable.
      // Someone who didn't come with a friend, when there is one, so nobody writes down their friend's score.
      const paired = new Set(pairs.filter((p) => p.every((u) => slice.some((e) => e.userIds.includes(u)))).flat());
      const neutral = slice.filter((e) => !e.userIds.some((u: string) => paired.has(u)));
      const from = neutral.length ? neutral : slice;
      const keeper = (await mostPlayed(from.map((e) => e.userIds[0]))) ?? from[0].userIds[0];
      gBatch.set(db.doc(`scoreGroups/${tournamentId}_g${gi}`), {
        tournamentId,
        groupIndex: gi,
        round: 1,
        entryIds: slice.map((e) => e.id),
        placeId: groupPlace,
        holeCount,
        scorekeeperUid: keeper,
        status: 'live',
      });
    }
    await gBatch.commit();
  }

  await tRef.update({ status: 'inProgress', bracketRounds });

  // Commitment reputation for everyone in the field.
  await Promise.all(
    entries.flatMap((e) =>
      (e.userIds as string[]).map((u) =>
        notify({
          userId: u,
          title: `${t.name} is locked in`,
          body:
            format?.scoring === 'matchPlay'
              ? entries.length === 2
                ? 'Your match is set. Confirm the tee time, chat, and keep score inside.'
                : t.firstRoundAt
                  ? `The draw is made. Round one is ${teeText((t.firstRoundAt as Timestamp).toMillis())}, unless you and your opponent agree on another time.`
                  : 'The draw is made. Open your match to schedule it.'
              : 'The field is locked. Your group and live scoring are on the event page.',
          deadlineCritical: true,
          link: `/tournaments/${tournamentId}`,
        }),
      ),
    ),
  );
}

async function voidAllAuthorizations(tournamentId: string) {
  if (!stripeEnabled()) return;
  const entries = await db.collection('entries').where('tournamentId', '==', tournamentId).get();
  for (const d of entries.docs) {
    await voidShares(d.id, d.data() as PayableEntry);
  }
}
