/**
 * E2E: drive the REAL compiled Cloud Functions against the Firestore emulator.
 *   Flow A — free 4-player singles bracket: create → publish → 4 enters →
 *            close (seed+draw) → schedule+play both semis → final →
 *            completion → awards. Verifies every stage.
 *   Flow B — paid stroke-play (built directly in Firestore, Stripe off):
 *            completion math — team split, tie split, whole-dollar fee → ledger rows.
 *   Flow C — instant event template validation.
 */
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.GCLOUD_PROJECT = 'the-draw-test';
process.env.GOOGLE_CLOUD_PROJECT = 'the-draw-test';

// Run from the repo root with the Firestore emulator up:
//   npx firebase-tools emulators:start --only firestore --project the-draw-test
//   node scripts/e2e-emulator.cjs
const path = require('node:path').join(__dirname, '..', 'functions');
const admin = require(path + '/node_modules/firebase-admin');
const fns = require(path + '/lib/index.js');
const { maybeCompleteTournament } = require(path + '/lib/completion.js');
const { boardSweep } = require(path + '/lib/boardlife.js');
const { drawSweep } = require(path + '/lib/draw.js');
const { createScorecards } = require(path + '/lib/lib/matchgen.js');
const { unplayedMatchSweep, abandonedSeatSweep } = require(path + '/lib/scheduled.js');

const db = admin.firestore();
const Timestamp = admin.firestore.Timestamp;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ FAIL ${name}${extra ? ' — ' + JSON.stringify(extra).slice(0, 200) : ''}`); }
}
const call = (fn, uid, data) => fn.run({ auth: { uid, token: {} }, data, rawRequest: {} });

/** 10 or 11 AM in Kansas City, `days` from now. */
const tee = (days) => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, 16);
};
/** Nobody can be in two games at once, so each game that people join gets its own day. */
let lastDay = 4;
const ownDay = () => tee(++lastDay);
const HOUR_AGO = () => Timestamp.fromMillis(Date.now() - 3600000);
const PHOTO = 'data:image/jpeg;base64,AAAA';
/** Scoring opens at the tee time, so move the tee time to an hour ago. */
const teedOff = (matchId) => db.doc(`matches/${matchId}`).update({ 'scheduling.agreedTime': HOUR_AGO() });
const eventTeedOff = (id) => db.doc(`tournaments/${id}`).update({ startsAt: HOUR_AGO() });
/** The winner types the result in after the round, with a photo of the card. */
const win = async (uid, data) => {
  await teedOff(data.matchId);
  return call(fns.submitResult, uid, { photo: PHOTO, ...data });
};

async function makeUser(uid, name, index, opts = {}) {
  await db.doc(`users/${uid}`).set({
    marketId: 'kc', displayName: name, photoUrl: null, isAdult: true, gender: 'other',
    phone: `+1816555${uid.slice(-4).padStart(4, '0')}`,
    handicap: { index, source: 'ghin', ghinNumber: '123', sourceUrl: null,
      verifiedAt: Timestamp.now(), verifiedBy: 'org1' },
    role: opts.role ?? 'member', organizerMarkets: opts.role === 'organizer' ? ['kc'] : [],
    canCreatePaidEvents: ['organizer', 'admin'].includes(opts.role), stripeCustomerId: 'cus_x', stripeConnectId: null,
    createdAt: Timestamp.fromMillis(Date.now() - 60 * 86400000), status: 'active',
    areas: opts.areas ?? [],
  });
}

// Free games are promotions, so only an admin can create one. Most flows below
// just need a free game to play through: make the creator an admin for the call.
async function freeGame(uid, data) {
  const ref = db.doc(`users/${uid}`);
  const { role } = (await ref.get()).data();
  await ref.update({ role: 'admin' });
  try { return await call(fns.createInstantEvent, uid, data); } finally { await ref.update({ role }); }
}

async function main() {
  // ---------- wipe the emulator so runs are idempotent ----------
  await fetch(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`,
    { method: 'DELETE' },
  );

  // ---------- seed ----------
  await db.doc('markets/kc').set({
    id: 'kc', name: 'Kansas City', timezone: 'America/Chicago',
    activeSeasonStart: Timestamp.now(), activeSeasonEnd: Timestamp.now(),
    paidEventsEnabled: true, enabledFormats: ['singlesMatch'], organizerIds: ['org1'], adminFeePercent: 25,
  });
  await db.doc('formats/singlesMatch').set({
    id: 'singlesMatch', name: 'Singles Match Play', teamSize: 1, scoring: 'matchPlay',
    handicapAllowance: null, advancement: 'bracket', holes: 18, flightBy: 'individualIndex',
    requiresWitness: true, eligibleForMoney: true,
  });
  await db.doc('formats/grossFoursome').set({
    id: 'grossFoursome', name: 'Gross Foursome', teamSize: 1, scoring: 'strokePlay',
    handicapAllowance: null, advancement: 'singleRound', groupSize: 4, flightBy: 'individualIndex',
    requiresWitness: true, eligibleForMoney: true,
  });
  await db.doc('eventTemplates/sundayFoursome').set({
    marketId: 'kc', name: 'Sunday Foursome', formatId: 'grossFoursome', fieldSize: 4,
    entryFeeMinCents: 2000, entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['winnerTakeAll', '70_30'], adminFeePercent: 6,
    requiresGhinAboveCents: 7500, active: true,
  });
  await db.doc('courses/swopeTest').set({
    placeId: 'swopeTest', marketId: 'kc', name: 'Swope Test', address: '', location: null, tier: 'listed',
    accessType: 'public', holeHandicapOrder: null, holePars: null, teeSets: null, roundCount: 0,
  });
  await makeUser('org1', 'Olive Organizer', 5.0, { role: 'admin' });
  await makeUser('org2', 'Oscar Organizer', 6.0, { role: 'organizer' });
  await makeUser('p1', 'Doyle, K.', 7.1);
  await makeUser('p2', 'Harding, J.', 12.4);
  await makeUser('p3', 'Vogel, M.', 15.8);
  await makeUser('p4', 'Chen, A.', 4.2);

  // ================= FLOW A — free bracket =================
  console.log('\nFLOW A — free 4-player singles bracket');
  const { tournamentId: tid } = await call(fns.createTournament, 'org1', {
    formatId: 'singlesMatch', name: 'Test Cup', description: '',
    entryFeeCents: 0, adminFeePercent: 0,
    payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer',
    prizeType: 'cashPurse', minEntries: 4, maxEntries: 4,
    registrationOpens: Date.now() - 1000, registrationCloses: Date.now() + 3600000,
    structure: 'bracket', roundDeadlineDays: 7,
  });
  check('createTournament returns id', !!tid);
  await call(fns.publishTournament, 'org1', { tournamentId: tid });
  check('published → open', (await db.doc(`tournaments/${tid}`).get()).data().status === 'open');

  const entries = {};
  for (const uid of ['p1', 'p2', 'p3', 'p4']) {
    const r = await call(fns.enterTournament, uid, { tournamentId: tid });
    entries[uid] = r.entryId;
  }
  check('4 entries created', Object.keys(entries).length === 4);

  // duplicate entry rejected
  let dup = false;
  try { await call(fns.enterTournament, 'p1', { tournamentId: tid }); } catch { dup = true; }
  check('duplicate entry rejected', dup);

  await call(fns.closeRegistration, 'org1', { tournamentId: tid });
  const tAfter = (await db.doc(`tournaments/${tid}`).get()).data();
  check('close → inProgress', tAfter.status === 'inProgress');
  check('bracketRounds = 2', tAfter.bracketRounds === 2, tAfter.bracketRounds);

  // Seeding: p4 (4.2) seed 1, p1 (7.1) seed 2, p2 (12.4) seed 3, p3 (15.8) seed 4
  const eDocs = {};
  for (const [uid, eid] of Object.entries(entries)) eDocs[uid] = (await db.doc(`entries/${eid}`).get()).data();
  check('seeded by index (p4=1, p1=2, p2=3, p3=4)',
    eDocs.p4.seed === 1 && eDocs.p1.seed === 2 && eDocs.p2.seed === 3 && eDocs.p3.seed === 4,
    Object.fromEntries(Object.entries(eDocs).map(([k, v]) => [k, v.seed])));

  // R1: m0 = seed1 v seed4 (p4 v p3), m1 = seed2 v seed3 (p1 v p2)
  const m0 = (await db.doc(`matches/${tid}_r1_m0`).get()).data();
  const m1 = (await db.doc(`matches/${tid}_r1_m1`).get()).data();
  check('R1 m0 = p4 vs p3', m0 && m0.entryIds.includes(entries.p4) && m0.entryIds.includes(entries.p3));
  check('R1 m1 = p1 vs p2', m1 && m1.entryIds.includes(entries.p1) && m1.entryIds.includes(entries.p2));

  // Play m0: availability → agree → result → confirm
  const day = Date.now() + 2 * 86400000;
  await call(fns.submitAvailability, 'p4', { matchId: `${tid}_r1_m0`, dates: [day, day + 86400000, day + 2 * 86400000] });
  await call(fns.submitAvailability, 'p3', { matchId: `${tid}_r1_m0`, dates: [day, day + 3 * 86400000, day + 4 * 86400000] });
  await call(fns.setAgreedTime, 'p4', { matchId: `${tid}_r1_m0`, agreedTime: day });
  check('m0 scheduled', (await db.doc(`matches/${tid}_r1_m0`).get()).data().status === 'scheduled');

  await win('p4', { matchId: `${tid}_r1_m0`, winnerEntryId: entries.p4, margin: '3&2' });
  check('m0 awaitingConfirmation', (await db.doc(`matches/${tid}_r1_m0`).get()).data().status === 'awaitingConfirmation');
  // Submitter cannot confirm own result
  let selfConfirm = false;
  try { await call(fns.confirmResult, 'p4', { matchId: `${tid}_r1_m0` }); } catch { selfConfirm = true; }
  check('submitter cannot self-confirm', selfConfirm);
  await call(fns.confirmResult, 'p3', { matchId: `${tid}_r1_m0` });
  check('m0 complete', (await db.doc(`matches/${tid}_r1_m0`).get()).data().status === 'complete');
  check('loser eliminated', (await db.doc(`entries/${entries.p3}`).get()).data().status === 'eliminated');

  // Play m1 the same way, p1 wins
  await call(fns.submitAvailability, 'p1', { matchId: `${tid}_r1_m1`, dates: [day, day + 86400000, day + 2 * 86400000] });
  await call(fns.submitAvailability, 'p2', { matchId: `${tid}_r1_m1`, dates: [day, day + 86400000, day + 5 * 86400000] });
  await call(fns.setAgreedTime, 'p1', { matchId: `${tid}_r1_m1`, agreedTime: day });
  await win('p1', { matchId: `${tid}_r1_m1`, winnerEntryId: entries.p1, margin: '2&1' });
  await call(fns.confirmResult, 'p2', { matchId: `${tid}_r1_m1` });

  // Final should exist with both winners
  const fin = (await db.doc(`matches/${tid}_r2_m0`).get()).data();
  check('final = p4 vs p1', fin && fin.entryIds.includes(entries.p4) && fin.entryIds.includes(entries.p1), fin && fin.entryIds);
  check('final in scheduling', fin && fin.status === 'scheduling');

  // Play the final, p1 upsets p4
  await call(fns.submitAvailability, 'p4', { matchId: `${tid}_r2_m0`, dates: [day, day + 86400000, day + 2 * 86400000] });
  await call(fns.submitAvailability, 'p1', { matchId: `${tid}_r2_m0`, dates: [day, day + 86400000, day + 2 * 86400000] });
  await call(fns.setAgreedTime, 'p1', { matchId: `${tid}_r2_m0`, agreedTime: day + 86400000 });
  await win('p1', { matchId: `${tid}_r2_m0`, winnerEntryId: entries.p1, margin: '1 up' });
  await call(fns.confirmResult, 'p4', { matchId: `${tid}_r2_m0` });

  const tDone = (await db.doc(`tournaments/${tid}`).get()).data();
  check('tournament complete', tDone.status === 'complete', tDone.status);

  const awards = await db.collection('awards').where('tournamentId', '==', tid).get();
  const byUser = {};
  awards.docs.forEach((d) => { byUser[d.data().userId] = d.data().placement; });
  check('champion = p1', byUser.p1 === 'champion', byUser);
  check('runnerUp = p4', byUser.p4 === 'runnerUp', byUser);
  check('awards denormalize name', awards.docs[0].data().tournamentName === 'Test Cup');
  const champPath = awards.docs.find((d) => d.data().placement === 'champion').data().path;
  check('champion path has 2 wins', champPath.length === 2, champPath);

  const reps = await db.collection('reputationEvents').where('userId', '==', 'p1').get();
  const types = reps.docs.map((d) => d.data().type).sort();
  check('p1 reputation: committed + played recorded', types.includes('committed') && types.includes('played'), types);

  // ================= FLOW B — paid stroke play, ties + team split + min fee =================
  console.log('\nFLOW B — paid completion math (Stripe off)');
  // Build directly: $50 entry, standard fee, 4 entries, one is a TEAM of two.
  // p1 and p2 TIE for 1st gross. Payout 70/30.
  const tid2 = 'paidTest1';
  await db.doc(`tournaments/${tid2}`).set({
    marketId: 'kc', formatId: 'grossFoursome', createdBy: 'org1', name: 'Paid Test',
    description: '', entryFeeCents: 5000, adminFeePercent: 6,
    payoutTable: [
      { division: 'gross', place: 1, sharePercent: 70 },
      { division: 'gross', place: 2, sharePercent: 30 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 3, maxEntries: 4,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, structure: 'singleRound', roundDeadlineDays: 1,
    status: 'inProgress', entryIds: ['e1', 'e2', 'e3'],
  });
  const mkEntry = (id, userIds, teamName) => db.doc(`entries/${id}`).set({
    tournamentId: tid2, userIds, teamId: null, teamName: teamName ?? null,
    captainId: userIds[0], combinedIndex: 10, flight: null, seed: 1,
    paymentIntentId: 'pi_x', paymentStatus: 'captured', status: 'active',
  });
  await mkEntry('e1', ['p1']);
  await mkEntry('e2', ['p2']);
  await mkEntry('e3', ['p3', 'p4'], 'Sand Save'); // the team
  const mkCard = (eid, uid, gross) => db.doc(`scorecards/${tid2}_${eid}_1`).set({
    tournamentId: tid2, entryId: eid, userId: uid, round: 1, placeId: 'x',
    gross, courseHandicap: null, net: null, holes: null, submittedBy: uid,
    confirmedBy: 'org1', confirmDeadline: null, scorecardPhotoUrl: null, status: 'complete',
  });
  await mkCard('e1', 'p1', 74); // tie 1st
  await mkCard('e2', 'p2', 74); // tie 1st
  await mkCard('e3', 'p3', 80); // team takes 3rd... wait, 3 entries: tie 1st+1st, then e3 3rd place — only 2 places paid.
  await maybeCompleteTournament(tid2);

  const t2 = (await db.doc(`tournaments/${tid2}`).get()).data();
  check('paid tournament complete', t2.status === 'complete', t2.status);

  // Money: collected 3×5000=15000; the fee is on top; pool=15000
  // Tie for 1st: e1+e2 split (70%+30%) of 15000 → 7500 each. e3 gets 0.
  const ledger = await db.collection('ledger').where('tournamentId', '==', tid2).get();
  const payouts = ledger.docs.map((d) => d.data()).filter((r) => r.type === 'payout');
  const total = payouts.reduce((a, r) => a + r.amountCents, 0);
  check('pool is every stake (15000)', total === 15000, total);
  const byUser2 = {};
  payouts.forEach((r) => { byUser2[r.toUserId] = (byUser2[r.toUserId] ?? 0) + r.amountCents; });
  check('tie split: p1 = 7500', byUser2.p1 === 7500, byUser2);
  check('tie split: p2 = 7500', byUser2.p2 === 7500, byUser2);
  check('team got nothing (3rd of 2 places)', !byUser2.p3 && !byUser2.p4, byUser2);

  // FLOW B2 — team WINS: verify even individual transfers
  const tid3 = 'paidTest2';
  await db.doc('formats/teamStroke').set({ ...(await db.doc('formats/grossFoursome').get()).data(), id: 'teamStroke', teamSize: 2 });
  await db.doc(`tournaments/${tid3}`).set({
    marketId: 'kc', formatId: 'teamStroke', createdBy: 'org1', name: 'Team Win Test',
    description: '', entryFeeCents: 10000, adminFeePercent: 6,
    payoutTable: [{ division: 'gross', place: 1, sharePercent: 100 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 2, maxEntries: 2,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, structure: 'singleRound', roundDeadlineDays: 1,
    status: 'inProgress', entryIds: ['t3e1', 't3e2'],
  });
  await db.doc('entries/t3e1').set({ tournamentId: tid3, userIds: ['p3', 'p4'], teamId: null, teamName: 'Sand Save', captainId: 'p3', combinedIndex: 20, flight: null, seed: 1, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc('entries/t3e2').set({ tournamentId: tid3, userIds: ['p1', 'p2'], teamId: null, teamName: 'The Grinders', captainId: 'p1', combinedIndex: 19, flight: null, seed: 2, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc(`scorecards/${tid3}_t3e1_1`).set({ tournamentId: tid3, entryId: 't3e1', userId: 'p3', round: 1, placeId: 'x', gross: 68, courseHandicap: null, net: null, holes: null, submittedBy: 'p3', confirmedBy: 'org1', confirmDeadline: null, scorecardPhotoUrl: null, status: 'complete' });
  await db.doc(`scorecards/${tid3}_t3e2_1`).set({ tournamentId: tid3, entryId: 't3e2', userId: 'p1', round: 1, placeId: 'x', gross: 71, courseHandicap: null, net: null, holes: null, submittedBy: 'p1', confirmedBy: 'org1', confirmDeadline: null, scorecardPhotoUrl: null, status: 'complete' });
  await maybeCompleteTournament(tid3);
  // collected 2×10000=20000; the fee is on top; team of 2 wins → 10000 each
  const l3 = await db.collection('ledger').where('tournamentId', '==', tid3).get();
  const pay3 = l3.docs.map((d) => d.data()).filter((r) => r.type === 'payout');
  const by3 = {};
  pay3.forEach((r) => { by3[r.toUserId] = r.amountCents; });
  check('team split individually: p3 = 10000', by3.p3 === 10000, by3);
  check('team split individually: p4 = 10000', by3.p4 === 10000, by3);
  check('2 separate transfers, never lumped', pay3.length === 2, pay3.length);

  // Small stake: 2 × $20, $3 fee each on top → pool 4000
  const tid4 = 'paidTest3';
  await db.doc(`tournaments/${tid4}`).set({
    marketId: 'kc', formatId: 'grossFoursome', createdBy: 'org1', name: 'Tiny Event',
    description: '', entryFeeCents: 2000, adminFeePercent: 6,
    payoutTable: [{ division: 'gross', place: 1, sharePercent: 100 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 2, maxEntries: 2,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, structure: 'singleRound', roundDeadlineDays: 1,
    status: 'inProgress', entryIds: ['t4e1', 't4e2'],
  });
  await db.doc('entries/t4e1').set({ tournamentId: tid4, userIds: ['p1'], teamId: null, teamName: null, captainId: 'p1', combinedIndex: 7, flight: null, seed: 1, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc('entries/t4e2').set({ tournamentId: tid4, userIds: ['p2'], teamId: null, teamName: null, captainId: 'p2', combinedIndex: 12, flight: null, seed: 2, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc(`scorecards/${tid4}_t4e1_1`).set({ tournamentId: tid4, entryId: 't4e1', userId: 'p1', round: 1, placeId: 'x', gross: 70, courseHandicap: null, net: null, holes: null, submittedBy: 'p1', confirmedBy: 'p2', confirmDeadline: null, scorecardPhotoUrl: null, status: 'complete' });
  await db.doc(`scorecards/${tid4}_t4e2_1`).set({ tournamentId: tid4, entryId: 't4e2', userId: 'p2', round: 1, placeId: 'x', gross: 75, courseHandicap: null, net: null, holes: null, submittedBy: 'p2', confirmedBy: 'p1', confirmDeadline: null, scorecardPhotoUrl: null, status: 'complete' });
  await maybeCompleteTournament(tid4);
  const l4 = await db.collection('ledger').where('tournamentId', '==', tid4).get();
  const pay4 = l4.docs.map((d) => d.data()).filter((r) => r.type === 'payout');
  check('$20 match: winner gets both stakes (4000)', pay4.length === 1 && pay4[0].amountCents === 4000 && pay4[0].toUserId === 'p1', pay4.map((r) => [r.toUserId, r.amountCents]));

  // ================= FLOW C — instant events =================
  console.log('\nFLOW C — instant event template validation');
  const { tournamentId: itid } = await call(fns.createInstantEvent, 'p1', {
    templateId: 'sundayFoursome', placeId: 'swopeTest', startsAt: ownDay(),
    entryFeeCents: 5000, payoutShape: '70_30',
  });
  const inst = (await db.doc(`tournaments/${itid}`).get()).data();
  check('instant event live immediately', inst.status === 'open');
  check('instant fee = template fee', inst.adminFeePercent === 6);
  check('payout table frozen from shape', inst.payoutTable.length === 2 && inst.payoutTable[0].sharePercent === 70);
  check('field = template size, runs full or not at all', inst.minEntries === 4 && inst.maxEntries === 4);

  // Creator MAY compete (needs Stripe for paid — expect the payments-not-configured error, NOT the organizer block)
  let creatorBlockMsg = '';
  try { await call(fns.enterTournament, 'p1', { tournamentId: itid }); } catch (e) { creatorBlockMsg = e.message; }
  check('creator not blocked as organizer (fails only on missing Stripe)', /Payments are not configured/.test(creatorBlockMsg), creatorBlockMsg);

  // Bounds enforced
  let bounds = false;
  try {
    await call(fns.createInstantEvent, 'p1', { templateId: 'sundayFoursome', placeId: 'swopeTest', startsAt: tee(1), entryFeeCents: 50000, payoutShape: '70_30' });
  } catch { bounds = true; }
  check('fee outside template bounds rejected', bounds);
  let badShape = false;
  try {
    await call(fns.createInstantEvent, 'p1', { templateId: 'sundayFoursome', placeId: 'swopeTest', startsAt: tee(1), entryFeeCents: 5000, payoutShape: '60_30_10' });
  } catch { badShape = true; }
  check('disallowed payout shape rejected', badShape);

  // ================= FLOW M — heads-up money match (2-player) ===============
  console.log('\nFLOW M — heads-up money match (2-player, winner-take-all)');
  // The real format + template added to the product seed (scripts/seed.mjs).
  await db.doc('formats/headsUpNine').set({
    id: 'headsUpNine', name: '9-Hole Heads-Up (net)', teamSize: 1, scoring: 'matchPlay',
    handicapAllowance: null, advancement: 'bracket', holes: 9, flightBy: 'individualIndex',
    requiresWitness: true, eligibleForMoney: true,
  });
  await db.doc('eventTemplates/headsUp').set({
    marketId: 'kc', name: 'Heads-Up Match', formatId: 'headsUpNine', fieldSize: 2, fieldSizeMin: 2,
    entryFeeMinCents: 1000, entryFeeMaxCents: 20000, allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 6, requiresGhinAboveCents: 10000, active: true,
  });

  // (M1) The REAL paid template produces a correct 2-player match-play event.
  const huPaid = await call(fns.createInstantEvent, 'p1', {
    templateId: 'headsUp', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 2000, payoutShape: 'winnerTakeAll',
  });
  const huDoc = (await db.doc(`tournaments/${huPaid.tournamentId}`).get()).data();
  check('heads-up event live immediately', huDoc.status === 'open');
  check('heads-up is a 2-player field', huDoc.minEntries === 2 && huDoc.maxEntries === 2, [huDoc.minEntries, huDoc.maxEntries]);
  check('heads-up is winner-take-all gross', huDoc.payoutTable.length === 1 && huDoc.payoutTable[0].sharePercent === 100 && huDoc.payoutTable[0].division === 'gross' && huDoc.payoutTable[0].place === 1);
  check('heads-up is net match play', huDoc.formatId === 'headsUpNine' && huDoc.divisionMode === 'grossOnly');

  // (M2) Full real path on a FREE 2-player match-play event: enter → close →
  // bracket of ONE → play → complete. Proves the 2-entry bracket build.
  await db.doc('eventTemplates/headsUpFree').set({
    marketId: 'kc', name: 'Heads-Up (free)', formatId: 'headsUpNine', fieldSize: 2, fieldSizeMin: 2,
    entryFeeMinCents: 0, entryFeeMaxCents: 0, allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 0, requiresGhinAboveCents: 999999, active: true,
  });
  const huFree = await freeGame('p1', {
    templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const hf = huFree.tournamentId;
  const he1 = (await call(fns.enterTournament, 'p1', { tournamentId: hf })).entryId;
  const he2 = (await call(fns.enterTournament, 'p2', { tournamentId: hf })).entryId;
  check('both players entered the heads-up match', !!he1 && !!he2);
  await call(fns.closeRegistration, 'org1', { tournamentId: hf });
  const hfAfter = (await db.doc(`tournaments/${hf}`).get()).data();
  check('heads-up close → inProgress', hfAfter.status === 'inProgress', hfAfter.status);
  check('heads-up builds a single-match bracket (rounds=1)', hfAfter.bracketRounds === 1, hfAfter.bracketRounds);
  const hm0 = (await db.doc(`matches/${hf}_r1_m0`).get()).data();
  check('the one match pairs both players', hm0 && hm0.entryIds.includes(he1) && hm0.entryIds.includes(he2));
  check('an instant match keeps the event tee time', hm0.status === 'scheduled');
  await win('p1', { matchId: `${hf}_r1_m0`, winnerEntryId: he1, margin: '2&1' });
  await call(fns.confirmResult, 'p2', { matchId: `${hf}_r1_m0` });
  const hfDone = (await db.doc(`tournaments/${hf}`).get()).data();
  check('heads-up match complete → tournament complete', hfDone.status === 'complete', hfDone.status);
  const hAwards = await db.collection('awards').where('tournamentId', '==', hf).get();
  const hByUser = {}; hAwards.docs.forEach((d) => { hByUser[d.data().userId] = d.data().placement; });
  check('heads-up champion = p1', hByUser.p1 === 'champion', hByUser);

  // (M3) Paid winner-take-all payout math for a 2-player match: direct-seed a
  // completed bracket, verify the winner gets the whole pot.
  const huPay = 'headsUpPaid1';
  await db.doc(`tournaments/${huPay}`).set({
    marketId: 'kc', formatId: 'headsUpNine', createdBy: 'p1', name: 'Heads-Up $20',
    description: '', entryFeeCents: 2000, adminFeePercent: 6,
    payoutTable: [{ division: 'gross', place: 1, sharePercent: 100 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 2, maxEntries: 2,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, structure: 'bracket', roundDeadlineDays: 1,
    status: 'inProgress', bracketRounds: 1, entryIds: ['hp1', 'hp2'],
  });
  await db.doc('entries/hp1').set({ tournamentId: huPay, userIds: ['p1'], teamId: null, teamName: null, captainId: 'p1', combinedIndex: 7, flight: null, seed: 1, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc('entries/hp2').set({ tournamentId: huPay, userIds: ['p2'], teamId: null, teamName: null, captainId: 'p2', combinedIndex: 12, flight: null, seed: 2, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc(`matches/${huPay}_r1_m0`).set({
    tournamentId: huPay, round: 1, entryIds: ['hp1', 'hp2'],
    status: 'complete', result: { winnerEntryId: 'hp1', margin: '3&2', submittedBy: 'hp1', confirmedBy: 'hp2', confirmedAt: Timestamp.now() },
  });
  await maybeCompleteTournament(huPay);
  const huLedger = await db.collection('ledger').where('tournamentId', '==', huPay).get();
  const huPayouts = huLedger.docs.map((d) => d.data()).filter((r) => r.type === 'payout');
  // pool: 2×2000=4000; the fee is on top, so the winner gets it all.
  check('heads-up winner gets the whole pot (4000)', huPayouts.length === 1 && huPayouts[0].amountCents === 4000 && huPayouts[0].toUserId === 'p1', huPayouts.map((r) => [r.toUserId, r.amountCents]));

  // (M4) The winner sees the prize on their own Winnings page; nobody else does.
  const wonBefore = await call(fns.myWinnings, 'p1', {});
  const huPrize = wonBefore.prizes.find((x) => x.tournamentId === huPay);
  check('winnings lists the heads-up prize by name', huPrize && huPrize.amountCents === 4000 && huPrize.eventName === 'Heads-Up $20', huPrize);
  check('unsent prize shows as waiting', huPrize && huPrize.sent === false && wonBefore.payoutsReady === false);
  check('winnings total is the sum of the prizes', wonBefore.totalCents === wonBefore.prizes.reduce((a, x) => a + x.amountCents, 0));
  let deleteBlocked = '';
  try { await call(fns.deleteAccount, 'p1', {}); } catch (e) { deleteBlocked = e.message; }
  check('account with waiting winnings cannot be deleted', /winnings waiting/.test(deleteBlocked), deleteBlocked);
  await huLedger.docs.find((d) => d.data().type === 'payout').ref.update({ stripeRef: 'tr_test' });
  const wonAfter = await call(fns.myWinnings, 'p1', {});
  check('a sent prize leaves the waiting amount', wonAfter.waitingCents === wonBefore.waitingCents - 4000 && wonAfter.totalCents === wonBefore.totalCents);
  const loserView = await call(fns.myWinnings, 'p2', {});
  check('the loser does not see the prize', !loserView.prizes.some((x) => x.tournamentId === huPay));

  // ================= FLOW N — stroke-play dispute holds payout =============
  console.log('\nFLOW N — stroke-play dispute: holds the event, organizer rules, then pays');
  const dt = 'disputeTest1';
  await db.doc(`tournaments/${dt}`).set({
    marketId: 'kc', formatId: 'grossFoursome', createdBy: 'org1', name: 'Dispute Test',
    description: '', entryFeeCents: 2000, adminFeePercent: 6,
    payoutTable: [{ division: 'gross', place: 1, sharePercent: 100 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 2, maxEntries: 2,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, structure: 'singleRound', roundDeadlineDays: 1,
    status: 'inProgress', entryIds: ['nd1', 'nd2'],
  });
  await db.doc('entries/nd1').set({ tournamentId: dt, userIds: ['p1'], teamId: null, teamName: null, captainId: 'p1', combinedIndex: 7, flight: null, seed: 1, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  await db.doc('entries/nd2').set({ tournamentId: dt, userIds: ['p2'], teamId: null, teamName: null, captainId: 'p2', combinedIndex: 12, flight: null, seed: 2, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active' });
  const mkOpenCard = (eid, uid) => db.doc(`scorecards/${dt}_${eid}_1`).set({
    tournamentId: dt, entryId: eid, userId: uid, round: 1, placeId: 'x', gross: 0,
    courseHandicap: null, net: null, holes: null, submittedBy: null, confirmedBy: null,
    confirmDeadline: null, scorecardPhotoUrl: null, status: 'awaitingResult',
    dueAt: Timestamp.fromMillis(Date.now() + 86400000),
  });
  await mkOpenCard('nd1', 'p1');
  await mkOpenCard('nd2', 'p2');

  // Both submit their own totals.
  await call(fns.submitRoundScore, 'p1', { tournamentId: dt, round: 1, gross: 70 });
  await call(fns.submitRoundScore, 'p2', { tournamentId: dt, round: 1, gross: 75 });
  // p2 DISPUTES p1's card instead of confirming it.
  await call(fns.disputeRoundScore, 'p2', { scorecardId: `${dt}_nd1_1`, note: 'I had him for an extra stroke on 7.' });
  check('disputed card is held (status disputed)', (await db.doc(`scorecards/${dt}_nd1_1`).get()).data().status === 'disputed');
  const dReport = await db.collection('reports').where('targetType', '==', 'scorecard').where('targetId', '==', `${dt}_nd1_1`).where('status', '==', 'open').get();
  check('dispute routes an open report to the organizer', dReport.size === 1);
  // p1 can confirm p2's card; that alone must NOT complete the event.
  await call(fns.confirmRoundScore, 'p1', { scorecardId: `${dt}_nd2_1` });
  const held = (await db.doc(`tournaments/${dt}`).get()).data();
  check('event stays inProgress while a card is disputed (payout held)', held.status === 'inProgress', held.status);
  const heldPay = (await db.collection('ledger').where('tournamentId', '==', dt).get()).docs.filter((d) => d.data().type === 'payout');
  check('no payout moves while disputed', heldPay.length === 0, heldPay.length);
  // A competitor cannot rule it.
  let compRule = false;
  try { await call(fns.resolveScoreDispute, 'p1', { scorecardId: `${dt}_nd1_1`, gross: 70 }); } catch { compRule = true; }
  check('a competing player cannot rule the dispute', compRule);
  // Organizer rules the card → hold releases → payout proceeds.
  await call(fns.resolveScoreDispute, 'org1', { scorecardId: `${dt}_nd1_1`, gross: 71 });
  check('ruled card is complete', (await db.doc(`scorecards/${dt}_nd1_1`).get()).data().status === 'complete');
  check('dispute report closed', (await db.collection('reports').where('targetId', '==', `${dt}_nd1_1`).where('status', '==', 'open').get()).empty);
  const dDone = (await db.doc(`tournaments/${dt}`).get()).data();
  check('event completes after the ruling', dDone.status === 'complete', dDone.status);
  const dPay = (await db.collection('ledger').where('tournamentId', '==', dt).get()).docs.map((d) => d.data()).filter((r) => r.type === 'payout');
  // p1 ruled 71 beats p2's 75 → winner-take-all, pool 4000.
  check('winner (p1) paid the whole pot after ruling', dPay.length === 1 && dPay[0].toUserId === 'p1' && dPay[0].amountCents === 4000, dPay.map((r) => [r.toUserId, r.amountCents]));

  // ================= FLOW O — live stroke scoring (scorekeeper + groups) =====
  console.log('\nFLOW O — live stroke: groups at close, keeper enters holes, finalize → confirm');
  await db.doc('eventTemplates/liveFoursome').set({
    marketId: 'kc', name: 'Live Foursome (free)', formatId: 'grossFoursome', fieldSize: 4, fieldSizeMin: 2,
    entryFeeMinCents: 0, entryFeeMaxCents: 0, allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 0, requiresGhinAboveCents: 999999, active: true,
  });
  const liveEvt = await freeGame('p1', {
    templateId: 'liveFoursome', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const lt = liveEvt.tournamentId;
  const le = {};
  for (const uid of ['p1', 'p2', 'p3', 'p4']) le[uid] = (await call(fns.enterTournament, uid, { tournamentId: lt })).entryId;
  await call(fns.closeRegistration, 'org1', { tournamentId: lt });
  const grp = (await db.doc(`scoreGroups/${lt}_g0`).get()).data();
  check('a score group is created at close', !!grp && grp.status === 'live' && grp.entryIds.length === 4, grp && { n: grp.entryIds.length, s: grp.status });
  check('a group member is the default scorekeeper', ['p1', 'p2', 'p3', 'p4'].includes(grp.scorekeeperUid), grp.scorekeeperUid);
  // A non-keeper cannot enter scores (pick whoever isn't the current keeper).
  const nonK = ['p1', 'p2', 'p3', 'p4'].find((u) => u !== grp.scorekeeperUid);
  let nonKeeper = false;
  try { await call(fns.saveStrokeHole, nonK, { groupId: `${lt}_g0`, hole: 1, scores: { [le[nonK]]: 4 } }); } catch { nonKeeper = true; }
  check('a non-scorekeeper cannot enter scores', nonKeeper);
  // p1 claims scoring, then enters three holes for the whole group.
  await call(fns.claimScorekeeper, 'p1', { scope: 'group', id: `${lt}_g0` });
  check('scorekeeper claim works', (await db.doc(`scoreGroups/${lt}_g0`).get()).data().scorekeeperUid === 'p1');
  await eventTeedOff(lt);
  const grossMap = { p1: [4, 5, 4], p2: [5, 5, 6], p3: [6, 5, 5], p4: [4, 4, 4] };
  for (let h = 1; h <= 3; h++) {
    const scores = {};
    for (const uid of ['p1', 'p2', 'p3', 'p4']) scores[le[uid]] = grossMap[uid][h - 1];
    await call(fns.saveStrokeHole, 'p1', { groupId: `${lt}_g0`, hole: h, scores });
  }
  const liveCard = (await db.doc(`scorecards/${lt}_${le.p4}_1`).get()).data();
  check('holes land on the card live (p4 thru 3 = 12)', Array.isArray(liveCard.holes) && liveCard.holes.slice(0, 3).reduce((a, b) => a + b, 0) === 12, liveCard.holes?.slice(0, 3));
  const missing = await call(fns.finalizeGroup, 'p1', { groupId: `${lt}_g0` }).then(() => '', (e) => e.message);
  check('a card with holes missing cannot be finished', /4/.test(missing), missing);
  for (let h = 4; h <= 18; h++) {
    await call(fns.saveStrokeHole, 'p1', { groupId: `${lt}_g0`, hole: h, scores: Object.fromEntries(Object.values(le).map((e) => [e, 4])) });
  }
  // Finish the group → each card posts its gross for confirmation.
  await call(fns.finalizeGroup, 'p1', { groupId: `${lt}_g0` });
  const p4card = (await db.doc(`scorecards/${lt}_${le.p4}_1`).get()).data();
  check('finalize sets gross from holes (p4 = 72) and awaits confirmation', p4card.gross === 72 && p4card.status === 'awaitingConfirmation', { g: p4card.gross, s: p4card.status });
  check('group closes after finalize', (await db.doc(`scoreGroups/${lt}_g0`).get()).data().status === 'closed');
  // The keeper (p1) posted every card, so the keeper can't vouch for any of
  // them; each player attests the marker's numbers on their own card, and a
  // playing partner attests the keeper's own card.
  let keeperSelfConfirm = false;
  try { await call(fns.confirmRoundScore, 'p1', { scorecardId: `${lt}_${le.p4}_1` }); } catch { keeperSelfConfirm = true; }
  check('the scorekeeper cannot confirm a card they posted', keeperSelfConfirm);
  const confirmBy = { p1: 'p2', p2: 'p2', p3: 'p3', p4: 'p4' };
  for (const owner of ['p1', 'p2', 'p3', 'p4']) {
    await call(fns.confirmRoundScore, confirmBy[owner], { scorecardId: `${lt}_${le[owner]}_1` });
  }
  check('live-scored event completes after confirmations', (await db.doc(`tournaments/${lt}`).get()).data().status === 'complete');

  // ================= FLOW P — live match scoring (net, derive result) =======
  console.log('\nFLOW P — live match: keeper enters holes, finalize derives net margin → confirm');
  const lmEvt = await freeGame('p1', {
    templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const lm = lmEvt.tournamentId;
  const lme1 = (await call(fns.enterTournament, 'p1', { tournamentId: lm })).entryId;
  const lme2 = (await call(fns.enterTournament, 'p2', { tournamentId: lm })).entryId;
  await call(fns.closeRegistration, 'org1', { tournamentId: lm });
  check('a player is the default match scorekeeper', ['p1', 'p2'].includes((await db.doc(`matches/${lm}_r1_m0`).get()).data().scorekeeperUid));
  // Match rules come first: one side alone can't open the scoring.
  const lmId = `${lm}_r1_m0`;
  await teedOff(lmId);
  const refused = async (p) => { try { await p; return false; } catch { return true; } };
  check('no scoring before the rules are agreed', await refused(call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 1, scores: { [lme1]: 4, [lme2]: 6 } })));
  await call(fns.agreeMatchRules, 'p1', { matchId: lmId, version: 0 });
  check('one side agreeing is not enough', await refused(call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 1, scores: { [lme1]: 4, [lme2]: 6 } })));
  await call(fns.proposeMatchRules, 'p2', { matchId: lmId, strokes: 'none', gimmes: 'leather', lie: 'down', tees: 'White' });
  check('a changed rule needs the other side again', await refused(call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 1, scores: { [lme1]: 4, [lme2]: 6 } })));
  check('agreeing to an out of date version is refused', await refused(call(fns.agreeMatchRules, 'p1', { matchId: lmId, version: 0 })));
  check('an outsider cannot agree', await refused(call(fns.agreeMatchRules, 'p3', { matchId: lmId, version: 1 })));
  await call(fns.agreeMatchRules, 'p1', { matchId: lmId, version: 1 });
  // p1 (seed 1 = entryIds[0]) wins each of 5 holes; closes out 5&4 over 9.
  for (let h = 1; h <= 5; h++) {
    await call(fns.saveMatchHole, 'p1', { matchId: `${lm}_r1_m0`, hole: h, scores: { [lme1]: 4, [lme2]: 6 } });
  }
  const liveMatch = (await db.doc(`matches/${lm}_r1_m0`).get()).data();
  check('the rules lock at the first score', await refused(call(fns.proposeMatchRules, 'p2', { matchId: lmId, strokes: 'full', gimmes: 'none', lie: 'down', tees: '' })));
  check('match holes land live (5 entered)', Array.isArray(liveMatch.result.holes) && liveMatch.result.holes.length === 5);
  check('an outsider cannot check the holes', await refused(call(fns.checkMatchHoles, 'p3', { matchId: lmId })));
  await call(fns.checkMatchHoles, 'p1', { matchId: lmId });
  check('checking your own holes does nothing', (await db.doc(`matches/${lmId}`).get()).data().result.holes.every((h) => !h.check));
  await call(fns.checkMatchHoles, 'p2', { matchId: lmId, wrongHole: 3 });
  check('a hole the other side calls wrong stops the winner finishing', await refused(call(fns.finalizeMatchScores, 'p1', { matchId: lmId })));
  await call(fns.checkMatchHoles, 'p2', { matchId: lmId });
  const holeOf = async (n) => (await db.doc(`matches/${lmId}`).get()).data().result.holes.find((h) => h.hole === n);
  check('a yes to the rest leaves the wrong one wrong', (await holeOf(3)).check === 'wrong' && (await holeOf(4)).check === 'ok');
  await call(fns.checkMatchHoles, 'p2', { matchId: lmId, rightHole: 3 });
  check('a wrong tapped by mistake can be taken back', (await holeOf(3)).check === 'ok');
  await call(fns.checkMatchHoles, 'p2', { matchId: lmId, wrongHole: 3 });
  await call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 4, scores: { [lme1]: 4, [lme2]: 6 } });
  check('saving the same score keeps the yes', (await holeOf(4)).check === 'ok');
  await call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 4, scores: { [lme1]: 3, [lme2]: 6 } });
  check('changing it needs a new one', !(await holeOf(4)).check);
  await call(fns.saveMatchHole, 'p1', { matchId: lmId, hole: 3, scores: { [lme1]: 4, [lme2]: 5 } });
  const finRes = await call(fns.finalizeMatchScores, 'p1', { matchId: `${lm}_r1_m0` });
  const afterFin = (await db.doc(`matches/${lm}_r1_m0`).get()).data();
  check('finalize derives a net winner + margin, awaits confirmation', afterFin.status === 'awaitingConfirmation' && afterFin.result.winnerEntryId === lme1 && !!afterFin.result.margin, { s: afterFin.status, w: afterFin.result.winnerEntryId, m: afterFin.result.margin });
  check('scorekeeper is recorded as the submitter (opponent must confirm)', afterFin.result.submittedBy === lme1);
  // The opponent confirms → match completes.
  await call(fns.confirmResult, 'p2', { matchId: `${lm}_r1_m0` });
  check('confirmed live match completes', (await db.doc(`matches/${lm}_r1_m0`).get()).data().status === 'complete');

  // ================= FLOW Q — scorekeeper default (most played) + paper totals =
  console.log('\nFLOW Q — default scorekeeper = most rounds played; paper totals fallback');
  await makeUser('mkA', 'Able, N.', 10.0);
  await makeUser('mkB', 'Baker, V.', 10.0);
  // mkB has played 3 rounds on the app; mkA none → mkB should default as keeper.
  for (let i = 0; i < 3; i++) {
    await db.collection('reputationEvents').add({ userId: 'mkB', type: 'played', matchId: `seed_${i}`, timestamp: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() + 365 * 86400000) });
  }
  const qEvt = await freeGame('mkA', {
    templateId: 'liveFoursome', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const qt = qEvt.tournamentId;
  const qa = (await call(fns.enterTournament, 'mkA', { tournamentId: qt })).entryId;
  const qb = (await call(fns.enterTournament, 'mkB', { tournamentId: qt })).entryId;
  await call(fns.closeRegistration, 'org1', { tournamentId: qt });
  const qgrp = (await db.doc(`scoreGroups/${qt}_g0`).get()).data();
  check('default scorekeeper is the most-played member (mkB, not mkA)', qgrp.scorekeeperUid === 'mkB', qgrp.scorekeeperUid);
  await eventTeedOff(qt);
  // Paper fallback: the keeper posts final totals instead of hole-by-hole.
  let paperNonKeeper = false;
  try { await call(fns.postGroupTotals, 'mkA', { groupId: `${qt}_g0`, totals: { [qa]: 84 } }); } catch { paperNonKeeper = true; }
  check('only the scorekeeper can post paper totals', paperNonKeeper);
  await call(fns.postGroupTotals, 'mkB', { groupId: `${qt}_g0`, totals: { [qa]: 84, [qb]: 80 } });
  const qacard = (await db.doc(`scorecards/${qt}_${qa}_1`).get()).data();
  check('paper totals post gross and await confirmation', qacard.gross === 84 && qacard.status === 'awaitingConfirmation', { g: qacard.gross, s: qacard.status });
  check('group closes after posting totals', (await db.doc(`scoreGroups/${qt}_g0`).get()).data().status === 'closed');
  let qKeeperConfirm = false;
  try { await call(fns.confirmRoundScore, 'mkB', { scorecardId: `${qt}_${qa}_1` }); } catch { qKeeperConfirm = true; }
  check('the keeper who posted totals cannot confirm them', qKeeperConfirm);
  await call(fns.confirmRoundScore, 'mkA', { scorecardId: `${qt}_${qb}_1` });
  await call(fns.confirmRoundScore, 'mkA', { scorecardId: `${qt}_${qa}_1` }); // own card, posted by the keeper
  check('paper-scored event completes (mkB 80 beats mkA 84)', (await db.doc(`tournaments/${qt}`).get()).data().status === 'complete');

  // ================= FLOW R — tee time carries through + lock-when-full + booking
  console.log('\nFLOW R — heads-up: set a time, 2nd join locks it already-scheduled; book handoff');
  await makeUser('uu1', 'Reed, T.', 9.0);
  await makeUser('uu2', 'Stone, L.', 11.0);
  const teeAt = ownDay();
  const rEvt = await freeGame('uu1', {
    templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: teeAt, entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const rt = rEvt.tournamentId;
  await call(fns.enterTournament, 'uu1', { tournamentId: rt });
  check('still open after the first join', (await db.doc(`tournaments/${rt}`).get()).data().status === 'open');
  await call(fns.enterTournament, 'uu2', { tournamentId: rt });
  // No closeRegistration call — it should lock itself now that it's full (#2).
  check('locks itself the moment it fills (no organizer close)', (await db.doc(`tournaments/${rt}`).get()).data().status === 'inProgress');
  const rm = (await db.doc(`matches/${rt}_r1_m0`).get()).data();
  check('match opens already SCHEDULED — no availability negotiation (#1)', rm.status === 'scheduled', rm.status);
  check('tee time carried through from the event', !!rm.scheduling.agreedTime && rm.scheduling.agreedTime.toMillis() === teeAt);
  check('course carried through from the event', rm.scheduling.placeId === 'swopeTest', rm.scheduling.placeId);
  check('scorekeeper is set on the carried-through match', !!rm.scorekeeperUid);
  // Booking handoff (#3).
  let bookNonPlayer = false;
  try { await call(fns.markTeeBooked, 'p3', { matchId: `${rt}_r1_m0`, booked: true }); } catch { bookNonPlayer = true; }
  check('a non-player cannot mark the tee time booked', bookNonPlayer);
  await call(fns.markTeeBooked, 'uu1', { matchId: `${rt}_r1_m0`, booked: true });
  check('a player marks the tee time booked', (await db.doc(`matches/${rt}_r1_m0`).get()).data().teeBooked?.by === 'uu1');
  {
    const mref = db.doc(`matches/${rt}_r1_m0`);
    const t0 = (await mref.get()).data().scheduling.agreedTime.toMillis();
    const book = (d) => call(fns.markTeeBooked, 'uu1', { matchId: mref.id, booked: true, teeTime: t0 + d * 60000 });
    await book(52);
    check('a match takes the exact time the course gave', (await mref.get()).data().scheduling.agreedTime.toMillis() === t0 + 52 * 60000);
    check('booking again cannot creep further away', await refused(book(104)));
    await book(0);
  }
  await call(fns.markTeeBooked, 'uu1', { matchId: `${rt}_r1_m0`, booked: false });
  check('booking can be undone', !(await db.doc(`matches/${rt}_r1_m0`).get()).data().teeBooked);

  // ================= FLOW S — opponent view: recent form, H2H, index updates ==
  console.log('\nFLOW S — recent form rows, head-to-head, keeping an index current');
  // Live 1v1 from FLOW P: p1 beat p2 5&4 (net).
  const fp1 = (await db.doc(`playerResults/${lm}_p1`).get()).data();
  const fp2 = (await db.doc(`playerResults/${lm}_p2`).get()).data();
  check('heads-up result row: winner reads "Won 5&4" vs the opponent', fp1 && fp1.outcome === 'won' && fp1.label === 'Won 5&4' && fp1.opponentUserIds[0] === 'p2', fp1 && fp1.label);
  check('heads-up result row carries the opponent\'s frozen index', fp1 && fp1.opponentIndexes[0] === 12.4, fp1 && fp1.opponentIndexes);
  check('loser row reads "Lost 5&4"', fp2 && fp2.outcome === 'lost' && fp2.label === 'Lost 5&4', fp2 && fp2.label);
  // Live stroke group from FLOW O: p4 72, p1 73, p2 76, p3 76.
  const sp4 = (await db.doc(`playerResults/${lt}_p4`).get()).data();
  const sp2 = (await db.doc(`playerResults/${lt}_p2`).get()).data();
  check('stroke row: low gross reads "1st of 4" with the score', sp4 && sp4.label === '1st of 4' && sp4.gross === 72 && sp4.outcome === 'won', sp4 && sp4.label);
  check('stroke row: shared score reads "T3 of 4"', sp2 && sp2.label === 'T3 of 4' && sp2.outcome === 'placed', sp2 && sp2.label);
  // Paid heads-up from FLOW M3: stake and winnings land on the row.
  const mp1 = (await db.doc(`playerResults/headsUpPaid1_p1`).get()).data();
  check('money row shows the stake and what they won', mp1 && mp1.perPlayerCents === 2000 && mp1.wonCents === 4000, mp1 && [mp1.perPlayerCents, mp1.wonCents]);
  // Head-to-head: p1's history against p2.
  const h2h = await db.collection('playerResults').where('userId', '==', 'p1').where('opponentUserIds', 'array-contains', 'p2').get();
  check('head-to-head query finds their matches against each other', h2h.size >= 2 && h2h.docs.every((d) => d.data().kind === 'match'), h2h.size);

  // Keeping an index current.
  await makeUser('ix1', 'Ixa, R.', 14.0); // makeUser = GHIN-verified
  await makeUser('ix2', 'Ixb, S.', 9.0);
  await makeUser('ix3', 'Ixc, T.', 20.0);
  await db.doc('users/ix3').update({ 'handicap.source': 'self', 'handicap.verifiedAt': null, 'handicap.verifiedBy': null });
  const up1 = await call(fns.updateMyIndex, 'ix1', { index: 16.04 });
  const ix1 = (await db.doc('users/ix1').get()).data();
  check('raising a verified index sends the badge back to pending', up1.reverify === true && ix1.handicap.index === 16 && ix1.handicap.verifiedAt === null && ix1.handicap.source === 'ghin', ix1.handicap);
  const req1 = await db.collection('verificationRequests').where('userId', '==', 'ix1').where('status', '==', 'open').get();
  check('...and files a re-verification request', req1.size === 1);
  const up2 = await call(fns.updateMyIndex, 'ix2', { index: 8.2 });
  const ix2 = (await db.doc('users/ix2').get()).data();
  check('lowering a verified index keeps the badge', up2.reverify === false && ix2.handicap.index === 8.2 && !!ix2.handicap.verifiedAt);
  const up3 = await call(fns.updateMyIndex, 'ix3', { index: 18.5 });
  const req3 = await db.collection('verificationRequests').where('userId', '==', 'ix3').get();
  check('a self-declared index just updates (no request)', up3.reverify === false && req3.empty && !!(await db.doc('users/ix3').get()).data().handicap.updatedAt);
  let badMyIndex = false;
  try { await call(fns.updateMyIndex, 'ix3', { index: 60 }); } catch { badMyIndex = true; }
  check('an out-of-range index is rejected', badMyIndex);


  // A rough handicap from a player's own scores.
  {
    const no = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    await db.doc('courses/rhMuni').set({
      placeId: 'rhMuni', marketId: 'kc', name: 'RH Muni', address: '', location: null, tier: 'listed', accessType: 'public', roundCount: 0, holePars: null, holeHandicapOrder: null, teesChecked: true,
      teeSets: [{ name: 'Blue', yardage: 6300, rating: 71, slope: 113, par: 72 }], womensTees: [{ name: 'Blue', yardage: 6300, rating: 77, slope: 113, par: 72 }],
    });
    const blue = (score, over = {}) => ({ placeId: 'rhMuni', tee: 'Blue', women: false, par: 72, score, ...over });
    const save = (uid, rounds) => call(fns.saveRoughHandicap, uid, { rounds });
    check('two scores are not enough', /3 to 20/.test(await no(save('ix3', [blue(90), blue(91)]))));
    check('a verified handicap is not replaced', /verified/.test(await no(save('ix2', [blue(90), blue(91), blue(92)]))));
    check('tees have to be on file', /Pick a course and tees/.test(await no(save('ix3', [blue(90), blue(91), blue(92, { tee: 'Gold' })]))));
    check('a score has to make sense', /50 to 200/.test(await no(save('ix3', [blue(90), blue(91), blue(20)]))));
    const three = await save('ix3', [blue(90), blue(95), blue(99)]);
    check('three scores: the best, less 2', three.index === 17, three.index);
    const eight = await save('ix3', [90, 92, 94, 96, 98, 99, 100, 101].map((n) => blue(n)));
    check('eight scores: the best two', eight.index === 20, eight.index);
    const twenty = await save('ix3', Array.from({ length: 20 }, (_, i) => blue(81 + i)));
    check('twenty scores: the best eight', twenty.index === 13.5, twenty.index);
    const mixed = await save('ix3', [blue(97, { women: true }), blue(120), { placeId: null, tee: null, women: false, par: 70, score: 110 }]);
    check("women's ratings and unlisted courses work", mixed.index === 18, mixed.index);
    const rh = (await db.doc('users/ix3').get()).data().handicap;
    check('it is marked rough and never verified', rh.rough === 3 && rh.source === 'self' && rh.verifiedAt === null);
    check('the scores are kept privately', (await db.doc('users/ix3/private/rough').get()).data().rounds.length === 3);
    await call(fns.updateMyIndex, 'ix3', { index: 18.5 });
    check('typing a number drops the rough label', (await db.doc('users/ix3').get()).data().handicap.rough === null);
  }

  // ================= FLOW T — audit fixes: money/state safety ===============
  console.log('\nFLOW T — re-entry, single close, sudden death, void & refund, abandoned seats, forfeit final');
  const hu = async (creator) =>
    (await freeGame(creator, {
      templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
    })).tournamentId;
  const ensureScheduled = async (mid, who) => {
    const m = (await db.doc(`matches/${mid}`).get()).data();
    if (m.status === 'scheduling') {
      const d = Date.now() + 2 * 86400000;
      for (const u of who) await call(fns.submitAvailability, u, { matchId: mid, dates: [d, d + 86400000, d + 2 * 86400000] });
      await call(fns.setAgreedTime, who[0], { matchId: mid, agreedTime: d });
    }
  };

  // Tee times must leave room to fill + lock.
  let tooSoon = false;
  try {
    await freeGame('p3', { templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: Date.now() + 10 * 60000, entryFeeCents: 0, payoutShape: 'winnerTakeAll' });
  } catch { tooSoon = true; }
  check('an instant game needs a tee time at least 30 min out', tooSoon);

  // Re-entry after withdrawing (backing out of a card form must not lock you out).
  const reT = await hu('p3');
  const reE1 = (await call(fns.enterTournament, 'p3', { tournamentId: reT })).entryId;
  await call(fns.withdrawEntry, 'p3', { entryId: reE1 });
  const reE2 = await call(fns.enterTournament, 'p3', { tournamentId: reT }).then((r) => r.entryId).catch(() => null);
  check('a player can re-enter after withdrawing', !!reE2 && reE2 !== reE1);
  let dupBlocked = false;
  try { await call(fns.enterTournament, 'p3', { tournamentId: reT }); } catch { dupBlocked = true; }
  check('a live entry still blocks a duplicate', dupBlocked);

  // Two closes at once → one draw, one set of notifications.
  const ccEvt = await freeGame('p2', {
    templateId: 'liveFoursome', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  });
  const cc = ccEvt.tournamentId;
  await call(fns.enterTournament, 'p1', { tournamentId: cc });
  await call(fns.enterTournament, 'p2', { tournamentId: cc });
  await Promise.allSettled([
    call(fns.closeRegistration, 'org1', { tournamentId: cc }),
    call(fns.closeRegistration, 'org1', { tournamentId: cc }),
  ]);
  const ccT = (await db.doc(`tournaments/${cc}`).get()).data();
  const ccNotes = await db.collection('notifications').where('userId', '==', 'p1').where('link', '==', `/tournaments/${cc}`).get();
  const lockNotes = ccNotes.docs.filter((d) => /locked in/.test(d.data().title));
  check('concurrent closes run the draw once', ccT.status === 'inProgress' && lockNotes.length === 1, { s: ccT.status, n: lockNotes.length });
  await eventTeedOff(cc);
  // A posted stroke score can't be silently re-submitted.
  const ccEntry = (await db.collection('entries').where('tournamentId', '==', cc).where('userIds', 'array-contains', 'p1').get()).docs[0].id;
  await call(fns.submitRoundScore, 'p1', { tournamentId: cc, round: 1, gross: 80 });
  let resubmit = false;
  try { await call(fns.submitRoundScore, 'p1', { tournamentId: cc, round: 1, gross: 72 }); } catch { resubmit = true; }
  const ccCard = (await db.doc(`scorecards/${cc}_${ccEntry}_1`).get()).data();
  check('a posted score cannot be re-submitted', resubmit && ccCard.gross === 80, { g: ccCard.gross });

  // All square after regulation → sudden death decides it.
  const sdT = await hu('mkA');
  const sdA = (await call(fns.enterTournament, 'mkA', { tournamentId: sdT })).entryId;
  const sdB = (await call(fns.enterTournament, 'mkB', { tournamentId: sdT })).entryId;
  const sdM = `${sdT}_r1_m0`;
  await ensureScheduled(sdM, ['mkA', 'mkB']);
  await teedOff(sdM);
  const sdKeeper = (await db.doc(`matches/${sdM}`).get()).data().scorekeeperUid;
  await call(fns.agreeMatchRules, 'mkA', { matchId: sdM, version: 0 });
  await call(fns.agreeMatchRules, 'mkB', { matchId: sdM, version: 0 });
  for (let h = 1; h <= 9; h++) await call(fns.saveMatchHole, sdKeeper, { matchId: sdM, hole: h, scores: { [sdA]: 4, [sdB]: 4 } });
  await call(fns.saveMatchHole, sdKeeper, { matchId: sdM, hole: 10, scores: { [sdA]: 4, [sdB]: 5 } });
  await call(fns.finalizeMatchScores, sdKeeper, { matchId: sdM });
  const sdAfter = (await db.doc(`matches/${sdM}`).get()).data();
  check('all square after 9 → first extra hole won decides it', sdAfter.result.winnerEntryId === sdA && sdAfter.result.margin === '1 up (10)', { w: sdAfter.result.winnerEntryId === sdA, m: sdAfter.result.margin });

  // A match nobody reports: nudge at 24h, escalate at 72h, organizer voids.
  const vT = await hu('p3');
  await call(fns.enterTournament, 'p3', { tournamentId: vT });
  await call(fns.enterTournament, 'p4', { tournamentId: vT });
  const vM = `${vT}_r1_m0`;
  await ensureScheduled(vM, ['p3', 'p4']);
  let earlyVoid = false;
  try { await call(fns.voidUnplayedMatch, 'org1', { matchId: vM }); } catch { earlyVoid = true; }
  check('a match that is neither disputed nor overdue cannot be voided', earlyVoid);
  await db.doc(`matches/${vM}`).update({ 'scheduling.agreedTime': Timestamp.fromMillis(Date.now() - 30 * 3600000) });
  await unplayedMatchSweep(Date.now());
  const v1 = (await db.doc(`matches/${vM}`).get()).data();
  check('24h after the tee time with no result → players nudged, not escalated', v1.unplayedNudgeSent === true && !v1.unreported, { n: v1.unplayedNudgeSent, u: v1.unreported });
  await db.doc(`matches/${vM}`).update({ 'scheduling.agreedTime': Timestamp.fromMillis(Date.now() - 73 * 3600000) });
  await unplayedMatchSweep(Date.now());
  check('72h with no result → flagged for the organizer', (await db.doc(`matches/${vM}`).get()).data().unreported === true);
  let memberVoid = false;
  try { await call(fns.voidUnplayedMatch, 'p1', { matchId: vM }); } catch { memberVoid = true; }
  check('only an organizer can void a match', memberVoid);
  await call(fns.voidUnplayedMatch, 'org1', { matchId: vM });
  const vAfter = (await db.doc(`matches/${vM}`).get()).data();
  const vTAfter = (await db.doc(`tournaments/${vT}`).get()).data();
  check('void → match voided, event cancelled', vAfter.status === 'voided' && vTAfter.status === 'cancelled', { m: vAfter.status, t: vTAfter.status });

  // A seat left at the card form goes back to the field after 30 min.
  const asT = await hu('p4');
  await db.doc('entries/abandoned1').set({
    tournamentId: asT, userIds: ['p1'], displayNames: ['Doyle, K.'], captainId: 'p1', combinedIndex: 7.1,
    paymentStatus: 'pendingAuthorization', paymentIntentId: null, status: 'active', seed: 0,
    createdAt: Timestamp.fromMillis(Date.now() - 45 * 60000),
  });
  await db.doc(`tournaments/${asT}`).update({ entryIds: admin.firestore.FieldValue.arrayUnion('abandoned1') });
  await abandonedSeatSweep(Date.now());
  const asE = (await db.doc('entries/abandoned1').get()).data();
  const asTd = (await db.doc(`tournaments/${asT}`).get()).data();
  check('abandoned card-form seat is released', asE.status === 'withdrawn' && !asTd.entryIds.includes('abandoned1'), { s: asE.status, ids: asTd.entryIds });

  // A heads-up forfeited inside 24h completes the event (the final was a forfeit).
  const ffT = await hu('p1');
  const ffA = (await call(fns.enterTournament, 'p1', { tournamentId: ffT })).entryId;
  const ffB = (await call(fns.enterTournament, 'p2', { tournamentId: ffT })).entryId;
  const ffM = `${ffT}_r1_m0`;
  await ensureScheduled(ffM, ['p1', 'p2']);
  await db.doc(`matches/${ffM}`).update({ 'scheduling.agreedTime': Timestamp.fromMillis(Date.now() + 3 * 3600000) });
  const ffRes = await call(fns.cancelScheduledMatch, 'p2', { matchId: ffM });
  const ffMatch = (await db.doc(`matches/${ffM}`).get()).data();
  check('cancel under 24h forfeits to the opponent', ffRes.outcome === 'forfeited' && ffMatch.result.winnerEntryId === ffA, { o: ffRes.outcome, w: ffMatch.result.winnerEntryId === ffA, b: ffB.slice(0, 4) });
  check('a forfeited final completes the event', (await db.doc(`tournaments/${ffT}`).get()).data().status === 'complete');

  // ================= FLOW D — cancellation ladder (§5, deterministic) ========
  console.log('\nFLOW D — cancellation ladder');
  const mkSched = async (mid, eA, eB, uA, uB, hoursOut) => {
    await db.doc(`entries/${eA}`).set({ tournamentId: 'ladder', userIds: [uA], teamId: null, teamName: null, captainId: uA, combinedIndex: 8, flight: null, seed: 1, paymentIntentId: null, paymentStatus: 'captured', status: 'active' });
    await db.doc(`entries/${eB}`).set({ tournamentId: 'ladder', userIds: [uB], teamId: null, teamName: null, captainId: uB, combinedIndex: 9, flight: null, seed: 2, paymentIntentId: null, paymentStatus: 'captured', status: 'active' });
    await db.doc(`matches/${mid}`).set({
      tournamentId: 'ladder', round: 1, entryIds: [eA, eB],
      scheduling: { deadline: null, availabilityLog: [], extensionsUsed: {}, agreedTime: Timestamp.fromMillis(Date.now() + hoursOut * 3600000), placeId: null, bookedBy: uA },
      result: { submittedBy: null, submittedAt: null, winnerEntryId: null, margin: null, holes: null, confirmedBy: null, confirmedAt: null, disputed: false, scorecardPhotoUrl: null },
      status: 'scheduled', forfeitedBy: null, forfeitReason: null,
    });
  };
  await db.doc('tournaments/ladder').set({ marketId: 'kc', formatId: 'singlesMatch', createdBy: 'org1', name: 'Ladder', structure: 'bracket', status: 'inProgress', bracketRounds: 9, entryFeeCents: 0, prizeType: 'cashPurse', entryIds: [] });

  // >72h out → back to scheduling, one free reschedule per season
  await mkSched('lad_r1_m0', 'ladA', 'ladB', 'p1', 'p2', 100);
  const r1 = await call(fns.cancelScheduledMatch, 'p1', { matchId: 'lad_r1_m0' });
  check('>72h cancel → rescheduled', r1.outcome === 'rescheduled', r1);
  check('match back to scheduling', (await db.doc('matches/lad_r1_m0').get()).data().status === 'scheduling');
  // second free reschedule denied
  await db.doc('matches/lad_r1_m0').update({ status: 'scheduled', 'scheduling.agreedTime': Timestamp.fromMillis(Date.now() + 100 * 3600000) });
  let secondFree = false;
  try { await call(fns.cancelScheduledMatch, 'p1', { matchId: 'lad_r1_m0' }); } catch { secondFree = true; }
  check('second free reschedule denied', secondFree);

  // <24h out → forfeit by the canceller
  await mkSched('lad_r1_m1', 'ladC', 'ladD', 'p3', 'p4', 10);
  const r2 = await call(fns.cancelScheduledMatch, 'p3', { matchId: 'lad_r1_m1' });
  check('<24h cancel → forfeited', r2.outcome === 'forfeited', r2);
  const fm = (await db.doc('matches/lad_r1_m1').get()).data();
  check('forfeit charged to canceller, opponent advances', fm.forfeitedBy === 'ladC' && fm.result.winnerEntryId === 'ladD', { f: fm.forfeitedBy, w: fm.result.winnerEntryId });

  // ================= FLOW E — board lifecycle: sweep, standing game, attest ==
  console.log('\nFLOW E — board sweep + standing game + attestation');
  const teeMs = Date.now() - 3600000; // an hour ago — due for completion
  await db.doc('roundPosts/standing1').set({
    marketId: 'kc', createdBy: 'p1', title: 'Saturday standing game', description: null,
    timing: { mode: 'fixed', fixedTime: Timestamp.fromMillis(teeMs), windowStart: null, windowEnd: null, flexibleDays: null },
    course: { mode: 'specific', placeId: 'course_x', preferredPlaceIds: null },
    booking: 'booked', slotsTotal: 3, slotsFilled: 3, hosting: null, // p1, a friend, and p2
    vibe: 'open', stakes: 'open', handicapPref: 'any', handicapRange: null, format: 'open',
    joinedUserIds: ['p2'], stakesAmount: null, stakesHandledByApp: false,
    recurrence: 'weekly', status: 'full', createdAt: Timestamp.now(),
  });
  await boardSweep(Date.now());
  check('post completed by sweep', (await db.doc('roundPosts/standing1').get()).data().status === 'completed');
  const clones = await db.collection('roundPosts').where('standingOriginId', '==', 'standing1').get();
  check('standing game respawned for next week', clones.size === 1);
  if (clones.size) {
    const c = clones.docs[0].data();
    check('clone keeps the host and their friend, and reopens the joined spot', c.status === 'open' && c.slotsFilled === 2 && c.joinedUserIds.length === 0);
    check('clone tee time = +7 days', Math.abs(c.timing.fixedTime.toMillis() - (teeMs + 7 * 86400000)) < 1000);
  }
  const attended = async (type) => (await db.collection('reputationEvents').where('userId', '==', 'p2').where('type', '==', type).get()).size;
  const before = { committed: await attended('committed'), played: await attended('played') };

  // Attestation: p2 logs a round on the post; p1 (groupmate) attests it.
  const roundRef = await db.collection('rounds').add({
    userId: 'p2', placeId: 'course_x', playedAt: Timestamp.now(), holes: 18, totalScore: 84,
    teePosition: 'middle', teeName: null, yardage: null, source: 'selfReported',
    attestedBy: null, roundPostId: 'standing1',
  });
  // self-attest rejected
  let selfAttest = false;
  try { await call(fns.attestRound, 'p2', { roundId: roundRef.id }); } catch { selfAttest = true; }
  check('self-attest rejected', selfAttest);
  // outsider rejected
  let outsider = false;
  try { await call(fns.attestRound, 'p3', { roundId: roundRef.id }); } catch { outsider = true; }
  check('non-groupmate attest rejected', outsider);
  await call(fns.attestRound, 'p1', { roundId: roundRef.id });
  const attested = (await roundRef.get()).data();
  check('groupmate attest → source attested', attested.source === 'attested' && attested.attestedBy === 'p1');
  check('a vouched round counts as one committed and one played',
    (await attended('committed')) === before.committed + 1 && (await attended('played')) === before.played + 1);

  // Run it back: a GROUP MEMBER (p2, not the creator) reruns the completed
  // post — new post next week, same group pre-invited, tapper hosts.
  let outsiderRerun = false;
  try { await call(fns.rerunPost, 'p3', { postId: 'standing1' }); } catch { outsiderRerun = true; }
  check('outsider cannot run it back', outsiderRerun);
  const rerun = await call(fns.rerunPost, 'p2', { postId: 'standing1' });
  const rr = (await db.doc(`roundPosts/${rerun.postId}`).get()).data();
  check('rerun exists, hosted by the tapper', rr.createdBy === 'p2' && rr.rerunOfId === 'standing1');
  check('rerun pre-invites the rest of the group', rr.joinedUserIds.length === 1 && rr.joinedUserIds[0] === 'p1');
  check('rerun needs booking, and the old host’s friend is not assumed', rr.status === 'open' && rr.slotsFilled === 2 && rr.booking === 'needsBooking');
  check('rerun tee time moved to a future week', rr.timing.fixedTime.toMillis() > Date.now());

  // ================= FLOW F — Enter the Draw ================================
  console.log('\nFLOW F — Enter the Draw');
  // p5 is a 25-index outlier who must NOT be grouped with the 4-12 band.
  await makeUser('p5', 'Ruiz, T.', 25.0);
  // p1(7.1) p2(12.4) p3(15.8) p4(4.2): sorted 4.2,7.1,12.4,15.8 spread 11.6 > 8
  // → the greedy matcher should form a compatible smaller group instead.
  await call(fns.enterDraw, 'p4', { day: 'saturday' }); // 4.2, first in → booker
  await call(fns.enterDraw, 'p1', { day: 'saturday' }); // 7.1
  await call(fns.enterDraw, 'p2', { day: 'saturday', willingToBook: false }); // 12.4
  await call(fns.enterDraw, 'p5', { day: 'saturday', willingToBook: false }); // 25.0 outlier
  const dup2 = await call(fns.enterDraw, 'p4', { day: 'saturday' });
  check('re-entering is idempotent', dup2.alreadyIn === true);

  await drawSweep(Date.now());

  // Band math: 12.4 - 4.2 = 8.2 > 8, so p2 is (correctly) outside the band —
  // the matcher forms a two-ball (4.2, 7.1) rather than stretching the spread.
  const matched = await db.collection('playRequests').where('status', '==', 'matched').get();
  const matchedUsers = matched.docs.map((d) => d.data().userId).sort();
  check('band respected: only 4.2 + 7.1 grouped', matchedUsers.join(',') === 'p1,p4', matchedUsers);
  const stillOpen = await db.collection('playRequests').where('status', '==', 'open').get();
  const openUsers = stillOpen.docs.map((d) => d.data().userId);
  check('out-of-band players wait for the next draw', openUsers.includes('p5') && openUsers.includes('p2'), openUsers);

  const drawPosts = await db.collection('roundPosts').where('drawMatched', '==', true).get();
  check('draw created one group post', drawPosts.size === 1);
  if (drawPosts.size === 1) {
    const p = drawPosts.docs[0].data();
    check('post is full with named booker as creator', p.status === 'full' && p.createdBy === 'p4', { createdBy: p.createdBy, status: p.status });
    check('booker is willing + earliest (p2 unwilling was not chosen)', p.createdBy !== 'p2');
    check('others joined', p.joinedUserIds.length === 1 && p.slotsFilled === 2);
    check('handicap range recorded', Array.isArray(p.handicapRange) && p.handicapRange[0] === 4.2);
  }

  // ================= FLOW F2 — areas gate + confirm tee time ================
  console.log('\nFLOW F2 — area preferences + tee-time confirmation');
  // Disjoint areas at the same index must NOT be grouped; overlap must.
  await makeUser('p6', 'Ito, R.', 10.0, { areas: ['downtown'] });
  await makeUser('p7', 'Bax, L.', 10.5, { areas: ['joco'] });
  await call(fns.enterDraw, 'p6', { day: 'sunday' });
  await call(fns.enterDraw, 'p7', { day: 'sunday' });
  await drawSweep(Date.now());
  const sunOpen1 = (await db.collection('playRequests').where('status', '==', 'open').where('day', '==', 'sunday').get())
    .docs.map((d) => d.data().userId).sort();
  check('disjoint areas not grouped', sunOpen1.join(',') === 'p6,p7', sunOpen1);

  await makeUser('p8', 'Ott, S.', 10.2, { areas: ['joco', 'south'] });
  await call(fns.enterDraw, 'p8', { day: 'sunday' });
  await drawSweep(Date.now());
  const sunMatched = (await db.collection('playRequests').where('status', '==', 'matched').where('day', '==', 'sunday').get())
    .docs.map((d) => d.data().userId).sort();
  check('shared area (joco) grouped p7+p8', sunMatched.join(',') === 'p7,p8', sunMatched);
  const sunOpen2 = (await db.collection('playRequests').where('status', '==', 'open').where('day', '==', 'sunday').get())
    .docs.map((d) => d.data().userId);
  check('downtown-only player still waits', sunOpen2.includes('p6'), sunOpen2);

  const sunPost = (await db.collection('roundPosts').where('drawMatched', '==', true).get())
    .docs.find((d) => d.data().timing.flexibleDays?.includes('sunday'));
  check('sunday draw post exists', !!sunPost);
  if (sunPost) {
    const booker = sunPost.data().createdBy;
    const nonBooker = booker === 'p7' ? 'p8' : 'p7';
    let denied = false;
    try { await call(fns.confirmTeeTime, nonBooker, { postId: sunPost.id, teeTime: Date.now() + 86400000 }); }
    catch { denied = true; }
    check('only the booker confirms the tee time', denied);
    let pastRejected = false;
    try { await call(fns.confirmTeeTime, booker, { postId: sunPost.id, teeTime: Date.now() - 1000 }); }
    catch { pastRejected = true; }
    check('past tee time rejected', pastRejected);
    const tee = Date.now() + 3 * 86400000;
    await call(fns.confirmTeeTime, booker, { postId: sunPost.id, teeTime: tee, placeId: 'netCourse', courseName: 'Net Test CC' });
    const after = (await sunPost.ref.get()).data();
    check('post flips to booked + fixed time', after.booking === 'booked' && after.timing.mode === 'fixed'
      && after.timing.fixedTime.toMillis() === tee && after.course.placeId === 'netCourse',
      { booking: after.booking, mode: after.timing.mode });
  }

  // ================= FLOW G — stroke rules: frozen handicap + net ============
  console.log('\nFLOW G — stroke rules (gross vs net, frozen at draw)');
  // Supported course: slope 130, rating 72.5, par 71.
  await db.doc('courses/netCourse').set({
    placeId: 'netCourse', marketId: 'kc', name: 'Net Test CC', address: '', location: null,
    tier: 'supported', accessType: 'public', guestPolicy: null, bookingPlatform: null,
    bookingUrl: null, bookingWindowDays: null, bookingOpensAtLocal: null,
    holeHandicapOrder: null, holePars: null,
    teeSets: [{ name: 'Blue', yardage: 6500, rating: 72.5, slope: 130, par: 71 }],
    roundCount: 1,
  });
  const tid5 = 'netTest1';
  await db.doc(`tournaments/${tid5}`).set({
    marketId: 'kc', formatId: 'multiRoundStrokePlay', createdBy: 'org1', name: 'Net Test',
    status: 'inProgress', structure: 'singleRound', entryFeeCents: 0, prizeType: 'cashPurse',
    divisionMode: 'both', doubleDipRule: 'onePrizePerPlayer', entryIds: ['n1'],
    minEntries: 1, maxEntries: 4,
    registrationOpens: Timestamp.now(), registrationCloses: Timestamp.now(),
    eligibility: {}, payoutTable: [], roundDeadlineDays: 7,
  });
  await db.doc('entries/n1').set({
    tournamentId: tid5, userIds: ['p2'], teamId: null, teamName: null, captainId: 'p2',
    combinedIndex: 12.4, flight: null, seed: 1, paymentIntentId: null,
    paymentStatus: 'captured', status: 'active',
  });
  // 95% allowance: CH = 12.4×(130/113) + (72.5−71) = 15.766; ×0.95 = 14.98 → 15
  await createScorecards(tid5, [{ id: 'n1', userIds: ['p2'], combinedIndex: 12.4 }], 1, ['netCourse'], 0.95);
  const sc = (await db.doc(`scorecards/${tid5}_n1_1`).get()).data();
  check('playing handicap frozen at draw (15)', sc.courseHandicap === 15, sc.courseHandicap);

  await call(fns.submitRoundScore, 'p2', { tournamentId: tid5, round: 1, gross: 88 });
  const sc2 = (await db.doc(`scorecards/${tid5}_n1_1`).get()).data();
  check('net computed on submission (88 − 15 = 73)', sc2.net === 73, sc2.net);

  // Gross format: allowance null → courseHandicap null → net stays null.
  await createScorecards('grossRules1', [{ id: 'g1', userIds: ['p1'], combinedIndex: 7.1 }], 1, ['netCourse'], null);
  const gsc = (await db.doc('scorecards/grossRules1_g1_1').get()).data();
  check('gross format: no strokes even at a rated course', gsc.courseHandicap === null);

  // ================= FLOW G2 — scramble 35/15 + scratch + DNF ===============
  console.log('\nFLOW G2 — team allowance (35/15), explicit scratch, DNF sweep');
  // 14+19 pair at netCourse (slope 130, rating 72.5, par 71):
  //   CH_low  = 14×130/113 + 1.5 = 17.606
  //   CH_high = 19×130/113 + 1.5 = 23.358
  //   0.35×17.606 + 0.15×23.358 = 9.67 → 10 strokes. The per-player indexes
  // matter: a "combined 33" made of 5+28 would get a DIFFERENT number.
  await createScorecards(
    'scr1',
    [{ id: 's1', userIds: ['p2', 'p3'], combinedIndex: 33, indexes: [14, 19] }],
    1, ['netCourse'], { type: 'scramble2', low: 0.35, high: 0.15 },
  );
  const scr = (await db.doc('scorecards/scr1_s1_1').get()).data();
  check('scramble2: 14+19 team plays off 10 (35/15 of real CHs)', scr.courseHandicap === 10, scr.courseHandicap);

  await createScorecards(
    'scr2',
    [{ id: 's2', userIds: ['p1', 'p4'], combinedIndex: 11.3, indexes: [4.2, 7.1] }],
    1, ['netCourse'], { type: 'scramble2', low: 0.35, high: 0.15 },
  );
  const scr2 = (await db.doc('scorecards/scr2_s2_1').get()).data();
  check('scramble2: 4.2+7.1 team plays off 4 — a real 6-stroke equalizer', scr2.courseHandicap === 4, scr2.courseHandicap);

  // Explicit scratch ({type:'none'}) → no strokes even at a rated course.
  await createScorecards('scr3', [{ id: 's3', userIds: ['p1'], combinedIndex: 7.1, indexes: [7.1] }], 1, ['netCourse'], { type: 'none' });
  const scr3 = (await db.doc('scorecards/scr3_s3_1').get()).data();
  check('explicit scratch spec: courseHandicap null', scr3.courseHandicap === null);

  // DNF sweep: a card past dueAt closes as dnf instead of freezing completion.
  const { dnfSweep } = require(path + '/lib/scheduled.js');
  await db.doc('scorecards/dnfT_e9_1').set({
    tournamentId: 'dnfT', entryId: 'e9', userId: 'p3', round: 1, placeId: '',
    gross: 0, courseHandicap: null, net: null, holes: null, submittedBy: null,
    confirmedBy: null, confirmDeadline: null,
    dueAt: Timestamp.fromMillis(Date.now() - 1000),
    scorecardPhotoUrl: null, status: 'awaitingResult',
  });
  await dnfSweep(Date.now());
  const dnfCard = (await db.doc('scorecards/dnfT_e9_1').get()).data();
  check('overdue card closes as DNF (no frozen seasons)', dnfCard.status === 'dnf', dnfCard.status);

  // ================= FLOW I — the league machine ============================
  console.log('\nFLOW I — league season: auto-created weekly stops, rotating courses');
  const { tourSweep } = require(path + '/lib/tour.js');
  const wk1 = Date.now() + 2 * 86_400_000;
  const { seriesId } = await call(fns.createTourSeries, 'org1', {
    name: 'KC Tuesday League',
    season: '2026 Summer',
    schedule: {
      firstStartAt: wk1,
      weeks: 3,
      countBest: 2,
      entryFeeCents: 0, // free season — no paid-market gate needed in test
      maxEntries: 24,
      placeIds: ['netCourse', 'promoteMe'], // rotation: wk1 net, wk2 promote, wk3 net
      flights: [{ min: 0, max: 9 }, { min: 9.1, max: 54 }],
    },
  });
  check('series created with schedule', !!seriesId);
  const stops1 = await db.collection('tourStops').where('seriesId', '==', seriesId).get();
  check('week 1 stop exists immediately', stops1.size === 1 && stops1.docs[0].data().weekNumber === 1);
  check('week 1 plays the first rotation course', stops1.docs[0].data().placeId === 'netCourse');

  const freeWeek = (await db.doc(`tournaments/${stops1.docs[0].data().tournamentId}`).get()).data();
  check('a free league week has no strokes and one set of standings', freeWeek.strokes === 'none' && !freeWeek.handicapAllowanceOverride && freeWeek.divisionMode === 'grossOnly', freeWeek);
  const { netAllowanceFor } = require(path + '/lib/lib/matchgen.js');
  check('strokes only where a net division needs them',
    netAllowanceFor({ scoring: 'strokePlay', handicapAllowance: null }, 'both')?.percent === 0.9 &&
    netAllowanceFor({ scoring: 'strokePlay', handicapAllowance: null }, 'grossOnly') === null &&
    netAllowanceFor({ scoring: 'matchPlay', handicapAllowance: null }, 'both') === null);

  // Sweep just inside the 6-day lead window before week 2 → creates week 2.
  await tourSweep(wk1 + 7 * 86_400_000 - 5 * 86_400_000);
  const stops2 = await db.collection('tourStops').where('seriesId', '==', seriesId).get();
  const wk2stop = stops2.docs.map((d) => d.data()).find((s) => s.weekNumber === 2);
  check('sweep auto-created week 2', stops2.size === 2 && !!wk2stop);
  check('week 2 rotates to the second course', wk2stop?.placeId === 'promoteMe');
  // Sweep again at the same instant: week 3 is still outside the lead window.
  await tourSweep(wk1 + 7 * 86_400_000 - 5 * 86_400_000);
  const stops3 = await db.collection('tourStops').where('seriesId', '==', seriesId).get();
  check('sweep is idempotent inside the window', stops3.size === 2);
  const wk2t = (await db.doc(`tournaments/${wk2stop.tournamentId}`).get()).data();
  check('stop fee is configurable, not 25%-hardcoded', wk2t.adminFeePercent === 0, wk2t.adminFeePercent);

  // ================= FLOW J — instant net event (mixed crew) ================
  console.log('\nFLOW J — net-capable instant event: mixed crew, day-one entry');
  await db.doc('eventTemplates/netClassic').set({
    marketId: 'kc', name: 'Net Classic', formatId: 'grossFoursome',
    fieldSize: 8, fieldSizeMin: 4, entryFeeMinCents: 2000, entryFeeMaxCents: 10000,
    allowedPayoutShapes: ['70_30'], adminFeePercent: 6, requiresGhinAboveCents: 7500,
    netCapable: true, netAllowancePercent: 0.9, active: true,
  });
  // A brand-new, self-declared crew member (0 events, account made just now).
  await db.doc('users/crew1').set({
    marketId: 'kc', displayName: 'Fresh, Guy', photoUrl: null, isAdult: true, gender: 'other',
    handicap: { index: 21.0, source: 'self', ghinNumber: null, sourceUrl: null, verifiedAt: null, verifiedBy: null },
    role: 'member', organizerMarkets: [], canCreatePaidEvents: false,
    createdAt: Timestamp.now(), status: 'active', areas: [],
  });
  const netClassic = {
    templateId: 'netClassic', placeId: 'swopeTest', startsAt: tee(3), entryFeeCents: 2000, payoutShape: '70_30',
  };
  const whyNot = await call(fns.createInstantEvent, 'crew1', netClassic).then(() => '', (e) => e.message);
  check('money with strokes needs a verified GHIN', /verified GHIN/.test(whyNot), whyNot);
  const straight = await call(fns.createInstantEvent, 'crew1', { ...netClassic, strokes: 'none' });
  const straightElig = (await db.doc(`tournaments/${straight.tournamentId}`).get()).data().eligibility;
  check('the same game with no strokes is open to them', !straightElig.requiresGhinVerified && !straightElig.requiresVerifiedIndex, straightElig);
  await makeUser('crew2', 'Checked, Guy', 21);
  const instEvt = await call(fns.createInstantEvent, 'crew2', netClassic);
  const instT = (await db.doc(`tournaments/${instEvt.tournamentId}`).get()).data();
  check('net instant event has both divisions', instT.divisionMode === 'both', instT.divisionMode);
  check('payout table carries gross AND net rows',
    instT.payoutTable.some((r) => r.division === 'gross') && instT.payoutTable.some((r) => r.division === 'net'));
  check('net allowance override stored', instT.handicapAllowanceOverride && instT.handicapAllowanceOverride.percent === 0.9);
  check('low-stakes tier drops the 14-day wall', instT.eligibility.minAccountAgeDays === 0, instT.eligibility.minAccountAgeDays);
  check('a paid net game only takes verified players', instT.eligibility.requiresGhinVerified === true);
  const selfIn = await call(fns.enterTournament, 'crew1', { tournamentId: instEvt.tournamentId }).then(() => '', (e) => e.message);
  check('a typed-in handicap cannot join it', /verified GHIN/.test(selfIn), selfIn);
  // The fresh self-declared 21 clears the ELIGIBILITY gate (Stripe is off in
  // tests, so a paid entry stops at the payment rail — reaching it proves the
  // apprenticeship/verification gate let him through).
  let eligPassed = false;
  try {
    await call(fns.enterTournament, 'crew1', { tournamentId: straight.tournamentId });
    eligPassed = true;
  } catch (e) {
    eligPassed = /payments are not configured/i.test(e.message);
  }
  check('brand-new self-declared crew member clears the entry gate', eligPassed);
  // Ratingless net: no course rating on file → net = round(index × 0.9).
  await createScorecards('netInstant1', [{ id: 'ni1', userIds: ['crew1'], combinedIndex: 21.0, indexes: [21.0] }],
    1, [], { percent: 0.9, ratinglessOk: true });
  const niCard = (await db.doc('scorecards/netInstant1_ni1_1').get()).data();
  check('ratingless net: 21 index → 19 strokes (round(21×0.9))', niCard.courseHandicap === 19, niCard.courseHandicap);

  // ================= FLOW L — sandbagger defenses ===========================
  console.log('\nFLOW L — moat: no self-verify, GHIN required, Tour Index bites');
  // Organizer cannot verify their own handicap.
  let selfVerify = false;
  try { await call(fns.verifyHandicap, 'org1', { userId: 'org1', source: 'ghin' }); }
  catch { selfVerify = true; }
  check('organizer cannot self-verify', selfVerify);
  // Cannot stamp GHIN without a GHIN number on file.
  await db.doc('users/nognhin').set({
    marketId: 'kc', displayName: 'No Ghin', photoUrl: null, isAdult: true, gender: 'other',
    handicap: { index: 14, source: 'self', ghinNumber: null, sourceUrl: null, verifiedAt: null, verifiedBy: null },
    role: 'member', organizerMarkets: [], canCreatePaidEvents: false, createdAt: Timestamp.now(), status: 'active', areas: [],
  });
  let ghinBlocked = false;
  try { await call(fns.verifyHandicap, 'org1', { userId: 'nognhin', source: 'ghin' }); }
  catch { ghinBlocked = true; }
  check('cannot stamp GHIN-verified without a GHIN number', ghinBlocked);
  // Tour Index overrides the self-declared index for strokes at entry.
  await db.doc('users/sandbag').set({
    marketId: 'kc', displayName: 'Sand Bagger', photoUrl: null, isAdult: true, gender: 'other',
    handicap: { index: 14, source: 'self', ghinNumber: null, sourceUrl: null, verifiedAt: null, verifiedBy: null },
    role: 'member', organizerMarkets: [], canCreatePaidEvents: false, createdAt: Timestamp.fromMillis(Date.now() - 60 * 86400000),
    status: 'active', areas: [], tourIndex: 6, // committee correction downward
  });
  const tourT = 'tourIdxTest';
  await db.doc(`tournaments/${tourT}`).set({
    marketId: 'kc', formatId: 'grossFoursome', createdBy: 'org1', name: 'Tour Idx Test',
    status: 'open', structure: 'singleRound', entryFeeCents: 0, prizeType: 'cashPurse',
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', payoutTable: [],
    minEntries: 1, maxEntries: 4, registrationOpens: Timestamp.now(),
    registrationCloses: Timestamp.fromMillis(Date.now() + 3600000), eligibility: {},
    roundDeadlineDays: 7, entryIds: [],
  });
  const sbEntry = await call(fns.enterTournament, 'sandbag', { tournamentId: tourT });
  const sbEntryDoc = (await db.doc(`entries/${sbEntry.entryId}`).get()).data();
  check('Tour Index (6) overrides self-declared 14 at entry', sbEntryDoc.combinedIndex === 6, sbEntryDoc.combinedIndex);

  // ================= FLOW K — flights: plus index → TOP flight ===============
  console.log('\nFLOW K — flight assignment puts a plus index in the top flight');
  const flightT = 'flightTest1';
  await db.doc(`tournaments/${flightT}`).set({
    marketId: 'kc', formatId: 'grossFoursome', createdBy: 'org1', name: 'Flight Test',
    status: 'open', structure: 'singleRound', entryFeeCents: 0, prizeType: 'cashPurse',
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', payoutTable: [],
    minEntries: 8, maxEntries: 8, registrationOpens: Timestamp.now(),
    registrationCloses: Timestamp.fromMillis(Date.now() + 3600000),
    eligibility: {}, roundDeadlineDays: 7, entryIds: [],
  });
  // 8 entrants incl. a +2.0 (stored -2.0) plus indexes 6..24.
  const flightIdx = [-2.0, 6, 9, 12, 15, 18, 21, 24];
  const fEntries = [];
  for (let i = 0; i < flightIdx.length; i++) {
    const eid = `fe${i}`;
    await db.doc(`entries/${eid}`).set({
      tournamentId: flightT, userIds: [`fu${i}`], teamId: null, teamName: null,
      captainId: `fu${i}`, combinedIndex: flightIdx[i], indexes: [flightIdx[i]],
      flight: null, seed: 0, paymentIntentId: null, paymentStatus: 'captured', status: 'active',
    });
    await db.doc(`tournaments/${flightT}`).update({ entryIds: admin.firestore.FieldValue.arrayUnion(eid) });
    fEntries.push(eid);
  }
  await call(fns.closeRegistration, 'org1', { tournamentId: flightT });
  const plusEntry = (await db.doc('entries/fe0').get()).data(); // the -2.0
  const worstEntry = (await db.doc('entries/fe7').get()).data(); // the 24
  check('plus index (-2.0) lands in the TOP flight (A)', plusEntry.flight === 'A', plusEntry.flight);
  check('the 24 lands in the bottom flight', worstEntry.flight !== 'A', worstEntry.flight);

  // ================= FLOW H — course data entry + promotion ==================
  console.log('\nFLOW H — course data entry (listed → supported)');
  await db.doc('courses/promoteMe').set({
    placeId: 'promoteMe', marketId: 'kc', name: 'Promote CC', address: '', location: null,
    tier: 'listed', accessType: 'public', guestPolicy: null, bookingPlatform: null,
    bookingUrl: null, bookingWindowDays: null, bookingOpensAtLocal: null,
    holeHandicapOrder: null, holePars: null, teeSets: null, roundCount: 5,
  });
  // member cannot enter course data
  let memberBlocked = false;
  try {
    await call(fns.updateCourseData, 'p1', { placeId: 'promoteMe', teeSets: [{ name: 'Blue', yardage: 6400, rating: 71.2, slope: 126, par: 71 }] });
  } catch { memberBlocked = true; }
  check('member cannot enter course data', memberBlocked);
  // bad stroke index rejected
  let badIndex = false;
  try {
    await call(fns.updateCourseData, 'org1', { placeId: 'promoteMe', holeHandicapOrder: Array(18).fill(1) });
  } catch { badIndex = true; }
  check('invalid stroke index rejected', badIndex);
  // full data promotes
  const promo0 = await call(fns.updateCourseData, 'org1', {
    placeId: 'promoteMe',
    teeSets: [
      { name: 'Blue', yardage: 6400, rating: 71.2, slope: 126, par: 71 },
      { name: 'White', yardage: 5900, rating: 68.9, slope: 118, par: 71 },
    ],
    holeHandicapOrder: [7,1,13,5,17,9,3,15,11,2,14,6,18,10,4,16,12,8],
  });
  check('ratings nobody has checked do not count', promo0.promoted === false && (await db.doc('courses/promoteMe').get()).data().teesChecked === false);
  const promo = await call(fns.updateCourseData, 'org1', { placeId: 'promoteMe', teesChecked: true });
  check('full data promotes to supported', promo.promoted === true);
  const promoted = (await db.doc('courses/promoteMe').get()).data();
  check('tier is supported with 2 tee sets', promoted.tier === 'supported' && promoted.teeSets.length === 2);

  // ================= FLOW Z: 2v2 with a friend, ratings, split tee times ====
  console.log('\nFLOW Z: partner invites, private ratings, tee time costs');
  await db.doc('formats/twoVTwoMatch').set({
    id: 'twoVTwoMatch', name: '2v2 Scramble Match', teamSize: 2, scoring: 'matchPlay',
    handicapAllowance: { type: 'scramble2', low: 0.35, high: 0.15 }, advancement: 'bracket', holes: 18,
    flightBy: 'combinedIndex', requiresWitness: true, eligibleForMoney: true,
  });
  await db.doc('eventTemplates/freeTwoVTwo').set({
    marketId: 'kc', name: '2v2 Match (free)', formatId: 'twoVTwoMatch', fieldSize: 2,
    entryFeeMinCents: 0, entryFeeMaxCents: 0, allowedPayoutShapes: ['winnerTakeAll'],
    adminFeePercent: 0, requiresGhinAboveCents: 999999, active: true,
  });
  await makeUser('z1', 'Cap, A.', 10); await makeUser('z2', 'Friend, B.', 20);
  await makeUser('z3', 'Cap, C.', 0); await makeUser('z4', 'Friend, D.', 10);
  await makeUser('z5', 'Late, E.', 9);
  const zt = (await freeGame('z1', {
    templateId: 'freeTwoVTwo', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  })).tournamentId;
  const inv1 = (await call(fns.createPartnerInvite, 'z1', { tournamentId: zt })).inviteId;
  check('sharing twice gives the same link', (await call(fns.createPartnerInvite, 'z1', { tournamentId: zt })).inviteId === inv1);
  check('an invite holds no spot', (await db.doc(`tournaments/${zt}`).get()).data().entryIds.length === 0);
  check('you cannot accept your own invite', await refused(call(fns.acceptPartnerInvite, 'z1', { inviteId: inv1 })));
  const zAcc = await call(fns.acceptPartnerInvite, 'z2', { inviteId: inv1 });
  check('accepting a free 2v2 enters the team', zAcc.entered && (await db.doc(`tournaments/${zt}`).get()).data().entryIds.length === 1);
  check('a used invite cannot be used again', await refused(call(fns.acceptPartnerInvite, 'z5', { inviteId: inv1 })));
  const inv2 = (await call(fns.createPartnerInvite, 'z3', { tournamentId: zt })).inviteId;
  await call(fns.acceptPartnerInvite, 'z4', { inviteId: inv2 });
  const zM = `${zt}_r1_m0`;
  const zm = (await db.doc(`matches/${zM}`).get()).data();
  check('two teams make one scheduled match', zm?.status === 'scheduled' && zm.entryIds.length === 2, zm?.status);
  const { matchHandicaps } = require(path + '/lib/matchrules.js');
  const zh = matchHandicaps([{ id: 'a', combinedIndex: 30, indexes: [10, 20] }, { id: 'b', combinedIndex: 10, indexes: [0, 10] }], { type: 'scramble2', low: 0.35, high: 0.15 }, 'full');
  check('scramble teams get 35/15 strokes, not the sum', zh.a === 5 && zh.b === 0, zh);

  // Tee time costs
  const cost = { scope: 'match', id: zM };
  check('an outsider cannot post a cost', await refused(call(fns.setTeeCost, 'z5', { ...cost, perPlayerCents: 5000, payTo: 'x' })));
  await call(fns.setTeeCost, 'z1', { ...cost, perPlayerCents: 5000, payTo: 'Venmo @cap' });
  await call(fns.markTeeShare, 'z2', { ...cost, userId: 'z2', share: 'agreed' });
  check('nobody else can answer for you', await refused(call(fns.markTeeShare, 'z2', { ...cost, userId: 'z3', share: 'agreed' })));
  check('only the payer can mark it received', await refused(call(fns.markTeeShare, 'z2', { ...cost, userId: 'z2', share: 'settled' })));
  check('a second person cannot take over the tab', await refused(call(fns.setTeeCost, 'z3', { ...cost, perPlayerCents: 100, payTo: 'x' })));
  await call(fns.markTeeShare, 'z1', { ...cost, userId: 'z2', share: 'settled' });
  await call(fns.markTeeShare, 'z3', { ...cost, userId: 'z3', share: 'agreed' });
  await call(fns.setTeeCost, 'z1', { ...cost, perPlayerCents: 6000, payTo: 'Venmo @cap' });
  const zTab = (await db.doc(`teeCosts/match_${zM}`).get()).data().shares;
  check('a new price asks again, but settled stays settled', zTab.z2 === 'settled' && zTab.z3 === 'asked', zTab);

  // Ratings
  check('no rating before the match is final', await refused(call(fns.ratePlayer, 'z1', { scope: 'match', id: zM, aboutId: 'z3', fit: 'better', again: true })));
  const rated = async (by, n, fit) => {
    await db.doc(`roundPosts/zp${n}`).set({ marketId: 'kc', createdBy: by, joinedUserIds: ['z3'], status: 'completed' });
    await call(fns.ratePlayer, by, { scope: 'post', id: `zp${n}`, aboutId: 'z3', fit, again: true });
  };
  await rated('z1', 1, 'better'); await rated('z1', 2, 'better'); await rated('z2', 3, 'better');
  check('one player answering twice counts once (no flag at 2)', !(await db.doc('handicapFlags/z3').get()).exists);
  await rated('z4', 4, 'right');
  check('three players, most say better: organizer sees it', (await db.doc('handicapFlags/z3').get()).data()?.better === 2);
  check('nothing public before five players', !(await db.doc('playerTrust/z3').get()).exists);
  await rated('z5', 5, 'right'); await rated('p1', 6, 'right');
  const zTrust = (await db.doc('playerTrust/z3').get()).data();
  check('five players: public words, flag clears under half', zTrust?.playAgain === 'nearly everyone' && zTrust.handicapRight === null && !(await db.doc('handicapFlags/z3').get()).exists, zTrust);
  check('you cannot rate yourself', await refused(call(fns.ratePlayer, 'z3', { scope: 'post', id: 'zp1', aboutId: 'z3', fit: 'right', again: true })));

  // ================= FLOW AB: match times and results =======================
  console.log('\nFLOW AB: match times, who confirms and how long they get');
  const { findOverlap } = require(path + '/lib/engine/scheduling.js');
  const { parseMargin, netMatchState } = require(path + '/lib/engine/scoring.js');
  const { autoConfirmResults } = require(path + '/lib/scheduled.js');
  const reason = (p) => p.then(() => '', (e) => e.message);
  const H1 = 3600000;
  const nine = tee(3);
  check('9 AM and 2 PM are not the same tee time', findOverlap([nine], [nine + 5 * H1]) === null);
  check('9:00 and 9:45 are, and the later one is used', findOverlap([nine], [nine + 0.75 * H1]) === nine + 0.75 * H1);
  check('a time that has passed never matches', findOverlap([Date.now() - H1], [Date.now() - H1]) === null);
  check('possible margins only', parseMargin('3 & 2') === '3&2' && parseMargin('1 UP') === '1 up' && !parseMargin('banana') && !parseMargin('9&1') && !parseMargin('5&5', 9));

  const bracket = async (a, b) => {
    const id = (await call(fns.createTournament, 'org1', {
      formatId: 'singlesMatch', name: 'Time Test', description: '', entryFeeCents: 0, adminFeePercent: 0,
      payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
      minEntries: 2, maxEntries: 2, registrationOpens: Date.now() - 1000, registrationCloses: Date.now() + 86400000,
      structure: 'bracket', roundDeadlineDays: 7,
    })).tournamentId;
    await call(fns.publishTournament, 'org1', { tournamentId: id });
    const ea = (await call(fns.enterTournament, a, { tournamentId: id })).entryId;
    const eb = (await call(fns.enterTournament, b, { tournamentId: id })).entryId;
    if ((await db.doc(`tournaments/${id}`).get()).data().status === 'open') await call(fns.closeRegistration, 'org1', { tournamentId: id });
    return { id, mid: `${id}_r1_m0`, ea, eb };
  };
  await makeUser('ab1', 'Alvarez, B.', 6); await makeUser('ab2', 'Nguyen, C.', 13);
  const b1 = await bracket('ab1', 'ab2');
  const mdoc = async (mid) => (await db.doc(`matches/${mid}`).get()).data();
  const D = 86400000;
  check('past times are refused', /already passed/.test(await reason(call(fns.submitAvailability, 'ab1', { matchId: b1.mid, dates: [Date.now() - H1, nine, nine + D] }))));
  check('two times is not enough', /at least 3/.test(await reason(call(fns.submitAvailability, 'ab1', { matchId: b1.mid, dates: [nine, nine + D] }))));
  await call(fns.submitAvailability, 'ab1', { matchId: b1.mid, dates: [nine, nine + D, nine + 2 * D] });
  await call(fns.submitAvailability, 'ab1', { matchId: b1.mid, dates: [nine + D, nine + 2 * D, nine + 3 * D] });
  check('sending times again replaces the first list', (await mdoc(b1.mid)).scheduling.availabilityLog.length === 1);
  check('you cannot lock a time your opponent never offered', /opponent/.test(await reason(call(fns.setAgreedTime, 'ab1', { matchId: b1.mid, agreedTime: nine + D }))));
  check('no result before there is a tee time', /tee time first/.test(await reason(call(fns.submitResult, 'ab1', { matchId: b1.mid, winnerEntryId: b1.ea, margin: '3&2', photo: PHOTO }))));
  await call(fns.setMatchCourse, 'ab2', { matchId: b1.mid, placeId: 'swopeTest' });
  check('a bracket match can have its course set', (await mdoc(b1.mid)).scheduling.placeId === 'swopeTest');
  await call(fns.setAgreedTime, 'ab2', { matchId: b1.mid, agreedTime: nine + D });
  check('accepting an offered time schedules the match', (await mdoc(b1.mid)).status === 'scheduled');
  check('no result before the tee time', /after the tee time/.test(await reason(call(fns.submitResult, 'ab1', { matchId: b1.mid, winnerEntryId: b1.ea, margin: '3&2', photo: PHOTO }))));
  await teedOff(b1.mid);
  check('a made-up score is refused', /possible match score/.test(await reason(call(fns.submitResult, 'ab1', { matchId: b1.mid, winnerEntryId: b1.ea, margin: 'banana', photo: PHOTO }))));
  check('claiming a win needs a photo', /photo/.test(await reason(call(fns.submitResult, 'ab1', { matchId: b1.mid, winnerEntryId: b1.ea, margin: '3&2' }))));
  await call(fns.submitResult, 'ab1', { matchId: b1.mid, winnerEntryId: b1.ea, margin: '3&2', photo: PHOTO });
  const typed = await mdoc(b1.mid);
  const hoursLeft = (m) => (m.result.confirmDeadline.toMillis() - Date.now()) / H1;
  check('a typed win gives the other side 24 hours', typed.status === 'awaitingConfirmation' && hoursLeft(typed) > 23.9 && hoursLeft(typed) <= 24, hoursLeft(typed));
  await autoConfirmResults(Date.now() + 23 * H1);
  check('it is not final at 23 hours', (await mdoc(b1.mid)).status === 'awaitingConfirmation');
  await autoConfirmResults(Date.now() + 24.1 * H1);
  check('silence makes it final at 24 hours', (await mdoc(b1.mid)).status === 'complete');

  const b2 = await bracket('ab1', 'ab2');
  await db.doc(`matches/${b2.mid}`).update({ status: 'scheduled', 'scheduling.agreedTime': HOUR_AGO() });
  const lost = await call(fns.submitResult, 'ab1', { matchId: b2.mid, winnerEntryId: b2.eb, margin: '2 up' });
  check('reporting your own loss is final at once, no photo', lost.status === 'complete' && (await mdoc(b2.mid)).status === 'complete');

  const b3 = await bracket('ab1', 'ab2');
  await db.doc(`matches/${b3.mid}`).update({ status: 'scheduled', scorekeeperUid: 'ab1', 'scheduling.agreedTime': Timestamp.fromMillis(Date.now() + 2 * H1) });
  await call(fns.agreeMatchRules, 'ab1', { matchId: b3.mid, version: 0 });
  await call(fns.agreeMatchRules, 'ab2', { matchId: b3.mid, version: 0 });
  check('scoring stays shut until just before the tee time', /30 minutes/.test(await reason(call(fns.saveMatchHole, 'ab1', { matchId: b3.mid, hole: 1, scores: { [b3.ea]: 4, [b3.eb]: 5 } }))));
  await teedOff(b3.mid);
  for (let h = 1; h <= 10; h++) await call(fns.saveMatchHole, 'ab1', { matchId: b3.mid, hole: h, scores: {}, wonBy: b3.ea });
  const live3 = await call(fns.finalizeMatchScores, 'ab1', { matchId: b3.mid });
  check('conceded holes count: 10 up with 8 to play', live3.margin === '10&8', live3);
  check('holes the other side never checked give them 24 hours', live3.final === false && hoursLeft(await mdoc(b3.mid)) > 23.9 && hoursLeft(await mdoc(b3.mid)) <= 24);
  await call(fns.disputeResult, 'ab2', { matchId: b3.mid, note: 'No' });
  await autoConfirmResults(Date.now() + 100 * H1);
  check('a disputed result waits for a ruling', (await mdoc(b3.mid)).status === 'awaitingConfirmation');
  check('a conceded hole beats the strokes on it', netMatchState([{ hole: 1, scores: { a: 9, b: 3 }, winnerEntryId: 'a' }], ['a', 'b'], { a: 0, b: 0 }, null, 18).up === 1);

  // The winner sees the money before it's final.
  const pendT = 'pendingPay1';
  await db.doc(`tournaments/${pendT}`).set({
    ...(await db.doc('tournaments/headsUpPaid1').get()).data(), name: 'Pending $50', entryFeeCents: 5000, status: 'inProgress', entryIds: ['pp1', 'pp2'], createdBy: 'ab1',
  });
  const paidEntry = (id, uid, tournamentId, extra = {}) => db.doc(`entries/${id}`).set({
    tournamentId, teamId: null, teamName: null, userIds: [uid], displayNames: [uid], captainId: uid, combinedIndex: 10, flight: null, seed: 1, paymentIntentId: 'pi', paymentStatus: 'captured', status: 'active', ...extra,
  });
  await paidEntry('pp1', 'ab1', pendT); await paidEntry('pp2', 'ab2', pendT);
  await db.doc(`matches/${pendT}_r1_m0`).set({
    tournamentId: pendT, round: 1, entryIds: ['pp1', 'pp2'], status: 'scheduled',
    scheduling: { deadline: null, extensionsUsed: {}, availabilityLog: [], agreedTime: HOUR_AGO(), placeId: null }, result: { disputed: false },
  });
  await call(fns.submitResult, 'ab1', { matchId: `${pendT}_r1_m0`, winnerEntryId: 'pp1', margin: '1 up', photo: PHOTO });
  const pend = (await call(fns.myWinnings, 'ab1', {})).pending;
  check('winnings show $100 pending with a time', pend.length === 1 && pend[0].amountCents === 10000 && pend[0].confirmsAt > Date.now(), pend);
  check('the loser sees nothing pending', (await call(fns.myWinnings, 'ab2', {})).pending.length === 0);
  await call(fns.confirmResult, 'ab2', { matchId: `${pendT}_r1_m0` });
  const settled = await call(fns.myWinnings, 'ab1', {});
  check('once confirmed it moves from pending to won', settled.pending.length === 0 && settled.prizes.some((p) => p.tournamentId === pendT && p.amountCents === 10000));

  // ================= FLOW AC: stakes, strokes choice, skins =================
  console.log('\nFLOW AC: set stakes, strokes on or off, skins');
  const paidGame = (uid, over = {}) => call(fns.createInstantEvent, uid, {
    templateId: 'headsUp', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 2000, payoutShape: 'winnerTakeAll', ...over,
  });
  check('$35 is not a stake', /set stakes/.test(await reason(paidGame('ab1', { entryFeeCents: 3500 }))));
  await db.doc('users/ab2').update({ 'handicap.verifiedAt': null });
  check('$200 needs a verified handicap', /verified/.test(await reason(paidGame('ab2', { entryFeeCents: 20000 }))));
  check('a verified player can put up $200', !!(await paidGame('ab1', { entryFeeCents: 20000 })).tournamentId);
  check('a game needs a course', /course/.test(await reason(paidGame('ab1', { placeId: null }))));
  const twoAm = new Date(tee(4)); twoAm.setUTCHours(8);
  check('no 2 AM tee times', /between 5 AM/.test(await reason(paidGame('ab1', { startsAt: twoAm.getTime() }))));
  const either = (await paidGame('ab1', { strokes: 'either' })).tournamentId;
  check('open to either is saved on the listing', (await db.doc(`tournaments/${either}`).get()).data().strokes === 'either');
  const noStrokes = (await freeGame('ab1', { templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll', strokes: 'none' })).tournamentId;
  await call(fns.enterTournament, 'ab1', { tournamentId: noStrokes });
  await call(fns.enterTournament, 'ab2', { tournamentId: noStrokes });
  check('a no-strokes game makes a no-strokes match', (await mdoc(`${noStrokes}_r1_m0`)).eventStrokes === 'none');

  await db.doc('formats/skins').set({
    id: 'skins', name: 'Skins', teamSize: 1, scoring: 'skins', handicapAllowance: null, advancement: 'singleRound',
    holes: 18, groupSize: 4, flightBy: 'individualIndex', requiresWitness: true, eligibleForMoney: true,
  });
  await db.doc('eventTemplates/skinsFree').set({
    marketId: 'kc', name: 'Skins (free)', formatId: 'skins', fieldSize: 4, fieldSizeMin: 3, entryFeeMinCents: 0, entryFeeMaxCents: 20000,
    allowedPayoutShapes: ['skins'], adminFeePercent: 6, netCapable: true, netAllowancePercent: 1, active: true,
  });
  await makeUser('sk1', 'Skin One', 0); await makeUser('sk2', 'Skin Two', 9); await makeUser('sk3', 'Skin Three', 18);
  // Free games never have strokes and Stripe is off here, so a game with strokes
  // starts free and is given what a paid one is created with.
  const giveStrokes = (id) => db.doc(`tournaments/${id}`).update({ strokes: 'full', divisionMode: 'netOnly', handicapAllowanceOverride: { percent: 1, ratinglessOk: true } });
  // Everyone makes 4 except where `low` says otherwise.
  const playSkins = async (strokes, low) => {
    const id = (await freeGame('sk1', { templateId: 'skinsFree', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'skins', strokes })).tournamentId;
    if (strokes === 'full') await giveStrokes(id);
    const e = {};
    for (const u of ['sk1', 'sk2', 'sk3']) e[u] = (await call(fns.enterTournament, u, { tournamentId: id })).entryId;
    await call(fns.closeRegistration, 'org1', { tournamentId: id });
    // Stripe is off here, so mark the stakes paid by hand.
    await db.doc(`tournaments/${id}`).update({ startsAt: HOUR_AGO(), entryFeeCents: 2000 });
    for (const x of Object.values(e)) await db.doc(`entries/${x}`).update({ paymentStatus: 'captured', paymentIntentId: 'pi' });
    await call(fns.claimScorekeeper, 'sk1', { scope: 'group', id: `${id}_g0` });
    for (let h = 1; h <= 18; h++) {
      await call(fns.saveStrokeHole, 'sk1', { groupId: `${id}_g0`, hole: h, scores: Object.fromEntries(Object.keys(e).map((u) => [e[u], low(u, h)])) });
    }
    await call(fns.finalizeGroup, 'sk1', { groupId: `${id}_g0` });
    const confirmer = { sk1: 'sk2', sk2: 'sk2', sk3: 'sk3' };
    for (const u of Object.keys(e)) await call(fns.confirmRoundScore, confirmer[u], { scorecardId: `${id}_${e[u]}_1` });
    const rows = (await db.collection('ledger').where('tournamentId', '==', id).get()).docs.map((d) => d.data()).filter((r) => r.type === 'payout');
    const won = {}; rows.forEach((r) => { won[r.toUserId] = (won[r.toUserId] ?? 0) + r.amountCents; });
    return { id, won, status: (await db.doc(`tournaments/${id}`).get()).data().status };
  };
  // No strokes: sk1 birdies 1 and 2, sk2 birdies 3. Two skins to one: $40 and $20.
  const s1 = await playSkins('none', (u, h) => ((u === 'sk1' && h <= 2) || (u === 'sk2' && h === 3) ? 3 : 4));
  check('skins without strokes: 2 skins and 1 split $60 into $40 and $20', s1.status === 'complete' && s1.won.sk1 === 4000 && s1.won.sk2 === 2000 && !s1.won.sk3, s1);
  // Full strokes, everyone makes 4: sk3 gets one on all 18, sk2 on nine. sk3 wins only the holes sk2 has none.
  const s2 = await playSkins('full', () => 4);
  check('skins with strokes: the 18 handicap wins the holes nobody else gets a shot', s2.won.sk3 === 6000 && !s2.won.sk1 && !s2.won.sk2, s2);
  check('the history row counts the skins', (await db.doc(`playerResults/${s2.id}_sk3`).get()).data()?.label === '9 skins', (await db.doc(`playerResults/${s2.id}_sk3`).get()).data()?.label);
  const s3 = await playSkins('none', () => 4);
  check('no skins won: everyone is refunded, nobody is paid', s3.status === 'cancelled' && Object.keys(s3.won).length === 0, s3);

  // ================= FLOW AD: posted rounds and profiles ====================
  console.log('\nFLOW AD: joining, editing and cancelling a round, and profile fixes');
  const post = async (id, uid, over = {}) => {
    const u = (await db.doc(`users/${uid}`).get()).data();
    await db.doc(`roundPosts/${id}`).set({
      marketId: 'kc', createdBy: uid, creatorName: u.displayName, creatorIndex: u.handicap.index, title: null, description: null,
      timing: { mode: 'fixed', fixedTime: Timestamp.fromMillis(tee(6)), windowStart: null, windowEnd: null, flexibleDays: null },
      course: { mode: 'flexible', placeId: null, preferredPlaceIds: null }, booking: 'needsBooking', slotsTotal: 4, slotsFilled: 1,
      hosting: null, vibe: 'open', stakes: 'open', handicapPref: 'any', handicapRange: null, format: 'open', joinedUserIds: [],
      status: 'open', createdAt: Timestamp.now(), ...over,
    });
    return id;
  };
  const inbox = async (uid, re) => (await db.collection('notifications').where('userId', '==', uid).get()).docs.filter((d) => re.test(`${d.data().title} ${d.data().body}`)).length;
  await makeUser('bd1', 'Hank Host', 10); await makeUser('bd2', 'Marcus Dorsey', 13); await makeUser('bd3', 'Hi Capper', 30);
  await post('bd_old', 'bd1', { timing: { mode: 'fixed', fixedTime: HOUR_AGO(), windowStart: null, windowEnd: null, flexibleDays: null } });
  check('you cannot join after the tee time', /teed off/.test(await reason(call(fns.joinRound, 'bd2', { postId: 'bd_old' }))));
  await post('bd_sim', 'bd1', { handicapPref: 'similar' });
  check('"similar to me" keeps a 30 out of a 10\'s round', /within 8/.test(await reason(call(fns.joinRound, 'bd3', { postId: 'bd_sim' }))));
  await call(fns.joinRound, 'bd2', { postId: 'bd_sim' });
  check('the host hears who joined', (await inbox('bd1', /Marcus Dorsey joined .*2 spots still open/)) === 1);
  check('only the host can edit', await refused(call(fns.editRound, 'bd2', { postId: 'bd_sim', title: 'x' })));
  await call(fns.editRound, 'bd1', { postId: 'bd_sim', title: 'Early nine', teeTime: tee(7), placeId: 'swopeTest' });
  const edited = (await db.doc('roundPosts/bd_sim').get()).data();
  check('an edit moves the round and tells the group', edited.title === 'Early nine' && edited.timing.fixedTime.toMillis() === tee(7) && (await inbox('bd2', /tee time is now .*Swope Test/)) === 1);
  check('the group cannot shrink below who is in', await refused(call(fns.editRound, 'bd1', { postId: 'bd_sim', slotsTotal: 1 })));
  await call(fns.editRound, 'bd1', { postId: 'bd_sim', slotsTotal: 2 });
  check('shrinking to who is in closes it', (await db.doc('roundPosts/bd_sim').get()).data().status === 'full');
  await call(fns.leaveRound, 'bd2', { postId: 'bd_sim' });
  check('the host hears who left', (await inbox('bd1', /Marcus Dorsey left Early nine/)) === 1);
  await call(fns.joinRound, 'bd2', { postId: 'bd_sim' });
  check('only the host can cancel', await refused(call(fns.cancelRound, 'bd2', { postId: 'bd_sim' })));
  const dayName = new Date(tee(7)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/Chicago' }).toLowerCase();
  check('no second group on a day you already play', /already have a round/.test(await reason(call(fns.enterDraw, 'bd2', { day: dayName }))));
  await call(fns.cancelRound, 'bd1', { postId: 'bd_sim' });
  check('cancelling tells everyone in it', (await db.doc('roundPosts/bd_sim').get()).data().status === 'cancelled' && (await inbox('bd2', /cancelled Early nine/)) === 1);
  await call(fns.enterDraw, 'bd2', { day: dayName });
  await post('bd_day', 'bd2', { timing: { mode: 'fixed', fixedTime: Timestamp.fromMillis(tee(7)), windowStart: null, windowEnd: null, flexibleDays: null } });
  await drawSweep(Date.now());
  const bdReq = (await db.collection('playRequests').where('userId', '==', 'bd2').get()).docs[0].data();
  check('finding your own round takes you off the list', bdReq.status === 'withdrawn', bdReq.status);

  const { nameSearchKeys } = require(path + '/lib/social.js');
  await db.doc('users/bd2').update({ searchKeys: nameSearchKeys('Marcus Dorsey') });
  const found = async (q) => (await call(fns.searchPlayers, 'bd1', { query: q })).results.map((r) => r.uid).join();
  check('partner search finds first and last names', (await found('Dor')) === 'bd2' && (await found('marcus d')) === 'bd2' && (await found('zzz')) === '');
  await call(fns.setHandicapSource, 'bd2', { source: 'ghin', ghinNumber: '1234-567' });
  const bh = (await db.doc('users/bd2').get()).data().handicap;
  check('a GHIN number can be added later, and clears the badge', bh.ghinNumber === '1234567' && bh.verifiedAt === null);
  check('a made-up GHIN number is refused', await refused(call(fns.setHandicapSource, 'bd2', { source: 'ghin', ghinNumber: '12' })));

  // What the phone may write directly, checked against firestore.rules.
  const jwt = (uid) => `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, aud: 'the-draw-test', iss: 'https://securetoken.google.com/the-draw-test', firebase: { sign_in_provider: 'custom' } })).toString('base64url')}.`;
  const base = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/the-draw-test/databases/(default)/documents`;
  const val = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : Number.isInteger(v) ? { integerValue: String(v) } : v instanceof Date ? { timestampValue: v.toISOString() }
    : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)])) } };
  const asUser = async (uid, method, doc, data) => (await fetch(`${base}/${doc}`, {
    method, headers: { Authorization: `Bearer ${jwt(uid)}`, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify({ fields: val(data).mapValue.fields }) : undefined,
  })).status;
  const round = (over) => ({ userId: 'bd1', placeId: 'x', playedAt: new Date(), holes: 18, totalScore: 84, teePosition: 'middle', source: 'selfReported', attestedBy: null, roundPostId: null, ...over });
  check('rules: a real round can be logged', (await asUser('bd1', 'PATCH', 'rounds/r_ok', round())) === 200);
  check('rules: a score of 5 cannot', (await asUser('bd1', 'PATCH', 'rounds/r_5', round({ totalScore: 5 }))) === 403);
  check('rules: nor a round next week', (await asUser('bd1', 'PATCH', 'rounds/r_f', round({ playedAt: new Date(Date.now() + 7 * D) }))) === 403);
  check('rules: a player cannot mark their own round vouched for', (await asUser('bd1', 'PATCH', 'rounds/r_ok', round({ source: 'attested' }))) === 403);
  const rp = (at, over) => ({ createdBy: 'bd1', slotsTotal: 4, slotsFilled: 1, joinedUserIds: [], status: 'open', course: { mode: 'open', placeId: null }, hosting: null, timing: { mode: 'fixed', fixedTime: at }, ...over });
  check('rules: a future round can be posted, a past one cannot',
    (await asUser('bd1', 'PATCH', 'roundPosts/rp_ok', rp(new Date(tee(3))))) === 200 && (await asUser('bd1', 'PATCH', 'roundPosts/rp_no', rp(new Date(Date.now() - D)))) === 403);
  await db.doc('courses/clubRules').set({ placeId: 'clubRules', name: 'Club Rules', accessType: 'private' });
  const atClubRules = { course: { mode: 'specific', placeId: 'clubRules' } };
  const soon = new Date(Date.now() + 3 * D);
  check('rules: a round at a private club needs its member hosting and picking', (await asUser('bd1', 'PATCH', 'roundPosts/rp_c1', rp(soon, atClubRules))) === 403
    && (await asUser('bd1', 'PATCH', 'roundPosts/rp_c2', rp(soon, { ...atClubRules, hosting: { isMemberHosted: true, hostMustApprove: true, guestFeeCents: null } }))) === 200);
  check('rules: scorecard photos are for the two sides only',
    (await asUser('ab2', 'GET', `scorecardPhotos/${b1.mid}`)) === 200 && (await asUser('bd1', 'GET', `scorecardPhotos/${b1.mid}`)) === 403);

  // ================= FLOW AA: hosted event, confirmations, waitlist, prizes ==
  console.log('\nFLOW AA: free event with the host\'s prize money, and no-shows');
  const { attendanceSweep } = require(path + '/lib/attendance.js');
  const H = 3600000;
  const teeOff = Date.now() + 10 * 86400000;
  const host = (over = {}) => call(fns.createTournament, 'org1', {
    formatId: 'grossFoursome', name: 'Opening Day', description: '', entryFeeCents: 0, adminFeePercent: 0,
    payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'sponsoredPrizes',
    minEntries: 2, maxEntries: 3, registrationOpens: Date.now() - 1000, registrationCloses: teeOff - 24 * H,
    structure: 'singleRound', roundDeadlineDays: 1, startsAt: teeOff, hostPurse: [15000, 7500, 2500], ...over,
  });
  check('a member cannot start a free game', await refused(call(fns.createInstantEvent, 'p1', {
    templateId: 'headsUpFree', placeId: 'swopeTest', startsAt: teeOff, entryFeeCents: 0, payoutShape: 'winnerTakeAll',
  })));
  const freeEvent = {
    formatId: 'grossFoursome', name: 'Side event', description: '', entryFeeCents: 0, adminFeePercent: 0,
    payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'sponsoredPrizes',
    minEntries: 2, maxEntries: 4, registrationOpens: Date.now() - 1000, registrationCloses: teeOff - 24 * H,
    structure: 'singleRound', roundDeadlineDays: 1, startsAt: teeOff,
  };
  const why = await call(fns.createTournament, 'org2', freeEvent).then(() => '', (e) => e.message);
  check('an organizer who is not an admin cannot run a free event', /Free events are promotions/.test(why), why);
  const whyLeague = await call(fns.createTourSeries, 'org2', {
    name: 'Free League', season: '2027', schedule: { firstStartAt: teeOff, weeks: 2, entryFeeCents: 0, maxEntries: 8, placeIds: ['netCourse'] },
  }).then(() => '', (e) => e.message);
  check('nor a free league', /Free events are promotions/.test(whyLeague), whyLeague);
  check('a prize over $1,000 is refused', await refused(host({ hostPurse: [100100] })));
  check('cents in a prize are refused', await refused(host({ hostPurse: [1050] })));
  check('host money and entry fees do not mix', await refused(host({ entryFeeCents: 2000 })));
  const ho = (await host()).tournamentId;
  await call(fns.publishTournament, 'org1', { tournamentId: ho });
  const hE = {};
  for (const u of ['z1', 'z2', 'z3']) hE[u] = (await call(fns.enterTournament, u, { tournamentId: ho })).entryId;
  await call(fns.joinWaitlist, 'z4', { tournamentId: ho });
  await call(fns.joinWaitlist, 'z5', { tournamentId: ho });
  const hActive = async () => (await db.collection('entries').where('tournamentId', '==', ho).where('status', '==', 'active').get()).docs.map((d) => d.data().userIds[0]).sort().join();
  await attendanceSweep(teeOff - 80 * H);
  check('nobody is asked early', !(await db.doc(`entries/${hE.z1}`).get()).data().askedAt);
  await attendanceSweep(teeOff - 71 * H);
  await call(fns.confirmAttendance, 'z1', { entryId: hE.z1 });
  check('you cannot confirm for someone else', await refused(call(fns.confirmAttendance, 'z1', { entryId: hE.z2 })));
  await attendanceSweep(teeOff - 47 * H);
  check('nobody is dropped before 36 hours', (await hActive()) === 'z1,z2,z3', await hActive());
  await call(fns.confirmAttendance, 'z3', { entryId: hE.z3 });
  await attendanceSweep(teeOff - 35 * H);
  check('the unconfirmed spot goes to the first on the waitlist', (await hActive()) === 'z1,z3,z4', await hActive());
  await call(fns.withdrawEntry, 'z3', { entryId: hE.z3 });
  check('withdrawing fills from the waitlist at once', (await hActive()) === 'z1,z4,z5', await hActive());
  await call(fns.closeRegistration, 'org1', { tournamentId: ho });
  const cardOf = async (u) => (await db.collection('scorecards').where('tournamentId', '==', ho).where('userId', '==', u).get()).docs[0].id;
  const z5Entry = (await db.collection('entries').where('tournamentId', '==', ho).where('userIds', 'array-contains', 'z5').get()).docs[0].id;
  check('no-shows cannot be marked before the start', await refused(call(fns.markNoShow, 'org1', { entryId: z5Entry })));
  await db.doc(`tournaments/${ho}`).update({ startsAt: Timestamp.fromMillis(Date.now() - H) });
  check('a player cannot mark a no-show', await refused(call(fns.markNoShow, 'z1', { entryId: z5Entry })));
  await call(fns.markNoShow, 'org1', { entryId: z5Entry });
  await call(fns.submitRoundScore, 'z1', { tournamentId: ho, round: 1, gross: 80 });
  await call(fns.submitRoundScore, 'z4', { tournamentId: ho, round: 1, gross: 80 });
  await call(fns.confirmRoundScore, 'z4', { scorecardId: await cardOf('z1') });
  await call(fns.confirmRoundScore, 'z1', { scorecardId: await cardOf('z4') });
  check('hosted event completes without the no-show', (await db.doc(`tournaments/${ho}`).get()).data().status === 'complete');
  const owed = (await call(fns.hostPrizes, 'org1', { tournamentId: ho })).prizes;
  check('a tie splits 1st and 2nd, and 3rd stays with the host', owed.length === 2 && owed.every((p) => p.amountCents === 11250 && !p.paid), owed);
  const hw = await call(fns.myWinnings, 'z1', {});
  check('winner sees the host owes them', hw.hostOwesCents === 11250 && hw.waitingCents === 0, hw);
  check('a winner cannot delete an account with an unpaid prize', await refused(call(fns.deleteAccount, 'z1', {})));
  check('a player cannot mark a prize paid', await refused(call(fns.markHostPrizePaid, 'z4', { prizeId: owed[0].id })));
  for (const p of owed) await call(fns.markHostPrizePaid, 'org1', { prizeId: p.id });
  check('paid prizes show as sent', (await call(fns.myWinnings, 'z1', {})).hostOwesCents === 0);
  const ho2 = (await host()).tournamentId;
  await call(fns.publishTournament, 'org1', { tournamentId: ho2 });
  check('a no-show is kept out of the next prize event', await refused(call(fns.enterTournament, 'z5', { tournamentId: ho2 })));
  check('others can still enter', !!(await call(fns.enterTournament, 'z1', { tournamentId: ho2 })).entryId);
  const { itemizeEntry, splitPurse } = require(path + '/lib/engine/money.js');
  check('fees are whole dollars: $20→$2, $50→$4, $100→$7, $200→$13, $500→$20',
    [[2000, 300], [5000, 400], [10000, 700], [20000, 1300], [50000, 2000]].every(([e, f]) => itemizeEntry(e, 6, { teamSize: 1, maxEntries: 2 }).adminCents === f));
  check('a tournament is $1 more: $20→$3, $50→$5, $100→$8',
    [[2000, 400], [5000, 600], [10000, 900]].every(([e, f]) => itemizeEntry(e, 6, { teamSize: 1, maxEntries: 8 }).adminCents === f));
  check('a 2v2 team pays per partner: $40 team entry → $6', itemizeEntry(4000, 6, { teamSize: 2, maxEntries: 2 }).adminCents === 600);
  const charge = (stake, teamSize, maxEntries, pct = 6) => itemizeEntry(stake, pct, { teamSize, maxEntries });
  check('the card is charged stake plus fee', charge(2000, 1, 2).chargeCents === 2300 && charge(4000, 2, 2).chargeCents === 4600 && charge(5000, 1, 8).chargeCents === 5600);
  check('the whole stake goes to the prizes', charge(2000, 1, 2).prizeCents === 2000 && charge(5000, 1, 8).prizeCents === 5000);
  check('a 0% event adds nothing', charge(2000, 1, 2, 0).chargeCents === 2000 && charge(0, 1, 2).chargeCents === 0);
  // Stripe's listed rates: 2.9% + 30¢ a card, 0.25% + 25¢ a payout, $2 a month per paid player.
  const matchNet = (stake, team) => {
    const { chargeCents, adminCents } = charge(stake * team, team, 2);
    return 2 * adminCents - 2 * (chargeCents * 0.029 + 30) - team * 225 - 2 * stake * team * 0.0025;
  };
  const stakes = Array.from({ length: 181 }, (_, i) => 2000 + i * 100);
  check('a tournament always costs more than a match', stakes.every((s) => charge(s, 1, 8).adminCents > charge(s, 1, 2).adminCents));
  check('no match from $20 to $200 costs us more than its fee', stakes.every((s) => matchNet(s, 1) > 0 && matchNet(s, 2) > 0));
  check('a whole-dollar pot pays whole-dollar prizes', splitPurse(3400, [70, 30]).join() === '2400,1000', splitPurse(3400, [70, 30]));

  // ---- League chat alerts everyone else in the league ----
  await db.doc('tourSeries/chatLeague').set({ marketId: 'kc', name: 'Chat League', status: 'active' });
  await db.doc('threads/chatLeague').set({ memberIds: ['p1', 'p2', 'p3'] });
  await fns.onChatMessage.run({ params: { threadId: 'chatLeague', messageId: 'm1' }, data: { data: () => ({ authorId: 'p1', authorName: 'P One', text: 'Who is in Tuesday?' }) } });
  const lgNotes = (await db.collection('notifications').where('threadId', '==', 'chatLeague').get()).docs.map((d) => d.data());
  check('league chat alerts the others and links to the league', lgNotes.map((n) => n.userId).sort().join() === 'p2,p3' && lgNotes.every((n) => n.link === '/tour'), lgNotes);

  // ---- What the card is actually charged, with a stand-in for Stripe ----
  const stripeLib = require(path + '/lib/lib/stripe.js');
  const asked = { held: [], charged: [], refunded: [] };
  Object.assign(stripeLib, {
    stripeEnabled: () => true,
    ensureCustomer: async () => 'cus_test',
    authorizeEntryFee: async (a) => { asked.held.push(a.amountCents); return { id: `pi_hold_${asked.held.length}`, client_secret: 's' }; },
    captureIntent: async () => ({}),
    chargeSavedMethod: async (a) => { asked.charged.push(a.amountCents); return { id: 'pi_saved' }; },
    refundIntent: async (id) => { asked.refunded.push(id); return {}; },
  });
  const ct = 'chargeTest1';
  await db.doc(`tournaments/${ct}`).set({
    marketId: 'kc', formatId: 'singlesMatch', createdBy: 'org1', name: 'Charge Test',
    description: '', entryFeeCents: 2000, adminFeePercent: 6,
    payoutTable: [{ division: 'gross', place: 1, sharePercent: 100 }],
    divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse',
    sponsoredPrizes: null, minEntries: 2, maxEntries: 2,
    registrationOpens: Timestamp.fromMillis(Date.now() - 1000), registrationCloses: Timestamp.fromMillis(Date.now() + 86400000),
    eligibility: {}, structure: 'bracket', roundDeadlineDays: 1, status: 'open', entryIds: [],
  });
  await makeUser('ch1', 'Charge One', 8);
  await makeUser('ch2', 'Charge Two', 9);
  await call(fns.enterTournament, 'ch1', { tournamentId: ct });
  await call(fns.enterTournament, 'ch2', { tournamentId: ct });
  check('joining a $20 match holds $23', asked.held.join() === '2300,2300', asked.held);
  const ctEntries = (await db.collection('entries').where('tournamentId', '==', ct).get()).docs;
  await ctEntries[0].ref.update({ paymentStatus: 'authorized' });
  await ctEntries[1].ref.update({ paymentStatus: 'methodSaved', paymentMethodId: 'pm_1' });
  await call(fns.closeRegistration, 'org1', { tournamentId: ct });
  check('a saved card is charged $23 too', asked.charged.join() === '2300', asked.charged);
  const ctRows = async (type) => (await db.collection('ledger').where('tournamentId', '==', ct).get()).docs.map((d) => d.data()).filter((r) => r.type === type).map((r) => r.amountCents).join();
  check('the ledger splits it $20 to prizes, $3 fee', (await ctRows('entryFee')) === '2000,2000' && (await ctRows('adminFee')) === '300,300', [await ctRows('entryFee'), await ctRows('adminFee')]);
  const ctMatch = (await db.collection('matches').where('tournamentId', '==', ct).get()).docs[0];
  await ctMatch.ref.update({ unreported: true });
  await call(fns.voidUnplayedMatch, 'org1', { matchId: ctMatch.id });
  check('voiding the match refunds the fee as well', asked.refunded.length === 2 && (await ctRows('refund')) === '2300,2300', [asked.refunded, await ctRows('refund')]);

  // ================= FLOW AI: fair matchups and split team payments ==========
  {
    console.log('\nFLOW AI: fair matchups, each partner pays their own half');
    const deny = (p) => p.then(() => '', (e) => e.message);
    // Every card form in this flow goes through.
    Object.assign(stripeLib, {
      createSetupIntent: async () => ({ id: 'si_1', client_secret: 's' }),
      voidIntent: async () => ({}),
      retrievePaymentIntent: async () => ({ status: 'requires_capture' }),
      retrieveSetupIntent: async () => ({ status: 'succeeded', payment_method: 'pm_ok' }),
    });
    await db.doc('eventTemplates/twoVTwo').set({
      marketId: 'kc', name: '2v2 Scramble Match', formatId: 'twoVTwoMatch', fieldSize: 2, entryFeeMinCents: 4000,
      entryFeeMaxCents: 40000, allowedPayoutShapes: ['winnerTakeAll'], adminFeePercent: 6, active: true,
    });
    for (const [u, n, i] of [['ai1', 'Ann', 5], ['ai2', 'Bob', 8], ['ai3', 'Cal', 6], ['ai4', 'Dee', 9], ['ai5', 'Eve', 24]]) await makeUser(u, n, i);
    await makeUser('ai6', 'Typed', 7);
    await db.doc('users/ai6').update({ 'handicap.source': 'self', 'handicap.verifiedAt': null });
    const team = async (over = {}) => (await call(fns.createInstantEvent, 'ai1', {
      templateId: 'twoVTwo', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 4000, payoutShape: 'winnerTakeAll', within: 8, ...over,
    })).tournamentId;
    const entryOf = async (id) => (await db.doc(`entries/${id}`).get()).data();
    const inField = async (id) => (await db.doc(`tournaments/${id}`).get()).data().entryIds.length;

    const t1 = await team({ startsAt: tee(4) }); // near enough for a card hold
    const t1Elig = (await db.doc(`tournaments/${t1}`).get()).data().eligibility;
    check('within 8 of a 5 is +3 to 13', t1Elig.indexRange.join() === '-3,13', t1Elig.indexRange);
    const far = await deny(call(fns.enterTournament, 'ai5', { tournamentId: t1, partnerId: 'ai3' }));
    check('a 24 cannot take a game within 8 of a 5', /handicaps \+3\.0 to 13\.0/.test(far), far);
    const farP = await deny(call(fns.enterTournament, 'ai1', { tournamentId: t1, partnerId: 'ai5' }));
    check('nor can they come in as a partner', /Eve can’t enter yet/.test(farP), farP);
    const typedP = await deny(call(fns.enterTournament, 'ai1', { tournamentId: t1, partnerId: 'ai6' }));
    check('a partner needs a verified GHIN too', /Typed can’t enter yet.*verified GHIN/.test(typedP), typedP);

    asked.held.length = asked.charged.length = asked.refunded.length = 0;
    const a1 = await call(fns.enterTournament, 'ai1', { tournamentId: t1, partnerId: 'ai2' });
    check('the captain only pays their half: $23', a1.clientSecret && [...asked.held].join() === '2300', asked.held);
    check('the partner cannot confirm before paying', (await call(fns.confirmEntryPayment, 'ai2', { entryId: a1.entryId })).status === 'pending');
    await call(fns.confirmEntryPayment, 'ai1', { entryId: a1.entryId });
    check('the team is not in until both have paid', (await entryOf(a1.entryId)).paymentStatus === 'pendingAuthorization');
    const inbox2 = (await db.collection('notifications').where('userId', '==', 'ai2').get()).docs.map((d) => d.data().title);
    check('the partner is asked', inbox2.some((x) => /Ann wants you as a partner/.test(x)), inbox2);
    await call(fns.payMyShare, 'ai2', { entryId: a1.entryId });
    await call(fns.confirmEntryPayment, 'ai2', { entryId: a1.entryId });
    check('both halves in: the team is in', (await entryOf(a1.entryId)).paymentStatus === 'authorized' && asked.held.join() === '2300,2300', asked.held);
    check('nobody can pay twice', /already paid/.test(await deny(call(fns.payMyShare, 'ai2', { entryId: a1.entryId }))));

    // Nobody plays two games at once.
    const when = (await db.doc(`tournaments/${t1}`).get()).data().startsAt.toMillis();
    const clash = await deny(team({ startsAt: when + H1 }));
    check('no second game an hour later', /already in a game/.test(clash), clash);

    // The other team fills it: the game locks and all four are charged.
    const b1 = await call(fns.enterTournament, 'ai3', { tournamentId: t1, partnerId: 'ai4' });
    await call(fns.confirmEntryPayment, 'ai3', { entryId: b1.entryId });
    check('one half short does not start the match', (await db.doc(`tournaments/${t1}`).get()).data().status === 'open');
    await call(fns.payMyShare, 'ai4', { entryId: b1.entryId });
    await call(fns.confirmEntryPayment, 'ai4', { entryId: b1.entryId });
    const t1Doc = (await db.doc(`tournaments/${t1}`).get()).data();
    check('the last half in locks the match', t1Doc.status === 'inProgress', t1Doc.status);
    const t1Rows = (await db.collection('ledger').where('tournamentId', '==', t1).get()).docs.map((d) => d.data());
    const fees = t1Rows.filter((r) => r.type === 'entryFee');
    check('four players, four $20 stakes and $3 fees',
      fees.map((r) => r.fromUserId).sort().join() === 'ai1,ai2,ai3,ai4' && fees.every((r) => r.amountCents === 2000) &&
      t1Rows.filter((r) => r.type === 'adminFee').every((r) => r.amountCents === 300), fees);
    const t1M = `${t1}_r1_m0`;
    await db.doc(`matches/${t1M}`).update({ unreported: true });
    await call(fns.voidUnplayedMatch, 'org1', { matchId: t1M });
    const t1Back = (await db.collection('ledger').where('tournamentId', '==', t1).where('type', '==', 'refund').get()).docs.map((d) => d.data());
    check('voiding pays all four back $23', t1Back.map((r) => r.toUserId).sort().join() === 'ai1,ai2,ai3,ai4' && t1Back.every((r) => r.amountCents === 2300), t1Back);

    // Saying no, and saying nothing.
    const t2 = await team();
    const a2 = await call(fns.enterTournament, 'ai1', { tournamentId: t2, partnerId: 'ai2' });
    await call(fns.confirmEntryPayment, 'ai1', { entryId: a2.entryId });
    await call(fns.withdrawEntry, 'ai2', { entryId: a2.entryId });
    check('a partner can say no, and the spot opens up', (await entryOf(a2.entryId)).status === 'withdrawn' && (await inField(t2)) === 0);
    const a3 = await call(fns.enterTournament, 'ai1', { tournamentId: t2, partnerId: 'ai2' });
    await call(fns.confirmEntryPayment, 'ai1', { entryId: a3.entryId });
    await abandonedSeatSweep(Date.now() + 2 * H1);
    check('two hours is not too long to answer', (await entryOf(a3.entryId)).status === 'active');
    await abandonedSeatSweep(Date.now() + 25 * H1);
    check('after a day with no answer the spot is released', (await entryOf(a3.entryId)).status === 'withdrawn' && (await inField(t2)) === 0);

    // One partner's saved card is declined at the close.
    const t3 = await team();
    const a4 = await call(fns.enterTournament, 'ai1', { tournamentId: t3, partnerId: 'ai2' });
    const b4 = await call(fns.enterTournament, 'ai3', { tournamentId: t3, partnerId: 'ai4' });
    const half = (s) => ({ paymentStatus: s, paymentIntentId: s === 'authorized' ? 'pi_h' : null, paymentMethodId: 'pm_x' });
    await db.doc(`entries/${a4.entryId}`).update({ paymentStatus: 'authorized', shares: { ai1: half('methodSaved'), ai2: half('methodSaved') } });
    await db.doc(`entries/${b4.entryId}`).update({ paymentStatus: 'authorized', shares: { ai3: half('authorized'), ai4: half('authorized') } });
    asked.refunded.length = 0;
    const okCharge = stripeLib.chargeSavedMethod;
    let nth = 0;
    stripeLib.chargeSavedMethod = async () => { if (++nth === 2) throw new Error('declined'); return { id: 'pi_first' }; };
    await call(fns.closeRegistration, 'org1', { tournamentId: t3 });
    stripeLib.chargeSavedMethod = okCharge;
    const t3Doc = (await db.doc(`tournaments/${t3}`).get()).data();
    check('a declined partner cancels the match and the first card is paid back',
      t3Doc.status === 'cancelled' && asked.refunded.includes('pi_first'), [t3Doc.status, asked.refunded]);
    const t3Kept = (await db.collection('ledger').where('tournamentId', '==', t3).get()).docs.map((d) => d.data()).filter((r) => r.fromUserId === 'ai1' || r.fromUserId === 'ai2');
    check('and the declined team never reaches the ledger', t3Kept.length === 0, t3Kept);

    // Free teams: picking a partner by name asks them first.
    const t4 = (await freeGame('ai1', { templateId: 'freeTwoVTwo', placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, payoutShape: 'winnerTakeAll' })).tournamentId;
    const ask = await call(fns.enterTournament, 'ai1', { tournamentId: t4, partnerId: 'ai2' });
    check('a picked partner is asked, not entered', !!ask.invited && (await inField(t4)) === 0);
    check('nobody else can take that invite', await refused(call(fns.acceptPartnerInvite, 'ai3', { inviteId: ask.invited })));
    await call(fns.acceptPartnerInvite, 'ai2', { inviteId: ask.invited });
    check('accepting enters both', (await inField(t4)) === 1);

    check('strokes come from one rounded gap: +1.4 and 24.3 is 26',
      matchHandicaps([{ id: 'a', combinedIndex: -1.4 }, { id: 'b', combinedIndex: 24.3 }], null, 'full').b === 26);
    await db.doc('eventTemplates/nineUp').set({
      marketId: 'kc', name: 'Nine for 15.1 and Up', formatId: 'nineScratch', fieldSize: 4, indexRange: [15.1, 54], entryFeeMinCents: 2000,
      entryFeeMaxCents: 10000, allowedPayoutShapes: ['winnerTakeAll'], adminFeePercent: 6, active: true,
    });
    await db.doc('formats/nineScratch').set({
      id: 'nineScratch', name: 'Nine', teamSize: 1, scoring: 'strokePlay', handicapAllowance: null, advancement: 'singleRound', holes: 9, eligibleForMoney: true,
    });
    const band = { templateId: 'nineUp', placeId: 'swopeTest', entryFeeCents: 2000, payoutShape: 'winnerTakeAll' };
    const tooGood = await deny(call(fns.createInstantEvent, 'ai1', { ...band, startsAt: ownDay() }));
    check('a 5 cannot start a game for 15.1 and up', /15\.1 and up/.test(tooGood), tooGood);
    const bandT = (await db.doc(`tournaments/${(await call(fns.createInstantEvent, 'ai5', { ...band, startsAt: ownDay() })).tournamentId}`).get()).data();
    check('a game that gives no strokes says so', bandT.strokes === 'none' && bandT.eligibility.requiresGhinVerified, bandT.strokes);
  }

  // ================= FLOW AJ: more games, side pots and private clubs ========
  {
    console.log('\nFLOW AJ: bigger skins games, side pots, new games and private clubs');
    const deny = (p) => p.then(() => '', (e) => e.message);
    const { settleHoleGame, payPots } = require(path + '/lib/engine/holegames.js');
    const flat = (n = 4) => Array(18).fill(n);
    const card = (entryId, holes, courseHandicap = null) => ({ entryId, holes, courseHandicap });
    const pays = (pool, s) => Object.fromEntries(payPots(pool, s.pots));
    const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

    // Nassau: a wins the front by one, b the back by two, so b also wins the 18.
    const na = flat(), nb = flat(); na[0] = 3; nb[9] = 3; nb[10] = 3;
    const n1 = pays(4000, settleHoleGame('nassau', [card('a', na), card('b', nb)], null, 18));
    check('Nassau pays three bets', sum(n1) === 4000 && n1.b > n1.a && n1.a >= 1300 && n1.a <= 1400, n1);
    const n2 = pays(4000, settleHoleGame('nassau', [card('a', flat()), card('b', flat())], null, 18));
    check('a Nassau tied three ways gives both their money back', n2.a === 2000 && n2.b === 2000, n2);
    // Split Sixes: outright 4-2-0, tied first 3-3-0, tied second 4-1-1, all tied 2-2-2.
    const six = (a, b, c) => { const s = settleHoleGame('sixes', [card('a', [a]), card('b', [b]), card('c', [c])], null, 1).score; return ['a', 'b', 'c'].map((x) => s.get(x)).join(); };
    check('Split Sixes shares six points on every kind of hole', [six(3, 4, 5), six(3, 3, 5), six(3, 4, 4), six(4, 4, 4), six(3, 4, 0)].join('|') === '4,2,0|3,3,0|4,1,1|2,2,2|4,2,0',
      [six(3, 4, 5), six(3, 3, 5), six(3, 4, 4), six(4, 4, 4), six(3, 4, 0)]);
    // Throw Out Three: a's three 9s don't count, c has four holes missing.
    const da = flat(); da[2] = da[7] = da[12] = 9; const dc = flat(3); dc[0] = dc[1] = dc[2] = dc[3] = 0;
    const d1 = settleHoleGame('dropThree', [card('a', da), card('b', flat(5)), card('c', dc)], null, 18);
    check('Throw Out Three drops the three worst, and four missing is out', d1.score.get('a') === 60 && !d1.score.has('c') && d1.ladder[0].join() === 'a', [...d1.score]);
    // Side pots: skins 50%, low round 25%, closest 25%. An unwon one goes to the others.
    const sa = flat(); sa[0] = 3; const sb = flat(); sb[1] = 0;
    const both = { lowRound: true, closestHole: 7 };
    const p1 = pays(16000, settleHoleGame('skins', [card('a', sa), card('b', sb), card('c', flat())], null, 18, both, 'c'));
    check('side pots pay on top of skins', p1.a === 12000 && p1.c === 4000 && !p1.b, p1);
    const p2 = pays(16000, settleHoleGame('skins', [card('a', flat()), card('b', flat())], null, 18, { lowRound: false, closestHole: 7 }, 'b'));
    check('no skins won: the side pot winner gets it all', p2.b === 16000 && sum(p2) === 16000, p2);
    check('nothing won at all pays nothing', payPots(6000, settleHoleGame('skins', [card('a', flat()), card('b', flat())], null, 18, { lowRound: false, closestHole: 7 }, null).pots).size === 0);
    let off = 0;
    for (let i = 0; i < 400; i++) {
      const n = 2 + (i % 15), pool = n * [2000, 5000, 10000, 20000][i % 4];
      const cards = Array.from({ length: n }, (_, k) => card(`e${k}`, Array.from({ length: 18 }, () => 3 + Math.floor(Math.random() * 4)), (k * 5) % 30));
      for (const g of ['skins', 'nassau', 'sixes', 'dropThree']) {
        const s = settleHoleGame(g, g === 'nassau' ? cards.slice(0, 2) : g === 'sixes' ? cards.slice(0, 3) : cards, null, 18, g === 'skins' ? both : null, 'e1');
        if (sum(pays(pool, s)) !== pool) off++;
      }
    }
    check('1,600 random games each pay out exactly what went in', off === 0, off);

    // The real thing, start to finish.
    const fmt = (id, scoring, over) => db.doc(`formats/${id}`).set({
      id, name: id, teamSize: 1, scoring, handicapAllowance: null, advancement: 'singleRound', holes: 18, groupSize: 4, flightBy: 'individualIndex', requiresWitness: true, eligibleForMoney: true, ...over,
    });
    const tplt = (id, over) => db.doc(`eventTemplates/${id}`).set({
      marketId: 'kc', name: id, formatId: id, entryFeeMinCents: 0, entryFeeMaxCents: 20000, allowedPayoutShapes: ['game'], adminFeePercent: 6, netCapable: true, netAllowancePercent: 0.9, active: true, ...over,
    });
    await fmt('nassau', 'nassau', { groupSize: 2, players: 2 }); await tplt('nassau', { fieldSize: 2 });
    await fmt('splitSixes', 'sixes', { groupSize: 3, players: 3 }); await tplt('splitSixes', { fieldSize: 3 });
    await tplt('bigSkins', { formatId: 'skins', fieldSize: 4, fieldSizeMin: 3, sizes: [4, 8, 12, 16], allowedPayoutShapes: ['skins'] });
    const crew = Array.from({ length: 9 }, (_, i) => `aj${i + 1}`);
    for (const [i, u] of crew.entries()) await makeUser(u, `Player ${i + 1}`, i);
    const start = (over) => ({ placeId: 'swopeTest', startsAt: ownDay(), entryFeeCents: 0, strokes: 'none', ...over });
    const skinsAsk = { templateId: 'bigSkins', payoutShape: 'skins' };
    check('a size that is not on the list is refused', /how many can play/.test(await deny(freeGame('aj1', start({ ...skinsAsk, players: 10 })))));
    check('side pots are only for skins', /Side pots/.test(await deny(freeGame('aj1', start({ templateId: 'nassau', payoutShape: 'game', sidePots: { lowRound: true, closestHole: null } })))));
    check('closest to the pin needs a real hole', /Pick the hole/.test(await deny(freeGame('aj1', start({ ...skinsAsk, sidePots: { lowRound: false, closestHole: 19 } })))));

    /** Enter everyone, close it and mark the $20 stakes paid by hand, since Stripe is off. */
    const lock = async (id, who) => {
      const e = {};
      for (const u of who) e[u] = (await call(fns.enterTournament, u, { tournamentId: id })).entryId;
      await call(fns.closeRegistration, 'org1', { tournamentId: id });
      await db.doc(`tournaments/${id}`).update({ startsAt: HOUR_AGO(), entryFeeCents: 2000 });
      for (const x of Object.values(e)) await db.doc(`entries/${x}`).update({ paymentStatus: 'captured', paymentIntentId: 'pi' });
      const groups = (await db.collection('scoreGroups').where('tournamentId', '==', id).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
      return { e, groups, userOf: (entry) => Object.keys(e).find((u) => e[u] === entry) };
    };
    const score = async (g, low) => {
      for (let h = 1; h <= 18; h++) await call(fns.saveStrokeHole, g.scorekeeperUid, { groupId: g.id, hole: h, scores: Object.fromEntries(g.entryIds.map((x) => [x, low(x, h)])) });
    };
    const confirmAll = async (id, game) => {
      for (const g of game.groups) for (const x of g.entryIds) {
        const u = game.userOf(x);
        await call(fns.confirmRoundScore, u === g.scorekeeperUid ? game.userOf(g.entryIds.find((y) => y !== x)) : u, { scorecardId: `${id}_${x}_1` });
      }
      const rows = (await db.collection('ledger').where('tournamentId', '==', id).get()).docs.map((d) => d.data()).filter((r) => r.type === 'payout');
      const won = {}; rows.forEach((r) => { won[r.toUserId] = (won[r.toUserId] ?? 0) + r.amountCents; });
      return { won, rows, status: (await db.doc(`tournaments/${id}`).get()).data().status };
    };

    // Eight can play, five turn up: groups of three and two, one pot.
    const big = (await freeGame('aj1', start({ ...skinsAsk, players: 8, sidePots: both }))).tournamentId;
    const bigDoc = (await db.doc(`tournaments/${big}`).get()).data();
    check('an eight-player skins game runs with five', bigDoc.maxEntries === 8 && bigDoc.minEntries === 5, [bigDoc.maxEntries, bigDoc.minEntries]);
    const five = crew.slice(0, 5);
    const bg = await lock(big, five);
    check('five players go out as three and two', bg.groups.map((g) => g.entryIds.length).sort().join() === '2,3', bg.groups.map((g) => g.entryIds.length));
    // aj1 birdies 1. aj5, in the other group, birdies 2 and 3 but doubles the last three.
    const low = (x, h) => (x === bg.e.aj1 && h === 1 ? 3 : x === bg.e.aj5 && (h === 2 || h === 3) ? 3 : x === bg.e.aj5 && h >= 16 ? 6 : 4);
    const [g0, g1] = bg.groups;
    await score(g0, low);
    check('only a scorekeeper sets closest to the pin', /scorekeeper/.test(await deny(call(fns.setClosest, five.find((u) => !bg.groups.some((g) => g.scorekeeperUid === u)), { tournamentId: big, entryId: bg.e.aj2 }))));
    await call(fns.finalizeGroup, g0.scorekeeperUid, { groupId: g0.id });
    await score(g1, low);
    check('the last group has to say who was closest', /closest to the pin on hole 7/.test(await deny(call(fns.finalizeGroup, g1.scorekeeperUid, { groupId: g1.id }))));
    check('and it has to be someone playing', /someone in this game/.test(await deny(call(fns.setClosest, g1.scorekeeperUid, { tournamentId: big, entryId: 'nobody' }))));
    await call(fns.setClosest, g1.scorekeeperUid, { tournamentId: big, entryId: bg.e.aj2 });
    await call(fns.finalizeGroup, g1.scorekeeperUid, { groupId: g1.id });
    check('nobody can change it once the cards are in', !!(await deny(call(fns.setClosest, g1.scorekeeperUid, { tournamentId: big, entryId: bg.e.aj3 }))));
    const bd = await confirmAll(big, bg);
    // $100: $50 over three skins, $25 low round to aj1 (71), $25 closest to aj2.
    check('one pot across both groups: skins, low round and closest', bd.status === 'complete' && bd.won.aj2 === 2500 && bd.won.aj1 + bd.won.aj5 === 7500 && bd.won.aj5 >= 3300 && bd.won.aj5 <= 3400, bd.won);
    check('winning two pots is one payout, not two', bd.rows.length === 3 && sum(bd.won) === 10000, bd.rows.length);
    const rec = async (id, u) => (await db.doc(`playerResults/${id}_${u}`).get()).data();
    check('the record says what they won', (await rec(big, 'aj1')).label === '1 skin, low round' && (await rec(big, 'aj2')).outcome === 'won', (await rec(big, 'aj1')).label);

    const nas = (await freeGame('aj1', start({ templateId: 'nassau', payoutShape: 'game' }))).tournamentId;
    const ng = await lock(nas, ['aj1', 'aj2']);
    await score(ng.groups[0], (x, h) => (x === ng.e.aj1 && h === 1 ? 3 : 4));
    await call(fns.finalizeGroup, ng.groups[0].scorekeeperUid, { groupId: ng.groups[0].id });
    const nd = await confirmAll(nas, ng);
    check('Nassau: front and total won, back nine pushed', nd.status === 'complete' && sum(nd.won) === 4000 && nd.won.aj2 >= 600 && nd.won.aj2 <= 700 && (await rec(nas, 'aj1')).label === 'Nassau, won 2 of 3 bets', nd.won);

    const sx = (await freeGame('aj1', start({ templateId: 'splitSixes', payoutShape: 'game', strokes: 'full' }))).tournamentId;
    check('a free game never has strokes, even when asked', (await db.doc(`tournaments/${sx}`).get()).data().strokes === 'none');
    await giveStrokes(sx);
    const sg = await lock(sx, ['aj1', 'aj2', 'aj9']);
    await score(sg.groups[0], () => 4);
    await call(fns.finalizeGroup, sg.groups[0].scorekeeperUid, { groupId: sg.groups[0].id });
    const sd = await confirmAll(sx, sg);
    check('Split Sixes with strokes: the higher handicap wins when everyone makes 4', sd.status === 'complete' && sd.won.aj9 === 6000 && /^1st of 3, /.test((await rec(sx, 'aj9')).label), [sd.won, (await rec(sx, 'aj9')).label]);

    // Private clubs.
    await db.doc('courses/clubTest').set({ placeId: 'clubTest', marketId: 'kc', name: 'Club Test', address: '', location: null, tier: 'listed', accessType: 'private', holeHandicapOrder: null, holePars: null, teeSets: null, roundCount: 0 });
    const atClub = (over) => start({ ...skinsAsk, placeId: 'clubTest', ...over });
    const member = { isMember: true, guestFeeCents: 8500 };
    check('a game at a private club needs a member', /member has to host/.test(await deny(freeGame('aj1', atClub({})))));
    check('and stays to one group', /one group/.test(await deny(freeGame('aj1', atClub({ players: 8, hosting: member })))));
    const club = (await freeGame('aj1', atClub({ hosting: member }))).tournamentId;
    check('the host gets in without asking', !!(await call(fns.enterTournament, 'aj1', { tournamentId: club })).entryId);
    check('a guest has to ask first', /Ask to join/.test(await deny(call(fns.enterTournament, 'aj2', { tournamentId: club }))));
    await call(fns.askToJoin, 'aj2', { scope: 'event', id: club });
    check('waiting is not a yes', /Ask to join/.test(await deny(call(fns.enterTournament, 'aj2', { tournamentId: club }))));
    check('only the host answers', /Only the host/.test(await deny(call(fns.answerJoinRequest, 'aj2', { requestId: `event_${club}_aj2`, accept: true }))));
    await call(fns.answerJoinRequest, 'aj1', { requestId: `event_${club}_aj2`, accept: true });
    check('a yes lets them enter', !!(await call(fns.enterTournament, 'aj2', { tournamentId: club })).entryId);
    await call(fns.askToJoin, 'aj3', { scope: 'event', id: club });
    await call(fns.answerJoinRequest, 'aj1', { requestId: `event_${club}_aj3`, accept: false });
    await call(fns.askToJoin, 'aj3', { scope: 'event', id: club });
    check('a no stays a no', (await db.doc(`joinRequests/event_${club}_aj3`).get()).data().status === 'declined' && /Ask to join/.test(await deny(call(fns.enterTournament, 'aj3', { tournamentId: club }))));
    check('a public course never needs a host', (await db.doc(`tournaments/${big}`).get()).data().hosting === null);

    const hosting = { isMemberHosted: true, hostMustApprove: true, guestFeeCents: null };
    await post('aj_club', 'aj1', { hosting, course: { mode: 'specific', placeId: 'clubTest', preferredPlaceIds: null }, slotsTotal: 2 });
    check('nor can you walk into a member’s round', /Ask to join/.test(await deny(call(fns.joinRound, 'aj4', { postId: 'aj_club' }))));
    await call(fns.askToJoin, 'aj4', { scope: 'post', id: 'aj_club' });
    await call(fns.askToJoin, 'aj5', { scope: 'post', id: 'aj_club' });
    check('the host hears who is asking', (await inbox('aj1', /Player 5 wants to join/)) === 1);
    await call(fns.answerJoinRequest, 'aj1', { requestId: 'post_aj_club_aj4', accept: true });
    const clubPost = (await db.doc('roundPosts/aj_club').get()).data();
    check('a yes puts them in the round', clubPost.joinedUserIds.join() === 'aj4' && clubPost.status === 'full');
    check('the host cannot say yes to more than fit', /full/.test(await deny(call(fns.answerJoinRequest, 'aj1', { requestId: 'post_aj_club_aj5', accept: true }))));
    await post('aj_pub', 'aj1');
    check('an open round cannot be moved to a private club', /private club/.test(await deny(call(fns.editRound, 'aj1', { postId: 'aj_pub', placeId: 'clubTest' }))));
    await db.doc('roundPosts/aj_club').update({ status: 'completed' });
    check('a guest cannot re-run a round at the club', /only the member/.test(await deny(call(fns.rerunPost, 'aj4', { postId: 'aj_club' }))));
  }

  // ================= FLOW AK: tees, handicap ranges and no-shows =============
  {
    console.log('\nFLOW AK: evening out a match with tees, free events by handicap, no-shows');
    const deny = (p) => p.then(() => '', (e) => e.message);
    const at = Timestamp.now().toMillis();
    await makeUser('ak4', 'Four', 4); await makeUser('ak10', 'Ten', 10); await makeUser('ak18', 'Eighteen', 18);
    await db.doc('courses/akTees').set({
      placeId: 'akTees', marketId: 'kc', name: 'AK Muni', address: '', location: null, tier: 'listed', accessType: 'semiPrivate',
      holeHandicapOrder: null, holePars: null, roundCount: 0, teesChecked: false, womensTees: [{ name: 'Red', yardage: 4500, rating: 67, slope: 117, par: 72 }],
      teeSets: [{ name: 'Blue', yardage: 6800, rating: 73.1, slope: 131, par: 72 }, { name: 'Red', yardage: 4500, rating: 61.5, slope: 103, par: 72 }],
    });
    const mk = async (id, over = {}, maxEntries = 2) => {
      await db.doc(`tournaments/${id}`).set({ marketId: 'kc', name: id, formatId: 'singlesMatch', status: 'inProgress', createdBy: 'org1', maxEntries, entryFeeCents: 2000, entryIds: [`${id}_a`, `${id}_b`] });
      await db.doc(`entries/${id}_a`).set({ tournamentId: id, userIds: ['ak4'], displayNames: ['Four'], combinedIndex: 4, status: 'active' });
      await db.doc(`entries/${id}_b`).set({ tournamentId: id, userIds: ['ak18'], displayNames: ['Eighteen'], combinedIndex: 18, status: 'active' });
      await db.doc(`matches/${id}`).set({
        tournamentId: id, round: 1, entryIds: [`${id}_a`, `${id}_b`], status: 'scheduled', eventStrokes: 'full',
        scheduling: { placeId: 'akTees', agreedTime: Timestamp.fromMillis(at + 3600000), availabilityLog: [] }, result: { holes: [], winnerEntryId: null, margin: null }, ...over,
      });
    };
    await mk('akm');
    const rules = { strokes: 'full', gimmes: 'none', lie: 'down', tees: '' };
    const picks = { akm_a: { name: 'Blue' }, akm_b: { name: 'Red' } };
    const propose = (over = {}, id = 'akm') => call(fns.proposeMatchRules, 'ak4', { matchId: id, ...rules, teePicks: picks, ...over });
    check('ratings nobody checked cannot decide strokes', /haven’t been checked/.test(await deny(propose())));
    await db.doc('courses/akTees').update({ teesChecked: true });
    check('both players need a tee', /both players/.test(await deny(propose({ teePicks: { akm_a: { name: 'Blue' } } }))));
    await propose();
    const m = (await db.doc('matches/akm').get()).data();
    const { matchHandicaps, teesInPlay } = require(path + '/lib/matchrules.js');
    const sides = [{ id: 'akm_a', combinedIndex: 4 }, { id: 'akm_b', combinedIndex: 18 }];
    const hcp = (rule, t) => { const h = matchHandicaps(sides, null, rule, t); return h.akm_b - h.akm_a; };
    // 4 x 131/113 + 73.1 = 77.74 against 18 x 103/113 + 61.5 = 77.91.
    check('a 4 on the blues and an 18 on the reds come out even', hcp('full', teesInPlay(m)) === 0, hcp('full', teesInPlay(m)));
    check('from the same tees it is 14 strokes', hcp('full', null) === 14);
    check('a women’s rating is its own tee', (await propose({ teePicks: { ...picks, akm_b: { name: 'Red', women: true } } })) && (await db.doc('matches/akm').get()).data().rules.teePicks.byEntry.akm_b.rating === 67);
    await propose();
    await db.doc('matches/akm').update({ 'scheduling.placeId': 'swopeTest' });
    check('a match that moves courses goes back to the same tees', teesInPlay((await db.doc('matches/akm').get()).data()) === null);
    await mk('akb', {}, 8);
    check('a bracket cannot trade tees', /one on one/.test(await deny(propose({ teePicks: { akb_a: { name: 'Blue' }, akb_b: { name: 'Red' } } }, 'akb'))));

    // Free events: no strokes, and a range that covers both partners.
    const free = (over = {}) => call(fns.createTournament, 'org1', { ...freeEvent, ...over });
    check('a free event cannot pay a net prize', /without strokes/.test(await deny(free({ divisionMode: 'both' }))));
    check('a range has to run low to high', /below the highest/.test(await deny(free({ eligibility: { indexRange: [20, 10] } }))));
    await db.doc('formats/twoManScramble').set({ id: 'twoManScramble', name: '2-Man Scramble', teamSize: 2, scoring: 'scramble', handicapAllowance: { type: 'scramble2', low: 0.35, high: 0.15 }, advancement: 'none', holes: 18, groupSize: 4, requiresWitness: true, eligibleForMoney: true });
    const ten = (await free({ formatId: 'twoManScramble', eligibility: { indexRange: [10, 54] } })).tournamentId;
    check('a free event is played without strokes', (await db.doc(`tournaments/${ten}`).get()).data().strokes === 'none');
    await call(fns.publishTournament, 'org1', { tournamentId: ten });
    check('a 4 cannot enter a 10 and up event', /10\.0 and up/.test(await deny(call(fns.enterTournament, 'ak4', { tournamentId: ten, partnerId: 'ak18' }))));
    check('nor come in as the partner', /Four can’t enter yet.*10\.0 and up/.test(await deny(call(fns.enterTournament, 'ak18', { tournamentId: ten, partnerId: 'ak4' }))));
    await db.doc('users/ak4').update({ 'handicap.index': null });
    check('nor with a blank handicap', /10\.0 and up/.test(await deny(call(fns.enterTournament, 'ak4', { tournamentId: ten, partnerId: 'ak18' }))));
    await db.doc('users/ak4').update({ 'handicap.index': 4 });
    check('a 10 and an 18 get in', (await deny(call(fns.enterTournament, 'ak10', { tournamentId: ten, partnerId: 'ak18' }))) === '');

    // A no-show in a match.
    await mk('akn');
    check('nobody is a no-show before the tee time', !!(await deny(call(fns.reportNoShow, 'ak4', { matchId: 'akn' }))));
    await db.doc('matches/akn').update({ 'scheduling.agreedTime': Timestamp.fromMillis(at - 3600000) });
    await call(fns.reportNoShow, 'ak4', { matchId: 'akn' });
    const n = (await db.doc('matches/akn').get()).data();
    check('the other player gets a day to answer', n.status === 'awaitingConfirmation' && n.result.winnerEntryId === 'akn_a' && !!n.result.noShow);
  }

  // ================= A bracket with a set tee time each week =================
  {
    console.log('\nWeekly tee times');
    const { enforceSchedulingDeadlines } = require(path + '/lib/scheduled.js');
    const H = 3600000, D = 24 * H;
    const said = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    for (const [u, i] of [['wk1', 3], ['wk2', 6], ['wk3', 9], ['wk4', 12]]) await makeUser(u, `Weekly ${i}`, i);
    const make = (over = {}) => call(fns.createTournament, 'org1', {
      formatId: 'singlesMatch', name: 'Saturday Cup', description: '', entryFeeCents: 0, adminFeePercent: 0, payoutTable: [],
      divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse', minEntries: 4, maxEntries: 4,
      registrationOpens: Date.now() - 1000, registrationCloses: Date.now() + H, structure: 'bracket', roundDeadlineDays: 7, firstRoundAt: tee(6), ...over,
    });
    check('round one needs 4 days after entries close', /4 days/.test(await said(make({ firstRoundAt: tee(2) }))));
    const { tournamentId: w } = await make();
    await call(fns.publishTournament, 'org1', { tournamentId: w });
    const e = {};
    for (const u of ['wk1', 'wk2', 'wk3', 'wk4']) e[u] = (await call(fns.enterTournament, u, { tournamentId: w })).entryId;
    await call(fns.closeRegistration, 'org1', { tournamentId: w });
    const get = async (id) => (await db.doc(`matches/${id}`).get()).data();
    const [a, b] = [`${w}_r1_m0`, `${w}_r1_m1`];
    const m = await get(a);
    check('each match starts with the set tee time', m.scheduling.defaultTime.toMillis() === tee(6) && m.scheduling.deadline.toMillis() === tee(6) - 2 * D, m.scheduling);
    check('a time after the cutoff is refused', /has to be played by/.test(await said(call(fns.submitAvailability, 'wk1', { matchId: a, dates: [tee(11)] }))));
    check('no extension on a set tee time', /set tee time/.test(await said(call(fns.useExtension, 'wk1', { matchId: a }))));
    await call(fns.submitAvailability, 'wk1', { matchId: a, dates: [tee(5)] });
    await call(fns.setAgreedTime, 'wk4', { matchId: a, agreedTime: tee(5) });
    check('one suggested time, tapped, moves the match', (await get(a)).scheduling.agreedTime.toMillis() === tee(5));
    await db.doc(`matches/${b}`).update({ 'scheduling.deadline': HOUR_AGO() });
    await enforceSchedulingDeadlines(Date.now());
    const quiet = await get(b);
    check('nobody answers: the set time stands and nobody forfeits', quiet.status === 'scheduled' && quiet.scheduling.agreedTime.toMillis() === tee(6), quiet);
    for (const [id, u, v] of [[a, 'wk1', 'wk4'], [b, 'wk2', 'wk3']]) {
      await win(u, { matchId: id, winnerEntryId: e[u], margin: '2&1' });
      await call(fns.confirmResult, v, { matchId: id });
    }
    const fin = (await get(`${w}_r2_m0`)).scheduling;
    const gap = fin.defaultTime.toMillis() - tee(6);
    check('the final is a week later', Math.abs(gap - 7 * D) <= H, gap / D);

    const { roundSlot } = require(path + '/lib/engine/roundslots.js');
    const oct30 = Date.UTC(2027, 9, 30, 15); // Saturday 10 AM, a week before clocks go back
    check('10 AM stays 10 AM through a clock change', roundSlot(oct30, 3, oct30).defaultTime === Date.UTC(2027, 10, 13, 16));
  }

  // ================= Messages between players =================
  {
    console.log('\nMessages');
    const said = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    for (const u of ['msga', 'msgb', 'msgc', 'msgd']) await makeUser(u, `Player ${u.slice(-1).toUpperCase()}`, 10);
    // Each of them has a round posted, which is what a stranger writes about.
    const ids = ['msga', 'msgb', 'msgc', 'msgd', ...Array.from({ length: 10 }, (_, i) => `msgx${i}`)];
    for (const u of ids) await db.doc(`roundPosts/r_${u}`).set({ marketId: 'kc', createdBy: u, title: 'Saturday game', status: 'open', format: 'justGolf', timing: { mode: 'flexible', fixedTime: null, flexibleDays: ['saturday'] }, course: { mode: 'flexible', placeId: null }, booking: 'needsBooking', slotsTotal: 4, slotsFilled: 1, joinedUserIds: [], vibe: 'open', handicapPref: 'any' });
    const send = (from, to, text = 'Saturday at 9?', about = { scope: 'post', id: `r_${to}` }) => said(call(fns.sendDirectMessage, from, { to, text, about }));
    check('a stranger needs a round to write about', /once you share a round/.test(await send('msga', 'msgb', 'hey', null)));
    check('and it has to be theirs', /once you share a round/.test(await send('msga', 'msgb', 'hey', { scope: 'post', id: 'r_msgc' })));
    const thread = db.doc('threads/dm_msga_msgb');
    check('a first message goes through', (await send('msga', 'msgb')) === '');
    check('it names both players', (await thread.get()).data().names.msgb === 'Player B');
    check('a second waits for an answer', /once Player B answers/.test(await send('msga', 'msgb')));
    check('the answer goes through', (await send('msgb', 'msga', 'Yes')) === '');
    check('then either can write', (await send('msga', 'msgb')) === '' && (await send('msga', 'msgb')) === '');
    check('nothing blank, and nothing to yourself', !!(await send('msga', 'msgb', '  ')) && !!(await send('msga', 'msga')));
    await call(fns.blockUser, 'msgb', { blockedId: 'msga' });
    check('a block stops both sides', /isn’t taking messages/.test(await send('msga', 'msgb')) && /You blocked/.test(await send('msgb', 'msga')));
    await db.doc('users/msgc').update({ messagesFrom: 'played' });
    check('a stranger cannot reach someone who only hears from people they played', /isn’t taking messages/.test(await send('msga', 'msgc')));
    await db.doc('threads/sharedround').set({ memberIds: ['msga', 'msgc'], kind: 'round', title: 'x', link: '/' });
    check('someone they played with can', (await send('msga', 'msgc')) === '');
    for (let i = 0; i < 10; i++) await makeUser(`msgx${i}`, `X ${i}`, 10);
    const tries = [];
    for (let i = 0; i < 10; i++) tries.push(await send('msga', `msgx${i}`));
    check('ten new conversations a day', tries.filter((t) => t === '').length === 8 && /10 new conversations/.test(tries[9]), tries);
  }

  // ================= Finding a match before booking a tee time =================
  {
    console.log('\nA 2v2 with no tee time yet');
    const said = async (p) => { try { await p; return ''; } catch (x) { return x.message; } };
    for (const [u, i] of [['pl1', 9], ['pl2', 14], ['pl3', 11], ['pl4', 12]]) await makeUser(u, `Planner ${u.slice(-1)}`, i);
    const ref = db.doc('roundPosts/plan1');
    const base = { marketId: 'kc', createdBy: 'pl1', creatorName: 'Planner 1', creatorIndex: 9, title: null, description: null, status: 'open', format: 'scramble', timing: { mode: 'flexible', fixedTime: null, windowStart: null, windowEnd: null, flexibleDays: ['saturday'], partsOfDay: ['morning'] }, course: { mode: 'flexible', placeId: null, preferredPlaceIds: ['swopeTest', 'netCourse'] }, booking: 'needsBooking', slotsTotal: 4, slotsFilled: 2, joinedUserIds: [], hosting: null, vibe: 'open', handicapPref: 'any', wantsStakeCents: 2000, createdAt: Timestamp.now() };
    await ref.set(base);
    const post = async () => (await ref.get()).data();
    const plan = async () => ((await db.doc('roundPlans/plan1').get()).data() ?? { suggestions: [] }).suggestions;
    const at = ownDay();
    check('nobody outside the group can suggest a time', !!(await said(call(fns.suggestTeeTime, 'pl2', { postId: 'plan1', placeId: 'swopeTest', teeTime: at }))));
    check('no more friends than there are spots', !!(await said(call(fns.joinRound, 'pl2', { postId: 'plan1', bringing: 2 }))));
    await call(fns.joinRound, 'pl2', { postId: 'plan1', bringing: 1 });
    let p = await post();
    check('joining with a partner takes both spots', p.slotsFilled === 4 && p.status === 'full' && p.guests.pl2 === 1, p);
    await call(fns.leaveRound, 'pl2', { postId: 'plan1' });
    p = await post();
    check('leaving frees both', p.slotsFilled === 2 && p.status === 'open' && !p.guests?.pl2, p);
    await call(fns.joinRound, 'pl2', { postId: 'plan1', bringing: 1 });
    await call(fns.suggestTeeTime, 'pl1', { postId: 'plan1', placeId: 'swopeTest', teeTime: at });
    let s1 = (await plan())[0];
    check('the one who suggests is already a yes', s1.okBy.length === 1 && s1.okBy[0] === 'pl1');
    check('it is not settled until the other side agrees', (await post()).timing.fixedTime === null);
    check('it cannot be booked before that', !!(await said(call(fns.markRoundBooked, 'pl2', { postId: 'plan1' }))));
    await call(fns.answerTeeTime, 'pl2', { postId: 'plan1', suggestionId: s1.id, answer: 'yes' });
    p = await post();
    check('everyone says yes and the course and time are set', p.timing.mode === 'fixed' && p.timing.fixedTime.toMillis() === at && p.course.placeId === 'swopeTest' && p.booking === 'needsBooking', p);
    check('the suggestions are cleared', (await plan()).length === 0);
    check('the other side is told', (await db.collection('notifications').where('userId', '==', 'pl1').get()).size > 0);
    await call(fns.markRoundBooked, 'pl2', { postId: 'plan1' });
    p = await post();
    check('either side can say it is booked', p.booking === 'booked' && p.bookedBy === 'pl2');
    check('no changes once it is booked', !!(await said(call(fns.suggestTeeTime, 'pl1', { postId: 'plan1', placeId: 'swopeTest', teeTime: at + 86400000 }))));

    const duel = db.doc('roundPosts/plan2');
    await duel.set({ ...base, format: 'singlesMatch', slotsTotal: 2, slotsFilled: 1 });
    await call(fns.joinRound, 'pl3', { postId: 'plan2' });
    await call(fns.suggestTeeTime, 'pl3', { postId: 'plan2', placeId: 'swopeTest', teeTime: at, give: 30 });
    const s2 = (await db.doc('roundPlans/plan2').get()).data().suggestions[0];
    await call(fns.answerTeeTime, 'pl1', { postId: 'plan2', suggestionId: s2.id, answer: 'yes' });
    const game = { templateId: 'headsUp', placeId: 'swopeTest', startsAt: at, entryFeeCents: 2000, payoutShape: 'winnerTakeAll', roundPostId: 'plan2' };
    check('the game waits for a booked tee time', /Book the tee time first/.test(await said(call(fns.createInstantEvent, 'pl1', game))));
    const min = 60000;
    check('the exact time has to be near what they agreed', /You agreed on/.test(await said(call(fns.markRoundBooked, 'pl1', { postId: 'plan2', teeTime: at + 31 * min }))));
    check('only a picture can be the confirmation', !!(await said(call(fns.markRoundBooked, 'pl1', { postId: 'plan2', teeTime: at + 7 * min, photo: 'data:text/html;base64,AAAA' }))));
    await call(fns.markRoundBooked, 'pl1', { postId: 'plan2', teeTime: at + 7 * min, photo: 'data:image/jpeg;base64,AAAA' });
    const now = (await duel.get()).data();
    check('booking puts the exact time on the round', now.timing.fixedTime.toMillis() === at + 7 * min && now.timing.giveMinutes === null && (await db.doc('bookingPhotos/plan2').get()).exists);
    game.startsAt = at + 7 * min;
    const outsider = await said(call(fns.createInstantEvent, 'pl4', game));
    check('someone outside the round cannot start its game', !!outsider, outsider);
    const started = await said(call(fns.createInstantEvent, 'pl1', game).then((r) => duel.get().then((d) => { if (d.data().gameId !== r.tournamentId) throw new Error('not linked'); })));
    check('the round links to its game', started === '', started);
  }

  // ================= Handicap groups =================
  {
    console.log('\nHandicap groups in a free event');
    const at = ownDay();
    const D = 86400000;
    const groups = [[-10, 9.9], [10, 18.9], [19, 54]];
    const make = (over = {}) => call(fns.createTournament, 'org1', { formatId: 'grossFoursome', name: 'Group Day', description: '', entryFeeCents: 0, adminFeePercent: 0, payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'sponsoredPrizes', minEntries: 2, maxEntries: 12, registrationOpens: Date.now() - 1000, registrationCloses: at - D, structure: 'singleRound', roundDeadlineDays: 1, startsAt: at, hostPurse: [10000], handicapGroups: groups, ...over });
    check('a gap between groups is refused', await refused(make({ handicapGroups: [[-10, 9.9], [12, 54]] })));
    check('groups are for free events', await refused(make({ entryFeeCents: 2000, hostPurse: undefined })));
    check('a bracket cannot hold them', await refused(make({ formatId: 'singlesMatch', structure: 'bracket' })));
    const id = (await make()).tournamentId;
    await call(fns.publishTournament, 'org1', { tournamentId: id });
    const field = {
      hg1: [3, 74], hg2: [8, 80], hg7: [6, 79], hg8: [9, 82],
      hg3: [12, 85], hg4: [18, 90], hg9: [14, 88], hg10: [16, 89],
      hg5: [22, 96], hg6: [30, 104], hg11: [25, 99], hg12: [27, 101],
    };
    const ent = {};
    for (const [u, [i]] of Object.entries(field)) { await makeUser(u, `Group ${u}`, i); ent[u] = (await call(fns.enterTournament, u, { tournamentId: id })).entryId; }
    await call(fns.closeRegistration, 'org1', { tournamentId: id });
    const flight = async (u) => (await db.doc(`entries/${ent[u]}`).get()).data().flight;
    check('everyone lands in their group', (await flight('hg1')) === '9.9 and under' && (await flight('hg3')) === '10.0 to 18.9' && (await flight('hg6')) === '19.0 and up', [await flight('hg1'), await flight('hg3'), await flight('hg6')]);
    const cards = await db.collection('scorecards').where('tournamentId', '==', id).get();
    for (const c of cards.docs) await c.ref.update({ gross: field[c.data().userId ?? Object.keys(ent).find((u) => ent[u] === c.data().entryId)][1], status: 'complete' });
    await maybeCompleteTournament(id);
    const won = (await db.collection('awards').where('tournamentId', '==', id).where('placement', '==', 'champion').get()).docs.map((d) => d.data());
    check('each group has its own winner', won.map((w) => w.userId).sort().join() === 'hg1,hg3,hg5', won.map((w) => [w.userId, w.placement, w.flight]));
    check('and each winner gets the full prize', won.every((w) => w.amountCents === 10000), won.map((w) => w.amountCents));
  }

  // ================= Holding a spot for a friend =================
  {
    console.log('\nHolding a spot for a friend');
    const said = async (p) => { try { await p; return ''; } catch (x) { return x.message; } };
    const { groupFriends, mergeSmallGroups } = require(path + '/lib/lib/holds.js');
    const { holdSweep } = require(path + '/lib/holds.js');
    const at = Date.now() + 12 * 86400000;
    const make = async (over = {}) => {
      const { tournamentId } = await call(fns.createTournament, 'org1', { formatId: 'grossFoursome', name: 'Bring A Friend', description: '', entryFeeCents: 0, adminFeePercent: 0, payoutTable: [], divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'sponsoredPrizes', minEntries: 2, maxEntries: 4, registrationOpens: Date.now() - 1000, registrationCloses: at - 86400000, structure: 'singleRound', roundDeadlineDays: 1, startsAt: at, hostPurse: [10000], hostNote: ' I am a regular golfer. ', ...over });
      await call(fns.publishTournament, 'org1', { tournamentId });
      return tournamentId;
    };
    for (let i = 1; i <= 8; i++) await makeUser(`hf${i}`, `Holder ${i}`, 4 + i * 2);
    const id = await make();
    const ref = db.doc(`tournaments/${id}`);
    const ev = async () => (await ref.get()).data();
    const enter = (u, inviteId) => call(fns.enterTournament, u, { tournamentId: id, ...(inviteId ? { inviteId } : {}) });
    check('the host\'s own words are kept with the event', (await ev()).hostNote === 'I am a regular golfer.');
    check('you have to be in to hold a spot', /Enter first/.test(await said(call(fns.holdSpot, 'hf1', { tournamentId: id }))));
    await enter('hf1');
    const h = await call(fns.holdSpot, 'hf1', { tournamentId: id });
    check('a hold lasts two days at most', h.until > Date.now() + 47 * 3600000 && h.until <= Date.now() + 48 * 3600000);
    check('asking again gives the same link', (await call(fns.holdSpot, 'hf1', { tournamentId: id })).inviteId === h.inviteId && (await ev()).holds.length === 1);
    await enter('hf2');
    check('only a quarter of the field can be held', /Too many spots/.test(await said(call(fns.holdSpot, 'hf2', { tournamentId: id }))));
    await enter('hf3');
    check('nobody else gets the held spot', /being held/.test(await said(enter('hf4'))));
    check('not even with a made-up link', /being held/.test(await said(enter('hf4', 'nope'))));
    await call(fns.joinWaitlist, 'hf5', { tournamentId: id });
    await db.doc('blocks/hf6_hf1').set({ blockerId: 'hf6', blockedId: 'hf1' });
    check('nor someone they blocked', /being held/.test(await said(enter('hf6', h.inviteId))));
    await enter('hf4', h.inviteId);
    check('the friend takes it', (await ev()).entryIds.length === 4 && (await ev()).holds[0].over === true);
    check('and one link brings in one friend', !!(await said(enter('hf7', h.inviteId))));

    const later = at + 7 * 86400000;
    const id2 = await make({ startsAt: later, registrationCloses: later - 86400000 });
    const ref2 = db.doc(`tournaments/${id2}`);
    for (const u of ['hf1', 'hf2', 'hf3']) await call(fns.enterTournament, u, { tournamentId: id2 });
    await call(fns.holdSpot, 'hf1', { tournamentId: id2 });
    await call(fns.joinWaitlist, 'hf5', { tournamentId: id2 });
    await holdSweep(Date.now());
    check('the waitlist waits while a spot is held', (await ref2.get()).data().entryIds.length === 3);
    const old = (await ref2.get()).data().holds.map((x) => ({ ...x, until: Timestamp.fromMillis(Date.now() - 1000) }));
    await ref2.update({ holds: old });
    await holdSweep(Date.now());
    check('a hold that runs out goes to the waitlist', (await ref2.get()).data().entryIds.length === 4 && (await ref2.get()).data().waitlist.length === 0);
    check('and cannot be taken out again', /already held/.test(await said(call(fns.holdSpot, 'hf1', { tournamentId: id2 }))));

    const g = (n) => ({ id: `e${n}`, userIds: [`u${n}`] });
    const together = groupFriends([[1, 2, 3, 4].map(g), [5, 6, 7, 8].map(g)], [['u1', 'u8'], ['u5', 'u6']]);
    check('friends land in the same group and sizes hold', together.every((x) => x.length === 4) && together.some((x) => ['u1', 'u8'].every((u) => x.some((e) => e.userIds[0] === u))) && together.some((x) => ['u5', 'u6'].every((u) => x.some((e) => e.userIds[0] === u))), together.map((x) => x.map((e) => e.id)));
    const three = [{ min: -10, max: 9.9 }, { min: 10, max: 18.9 }, { min: 19, max: 54 }];
    const merged = mergeSmallGroups(three, [5, 11, 12, 13, 14, 20, 21, 22, 23]);
    check('one low handicap alone plays with the next group', merged.length === 2 && merged[0].min === -10 && merged[0].max === 18.9, merged);
    check('a short high group joins the one below', JSON.stringify(mergeSmallGroups(three, [1, 2, 3, 4, 11, 12, 13, 14, 25]).map((x) => x.max)) === '[9.9,54]');
    check('a tiny field is one group', mergeSmallGroups(three, [5, 12, 30]).length === 1);
  }

  // ================= A match that can't be finished =================
  {
    console.log('\nStopping a match');
    const past = Timestamp.fromMillis(Date.now() - 3 * 3600000);
    const setUp = async (id, maxEntries) => {
      await db.doc(`tournaments/${id}`).set({ marketId: 'kc', name: 'Rainy Day', formatId: 'singlesMatch', entryFeeCents: 0, adminFeePercent: 0, maxEntries, entryIds: [`${id}a`, `${id}b`], status: 'inProgress' });
      for (const [s, u] of [['a', 'hf1'], ['b', 'hf2']]) await db.doc(`entries/${id}${s}`).set({ tournamentId: id, userIds: [u], captainId: u, displayNames: [u], status: 'active', paymentStatus: 'captured' });
      await db.doc(`matches/${id}_m`).set({ tournamentId: id, round: 1, entryIds: [`${id}a`, `${id}b`], status: 'scheduled', scheduling: { agreedTime: past, availabilityLog: [] }, result: { holes: [{ hole: 1, scores: {}, winnerEntryId: `${id}a` }] } });
      return async () => (await db.doc(`matches/${id}_m`).get()).data();
    };
    const one = await setUp('stop1', 2);
    const stop = (u, id, answer) => call(fns.stopMatch, u, { matchId: `${id}_m`, answer });
    check('an outsider cannot stop it', await refused(stop('hf3', 'stop1')));
    await stop('hf1', 'stop1');
    check('one side alone cannot call it off', (await one()).status === 'scheduled' && (await refused(stop('hf1', 'stop1', 'yes'))));
    await stop('hf2', 'stop1', 'no');
    check('a no keeps it going', (await one()).status === 'scheduled' && (await one()).stopAskedBy === null);
    await stop('hf1', 'stop1');
    await stop('hf2', 'stop1', 'yes');
    check('both agreeing calls a single match off', (await one()).status === 'voided');
    const two = await setUp('stop2', 8);
    await stop('hf1', 'stop2');
    await stop('hf2', 'stop2', 'yes');
    const m2 = await two();
    check('a bracket match picks a new day and keeps its holes', m2.status === 'scheduling' && m2.scheduling.agreedTime === null && m2.result.holes.length === 1 && m2.scheduling.deadline.toMillis() > Date.now() + 6 * 86400000, m2);
  }

  // ================= Asking golfers you know into a round =================
  {
    console.log('\nInvitations and chat updates');
    const said = async (p) => { try { await p; return ''; } catch (x) { return x.message; } };
    for (const [u, i] of [['iv1', 9], ['iv2', 25], ['iv3', 10], ['iv4', 11], ['iv5', 12]]) await makeUser(u, `Inviter ${u.slice(-1)}`, i);
    const ref = db.doc('roundPosts/inv1');
    await ref.set({ marketId: 'kc', createdBy: 'iv1', creatorName: 'Inviter 1', creatorIndex: 9, title: null, description: null, status: 'open', format: 'justGolf', timing: { mode: 'fixed', fixedTime: Timestamp.fromMillis(ownDay()), windowStart: null, windowEnd: null, flexibleDays: null }, course: { mode: 'specific', placeId: 'swopeTest' }, booking: 'booked', slotsTotal: 3, slotsFilled: 1, joinedUserIds: [], hosting: null, vibe: 'open', handicapPref: 'similar', createdAt: Timestamp.now() });
    const invite = async (from, ...userIds) => (await call(fns.inviteToRound, from, { postId: 'inv1', userIds })).invited;
    check('a stranger cannot be invited', (await invite('iv1', 'iv3')) === 0);
    check('someone outside the round cannot invite', /Join the round first/.test(await said(invite('iv4', 'iv3'))));
    await db.doc('follows/iv2_iv1').set({ followerId: 'iv2', targetId: 'iv1', createdAt: Timestamp.now() });
    await db.doc('follows/iv5_iv1').set({ followerId: 'iv5', targetId: 'iv1', createdAt: Timestamp.now() });
    await db.doc('blocks/iv5_iv1').set({ blockerId: 'iv5', blockedId: 'iv1' });
    check('out of the handicap range without an invitation', /within 8/.test(await said(call(fns.joinRound, 'iv2', { postId: 'inv1' }))));
    check('a follower can be invited, someone who blocked you cannot', (await invite('iv1', 'iv2', 'iv5')) === 1);
    check('only once', (await invite('iv1', 'iv2')) === 0);
    const told = (await db.collection('notifications').where('userId', '==', 'iv2').get()).docs.map((d) => d.data());
    check('they hear who asked and where', told.some((n) => n.title === 'Inviter 1 invited you to a round' && n.link === '/post/inv1'), told);
    await call(fns.joinRound, 'iv2', { postId: 'inv1' });
    check("the host's invitation gets past the handicap range", (await ref.get()).data().joinedUserIds.includes('iv2'));
    await call(fns.leaveRound, 'iv2', { postId: 'inv1' });
    const lines = (await db.collection('threads/inv1/messages').orderBy('createdAt').get()).docs.map((d) => d.data());
    check('the chat says who was invited, joined and left', lines.map((l) => l.text).join('|') === 'Inviter 1 invited Inviter 2.|Inviter 2 joined.|Inviter 2 left.' && lines.every((l) => l.kind === 'update'), lines);
    const planLines = (await db.collection('threads/plan1/messages').orderBy('createdAt').get()).docs.map((d) => d.data().text);
    check('and when a time is suggested, agreed and booked', /suggested/.test(planLines.join()) && planLines.some((t) => t.startsWith('Everyone agreed on')) && /booked/.test(planLines.at(-1)), planLines);
  }

  console.log(`\n========== ${pass} passed, ${fail} failed ==========`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
