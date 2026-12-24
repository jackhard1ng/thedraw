/**
 * Client wrappers for Cloud Functions callables.
 *
 * Anything that touches money or advances a bracket runs in a Cloud Function;
 * clients never write those documents (§3). This file is the full callable
 * surface across all phases — the authoritative contract the UI builds against.
 */
import type { RoughRound } from '@/lib/roughHandicap';
import type { SidePots } from '@/lib/holegames';
import type { MatchRuleChoices } from '@/types/models';
import { httpsCallable } from 'firebase/functions';
import { functions } from '@/lib/firebase';
import type {
  DivisionMode,
  DoubleDipRule,
  Eligibility,
  HandicapSource,
  PayoutRow,
  PrizeType,
  ReportTargetType,
  TournamentStructure,
} from '@/types/models';

// ---- Phase 1: the board -----------------------------------------------------
export const joinRound = httpsCallable<{ postId: string; bringing?: number }, { status: string }>(
  functions,
  'joinRound',
);
/** A private club's host picks who plays, so you ask first. */
export const askToJoin = httpsCallable<{ scope: 'post' | 'event'; id: string }, { ok: boolean }>(functions, 'askToJoin');
export const answerJoinRequest = httpsCallable<{ requestId: string; accept: boolean }, { ok: boolean }>(
  functions,
  'answerJoinRequest',
);
export const leaveRound = httpsCallable<{ postId: string }, { status: string }>(
  functions,
  'leaveRound',
);
/** Settling the course and time with the group. */
export const suggestTeeTime = httpsCallable<{ postId: string; placeId: string; teeTime: number; give: number }, { ok: boolean }>(functions, 'suggestTeeTime');
export const answerTeeTime = httpsCallable<
  { postId: string; suggestionId: string; answer: 'yes' | 'no' | 'drop' | 'settle' },
  { settled: boolean }
>(functions, 'answerTeeTime');
export const markRoundBooked = httpsCallable<{ postId: string; teeTime: number; photo: string | null }, { ok: boolean }>(functions, 'markRoundBooked');
export const cancelRound = httpsCallable<{ postId: string }, { ok: boolean }>(functions, 'cancelRound');
export const editRound = httpsCallable<
  {
    postId: string;
    title?: string | null;
    description?: string | null;
    teeTime?: number;
    placeId?: string | null;
    slotsTotal?: number;
    handicapPref?: 'any' | 'similar';
  },
  { ok: boolean }
>(functions, 'editRound');
export const submitReport = httpsCallable<
  { targetType: ReportTargetType; targetId: string; reason: string; context?: string },
  { reportId: string }
>(functions, 'submitReport');
export const blockUser = httpsCallable<{ blockedId: string }, { ok: boolean }>(
  functions,
  'blockUser',
);
export const unblockUser = httpsCallable<{ blockedId: string }, { ok: boolean }>(
  functions,
  'unblockUser',
);
export const deleteAccount = httpsCallable<Record<string, never>, { ok: boolean }>(
  functions,
  'deleteAccount',
);

// ---- Phase 2/3: tournaments -------------------------------------------------
export interface CreateTournamentInput {
  formatId: string;
  name: string;
  description: string;
  entryFeeCents: number; // 0 for free events (Phase 2)
  adminFeePercent: number;
  payoutTable: PayoutRow[];
  divisionMode: DivisionMode;
  doubleDipRule: DoubleDipRule;
  prizeType: PrizeType;
  sponsoredPrizes?: { place: number; description: string; value: string }[] | null;
  minEntries: number;
  maxEntries: number;
  registrationOpens: number; // epoch ms (UTC)
  registrationCloses: number;
  eligibility?: Partial<Eligibility>;
  structure: TournamentStructure;
  /** Match play brackets: round one's set tee time, then one round a week. */
  firstRoundAt?: number | null;
  roundDeadlineDays: number;
  fromRequestId?: string;
  placeId?: string | null;
  startsAt?: number | null; // one-day event: players confirm before it
  hostPurse?: number[] | null; // cents by place, put up by the host
  hostNote?: string | null;
  handicapGroups?: [number, number][] | null;
  strokes?: 'full' | 'none';
}
export const createTournament = httpsCallable<CreateTournamentInput, { tournamentId: string }>(
  functions,
  'createTournament',
);
export const publishTournament = httpsCallable<{ tournamentId: string }, { ok: boolean }>(
  functions,
  'publishTournament',
);
export const cancelTournament = httpsCallable<{ tournamentId: string }, { ok: boolean }>(
  functions,
  'cancelTournament',
);

// Enter: singles or a team (partnerId for a one-off, teamId for a persistent team).
export const enterTournament = httpsCallable<
  { tournamentId: string; partnerId?: string; teamId?: string; teamName?: string; inviteId?: string },
  {
    /** Null when a free team is waiting for the partner to accept (`invited`). */
    entryId: string | null;
    clientSecret: string | null;
    paymentMode: 'authorize' | 'setup' | null;
    invited?: string;
  }
>(functions, 'enterTournament');
// Paid teams: a partner accepts by opening their own card form.
export const payMyShare = httpsCallable<
  { entryId: string },
  { entryId: string; clientSecret: string | null; paymentMode: 'authorize' | 'setup' }
>(functions, 'payMyShare');
// After Stripe Elements succeeds, this verifies with Stripe and flips the
// entry to its real payment state (authorized / methodSaved).
export const confirmEntryPayment = httpsCallable<
  { entryId: string },
  { status: string }
>(functions, 'confirmEntryPayment');
export const withdrawEntry = httpsCallable<{ entryId: string }, { ok: boolean }>(
  functions,
  'withdrawEntry',
);
// Normally scheduled at registrationCloses; organizers can trigger manually.
export const closeRegistration = httpsCallable<{ tournamentId: string }, { ok: boolean }>(
  functions,
  'closeRegistration',
);

// ---- Matches: scheduling + results (deterministic machinery, §5) -----------
export const submitAvailability = httpsCallable<
  { matchId: string; dates: number[] },
  { ok: boolean; status: string }
>(functions, 'submitAvailability');
// Named requestExtension (not useExtension) so it isn't mistaken for a React
// hook; the underlying Cloud Function is still 'useExtension'.
export const requestExtension = httpsCallable<{ matchId: string }, { ok: boolean }>(
  functions,
  'useExtension',
);
export const setAgreedTime = httpsCallable<
  { matchId: string; agreedTime: number; placeId?: string | null },
  { ok: boolean }
>(functions, 'setAgreedTime');
export const setMatchCourse = httpsCallable<{ matchId: string; placeId: string }, { ok: boolean }>(
  functions,
  'setMatchCourse',
);
export const submitResult = httpsCallable<
  { matchId: string; winnerEntryId: string; margin: string; photo?: string | null },
  { ok: boolean; status: 'complete' | 'awaitingConfirmation' }
>(functions, 'submitResult');
export const confirmResult = httpsCallable<{ matchId: string }, { ok: boolean }>(
  functions,
  'confirmResult',
);
export const disputeResult = httpsCallable<
  { matchId: string; note: string },
  { ok: boolean }
>(functions, 'disputeResult');
export const markTeeBooked = httpsCallable<
  { matchId: string; booked: boolean; teeTime?: number; photo?: string | null },
  { ok: boolean }
>(functions, 'markTeeBooked');

// Stroke-play scorecards (gross foursome, multi-round stroke play).
export const submitRoundScore = httpsCallable<
  { tournamentId: string; round: number; gross: number },
  { ok: boolean; status: string }
>(functions, 'submitRoundScore');
export const confirmRoundScore = httpsCallable<
  { scorecardId: string },
  { ok: boolean }
>(functions, 'confirmRoundScore');
export const disputeRoundScore = httpsCallable<
  { scorecardId: string; note: string },
  { ok: boolean }
>(functions, 'disputeRoundScore');

// ---- Live scoring (hole-by-hole; a scorekeeper per group) ------------------
export const claimScorekeeper = httpsCallable<
  { scope: 'group' | 'match'; id: string },
  { ok: boolean }
>(functions, 'claimScorekeeper');
export const saveStrokeHole = httpsCallable<
  { groupId: string; hole: number; scores: Record<string, number> },
  { ok: boolean }
>(functions, 'saveStrokeHole');
export const finalizeGroup = httpsCallable<
  { groupId: string; pickedUp?: string[]; noShow?: string[]; closestUnknown?: boolean },
  { ok: boolean }
>(functions, 'finalizeGroup');
export const reportNoShow = httpsCallable<{ matchId: string }, { ok: boolean }>(functions, 'reportNoShow');
export const setClosest = httpsCallable<{ tournamentId: string; entryId: string | null }, { ok: boolean }>(
  functions,
  'setClosest',
);
export const postGroupTotals = httpsCallable<
  { groupId: string; totals: Record<string, number> },
  { ok: boolean }
>(functions, 'postGroupTotals');
export const saveMatchHole = httpsCallable<
  { matchId: string; hole: number; scores: Record<string, number>; wonBy?: string | null },
  { ok: boolean }
>(functions, 'saveMatchHole');
export const checkMatchHoles = httpsCallable<{ matchId: string; wrongHole?: number | null; rightHole?: number | null }, { ok: boolean }>(functions, 'checkMatchHoles');
export const finalizeMatchScores = httpsCallable<
  { matchId: string },
  { ok: boolean; margin: string; final: boolean }
>(functions, 'finalizeMatchScores');

// ---- Cancellation ladder (§5). Green fees are never handled by the app. ----
export const cancelScheduledMatch = httpsCallable<
  { matchId: string },
  { ok: boolean; outcome: 'rescheduled' | 'rescheduled-late' | 'forfeited' }
>(functions, 'cancelScheduledMatch');

// ---- Courses: upsert a listed course from a Places pick (only write path) --
export const ensureCourse = httpsCallable<
  {
    placeId: string;
    name: string;
    address: string;
    location: { lat: number; lng: number } | null;
  },
  { created: boolean }
>(functions, 'ensureCourse');

// ---- Messages to one player --------------------------------------------------
export const sendDirectMessage = httpsCallable<
  { to: string; text: string; about?: { scope: 'post' | 'event'; id: string } | null },
  { ok: boolean }
>(functions, 'sendDirectMessage');

// ---- Ask golfers you know into a round
export const inviteToRound = httpsCallable<{ postId: string; userIds: string[] }, { invited: number }>(functions, 'inviteToRound');

// ---- Run it back: clone a completed round for next week, group pre-invited -
export const rerunPost = httpsCallable<{ postId: string }, { postId: string }>(
  functions,
  'rerunPost',
);

// ---- Confirm a tee time on a board post / draw group (booker-only) ---------
export const confirmTeeTime = httpsCallable<
  { postId: string; teeTime: number; placeId?: string | null; courseName?: string | null },
  { ok: boolean }
>(functions, 'confirmTeeTime');

// ---- Attestation (the §P3 witness — feeds minAttestedRounds eligibility) ---
export const attestRound = httpsCallable<{ roundId: string }, { ok: boolean }>(
  functions,
  'attestRound',
);

// ---- Course data entry (organizer) — promotes listed → supported (§4) ------
export const updateCourseData = httpsCallable<
  {
    placeId: string;
    teeSets?: { name: string; yardage: number; rating: number; slope: number; par: number }[];
    holeHandicapOrder?: number[];
    holePars?: number[];
    teesChecked?: boolean;
    accessType?: 'public' | 'dailyFee' | 'semiPrivate' | 'private';
    bookingPlatform?: string | null;
    bookingUrl?: string | null;
    bookingWindowDays?: number | null;
    bookingOpensAtLocal?: string | null;
  },
  { ok: boolean; promoted: boolean }
>(functions, 'updateCourseData');

// ---- Spectating / social ----------------------------------------------------
export const followUser = httpsCallable<{ targetId: string }, { ok: boolean }>(
  functions,
  'followUser',
);
export const unfollowUser = httpsCallable<{ targetId: string }, { ok: boolean }>(
  functions,
  'unfollowUser',
);

// ---- Organizer actions ------------------------------------------------------
export const verifyHandicap = httpsCallable<
  { userId: string; source: HandicapSource; note?: string },
  { ok: boolean }
>(functions, 'verifyHandicap');
export const adjustTourIndex = httpsCallable<
  { userId: string; tourIndex: number; note: string },
  { ok: boolean }
>(functions, 'adjustTourIndex');
export const resolveDispute = httpsCallable<
  { matchId: string; winnerEntryId: string; margin: string },
  { ok: boolean }
>(functions, 'resolveDispute');
export const voidUnplayedMatch = httpsCallable<
  { matchId: string; note?: string },
  { ok: boolean }
>(functions, 'voidUnplayedMatch');
export const resolveScoreDispute = httpsCallable<
  { scorecardId: string; gross?: number; holes?: number[]; noShow?: boolean },
  { ok: boolean }
>(functions, 'resolveScoreDispute');
export const restrictUser = httpsCallable<
  { userId: string; status: 'active' | 'restricted' | 'banned' },
  { ok: boolean }
>(functions, 'restrictUser');
export const reviewEventRequest = httpsCallable<
  { requestId: string; decision: 'approved' | 'declined' },
  { ok: boolean }
>(functions, 'reviewEventRequest');

// ---- Instant events (addendum §2 — the standard fee) ---------------------------
// A member instantiates a pre-approved template: course, date, fee within the
// template's bounds, payout shape from its allowed list. Live immediately.
export const createInstantEvent = httpsCallable<
  {
    templateId: string;
    placeId: string | null;
    startsAt: number; // epoch ms
    entryFeeCents: number;
    payoutShape: string; // key from the template's allowedPayoutShapes
    name?: string;
    strokes?: 'full' | 'none' | 'either';
    within?: number | null; // who can join: this close to the creator's handicap
    players?: number; // for a game that comes in sizes
    sidePots?: SidePots | null;
    hosting?: { isMember: boolean; guestFeeCents: number | null } | null; // needed at a private club
    roundPostId?: string | null; // the round it's being played in
  },
  { tournamentId: string }
>(functions, 'createInstantEvent');

// ---- Tour stops (addendum §7 — the backbone of a season) -------------------
// With a schedule, the series IS the league: week 1 is created immediately and
// the hourly sweep auto-creates each following week (rotating through
// placeIds). Standings count each player's best `countBest` weeks.
export const createTourSeries = httpsCallable<
  {
    name: string;
    season: string;
    rules?: string;
    schedule?: {
      firstStartAt: number;
      weeks: number;
      entryFeeCents: number;
      adminFeePercent?: number;
      maxEntries: number;
      teeTimesHeld?: number;
      placeIds: string[];
      flights?: { min: number; max: number }[];
      countBest?: number;
      holes?: 9 | 18;
    };
  },
  { seriesId: string }
>(functions, 'createTourSeries');
export const createTourStop = httpsCallable<
  {
    seriesId: string;
    weekNumber: number;
    placeId: string;
    startsAt: number;
    teeTimesHeld: number;
    entryFeeCents: number;
    maxEntries: number;
    flights: { min: number; max: number }[];
  },
  { tournamentId: string }
>(functions, 'createTourStop');

// ---- Member event requests (Path B, member-initiated) ----------------------
export const requestEvent = httpsCallable<
  {
    formatId: string;
    proposedEntryCents: number;
    proposedField: number;
    preferredCourses: string[];
    preferredDates: number[];
    note?: string;
  },
  { requestId: string }
>(functions, 'requestEvent');

// ---- Partner search (team entry) -------------------------------------------
export const updateMyIndex = httpsCallable<
  { index: number },
  { ok: boolean; index: number; reverify: boolean }
>(functions, 'updateMyIndex');

export const saveRoughHandicap = httpsCallable<{ rounds: RoughRound[] }, { ok: boolean; index: number }>(
  functions,
  'saveRoughHandicap',
);

export const setHandicapSource = httpsCallable<
  { source: HandicapSource; ghinNumber?: string; sourceUrl?: string },
  { ok: boolean }
>(functions, 'setHandicapSource');

export const searchPlayers = httpsCallable<
  { query: string },
  { results: { uid: string; displayName: string; index: number; verified: boolean }[] }
>(functions, 'searchPlayers');

// ---- Payments (no stored value, ever — §7) ---------------------------------
// Connect Express onboarding so a winner receives payouts to their own account.
export const createConnectOnboardingLink = httpsCallable<
  Record<string, never>,
  { url: string }
>(functions, 'createConnectOnboardingLink');
// SetupIntent for a saved card — powers one-tap re-entry (the wallet UX with
// none of the stored-value exposure).
export const createSetupIntent = httpsCallable<
  Record<string, never>,
  { clientSecret: string }
>(functions, 'createSetupIntent');
// Asks Stripe whether Connect onboarding is actually finished (payouts_enabled),
// not merely whether a link was once created.
export const checkPayoutStatus = httpsCallable<
  Record<string, never>,
  { onboarded: boolean; started: boolean }
>(functions, 'checkPayoutStatus');
// The signed-in player's own prizes, and whether each has been sent.
export interface Winnings {
  totalCents: number;
  waitingCents: number;
  hostOwesCents: number;
  payoutsStarted: boolean;
  payoutsReady: boolean;
  /** Reported wins that aren't final yet. confirmsAt is null while one is disputed. */
  pending: { matchId: string; eventName: string; amountCents: number; confirmsAt: number | null }[];
  prizes: {
    id: string;
    tournamentId: string | null;
    eventName: string;
    amountCents: number;
    sent: boolean;
    fromHost: boolean;
    wonAt: number | null;
  }[];
}
export const myWinnings = httpsCallable<Record<string, never>, Winnings>(functions, 'myWinnings');

// ---- Bring a friend to a 2v2 ----
export const createPartnerInvite = httpsCallable<{ tournamentId: string; teamName?: string }, { inviteId: string }>(
  functions,
  'createPartnerInvite',
);
/** Keep a spot for a friend, or let it go. The invite id makes the link that uses it. */
export const holdSpot = httpsCallable<{ tournamentId: string; release?: boolean }, { inviteId: string | null; until: number | null }>(
  functions,
  'holdSpot',
);
/** Rain, dark, someone hurt: ask to stop, or answer the other side. */
export const stopMatch = httpsCallable<{ matchId: string; answer?: 'yes' | 'no' }, { stopped: boolean }>(functions, 'stopMatch');
export const acceptPartnerInvite = httpsCallable<{ inviteId: string }, { entered: boolean }>(
  functions,
  'acceptPartnerInvite',
);

// ---- Match rules both sides agree to ----
export const proposeMatchRules = httpsCallable<{ matchId: string; teePicks?: Record<string, { name: string; women?: boolean }> | null } & MatchRuleChoices, { ok: boolean }>(
  functions,
  'proposeMatchRules',
);
export const agreeMatchRules = httpsCallable<{ matchId: string; version: number }, { ok: boolean }>(
  functions,
  'agreeMatchRules',
);

// ---- Private fair-play answers ----
export const ratePlayer = httpsCallable<
  { scope: 'match' | 'post'; id: string; aboutId: string; fit: 'better' | 'right' | 'worse'; again: boolean },
  { ok: boolean }
>(functions, 'ratePlayer');

// ---- Splitting a prepaid tee time (a shared tab, never a payment) ----
export const setTeeCost = httpsCallable<
  { scope: 'match' | 'post'; id: string; perPlayerCents: number; payTo: string },
  { ok: boolean }
>(functions, 'setTeeCost');
export const markTeeShare = httpsCallable<
  { scope: 'match' | 'post'; id: string; userId: string; share: 'agreed' | 'paid' | 'settled' },
  { ok: boolean }
>(functions, 'markTeeShare');

// ---- Hosted events: showing up, and prizes the host pays ----
export const confirmAttendance = httpsCallable<{ entryId: string }, { ok: boolean }>(functions, 'confirmAttendance');
export const joinWaitlist = httpsCallable<{ tournamentId: string; leave?: boolean }, { ok: boolean }>(
  functions,
  'joinWaitlist',
);
export const markNoShow = httpsCallable<{ entryId: string }, { ok: boolean }>(functions, 'markNoShow');
export interface HostPrize {
  id: string;
  name: string;
  amountCents: number;
  paid: boolean;
}
export const hostPrizes = httpsCallable<{ tournamentId: string }, { prizes: HostPrize[] }>(functions, 'hostPrizes');
export const markHostPrizePaid = httpsCallable<{ prizeId: string }, { ok: boolean }>(functions, 'markHostPrizePaid');
