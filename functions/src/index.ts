/**
 * The Draw — Cloud Functions entry point.
 *
 * Everything money- or bracket-touching lives here, behind Auth. Clients never
 * write the collections these own (firestore.rules); the Admin SDK bypasses
 * those rules by design, so the guards in each module ARE the enforcement (§3).
 *
 * Modules:
 *   board        — Phase 1: join/leave, report, block, delete
 *   tournaments  — create/publish/enter/withdraw/close lifecycle (Path B)
 *   matches      — scheduling, results, scorecards, confirmation
 *   completion   — awards + payouts on completion (imported by matches)
 *   organizer    — verify handicap, Tour Index, resolve disputes, moderation
 *   social       — follow, event requests
 *   payments     — Connect onboarding, saved-card SetupIntent
 *   winnings     - a player's own prizes and whether each was sent
 *   joinrequests - ask a member hosting at a private club for a spot
 *   partners     - invite a friend with no account to a 2v2
 *   noshow       - a group or an opponent says who didn't turn up
 *   matchrules   - strokes, gimmes, lies and tees both sides agree to
 *   feedback     - private fair-play answers, totals only
 *   teecost      - who owes whom for a prepaid tee time (never money itself)
 *   scheduled    — the hourly deterministic machinery (§P1) + weather
 */
export {
  joinRound,
  leaveRound,
  cancelRound,
  editRound,
  submitReport,
  blockUser,
  unblockUser,
  deleteAccount,
} from './board';

export {
  createTournament,
  publishTournament,
  cancelTournament,
  enterTournament,
  confirmEntryPayment,
  payMyShare,
  withdrawEntry,
  closeRegistration,
} from './tournaments';

export {
  submitAvailability,
  useExtension,
  setAgreedTime,
  setMatchCourse,
  submitResult,
  confirmResult,
  disputeResult,
  submitRoundScore,
  confirmRoundScore,
  disputeRoundScore,
  markTeeBooked,
} from './matches';

export {
  claimScorekeeper,
  saveStrokeHole,
  finalizeGroup,
  setClosest,
  postGroupTotals,
  saveMatchHole,
  finalizeMatchScores,
  checkMatchHoles,
} from './live';

export {
  verifyHandicap,
  adjustTourIndex,
  resolveDispute,
  resolveScoreDispute,
  voidUnplayedMatch,
  restrictUser,
  reviewEventRequest,
} from './organizer';

export { confirmAttendance, joinWaitlist, markNoShow } from './attendance';
export { reportNoShow } from './noshow';
export { hostPrizes, markHostPrizePaid } from './hostprizes';
export { inviteToRound } from './roundinvites';
export { followUser, unfollowUser, requestEvent, searchPlayers, onUserNamed } from './social';

export { updateMyIndex, setHandicapSource, saveRoughHandicap } from './profile';

export { createInstantEvent } from './instant';

export { askToJoin, answerJoinRequest } from './joinrequests';

export { createTourSeries, createTourStop } from './tour';

export { cancelScheduledMatch } from './greenfees';

export { ensureCourse, updateCourseData } from './courses';

export { attestRound, onRoundPosted, confirmTeeTime, rerunPost } from './boardlife';

export { onChatMessage } from './chatnotify';
export { sendDirectMessage } from './messages';
export { suggestTeeTime, answerTeeTime, markRoundBooked } from './roundplan';

export { enterDraw, leaveDraw } from './draw';

export { createConnectOnboardingLink, createSetupIntent, checkPayoutStatus } from './payments';
export { myWinnings } from './winnings';

export { createPartnerInvite, acceptPartnerInvite } from './partners';

export { proposeMatchRules, agreeMatchRules } from './matchrules';

export { ratePlayer } from './feedback';

export { setTeeCost, markTeeShare } from './teecost';

export { tick, confirmTick } from './scheduled';
export { holdSpot } from './holds';
export { stopMatch } from './stoppage';
