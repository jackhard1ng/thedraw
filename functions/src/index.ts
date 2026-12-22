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
 *   scheduled    — the hourly deterministic machinery (§P1) + weather
 */
export {
  joinRound,
  leaveRound,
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
  withdrawEntry,
  closeRegistration,
} from './tournaments';

export {
  submitAvailability,
  useExtension,
  setAgreedTime,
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
  postGroupTotals,
  saveMatchHole,
  finalizeMatchScores,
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

export { followUser, unfollowUser, requestEvent, searchPlayers } from './social';

export { updateMyIndex } from './profile';

export { createInstantEvent } from './instant';

export { createTourSeries, createTourStop } from './tour';

export { cancelScheduledMatch } from './greenfees';

export { ensureCourse, updateCourseData } from './courses';

export { attestRound, onRoundPosted, confirmTeeTime, rerunPost } from './boardlife';

export { onChatMessage } from './chatnotify';

export { enterDraw, leaveDraw } from './draw';

export { createConnectOnboardingLink, createSetupIntent, checkPayoutStatus } from './payments';
export { myWinnings } from './winnings';

export { tick } from './scheduled';
