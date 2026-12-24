/**
 * Instant events: the standard fee (addendum §2).
 *
 * Members do not create money games; they INSTANTIATE PRE-APPROVED TEMPLATES.
 * The template is the organizer's act: it fixes the format, field size, fee
 * bounds, allowed payout shapes, and the admin fee. A member picks one, sets
 * course/date/fee within bounds, and the event is created immediately — a real
 * tournament with a published payout table and an itemized fee. No review.
 *
 * Hard constraints enforced here, in code:
 *   - the stake is one of the set amounts, inside the template's bounds
 *   - payout shape from the template's allowed list — never free-form
 *   - payout table written to the event and FROZEN at creation
 *   - creator MAY compete (the platform takes the fee, not the creator)
 *   - above the template's high-stakes threshold, stricter eligibility applies
 *
 * Nothing here touches hard line 7a: a player-arranged stakes match is still
 * never raked, held, or routed. The distinction is template-instantiated
 * (allowed, fee applies) vs. privately arranged (allowed, zero fee, zero money
 * handling).
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireAuth, requireActive, requirePromoter, addThreadMembers } from './shared';
import { isDaylightTeeTime } from './engine/scheduling';
import { assertFree, isGhinVerified, usesStrokes } from './tournaments';
import { isStake, VERIFIED_STAKE_CENTS } from './engine/money';
import { isHoleGame, type SidePots } from './engine/holegames';
import { hostingFor, type HostingAsk } from './hosting';
import { notify } from './lib/notify';
import { rangeLabel, HIGH_STAKES_ELIGIBILITY, DEFAULT_PAID_ELIGIBILITY, FREE_ELIGIBILITY } from './engine/eligibility';

/** Payout shape presets (addendum §3). Keys are the template's allowed list. */
export const PAYOUT_SHAPES: Record<string, { place: number; sharePercent: number }[]> = {
  winnerTakeAll: [{ place: 1, sharePercent: 100 }],
  skins: [], // split over the skins won, worked out at completion
  game: [], // the game itself decides the split
  '70_30': [
    { place: 1, sharePercent: 70 },
    { place: 2, sharePercent: 30 },
  ],
  '60_30_10': [
    { place: 1, sharePercent: 60 },
    { place: 2, sharePercent: 30 },
    { place: 3, sharePercent: 10 },
  ],
};

interface TemplateDoc {
  marketId: string;
  name: string;
  formatId: string;
  fieldSize: number; // maximum field
  fieldSizeMin?: number; // minimum to run; omitted = runs full or not at all
  sizes?: number[]; // the creator picks one of these instead of fieldSize
  indexRange?: [number, number] | null; // tier-banded template (C/D-only etc.)
  entryFeeMinCents: number;
  entryFeeMaxCents: number;
  allowedPayoutShapes: string[];
  adminFeePercent: number;
  // Net-capable stroke templates split the purse gross + net, so a mixed
  // crew ($8–$22) competes fairly instead of the low index sweeping. Net uses
  // the chosen course's rating when supported, else a percentage of full index
  // (rough but universally available — the casual-crew reality).
  netCapable?: boolean;
  netAllowancePercent?: number; // e.g. 0.9; applies to the net division
  active: boolean;
}

interface CourseLite {
  name: string;
  accessType?: string;
  holePars?: number[] | null;
}

/** The others in a posted round, when this player is in it and it has no game yet. */
async function roundGroup(round: FirebaseFirestore.DocumentReference | null, uid: string): Promise<string[]> {
  if (!round) return [];
  const p = (await round.get()).data() as { createdBy: string; joinedUserIds: string[]; booking: string; gameId?: string | null } | undefined;
  const all = p ? [p.createdBy, ...p.joinedUserIds] : [];
  if (!all.includes(uid)) throw new HttpsError('permission-denied', 'Join the round first.');
  if (p!.booking !== 'booked') throw new HttpsError('failed-precondition', 'Book the tee time first, so the game starts at the right time.');
  const old = p!.gameId ? (await db.doc(`tournaments/${p!.gameId}`).get()).data()?.status : null;
  if (old && old !== 'cancelled') throw new HttpsError('failed-precondition', 'Someone in your group already set up the game. It’s on the round page.');
  return all.filter((u) => u !== uid);
}

export const createInstantEvent = onCall<{
  templateId: string;
  placeId: string | null;
  startsAt: number; // epoch ms
  entryFeeCents: number;
  payoutShape: string;
  name?: string;
  /**
   * 'either' is for a one-on-one or 2v2 match: whoever joins settles it with
   * you before the first tee. Everything else is on or off.
   */
  strokes?: 'full' | 'none' | 'either';
  /** Only players this close to the creator's handicap can join. Leave out for anyone. */
  within?: number | null;
  /** How many can play, for a game that comes in sizes. */
  players?: number;
  /** Side pots on a skins game: part of the stakes for the low round and closest to the pin. */
  sidePots?: SidePots | null;
  /** Needed at a private club: the creator is a member and brings the others as guests. */
  hosting?: HostingAsk | null;
  /** The posted round this stake is for. Its group is told, and the round links to the game. */
  roundPostId?: string | null;
}>(async (req) => {
  const uid = requireAuth(req.auth);
  const user = await requireActive(uid);
  const { templateId, placeId, startsAt, entryFeeCents, payoutShape, within = null } = req.data;
  // Nobody gets strokes in a free game.
  const asked = entryFeeCents === 0 ? 'none' : (req.data.strokes ?? 'full');

  const tpl = (await db.doc(`eventTemplates/${templateId}`).get()).data() as TemplateDoc | undefined;
  if (!tpl || !tpl.active) throw new HttpsError('not-found', 'Template not available.');
  if (tpl.marketId !== user.marketId) throw new HttpsError('permission-denied', 'Template is for another market.');

  if (entryFeeCents === 0) requirePromoter(user);

  // Market must have paid events enabled for a paid instant event.
  if (entryFeeCents > 0) {
    const market = (await db.doc(`markets/${user.marketId}`).get()).data() as { paidEventsEnabled: boolean } | undefined;
    if (!market?.paidEventsEnabled) {
      throw new HttpsError('failed-precondition', 'Paid events are not enabled for this market.');
    }
  }

  // Fee inside template bounds — no arbitrary amounts.
  if (
    !Number.isInteger(entryFeeCents) ||
    entryFeeCents < tpl.entryFeeMinCents ||
    entryFeeCents > tpl.entryFeeMaxCents
  ) {
    throw new HttpsError(
      'invalid-argument',
      `Entry fee must be between $${tpl.entryFeeMinCents / 100} and $${tpl.entryFeeMaxCents / 100}.`,
    );
  }

  // Shape from the template's allowed list — never free-form.
  if (!tpl.allowedPayoutShapes.includes(payoutShape) || !PAYOUT_SHAPES[payoutShape]) {
    throw new HttpsError('invalid-argument', 'Payout shape not allowed by this template.');
  }

  // A game needs time to fill and lock before the tee time — at least 30 min.
  if (!startsAt || startsAt < Date.now() + 30 * 60 * 1000) {
    throw new HttpsError('invalid-argument', 'Pick a tee time at least 30 minutes out.');
  }
  if (!isDaylightTeeTime(startsAt)) {
    throw new HttpsError('invalid-argument', 'Pick a tee time between 5 AM and 8 PM.');
  }
  const course = placeId ? ((await db.doc(`courses/${placeId}`).get()).data() as CourseLite | undefined) : undefined;
  if (!course) {
    throw new HttpsError('invalid-argument', 'Pick the course, so players know where they’re going.');
  }

  const format = (await db.doc(`formats/${tpl.formatId}`).get()).data() as
    | { scoring: string; handicapAllowance: { type?: string } | null; teamSize?: number; holes?: number }
    | undefined;
  const teamSize = Math.max(1, format?.teamSize ?? 1);

  const fieldSize = req.data.players ?? tpl.fieldSize;
  if (fieldSize !== tpl.fieldSize && !tpl.sizes?.includes(fieldSize)) {
    throw new HttpsError('invalid-argument', 'Pick how many can play from the list.');
  }
  // One group runs a player short. Bigger games need more than half to turn up.
  const minEntries = tpl.sizes && fieldSize > 4 ? fieldSize / 2 + 1 : (tpl.fieldSizeMin ?? tpl.fieldSize);

  const { lowRound = false, closestHole = null } = req.data.sidePots ?? {};
  if ((lowRound || closestHole !== null) && format?.scoring !== 'skins') {
    throw new HttpsError('invalid-argument', 'Side pots are for skins games.');
  }
  if (closestHole !== null) {
    if (!Number.isInteger(closestHole) || closestHole < 1 || closestHole > (format?.holes ?? 18)) {
      throw new HttpsError('invalid-argument', 'Pick the hole for closest to the pin.');
    }
    const par = course.holePars?.[closestHole - 1];
    if (par && par !== 3) throw new HttpsError('invalid-argument', `Hole ${closestHole} is a par ${par}. Closest to the pin needs a par 3.`);
  }

  const hosting = hostingFor(course, req.data.hosting);
  if (hosting && (fieldSize > 4 || teamSize > 1)) {
    throw new HttpsError('invalid-argument', 'At a private club, keep it to one group of up to four, each playing for themselves.');
  }
  if (entryFeeCents > 0 && !isStake(entryFeeCents, teamSize)) {
    throw new HttpsError('invalid-argument', 'Pick one of the set stakes: $20, $50, $100 or $200 a player.');
  }
  const isMatch = format?.scoring === 'matchPlay' && tpl.fieldSize === 2;
  if (!['full', 'none', 'either'].includes(asked) || (asked === 'either' && !isMatch)) {
    throw new HttpsError('invalid-argument', 'Say whether the game is played with strokes.');
  }
  // A game whose format gives no strokes says so, whatever was asked for.
  const strokes = format && usesStrokes(format, asked, !!tpl.netCapable) ? asked : 'none';
  if (within != null && ![3, 5, 8].includes(within)) {
    throw new HttpsError('invalid-argument', 'Pick who can join from the list.');
  }
  // The creator plays too, so they have to be able to get into their own game.
  const mine = user.handicap.index;
  if (tpl.indexRange && (mine < tpl.indexRange[0] || mine > tpl.indexRange[1])) {
    throw new HttpsError('failed-precondition', `This game is for handicaps ${rangeLabel(tpl.indexRange)}. Yours doesn’t fit, so pick another one.`);
  }
  // Money on a handicap needs a checked one: strokes, or a game for a band.
  const needsGhin = entryFeeCents > 0 && (strokes !== 'none' || !!tpl.indexRange);
  if (needsGhin && !isGhinVerified(user)) {
    throw new HttpsError(
      'failed-precondition',
      strokes !== 'none'
        ? 'Playing for money with strokes needs a verified GHIN handicap. Pick “No strokes”, or get verified on the Me page.'
        : 'This game needs a verified GHIN handicap. You can get verified on the Me page.',
    );
  }
  await assertFree(uid, startsAt, null);

  // NET DIVISION for a mixed crew. A net-capable stroke template splits the
  // purse gross + net: gross crowns the best golf straight up, net gives the
  // 22 a real chance. Net uses the chosen course's rating when it's supported,
  // otherwise a percentage of full index (rough but always available — what a
  // weekend crew actually does). handicapAllowanceOverride tells runClose how
  // to freeze each card's strokes.
  let divisionMode = 'grossOnly';
  let handicapAllowanceOverride: { percent: number; ratinglessOk: true } | null = null;
  const netAllowance = tpl.netAllowancePercent ?? 0.9;
  const shape = PAYOUT_SHAPES[payoutShape];
  let payoutTable: { division: string; place: number; sharePercent: number }[];
  if (tpl.netCapable && isHoleGame(format?.scoring) && strokes !== 'none') {
    divisionMode = 'netOnly';
    handicapAllowanceOverride = { percent: netAllowance, ratinglessOk: true };
    payoutTable = [];
  } else if (tpl.netCapable && format?.scoring === 'strokePlay' && strokes !== 'none') {
    // Split each place's share in half across gross and net (largest-remainder
    // keeps the table summing to 100).
    divisionMode = 'both';
    handicapAllowanceOverride = { percent: netAllowance, ratinglessOk: true };
    payoutTable = shape.flatMap((r) => {
      const grossShare = Math.round(r.sharePercent / 2);
      return [
        { division: 'gross', place: r.place, sharePercent: grossShare },
        { division: 'net', place: r.place, sharePercent: r.sharePercent - grossShare },
      ];
    });
  } else {
    payoutTable = shape.map((r) => ({ division: 'gross', ...r }));
  }

  // The top stake is for verified handicaps, compared PER PLAYER, not per team
  // entry: a $40 scramble team is a $20 game to each player.
  const highStakes = entryFeeCents / teamSize >= VERIFIED_STAKE_CENTS;
  if (highStakes && !isGhinVerified(user)) {
    throw new HttpsError('failed-precondition', 'The $200 stake is for players with a verified GHIN handicap.');
  }
  // Under $200, a game with no strokes is open to anyone: lowest score wins and
  // there's no handicap to fake. So it skips the 14-day wait and the index check.
  let eligibility: Record<string, unknown>;
  if (highStakes) {
    eligibility = { ...HIGH_STAKES_ELIGIBILITY };
  } else if (entryFeeCents > 0) {
    eligibility = {
      ...DEFAULT_PAID_ELIGIBILITY,
      requiresVerifiedIndex: false,
      requiresGhinVerified: needsGhin,
      minEventsCompleted: 0,
      minAttendanceRate: 0,
      minAccountAgeDays: 0,
    };
    delete (eligibility as { minAttestedRounds?: number }).minAttestedRounds;
  } else {
    eligibility = { ...FREE_ELIGIBILITY };
  }
  // Tier-banded templates ("C/D only") carry their band into eligibility.
  if (tpl.indexRange) eligibility.indexRange = tpl.indexRange;
  else if (within != null) {
    const r = (n: number) => Math.round(n * 10) / 10;
    eligibility.indexRange = [r(mine - within), r(mine + within)];
  }

  // Registration closes shortly before the round so authorize/capture works the
  // same as any tournament (capture at close, void under minimum).
  const closes = startsAt - 2 * 3_600_000;

  const round = req.data.roundPostId ? db.doc(`roundPosts/${req.data.roundPostId}`) : null;
  const group = await roundGroup(round, uid);

  const ref = db.collection('tournaments').doc();
  await ref.set({
    marketId: user.marketId,
    formatId: tpl.formatId,
    gameName: tpl.name, // still says what it is after a custom name
    creatorName: user.displayName, // public, like on a posted round
    creatorIndex: mine,
    createdBy: uid, // creator MAY compete — the platform takes the fee, not them
    createdFromTemplateId: templateId,
    name: req.data.name?.slice(0, 80) || tpl.name,
    description: '',
    entryFeeCents,
    adminFeePercent: tpl.adminFeePercent, // frozen at creation
    payoutTable, // FROZEN at creation
    divisionMode,
    strokes,
    handicapAllowanceOverride, // null for gross; percent+ratinglessOk for net
    doubleDipRule: 'onePrizePerPlayer',
    prizeType: 'cashPurse',
    sponsoredPrizes: null,
    // Small games run full or not at all; bigger fields (e.g. the Saturday
    // Classic's 8–16) set fieldSizeMin so the event runs once viable. Under
    // minimum at close, every authorization is voided — nobody is charged.
    minEntries,
    maxEntries: fieldSize,
    registrationOpens: Timestamp.now(),
    registrationCloses: Timestamp.fromMillis(Math.max(closes, Date.now() + 15 * 60_000)),
    startsAt: Timestamp.fromMillis(startsAt),
    placeId,
    hosting,
    sidePots: lowRound || closestHole !== null ? { lowRound, closestHole } : null,
    eligibility,
    structure: 'singleRound',
    roundDeadlineDays: 1,
    // Baseline ground rules on every money game — the rest is first-tee talk.
    rules:
      'Everyone pays for their own tee time, at the course. What you pay here covers your stake and the fee only. ' +
      'No gimmes outside match play. Putt everything out. ' +
      'Agree any local relief (lift-clean-place, lateral drops) on the first tee, never after.',
    status: 'open', // live immediately — no review, no waiting
    entryIds: [],
    isInstant: true,
  });
  if (round) {
    await round.update({ gameId: ref.id });
    for (const userId of group) {
      await notify({
        userId,
        title: `${user.displayName} set up the $${entryFeeCents / 100 / teamSize} game`,
        body: 'It’s for the round you’re in together. Enter before entries close, two hours before the tee time.',
        deadlineCritical: true,
        link: `/tournaments/${ref.id}`,
      });
    }
  }

  // The creator organizes in the field chat even before anyone enters.
  await addThreadMembers(ref.id, [uid]);
  return { tournamentId: ref.id };
});
