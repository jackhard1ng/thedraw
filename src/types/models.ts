/**
 * The Draw — Firestore data model.
 *
 * Field names here are NORMATIVE: they mirror spec §4 exactly. Do not rename a
 * field to suit a component; the document shape is the contract.
 *
 * Hard rules encoded in these types (spec §3):
 *   - All money is integer CENTS. Every money field is named `...Cents`.
 *   - There is no `balance` field anywhere. Balances are summed from `ledger`.
 *   - Courses are keyed by Google `placeId`, never a name string.
 *   - Every top-level entity carries a `marketId` (§7 market-scoping).
 *
 * `Ts` is a Firestore Timestamp at rest. We alias it loosely so this file can be
 * imported by both client (firebase/firestore Timestamp) and functions
 * (firebase-admin Timestamp) without a hard dependency.
 */

import type { SidePots } from '@/lib/holegames';

export type Ts = { toDate(): Date; toMillis(): number };
export type Cents = number; // integer cents — never a float, never parseFloat'd

// ---------------------------------------------------------------------------
// markets/{marketId}
// ---------------------------------------------------------------------------
export interface Market {
  id: string;
  name: string;
  timezone: string; // IANA, e.g. "America/Chicago"
  activeSeasonStart: Ts;
  activeSeasonEnd: Ts;
  paidEventsEnabled: boolean; // false at launch; flips per-market, no deploy
  enabledFormats: string[];
  organizerIds: string[];
  adminFeePercent: number; // e.g. 25
}

// ---------------------------------------------------------------------------
// users/{userId}
// Derived, NEVER stored: attendance rate, win/loss, event count, current form.
// ---------------------------------------------------------------------------
export type HandicapSource = 'ghin' | 'thirdParty' | 'self';
export type UserRole = 'member' | 'organizer' | 'admin';
export type UserStatus = 'active' | 'restricted' | 'banned';

export interface Handicap {
  index: number;
  source: HandicapSource;
  ghinNumber: string | null;
  sourceUrl: string | null; // link to wherever they keep it
  verifiedAt: Ts | null;
  verifiedBy: string | null; // organizer userId
  /** When the player last changed the number (updateMyIndex). Absent = since joining. */
  updatedAt?: Ts | null;
  /** Worked out from this many scores the player entered (saveRoughHandicap). Never a real handicap. */
  rough?: number | null;
}

export interface User {
  marketId: string;
  displayName: string; // real name, no usernames
  photoUrl: string | null;
  /** @deprecated exact age moved to users/{uid}/private/data — legacy docs only. */
  age?: number;
  isAdult?: boolean;
  gender?: 'M' | 'F' | 'other';
  /** @deprecated PII moved to users/{uid}/private/data — present on legacy docs only. */
  phone?: string;
  handicap: Handicap;
  role: UserRole;
  organizerMarkets: string[]; // empty unless organizer
  canCreatePaidEvents: boolean; // separate flag from organizer
  /** @deprecated moved to users/{uid}/private/data — present on legacy docs only. */
  stripeCustomerId?: string | null;
  /** @deprecated moved to users/{uid}/private/data — present on legacy docs only. */
  stripeConnectId?: string | null;
  createdAt: Ts;
  status: UserStatus;
  /** Match alerts (opt-in): notify when a matching round posts in my market. */
  alertPrefs?: {
    newPostAlerts: boolean;
    maxIndexDelta: number | null; // null = any level
  };
  /** Where in the metro they'd play (KC_AREAS ids). Empty/absent = anywhere. */
  areas?: string[];
  /** Organizer-set competition index (adjustTourIndex); overrides the claimed
   *  index at entry. Shown beside it on the player card, never blended. */
  tourIndex?: number | null;
  /** Who can start a conversation with them. Absent = anyone. */
  messagesFrom?: 'anyone' | 'played';
  /** Their age when they chose to show it, and when that was. Absent = not shown. */
  shownAge?: { years: number; at: Ts } | null;
  about?: AboutGolfer | null;
}

/** How someone plays, for the people deciding whether to join them. Every part is optional. */
export interface AboutGolfer {
  line?: string;
  courses?: string[]; // place ids, up to 3
  days?: string[];
  parts?: string[];
  gets?: 'walk' | 'ride' | 'either';
  plays?: 'fun' | 'money' | 'either';
}

/** roundInvites/{postId}_{to}: someone they know asked them into a round. */
export interface RoundInvite {
  postId: string;
  to: string;
  by: string;
  byName: string;
  at: Ts;
}

// ---------------------------------------------------------------------------
// playerResults/{tournamentId}_{userId} — one row per player per completed
// event, written at completion. Public: it's the "recent form" a stranger reads
// before agreeing to play (who they played, how it went, what was on it).
// ---------------------------------------------------------------------------
export interface PlayerResult {
  userId: string;
  tournamentId: string;
  tournamentName: string;
  kind: 'match' | 'stroke' | 'pods';
  playedAt: Ts;
  outcome: 'won' | 'lost' | 'placed' | 'dnf';
  label: string; // "Won 3&2", "Lost 1 up", "T2 of 8", "Champion · 8-player bracket"
  opponentNames: string[]; // match: who they faced; stroke: empty (the field)
  opponentUserIds: string[];
  opponentIndexes: number[]; // frozen at entry
  fieldSize: number;
  indexAtEntry: number; // the player's own frozen index
  gross: number | null; // stroke only
  perPlayerCents: number; // what each player put up (0 = free)
  wonCents: number | null; // their share of the purse, if any
}

// ---------------------------------------------------------------------------
// courses/{placeId}
// ---------------------------------------------------------------------------
export type CourseTier = 'supported' | 'listed';
export type AccessType = 'public' | 'dailyFee' | 'semiPrivate' | 'private';

export interface GuestPolicy {
  maxGuestsPerMember: number | null;
  memberMustAccompany: boolean;
  guestFeeCents: Cents | null;
  notes: string | null;
}

export interface TeeSet {
  name: string;
  yardage: number;
  rating: number;
  slope: number;
  par: number;
}

export interface Course {
  placeId: string; // Google Places — canonical key
  marketId: string;
  name: string;
  address: string;
  location: { lat: number; lng: number }; // Firestore geopoint on the wire
  tier: CourseTier;
  accessType: AccessType;
  guestPolicy: GuestPolicy | null; // private / semiPrivate only
  // tier: "supported" only
  bookingPlatform: string | null; // "foreUP" | "GolfNow" | "Lightspeed" | "phone"
  bookingUrl: string | null;
  bookingWindowDays: number | null;
  bookingOpensAtLocal: string | null; // "07:00"
  holeHandicapOrder: number[] | null; // 18 entries — the stroke index
  holePars: number[] | null;
  teeSets: TeeSet[] | null;
  womensTees?: TeeSet[] | null;
  /** The ratings are the USGA's, from our list or compared by an organizer. Until then they decide nothing. */
  teesChecked?: boolean;
  /** Who the card came from. A new seed never overwrites an organizer's. */
  cardFrom?: 'list' | 'organizer';
  roundCount: number; // drives the promotion queue
}

// ---------------------------------------------------------------------------
// roundPosts/{postId} — the open board. Phase 1 killer feature.
// Required at creation: timing + slotsTotal. Everything else defaults (§P2).
// ---------------------------------------------------------------------------
export interface Hosting {
  isMemberHosted: boolean;
  hostMustApprove: boolean; // host picks who joins, not first-come
  guestFeeCents: Cents | null; // what the club charges a guest; never paid here
}

/** joinRequests/{scope}_{targetId}_{userId}: asking a host for a spot. */
export interface JoinRequest {
  scope: 'post' | 'event';
  targetId: string;
  hostId: string;
  userId: string;
  userName: string;
  userIndex: number;
  status: 'waiting' | 'accepted' | 'declined';
}

export type TimingMode = 'fixed' | 'window' | 'flexible';
export type CourseSelectMode = 'specific' | 'flexible';
export type BookingState = 'booked' | 'needsBooking';
export type Vibe = 'casual' | 'competitive' | 'open';
export type Stakes = 'noMoney' | 'money' | 'open';
export type HandicapPref = 'any' | 'similar' | 'range';
export type RoundFormat =
  | 'justGolf'
  | 'singlesMatch'
  | 'twoVTwo'
  | 'scramble'
  | 'skins'
  | 'open';
export type RoundPostStatus = 'open' | 'full' | 'completed' | 'cancelled';

export interface RoundPost {
  marketId: string;
  createdBy: string;
  /** Denormalized at creation — who you'd be joining, no users read needed. */
  creatorName?: string | null;
  creatorIndex?: number | null;
  title: string | null;
  description: string | null;
  timing: {
    mode: TimingMode;
    fixedTime: Ts | null;
    windowStart: Ts | null;
    windowEnd: Ts | null;
    flexibleDays: string[] | null; // e.g. ["saturday"]
    /** Times of day that work, from lib/roundWhen. Absent or empty = any. */
    partsOfDay?: string[] | null;
    /** The time they'd like, "09:00", before a day is picked. */
    around?: string | null;
    /** Minutes either side that work too. Cleared once a tee time is booked. */
    giveMinutes?: number | null;
  };
  course: {
    mode: CourseSelectMode;
    placeId: string | null;
    preferredPlaceIds: string[] | null;
  };
  booking: BookingState;
  /** Group size, counting the poster: 2 to 4. */
  slotsTotal: number;
  /** Everyone in so far: the poster, friends they counted, and joiners. */
  slotsFilled: number;
  hosting: Hosting | null; // set when a member hosts at a private club
  vibe: Vibe; // default: open
  stakes: Stakes; // default: open
  handicapPref: HandicapPref; // default: any
  handicapRange: [number, number] | null;
  format: RoundFormat;
  joinedUserIds: string[];
  /** Friends each joiner is bringing. They have no account here, so they only take up spots. */
  guests?: Record<string, number>;
  /** What the poster would like to play for, each. The stake itself is a game started from the round. */
  wantsStakeCents?: Cents | null;
  /** That game, once someone in the group starts it. */
  gameId?: string | null;
  bookedBy?: string | null;
  // Player-arranged stakes (spec Path A). The app NEVER holds or routes this.
  stakesAmount: null; // never captured
  stakesHandledByApp: false; // always false, no exception
  /** Standing game: re-posts itself one week forward when it completes. */
  recurrence?: 'weekly' | null;
  standingOriginId?: string;
  status: RoundPostStatus;
  createdAt: Ts;
}

// ---------------------------------------------------------------------------
// formats/{formatId} — formats are DATA, not code. New format = new doc.
// ---------------------------------------------------------------------------
export type Scoring = 'scramble' | 'strokePlay' | 'matchPlay' | 'stableford' | 'skins' | 'nassau' | 'sixes' | 'dropThree';
export type Advancement =
  | 'bracket'
  | 'roundRobin'
  | 'singleRound'
  | 'cumulative';
export type FlightBy = 'combinedIndex' | 'individualIndex' | 'none';

export interface Format {
  id: string;
  name: string;
  teamSize: number;
  scoring: Scoring;
  handicapAllowance: Record<string, number> | { type: string } | null;
  advancement: Advancement;
  holes?: number;
  rounds?: number;
  groupSize?: number;
  /** A game for exactly this many players. */
  players?: number;
  /** Each partner plays their own ball and the better score counts. */
  bestBall?: boolean;
  flightBy: FlightBy;
  designatedCourses?: string[]; // one placeId per round — required for net
  scoringMode?: 'gross' | 'net' | 'both';
  requiresWitness: boolean; // true = eligible for money events (§P3)
  eligibleForMoney: boolean;
}

// ---------------------------------------------------------------------------
// tournaments/{tournamentId} — organizer-run only (Path B). Phase 2/3.
// ---------------------------------------------------------------------------
export type Division = 'gross' | 'net';
export type DivisionMode = 'grossOnly' | 'netOnly' | 'both';
export type DoubleDipRule = 'onePrizePerPlayer' | 'exclusiveDivisions';
export type PrizeType = 'cashPurse' | 'sponsoredPrizes';
export type TournamentStructure = 'bracket' | 'pods' | 'singleRound';
export type TournamentStatus =
  | 'draft'
  | 'open'
  | 'filled'
  | 'closing' // transient: the close is capturing holds + building the draw
  | 'inProgress'
  | 'completing' // transient: payouts are being sent
  | 'complete'
  | 'cancelled';

export interface PayoutRow {
  division: Division;
  place: number;
  sharePercent: number; // all rows must sum to 100 (validated in a function)
}

export interface Eligibility {
  minEventsCompleted: number;
  minAttendanceRate: number;
  requiresVerifiedIndex: boolean;
  maxHandicapVerificationAgeDays: number;
  indexRange: [number, number] | null;
  requiresCompleteProfile: boolean;
  // extended defaults for money events (§5)
  minAttestedRounds?: number;
  minAccountAgeDays?: number;
  requiresPaymentMethod?: boolean;
  onePerPhoneNumber?: boolean;
  requiresGhinVerified?: boolean;
}

/** Whether handicaps count. 'either' leaves it to the two sides of a match. */
export type StrokesSetting = 'full' | 'none' | 'either';

export interface Tournament {
  marketId: string;
  formatId: string;
  createdBy: string; // must be organizer
  name: string;
  description: string;
  entryFeeCents: Cents;
  adminFeePercent: number;
  payoutTable: PayoutRow[]; // published before entries close
  divisionMode: DivisionMode;
  /** Strokes for a net division whose format has none of its own. */
  handicapAllowanceOverride?: { percent: number } | null;
  doubleDipRule: DoubleDipRule;
  prizeType: PrizeType;
  sponsoredPrizes: { place: number; description: string; value: string }[] | null;
  minEntries: number; // below this = full refund to all
  maxEntries: number;
  registrationOpens: Ts;
  registrationCloses: Ts;
  eligibility: Eligibility;
  structure: TournamentStructure;
  roundDeadlineDays: number;
  /** Round one's set tee time. Each later round is a week after the one before. */
  firstRoundAt?: Ts | null;
  /** A league week. */
  seriesId?: string;
  /** House rules, stated before entry (league stops carry the series rules). */
  rules?: string | null;
  status: TournamentStatus;
  entryIds: string[];
  /** Instant games (createInstantEvent): the tee time the creator booked and
   *  the course, so the whole field sees when and where before they join. */
  startsAt?: Ts;
  placeId?: string | null;
  isInstant?: boolean;
  /** Player-started games: which game it is, and who started it. */
  gameName?: string;
  creatorName?: string;
  creatorIndex?: number;
  /** Shown before you join. 'either': the two sides settle it before the first tee. */
  strokes?: StrokesSetting;
  /** A member's game at a private club: they pick who plays. */
  hosting?: Hosting | null;
  /** What a skins game plays for besides skins. */
  sidePots?: SidePots | null;
  /** Who has closest to the pin so far. */
  closestEntryId?: string | null;
  /** Cash the host puts up, in cents by place. Free events only. */
  hostPurse?: Cents[];
  /** A free event split by handicap: each group has its own winner and the same prizes. */
  handicapGroups?: { min: number; max: number }[];
  /** Players must confirm before the tee time or lose the spot. */
  confirmRequired?: boolean;
  waitlist?: string[];
  /** Spots kept for friends, one per player. */
  holds?: { by: string; byName: string; until: Ts; over?: boolean }[];
  /** Why the host put up prizes, in their own words. */
  hostNote?: string;
}

// ---------------------------------------------------------------------------
// entries/{entryId}
// ---------------------------------------------------------------------------
export type PaymentStatus =
  | 'pending' // free-event placeholder before the server resolves it
  | 'pendingAuthorization' // slot reserved; card form not yet completed
  | 'authorized' // card held (manual capture) — charged only at close
  | 'methodSaved' // long window: card saved, charged at close
  | 'captured'
  | 'captureFailed'
  | 'lapsed' // pendingAuthorization at close — spot released, never charged
  | 'refunded';
export type EntryStatus = 'active' | 'eliminated' | 'withdrawn' | 'forfeited';

export interface Entry {
  confirmed?: boolean;
  noShow?: boolean;
  tournamentId: string;
  userIds: string[]; // 1 for singles, 2 for teams
  /** Denormalized at entry so public pages never read the users collection. */
  displayNames?: string[];
  teamId: string | null;
  teamName: string | null;
  captainId: string;
  combinedIndex: number; // FROZEN at registration — never recalculated
  indexes?: number[]; // each player's own, same order as userIds
  flight: string | null; // assigned from combinedIndex, also frozen
  seed: number;
  paymentIntentId: string | null;
  paymentStatus: PaymentStatus;
  /** Paid teams: each partner's own payment. The team is in once both are ready. */
  shares?: Record<string, { paymentStatus: PaymentStatus }>;
  status: EntryStatus;
}

// ---------------------------------------------------------------------------
// teams/{teamId} — persistent partnerships. Derived: record, awards.
// ---------------------------------------------------------------------------
export interface Team {
  marketId: string;
  name: string;
  memberIds: [string, string];
  createdAt: Ts;
  status: 'active' | 'retired';
}

// ---------------------------------------------------------------------------
// awards/{awardId} — append-only. Record placements, not just wins.
// ---------------------------------------------------------------------------
export type Placement =
  | 'champion'
  | 'runnerUp'
  | 'semifinalist'
  | 'quarterfinalist'
  | 'flightWinner'
  | 'podWinner';

export interface Award {
  userId: string;
  teamId: string | null;
  partnerId: string | null;
  tournamentId: string;
  tournamentName: string; // denormalized — survives forever
  season: string; // "2026 Fall"
  flight: string | null;
  placement: Placement;
  path: { round: number; opponentName: string; result: string }[];
  awardedAt: Ts;
}

// ---------------------------------------------------------------------------
// matches/{matchId}
// ---------------------------------------------------------------------------
export type MatchStatus =
  | 'pendingOpponent' // a later-round slot waiting on the other semifinal etc.
  | 'scheduling'
  | 'scheduled'
  | 'awaitingResult'
  | 'awaitingConfirmation'
  | 'complete'
  | 'forfeited'
  | 'voidedWeather'
  | 'voided'; // organizer voided an unplayed single-match event — everyone refunded

/** What the two sides are playing by. Standard rules when absent. */
export interface MatchRuleChoices {
  strokes: 'full' | 'half' | 'none';
  gimmes: 'conceded' | 'leather' | 'none';
  lie: 'down' | 'up';
  tees: string;
}
/** A tee as it was rated when the two sides agreed. */
export interface TeePick {
  name: string;
  yardage: number;
  rating: number;
  slope: number;
  women: boolean;
}
export interface MatchRules extends MatchRuleChoices {
  agreed: string[]; // entry ids that agreed to exactly this version
  version: number;
  /** Each side's own tee, when they play different ones to even out a gap. */
  teePicks?: { placeId: string; byEntry: Record<string, TeePick> } | null;
}

export interface Match {
  rules?: MatchRules;
  /** What the event was created with; the starting point until both sides agree. */
  eventStrokes?: 'full' | 'none';
  tournamentId: string;
  round: number;
  entryIds: [string, string];
  scheduling: {
    deadline: Ts;
    availabilityLog: { entryId: string; dates: Ts[]; submittedAt: Ts }[];
    extensionsUsed: Record<string, boolean>;
    agreedTime: Ts | null;
    /** What they agreed on, before the course's exact time replaced it. */
    agreedAround?: Ts | null;
    /** The round's set tee time, played unless both agree on another by `playBy`. */
    defaultTime?: Ts | null;
    playBy?: Ts | null;
    placeId: string | null;
    bookedBy: string | null;
  };
  result: {
    submittedBy: string | null;
    submittedAt: Ts | null;
    winnerEntryId: string | null;
    margin: string | null; // "3&2"
    holes: HoleResult[] | null; // nullable in v1, populated in Phase 4
    confirmedBy: string | null;
    confirmedAt: Ts | null;
    disputed: boolean;
    /** The winner's photo of the card, in scorecardPhotos/{matchId}. */
    hasPhoto?: boolean;
    /** The reporter says the other side never came. */
    noShow?: boolean;
    /** When silence makes it final. */
    confirmDeadline?: Ts | null;
  };
  status: MatchStatus;
  forfeitedBy: string | null;
  forfeitReason: string | null;
  /** Live scoring: who enters the group's holes. Defaults to the booker when
   *  the tee time is set; either player can claim it (claimScorekeeper). */
  scorekeeperUid?: string | null;
  /** The explicit "I booked the tee time at the course" handoff (#3). */
  teeBooked?: { by: string; at: Ts } | null;
  /** The side that asked to stop a match that can't be finished. */
  stopAskedBy?: string | null;
  /**
   * Present ONLY when the booker prepaid and opted to split (§5). Default is
   * green fees paid individually at the course — no money through the app.
   */
  greenFees?: {
    perPlayerCents: number;
    chargedUserIds: string[];
    collectedAt: Ts;
    refundPending: boolean;
  } | null;
}

// Modeled from day one even though v1 only captures totals — the single line of
// foresight that turns live scoring from a migration into a feature (§4).
export interface HoleResult {
  hole: number;
  scores: Record<string, number>; // entryId -> strokes
  winnerEntryId: string | null;
  /** The side that typed it in, and whether the other side agrees. */
  by?: string;
  check?: 'ok' | 'wrong' | null;
}

// ---------------------------------------------------------------------------
// scorecards/{scorecardId} — a player's score in a stroke-play tournament round
// (gross foursome, multi-round stroke play). Match-play results live on `matches`
// instead. Doc id: `${tournamentId}_${entryId}_${round}`. Confirmation mirrors
// match results: silence auto-confirms (§P1).
// ---------------------------------------------------------------------------
export interface Scorecard {
  tournamentId: string;
  entryId: string;
  userId: string;
  round: number;
  placeId: string; // designated per round for net comparison (§4)
  gross: number; // strokes
  courseHandicap: number | null; // frozen; null if course lacks tee data
  net: number | null; // gross - courseHandicap
  // Live hole-by-hole gross for THIS entry, index 0 = hole 1. The scorekeeper
  // fills it during play (saveStrokeHole); finalizeGroup sets `gross` from its
  // sum and moves the card to awaitingConfirmation. Null until the first hole.
  holes: number[] | null;
  submittedBy: string | null;
  confirmedBy: string | null;
  confirmDeadline: Ts | null;
  scorecardPhotoUrl: string | null;
  // 'dnf' = swept after the round deadline with no score; 'disputed' = a partner
  // flagged the card, which holds the whole event's payout until an organizer
  // rules (resolveScoreDispute).
  status: 'awaitingResult' | 'awaitingConfirmation' | 'complete' | 'dnf' | 'disputed';
  dueAt?: Ts | null; // round deadline for the DNF sweep
  noShow?: boolean; // the group says they never came
  walkover?: boolean; // the only one there, so they won without playing
  disputedBy?: string | null;
  disputeNote?: string | null;
  disputedAt?: Ts | null;
  resolvedByOrganizer?: boolean;
}

// ---------------------------------------------------------------------------
// scoreGroups/{tournamentId}_g{index} — a stroke-play playing group (a
// foursome). Assigned at close so ONE scorekeeper enters the group's holes
// live; everyone else watches the leaderboard. Doc id: `${tid}_g${index}`.
// ---------------------------------------------------------------------------
export interface ScoreGroup {
  tournamentId: string;
  groupIndex: number;
  round: number;
  entryIds: string[]; // up to groupSize (default 4)
  placeId: string; // the course they're playing, for holePars / stroke index
  holeCount: number; // 9 or 18 — scorecard.holes arrays are this length
  scorekeeperUid: string; // default: first entry's captain; claimable
  status: 'live' | 'closed';
}

// ---------------------------------------------------------------------------
// follows/{followerId}_{targetId} — spectating (§5). Notify when a followed
// player's result posts.
// ---------------------------------------------------------------------------
export interface Follow {
  followerId: string;
  targetId: string;
  createdAt: Ts;
}

// ---------------------------------------------------------------------------
// rounds/{roundId} — casual / self-reported. Separate from competitive results.
// ---------------------------------------------------------------------------
export type TeePosition =
  | 'tips'
  | 'back'
  | 'middle'
  | 'forwardMiddle'
  | 'forward';
export type RoundSource = 'selfReported' | 'attested' | 'tournament';

export interface Round {
  userId: string;
  placeId: string;
  playedAt: Ts;
  holes: 9 | 18;
  totalScore: number;
  teePosition: TeePosition;
  teeName: string | null;
  yardage: number | null;
  source: RoundSource;
  attestedBy: string | null;
  roundPostId: string | null;
}

// ---------------------------------------------------------------------------
// ledger/{entryId} — append-only. There is NO balance field in the system.
// ---------------------------------------------------------------------------
export type LedgerType =
  | 'entryFee'
  | 'adminFee'
  | 'payout'
  | 'refund'
  | 'greenFee'
  | 'greenFeeReimbursement';

export interface LedgerRow {
  type: LedgerType;
  amountCents: Cents; // integer, always
  fromUserId: string | null;
  toUserId: string | null;
  tournamentId: string | null;
  matchId: string | null;
  stripeRef: string;
  timestamp: Ts;
  note: string;
}

// ---------------------------------------------------------------------------
// reputationEvents/{eventId} — append-only. Displayed as a fact, never a rating.
// ---------------------------------------------------------------------------
export type ReputationType =
  | 'committed'
  | 'played'
  | 'noShow'
  | 'lateCancel'
  | 'forfeitNonResponse';

export interface ReputationEvent {
  userId: string;
  type: ReputationType;
  matchId: string | null;
  timestamp: Ts;
  expiresAt: Ts; // ~1 year; old flakes shouldn't follow forever
}

// ---------------------------------------------------------------------------
// playRequests/{id} — Enter the Draw. One tap in; the hourly sweep groups
// compatible entrants and creates a full round post with a designated booker.
// ---------------------------------------------------------------------------
export interface PlayRequest {
  marketId: string;
  userId: string;
  displayName: string;
  index: number; // frozen at entry
  day: string; // "saturday"
  willingToBook: boolean;
  areas?: string[]; // copied from the user at entry; empty = anywhere
  status: 'open' | 'matched' | 'withdrawn' | 'expired';
  postId?: string;
  createdAt: Ts;
  expiresAt: Ts;
}

// ---------------------------------------------------------------------------
// Moderation (Phase 1, non-deferrable — §5 Safety)
// ---------------------------------------------------------------------------
export interface Block {
  blockerId: string;
  blockedId: string;
  createdAt: Ts;
}

export type ReportTargetType = 'user' | 'post' | 'match';
export interface Report {
  reportedBy: string;
  targetType: ReportTargetType;
  targetId: string;
  marketId: string;
  reason: string;
  context: string | null;
  createdAt: Ts;
  status: 'open' | 'reviewing' | 'resolved';
}

// ---------------------------------------------------------------------------
// Chat — threads/{threadId}/messages/{messageId}. threadId === postId (or matchId).
// ---------------------------------------------------------------------------
export interface Thread {
  memberIds: string[];
  /** Absent on chats made before the Messages page, until someone writes in them. */
  kind?: 'direct' | 'round' | 'match' | 'event' | 'league';
  title?: string;
  link?: string;
  last?: { by: string; name: string; text: string; at: Ts; kind?: 'update' };
  /** Direct only: both names, who wrote first, and whether the other has answered. */
  names?: Record<string, string>;
  startedBy?: string;
  answered?: boolean;
  /** Direct only: the round or event it started from. */
  about?: { title: string; link: string };
}

/** A course and time someone in a round's group suggested. */
export interface TeeSuggestion {
  id: string;
  by: string;
  placeId: string;
  at: Ts;
  give?: number;
  okBy: string[];
}
export interface ChatMessage {
  authorId: string;
  authorName: string; // denormalized for cheap rendering
  text: string;
  /** A line the app wrote when something happened, like who joined. */
  kind?: 'update';
  createdAt: Ts;
}
