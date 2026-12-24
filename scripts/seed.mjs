/**
 * Seed the launch market (spec §4 markets). A new city is just a new document,
 * launched free-only and flipped to paid when ready — no deploy required.
 *
 * Run against the Firestore emulator:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
 *   GOOGLE_CLOUD_PROJECT=the-draw node scripts/seed.mjs
 *
 * Or against a real project with GOOGLE_APPLICATION_CREDENTIALS set.
 */
import { readFileSync } from 'node:fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

initializeApp({ credential: applicationDefault() });
const db = getFirestore();

const KC = {
  id: 'kc',
  name: 'Kansas City',
  timezone: 'America/Chicago',
  activeSeasonStart: new Date('2026-04-01T00:00:00Z'),
  activeSeasonEnd: new Date('2026-11-15T00:00:00Z'),
  paidEventsEnabled: false, // launches free-only (§4)
  enabledFormats: ['singlesMatch', 'twoManScramble', 'grossFoursome'],
  organizerIds: [], // populated when the first organizer is appointed
  adminFeePercent: 6,
  // Phase 5 franchise economics: the market organizer (Jack in KC; a local
  // golf influencer elsewhere) earns this % of every admin fee in the market.
  marketOrganizerId: null, // set to the organizer's uid when appointed
  organizerSharePercent: 30,
};

await db.doc(`markets/${KC.id}`).set(KC, { merge: true });
console.log(`Seeded market: ${KC.name}`);

// Formats are DATA, not code (§4) — adding a format must never require an engine
// change. These are the four launch formats.
const FORMATS = [
  {
    id: 'singlesMatch',
    name: 'Singles Match Play',
    teamSize: 1,
    scoring: 'matchPlay',
    handicapAllowance: null,
    advancement: 'bracket',
    holes: 18,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    id: 'twoManScramble',
    name: '2-Man Scramble',
    teamSize: 2,
    scoring: 'scramble',
    handicapAllowance: { type: 'scramble2', low: 0.35, high: 0.15 },
    advancement: 'bracket',
    holes: 18,
    flightBy: 'combinedIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    id: 'grossFoursome',
    name: 'Single-Round Gross Foursome',
    teamSize: 1,
    scoring: 'strokePlay',
    handicapAllowance: null, // gross — no strokes given
    advancement: 'singleRound',
    groupSize: 4,
    flightBy: 'individualIndex',
    requiresWitness: true, // satisfied: all 4 mark each other (§P3)
    eligibleForMoney: true,
  },
  {
    id: 'multiRoundStrokePlay',
    name: 'Multi-Round Stroke Play',
    teamSize: 1,
    scoring: 'strokePlay',
    handicapAllowance: { type: 'strokePlay', percent: 0.95 },
    advancement: 'cumulative',
    rounds: 3,
    designatedCourses: [], // one placeId per round — required for net
    scoringMode: 'both',
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
];
// 9-hole formats — the weeknight league replacement. Formats are data (§4):
// adding these touches no engine code. Gross-only for nines in v1 (no stroke
// allocation questions on a 9).
FORMATS.push(
  {
    id: 'twilightNine',
    name: 'Twilight Nine',
    teamSize: 1,
    scoring: 'strokePlay',
    handicapAllowance: null, // gross
    advancement: 'singleRound',
    holes: 9,
    groupSize: 4,
    flightBy: 'individualIndex',
    requiresWitness: true, // four mutual markers (§P3)
    eligibleForMoney: true,
  },
  {
    id: 'nineHoleMatch',
    name: '9-Hole Match (scratch)',
    teamSize: 1,
    scoring: 'matchPlay',
    // Explicitly scratch — {type:'none'} (vs null, which for match play means
    // "full index difference"). The pre-match card says so instead of
    // inventing a stroke spread.
    handicapAllowance: { type: 'none' },
    advancement: 'bracket',
    holes: 9,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Win a hole outright, win a skin. The pot is split over the skins won.
    // Strokes on or off is the event's choice, not the format's.
    id: 'skins',
    name: 'Skins',
    teamSize: 1,
    scoring: 'skins',
    handicapAllowance: null,
    advancement: 'singleRound',
    holes: 18,
    groupSize: 4,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Three bets in one match: front nine, back nine and the full 18.
    id: 'nassau',
    name: 'Nassau',
    teamSize: 1,
    scoring: 'nassau',
    handicapAllowance: null,
    advancement: 'singleRound',
    holes: 18,
    groupSize: 2,
    players: 2,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Three players, six points a hole: 4, 2 and 0.
    id: 'splitSixes',
    name: 'Split Sixes',
    teamSize: 1,
    scoring: 'sixes',
    handicapAllowance: null,
    advancement: 'singleRound',
    holes: 18,
    groupSize: 3,
    players: 3,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Lowest total after dropping your three worst holes.
    id: 'throwOutThree',
    name: 'Throw Out Three',
    teamSize: 1,
    scoring: 'dropThree',
    handicapAllowance: null,
    advancement: 'singleRound',
    holes: 18,
    groupSize: 4,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Everyone plays their own ball and the better score of the two counts. No
    // strokes: a team score can't say whose stroke it used.
    id: 'twoVTwoBestBall',
    name: '2v2 Best Ball Match',
    teamSize: 2,
    scoring: 'matchPlay',
    bestBall: true,
    handicapAllowance: { type: 'none' },
    advancement: 'bracket',
    holes: 18,
    flightBy: 'combinedIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    // Two against two, hole by hole. Each team plays a scramble.
    id: 'twoVTwoMatch',
    name: '2v2 Scramble Match',
    teamSize: 2,
    scoring: 'matchPlay',
    handicapAllowance: { type: 'scramble2', low: 0.35, high: 0.15 },
    advancement: 'bracket',
    holes: 18,
    flightBy: 'combinedIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
  {
    id: 'headsUpNine',
    name: '9-Hole Match',
    teamSize: 1,
    scoring: 'matchPlay',
    // null (NOT {type:'none'}) means FULL handicap difference for match play —
    // the higher index gets every stroke of the gap, so a 4 and a 14 play an
    // even match. This is the fair version of the scratch nineHoleMatch.
    handicapAllowance: null,
    advancement: 'bracket',
    holes: 9,
    flightBy: 'individualIndex',
    requiresWitness: true,
    eligibleForMoney: true,
  },
);

for (const f of FORMATS) await db.doc(`formats/${f.id}`).set(f, { merge: true });
console.log(`Seeded ${FORMATS.length} formats`);

// Instant-event templates (addendum §2) — the standard fee. Members instantiate
// these; the template is the organizer's act.
const TEMPLATES = [
  {
    // HEADS-UP MONEY MATCH — the simplest paid game, and the one a normal user
    // reaches for: you + one opponent, winner takes the pot (minus the small
    // platform fee). Net match play (full handicap difference) so a 4 and a 14
    // play for the same $20 fairly. Runs the instant the second player joins;
    // if nobody takes it, every hold is released and nobody is charged.
    id: 'headsUp',
    marketId: 'kc',
    name: '1v1 Match, 9 Holes',
    formatId: 'headsUpNine',
    fieldSize: 2,
    fieldSizeMin: 2,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 6,
    active: true,
  },
  {
    // Off: player games are paid only. Free events are promotions an admin
    // runs. Kept here so re-seeding switches it off where it already exists.
    id: 'freeNine',
    marketId: 'kc',
    name: 'Open Nine (free)',
    formatId: 'twilightNine',
    fieldSize: 8,
    fieldSizeMin: 4,
    entryFeeMinCents: 0,
    entryFeeMaxCents: 0,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 0,
    active: false,
  },
  {
    // Tier-banded: C/D players only (index 15.1+, matching the C/D tiers). The
    // whole point of tiers — an 18 competes against 16s and 22s, not against
    // the club champion.
    id: 'cdNine',
    marketId: 'kc',
    name: 'Nine for 15.1 and Up',
    formatId: 'twilightNine',
    indexRange: [15.1, 54],
    fieldSize: 8,
    fieldSizeMin: 4,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 5000,
    allowedPayoutShapes: ['70_30', 'winnerTakeAll'],
    adminFeePercent: 6,
    active: true,
  },
  {
    // The flagship: 8–16 players, Saturday morning stroke play, done by noon —
    // trophy settled before college football kicks off. Runs at 8+, caps at 16.
    id: 'saturdayClassic',
    marketId: 'kc',
    name: 'The Saturday Classic',
    formatId: 'grossFoursome',
    fieldSize: 16,
    fieldSizeMin: 8,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 10000,
    allowedPayoutShapes: ['60_30_10', '70_30', 'winnerTakeAll'],
    adminFeePercent: 6,
    // Gross + net divisions so a mixed 8–22 crew all have a chance. Net uses
    // the course rating when supported, else full-index net.
    netCapable: true,
    netAllowancePercent: 0.9,
    active: true,
  },
  {
    id: 'sundayFoursome',
    marketId: 'kc',
    name: 'Sunday Foursome',
    formatId: 'grossFoursome',
    fieldSize: 4,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['winnerTakeAll', '70_30', '60_30_10'],
    adminFeePercent: 6,
    netCapable: true,
    netAllowancePercent: 0.9,
    active: true,
  },
  {
    id: 'headToHead',
    marketId: 'kc',
    name: '1v1 Match, 18 Holes',
    formatId: 'singlesMatch',
    fieldSize: 2,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 6,
    active: true,
  },
  {
    // 18 holes, for one group or up to four. One group runs with three, and a
    // bigger game with more than half. Can carry side pots (engine/holegames.ts).
    id: 'skins',
    marketId: 'kc',
    name: 'Skins Game',
    formatId: 'skins',
    fieldSize: 4,
    fieldSizeMin: 3,
    sizes: [4, 8, 12, 16],
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['skins'],
    adminFeePercent: 6,
    netCapable: true,
    netAllowancePercent: 0.9,
    active: true,
  },
  ...[
    { id: 'nassau', name: 'Nassau', fieldSize: 2 },
    { id: 'splitSixes', name: 'Split Sixes', fieldSize: 3 },
    { id: 'throwOutThree', name: 'Throw Out Three', fieldSize: 4, fieldSizeMin: 3, sizes: [4, 8, 12, 16] },
  ].map((g) => ({
    ...g,
    marketId: 'kc',
    formatId: g.id,
    entryFeeMinCents: 2000,
    entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['game'],
    adminFeePercent: 6,
    netCapable: true,
    netAllowancePercent: 0.9,
    active: true,
  })),
  {
    id: 'twoVTwoBestBall',
    marketId: 'kc',
    name: '2v2 Best Ball Match',
    formatId: 'twoVTwoBestBall',
    fieldSize: 2, // two team entries
    entryFeeMinCents: 4000, // per team, so $20 to $200 a player
    entryFeeMaxCents: 40000,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 6,
    active: true,
  },
  {
    // Off, same reason as freeNine.
    id: 'freeTwoVTwo',
    marketId: 'kc',
    name: '2v2 Match (free)',
    formatId: 'twoVTwoMatch',
    fieldSize: 2, // two team entries
    entryFeeMinCents: 0,
    entryFeeMaxCents: 0,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 0,
    active: false,
  },
  {
    id: 'twoVTwoScramble',
    marketId: 'kc',
    name: '2v2 Scramble Match',
    formatId: 'twoVTwoMatch',
    fieldSize: 2, // two team entries
    entryFeeMinCents: 4000, // per team, so $20 to $200 a player
    entryFeeMaxCents: 40000,
    allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 6,
    active: true,
  },
  {
    // A real scramble TOURNAMENT (not a 2-team money match): 3–6 teams,
    // 70/30 so second place isn't a donation, 35/15 strokes so the 14/19
    // pair has a genuine chance against the 4/7 pair.
    id: 'scrambleSix',
    marketId: 'kc',
    name: 'Scramble Sunday',
    formatId: 'twoManScramble',
    fieldSize: 6, // team entries
    fieldSizeMin: 3,
    entryFeeMinCents: 4000,
    entryFeeMaxCents: 16000,
    allowedPayoutShapes: ['70_30', '60_30_10'],
    adminFeePercent: 6,
    active: true,
  },
];
TEMPLATES.push({
  id: 'twilightNine',
  marketId: 'kc',
  name: 'Twilight Nine',
  formatId: 'twilightNine',
  fieldSize: 4,
  entryFeeMinCents: 2000,
  entryFeeMaxCents: 10000,
  allowedPayoutShapes: ['winnerTakeAll', '70_30'],
  adminFeePercent: 6,
  active: true,
});

for (const t of TEMPLATES) await db.doc(`eventTemplates/${t.id}`).set(t, { merge: true });
console.log(`Seeded ${TEMPLATES.length} instant-event templates`);

// Every Kansas City area course in the list, so the server knows which are
// private before anyone picks one, with the scorecard where we have one. A
// course already on file keeps what an organizer entered: this only fills gaps
// and corrects who can play there. Tee ratings start unchecked, so they decide
// nothing until an organizer compares them with the USGA's.
const CARDS = JSON.parse(readFileSync(new URL('../public/scorecards-kc.json', import.meta.url), 'utf8')).courses;
const teeDocs = (rows) => rows?.map(([name, yardage, rating, slope, par]) => ({ name, yardage, rating, slope, par })) ?? null;
const COURSES = JSON.parse(readFileSync(new URL('../public/courses-us.json', import.meta.url), 'utf8')).filter((r) => r[6]);
for (const [placeId, name, city, state, lat, lng, accessType] of COURSES) {
  const ref = db.doc(`courses/${placeId}`);
  const have = (await ref.get()).data();
  const card = CARDS[placeId] ?? {};
  const scorecard = {
    holePars: card.pars ?? null,
    holeHandicapOrder: card.hcp ?? null,
    teeSets: teeDocs(card.tees),
    womensTees: teeDocs(card.women),
  };
  if (have) {
    const patch = Object.fromEntries(Object.entries(scorecard).filter(([k, v]) => v && !have[k]));
    if (have.accessType !== accessType && have.accessType !== 'dailyFee') patch.accessType = accessType;
    if (Object.keys(patch).length) await ref.update(patch);
    continue;
  }
  await ref.set({
    placeId,
    marketId: KC.id,
    name,
    address: `${city}, ${state}`,
    location: { lat, lng },
    tier: 'listed',
    accessType,
    guestPolicy: null,
    bookingPlatform: null,
    bookingUrl: null,
    bookingWindowDays: null,
    bookingOpensAtLocal: null,
    ...scorecard,
    teesChecked: false,
    roundCount: 0,
  });
}
console.log(`Seeded ${COURSES.length} courses`);

process.exit(0);
