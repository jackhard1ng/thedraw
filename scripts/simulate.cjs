/**
 * Play every game the site offers to the end, through the real compiled Cloud
 * Functions, in every group size and with everything that goes wrong on a golf
 * course: no-shows, people who leave early, ties, disputes, cards nobody
 * finishes, declined cards and partners who never pay.
 *
 * Card payments are a stand-in that keeps books, and the clock is moved forward
 * by hand so deadlines pass in moments. Each game must end on its own (or with
 * one organizer ruling), and the money has to add up to the cent:
 *
 *   charged = paid to winners + refunded + our fee
 *
 * Run from the repo root with the Firestore emulator up and functions built:
 *   node scripts/simulate.cjs            everything, split over a few processes
 *   node scripts/simulate.cjs nassau     only scenarios with "nassau" in the name
 */
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const root = require('node:path').join(__dirname, '..');

const SHARDS = 4;
const [filter = '', shardArg] = process.argv.slice(2);
if (shardArg === undefined) {
  const runs = Array.from({ length: SHARDS }, (_, i) =>
    new Promise((done) => {
      const p = spawn(process.execPath, [__filename, filter, String(i)], { cwd: root });
      let out = '', err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => done({ out, err, code }));
    }),
  );
  Promise.all(runs).then((all) => {
    const lines = all.flatMap((r) => r.out.split('\n').filter(Boolean));
    const rows = lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).sort((a, b) => a.n - b.n);
    for (const r of rows) console.log(`  ${r.bad.length ? '✗' : '✓'} ${r.name}: ${r.end}${r.bad.length ? `\n      ${r.bad.join('\n      ')}` : ''}`);
    const crashed = all.filter((r) => r.code !== 0);
    crashed.forEach((r) => console.log(r.err.slice(-1500)));
    const bad = rows.filter((r) => r.bad.length).length;
    console.log(`\n========== ${rows.length} games played, ${rows.length - bad} settled right, ${bad} did not ==========`);
    process.exit(bad || crashed.length ? 1 : 0);
  });
} else main(Number(shardArg)).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

async function main(shard) {
  process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
  process.env.GCLOUD_PROJECT = process.env.GOOGLE_CLOUD_PROJECT = `the-draw-sim-${shard}`;
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' });

  // --- a clock that can be moved ---------------------------------------------
  const RealDate = Date;
  let ahead = 0;
  global.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(RealDate.now() + ahead); }
    static now() { return RealDate.now() + ahead; }
  };
  const HOUR = 3_600_000, DAY = 24 * HOUR;

  const lib = root + '/functions/lib';
  const admin = require(root + '/functions/node_modules/firebase-admin');
  const fns = require(lib + '/index.js');
  const stripe = require(lib + '/lib/stripe.js');
  const db = admin.firestore();
  const { Timestamp } = admin.firestore;
  console.error = () => {}; // expected declines are logged by the functions

  // --- a card processor that keeps books --------------------------------------
  const intents = new Map(), transfers = new Map(), setups = new Map(), declines = new Set();
  let seq = 0;
  const uidOf = (cus) => cus.slice(4);
  const wrong = [];
  Object.assign(stripe, {
    stripeEnabled: () => true,
    accountPayoutsEnabled: async () => true,
    ensureCustomer: async (_have, a) => `cus_${a.uid}`,
    authorizeEntryFee: async (a) => { const id = `pi_${++seq}`; intents.set(id, { uid: uidOf(a.customerId), t: a.tournamentId, amount: a.amountCents, state: 'held' }); return { id, client_secret: id }; },
    retrievePaymentIntent: async (id) => ({ status: intents.get(id)?.state === 'held' ? 'requires_capture' : 'other' }),
    createSetupIntent: async (cus) => { const id = `si_${++seq}`; setups.set(id, uidOf(cus)); return { id, client_secret: id }; },
    retrieveSetupIntent: async (id) => ({ status: 'succeeded', payment_method: `pm_${setups.get(id)}` }),
    captureIntent: async (id) => { const p = intents.get(id); if (p.state === 'taken') return p; if (p.state !== 'held') throw new Error('hold is gone'); if (declines.has(p.uid)) throw new Error('declined'); p.state = 'taken'; return p; },
    voidIntent: async (id) => { const p = intents.get(id); if (p.state === 'taken') wrong.push('voided a charge that had been taken'); p.state = 'let go'; },
    chargeSavedMethod: async (a) => { const uid = uidOf(a.customerId); if (declines.has(uid)) throw new Error('declined'); const id = `ch_${a.entryId}`; if (!intents.has(id)) intents.set(id, { uid, t: a.tournamentId, amount: a.amountCents, state: 'taken' }); return { id }; },
    refundIntent: async (id) => { const p = intents.get(id); if (p.state !== 'taken' && p.state !== 'refunded') wrong.push('refunded money that was never taken'); p.state = 'refunded'; return {}; },
    payout: async (a) => { if (!transfers.has(a.idempotencyKey)) transfers.set(a.idempotencyKey, { uid: a.toUserId, t: a.tournamentId, amount: a.amountCents }); return { id: `tr_${a.idempotencyKey}` }; },
  });

  // --- the site's own formats and games, straight from the seed ----------------
  const seed = readFileSync(root + '/scripts/seed.mjs', 'utf8');
  const literal = (from, to) => seed.slice(seed.indexOf(from), seed.indexOf(to));
  const { FORMATS, TEMPLATES } = new Function(
    `${literal('const FORMATS', 'const TEMPLATES').replace(/^.*(await|console).*$/gm, '')}
     ${literal('const TEMPLATES', 'for (const t of TEMPLATES)')}
     return { FORMATS, TEMPLATES };`,
  )();
  for (const f of FORMATS) await db.doc(`formats/${f.id}`).set(f);
  for (const t of TEMPLATES) await db.doc(`eventTemplates/${t.id}`).set(t);
  await db.doc('markets/kc').set({ name: 'Kansas City', timezone: 'America/Chicago', paidEventsEnabled: true, organizerIds: ['org'], adminFeePercent: 6 });
  const PARS = [4, 4, 4, 4, 5, 3, 4, 3, 5, 4, 4, 5, 3, 4, 4, 3, 5, 4];
  await db.doc('courses/muni').set({
    placeId: 'muni', marketId: 'kc', name: 'Muni', tier: 'listed', accessType: 'public', holePars: PARS,
    holeHandicapOrder: [3, 13, 17, 1, 5, 11, 15, 9, 7, 6, 12, 10, 16, 2, 14, 18, 8, 4], teeSets: null,
  });

  const call = (fn, uid, data) => fn.run({ auth: { uid, token: {} }, data, rawRequest: {} });
  const get = async (p) => (await db.doc(p).get()).data();
  const list = async (c, f, v) => (await db.collection(c).where(f, '==', v).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const user = (uid, index, role = 'member') => Promise.all([
    db.doc(`users/${uid}`).set({
      marketId: 'kc', displayName: uid, photoUrl: null, isAdult: true, gender: 'other',
      handicap: { index, source: 'ghin', ghinNumber: '1', sourceUrl: null, verifiedAt: Timestamp.now(), verifiedBy: 'org' },
      role, organizerMarkets: role === 'organizer' ? ['kc'] : [], createdAt: Timestamp.fromMillis(Date.now() - 90 * DAY), status: 'active', areas: [],
    }),
    db.doc(`users/${uid}/private/data`).set({ stripeConnectId: `acct_${uid}`, connectOnboarded: true, phone: '+18165550100' }),
  ]);
  await user('org', 10, 'organizer');

  /** 10 or 11 AM in Kansas City, `days` from now. */
  const teeAt = (days) => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, 16); };
  /** Move the clock on, running the site's scheduled jobs as it goes. */
  const pass = async (hours, step = hours) => {
    for (let h = 0; h < hours; h += step) {
      ahead += step * HOUR;
      await fns.tick.run({});
      await fns.confirmTick.run({});
    }
  };
  const goTo = async (ms) => { while (Date.now() < ms) await pass(Math.min(24, Math.max(0.01, (ms - Date.now()) / HOUR))); };

  // A different shuffle each game, the same on every run.
  let rnd = 1;
  const random = () => ((rnd = (rnd * 48271) % 2147483647) / 2147483647);
  const swing = (index) => (hole) => Math.max(2, PARS[hole - 1] + (random() < 0.12 ? -1 : random() < 0.35 + index / 40 ? 1 : 0) + (random() < index / 90 ? 1 : 0));

  // --- one game, start to finish ------------------------------------------------
  const plans = scenarios(TEMPLATES);
  for (const [n, s] of plans.entries()) {
    if (n % SHARDS !== shard || (filter && !s.name.toLowerCase().includes(filter.toLowerCase()))) continue;
    rnd = 7919 * (n + 1);
    wrong.length = 0;
    declines.clear();
    let end;
    try { end = await play(s, `g${n}`); } catch (e) { end = 'crashed'; wrong.push(e.stack.split('\n').slice(0, 4).join(' ')); }
    console.log(JSON.stringify({ n, name: s.name, end, bad: [...wrong] }));
  }

  async function play(s, key) {
    const tpl = s.tpl && TEMPLATES.find((x) => x.id === s.tpl);
    const format = FORMATS.find((f) => f.id === (tpl?.formatId ?? s.format));
    const team = format.teamSize ?? 1;
    const size = s.players ?? tpl.fieldSize * team;
    const who = Array.from({ length: size }, (_, i) => `${key}p${i}`);
    const base = tpl?.indexRange ? tpl.indexRange[0] + 1 : 4;
    const index = Object.fromEntries(who.map((u, i) => [u, base + ((i * 7) % 12)]));
    await Promise.all(who.map((u) => user(u, index[u])));
    (s.declined ?? []).forEach((i) => declines.add(who[i]));
    const absent = new Set((s.absent ?? []).map((i) => who[i]));
    const start = teeAt(s.daysOut ?? 3);
    const stakeCents = 2000 * team;

    let id;
    if (tpl) {
      id = (await call(fns.createInstantEvent, who[0], {
        templateId: tpl.id, placeId: 'muni', startsAt: start, entryFeeCents: stakeCents, payoutShape: s.shape ?? tpl.allowedPayoutShapes[0],
        strokes: s.strokes ?? 'full', ...(s.size ? { players: s.size } : {}), ...(s.sidePots ? { sidePots: s.sidePots } : {}),
      })).tournamentId;
    } else {
      id = `${key}t`;
      await db.doc(`tournaments/${id}`).set({
        marketId: 'kc', formatId: s.format, createdBy: 'org', name: s.name, description: '', entryFeeCents: stakeCents, adminFeePercent: 6,
        payoutTable: [{ division: 'gross', place: 1, sharePercent: 70 }, { division: 'gross', place: 2, sharePercent: 30 }],
        divisionMode: 'grossOnly', doubleDipRule: 'onePrizePerPlayer', prizeType: 'cashPurse', sponsoredPrizes: null, minEntries: 3, maxEntries: size,
        registrationOpens: Timestamp.fromMillis(Date.now() - 1000), registrationCloses: Timestamp.fromMillis(Date.now() + DAY),
        eligibility: {}, structure: s.structure ?? 'bracket', roundDeadlineDays: 7, status: 'open', entryIds: [], placeId: 'muni',
      });
    }

    // Everyone enters and pays.
    for (let i = 0; i < size; i += team) {
      const { entryId } = await call(fns.enterTournament, who[i], { tournamentId: id, ...(team > 1 ? { partnerId: who[i + 1] } : {}) });
      await call(fns.confirmEntryPayment, who[i], { entryId });
      if (team > 1 && !(s.partnerWontPay ?? []).includes(i / team)) {
        await call(fns.payMyShare, who[i + 1], { entryId });
        await call(fns.confirmEntryPayment, who[i + 1], { entryId });
      }
    }
    if (s.cancelsEarly) {
      const m = await get(`matches/${id}_r1_m0`);
      await goTo(start - s.cancelsEarly * HOUR);
      await call(fns.cancelScheduledMatch, who[0], { matchId: `${id}_r1_m0` });
      if (s.answers !== undefined) await call(fns.submitAvailability, who[s.answers * team], { matchId: `${id}_r1_m0`, dates: [4, 5, 6].map((d) => teeAt(d)) });
      if (!m) wrong.push('no match was made');
    } else if (tpl) await goTo(start + 5 * 60_000);
    else await goTo(Date.now() + 25 * HOUR);

    let t = await get(`tournaments/${id}`);
    const entries = (await list('entries', 'tournamentId', id)).filter((e) => e.status !== 'withdrawn');
    const here = (e) => e.userIds.find((u) => !absent.has(u));
    const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
    const sideIndex = (e) => index[e.userIds[0]];
    const teed = Date.now();
    let ruled = 0;

    if (t.status === 'inProgress' && !s.cancelsEarly) {
      if (format.scoring === 'matchPlay' || (await list('matches', 'tournamentId', id)).length) await playMatches();
      else await playCards();
    }

    /** Scores in the app hole by hole, then "finish". */
    async function playCards() {
      for (let round = 1; round <= (format.rounds ?? 1); round++) {
        if (round > 1) {
          // Later rounds have no group card: everyone posts their own total.
          for (const e of entries.filter(here)) await call(fns.submitRoundScore, here(e), { tournamentId: id, round, gross: 72 + Math.round(sideIndex(e) + random() * 6) });
          continue;
        }
        const groups = await list('scoreGroups', 'tournamentId', id);
        await pass(4);
        for (const [gi, g] of groups.entries()) {
          const present = g.entryIds.filter((x) => here(byId[x]));
          if (!present.length || (s.nobodyScores ?? []).includes(gi)) continue;
          let keeper = g.scorekeeperUid;
          if (absent.has(keeper)) { keeper = here(byId[present[0]]); await call(fns.claimScorekeeper, keeper, { scope: 'group', id: g.id }); }
          const alone = present.length === 1 && groups.length === 1;
          const left = new Set((s.leavesAfter9 ?? []).map((i) => entries.find((e) => e.userIds.includes(who[i]))?.id));
          if (!(alone && s.wontPlayAlone)) {
            const swings = Object.fromEntries(present.map((x) => [x, swing(sideIndex(byId[x]))]));
            for (let h = 1; h <= g.holeCount; h++) {
              if (s.stopsAfter && h > s.stopsAfter) break;
              const scores = Object.fromEntries(present.filter((x) => !(left.has(x) && h > g.holeCount / 2)).map((x) => [x, s.tied ? PARS[h - 1] : swings[x](h)]));
              await call(fns.saveStrokeHole, keeper, { groupId: g.id, hole: h, scores });
            }
          }
          if (s.nobodyTapsFinish) continue;
          if (t.sidePots?.closestHole && gi === groups.length - 1 && !s.nobodyClosest) await call(fns.setClosest, keeper, { tournamentId: id, entryId: present[0] });
          const gone = g.entryIds.filter((x) => !here(byId[x]));
          await call(fns.finalizeGroup, keeper, { groupId: g.id, noShow: gone, pickedUp: [...left].filter((x) => present.includes(x)), closestUnknown: !!s.nobodyClosest });
        }
        const cards = (await list('scorecards', 'tournamentId', id)).filter((c) => c.status === 'awaitingConfirmation');
        if (s.disputes === 'card') await dispute(cards.find((c) => !c.noShow));
        if (s.disputes === 'noShow') await dispute(cards.find((c) => c.noShow));
        if (s.disputes) continue;
        if (!s.silent) {
          for (const c of cards.filter((x) => !x.noShow)) {
            const ok = entries.map(here).find((u) => u && u !== c.submittedBy);
            if (ok) await call(fns.confirmRoundScore, ok, { scorecardId: c.id });
          }
        }
      }
    }
    async function dispute(c) {
      const by = c.noShow ? byId[c.entryId].userIds[0] : entries.find((e) => !e.userIds.includes(c.submittedBy)).userIds[0];
      await call(fns.disputeRoundScore, by, { scorecardId: c.id, note: 'not right' });
      await pass(72, 24);
      if ((await get(`tournaments/${id}`)).status !== 'inProgress') wrong.push('money moved while a card was disputed');
      ruled++;
      if (c.noShow) await call(fns.resolveScoreDispute, 'org', { scorecardId: c.id, noShow: true });
      else await call(fns.resolveScoreDispute, 'org', c.holes?.every((h) => h > 0) ? { scorecardId: c.id, gross: c.gross + 1, holes: [c.holes[0] + 1, ...c.holes.slice(1)] } : { scorecardId: c.id, gross: c.gross + 1 });
    }

    /** Every match of a head to head, a bracket or a round robin. */
    async function playMatches() {
      const done = new Set();
      for (let guard = 0; guard < 40; guard++) {
        const open = (await list('matches', 'tournamentId', id)).filter((m) => !done.has(m.id) && ['scheduling', 'scheduled'].includes(m.status));
        if (!open.length) return;
        // Everyone answers the day the draw is made, then the matches are played.
        for (const m of open) { done.add(m.id); if (m.status === 'scheduling') await pickTime(m); }
        for (const m of open) {
          const now = { id: m.id, ...(await get(`matches/${m.id}`)) };
          if (now.status === 'scheduled') await playMatch(now);
        }
        await pass(3);
      }
    }
    /** The bracket leaves the day to the two of them. No answer is a forfeit when the 48 hours are up. */
    async function pickTime(m) {
      const [a, b] = m.entryIds.map((x) => here(byId[x]));
      const days = [2, 3, 4].map(teeAt);
      if (a) await call(fns.submitAvailability, a, { matchId: m.id, dates: days });
      if (b) await call(fns.submitAvailability, b, { matchId: m.id, dates: s.noSharedTime ? [5, 6, 7].map(teeAt) : days });
      if (a && b && !s.noSharedTime) await call(fns.setAgreedTime, a, { matchId: m.id, agreedTime: days[0], placeId: 'muni' });
    }
    async function playMatch(m) {
      const sides = m.entryIds.map((x) => byId[x]);
      const [a, b] = sides.map(here);
      if (s.cancels) {
        await call(fns.cancelScheduledMatch, a, { matchId: m.id });
        return;
      }
      await goTo(m.scheduling.agreedTime.toMillis() + 60_000);
      if (!a && !b) return;
      if (!a || !b) {
        await pass(1);
        if (fns.reportNoShow) await call(fns.reportNoShow, a ?? b, { matchId: m.id });
        if (s.disputes === 'noShow') {
          await call(fns.disputeResult, sides[a ? 1 : 0].userIds[0], { matchId: m.id, note: 'I was there' });
          await rule(m);
        }
        return;
      }
      if (s.nobodyScores) return;
      await call(fns.proposeMatchRules, a, { matchId: m.id, strokes: m.eventStrokes ?? 'full', gimmes: 'conceded', lie: 'down', tees: '' });
      await call(fns.agreeMatchRules, b, { matchId: m.id, version: (await get(`matches/${m.id}`)).rules.version });
      await pass(4);
      const loser = random() < 0.5 ? 0 : 1;
      if (s.typedIn) {
        const by = [a, b][s.typedIn === 'winner' ? 1 - loser : loser];
        await call(fns.submitResult, by, { matchId: m.id, winnerEntryId: m.entryIds[1 - loser], margin: format.holes === 9 ? '2&1' : '3&2', photo: 'data:image/jpeg;base64,AAAA' });
      } else {
        await call(fns.claimScorekeeper, a, { scope: 'match', id: m.id });
        const swings = sides.map((e) => swing(sideIndex(e)));
        for (let h = 1; h <= 27; h++) {
          if (s.stopsAfter && h > s.stopsAfter) return;
          const allSquare = s.extraHoles && h <= (format.holes ?? 18);
          const par = PARS[(h - 1) % 18];
          // Conceding is by hole; an all square round trades holes one for one.
          const wonBy = allSquare ? m.entryIds[h % 2] : null;
          const scores = Object.fromEntries(m.entryIds.map((x, i) => [x, swings[i](((h - 1) % 18) + 1)]));
          await call(fns.saveMatchHole, a, { matchId: m.id, hole: h, scores: allSquare ? { [m.entryIds[0]]: par, [m.entryIds[1]]: par } : scores, wonBy });
          if (h < (format.holes ?? 18) / 2) continue;
          try { await call(fns.finalizeMatchScores, a, { matchId: m.id }); break; } catch (e) { if (!/All square|decided/.test(e.message)) throw e; }
        }
      }
      const now = await get(`matches/${m.id}`);
      if (now.status === 'awaitingConfirmation') {
        const other = m.entryIds[0] === now.result.submittedBy ? b : a;
        if (s.disputes) { await call(fns.disputeResult, other, { matchId: m.id, note: 'no' }); await rule(m); }
        else if (!s.silent) await call(fns.confirmResult, other, { matchId: m.id });
      } else if (now.status !== 'complete') wrong.push(`match left ${now.status}`);
    }
    async function rule(m) {
      await pass(48, 24);
      if ((await get(`matches/${m.id}`)).status !== 'awaitingConfirmation') wrong.push('a disputed match settled without a ruling');
      ruled++;
      await call(fns.resolveDispute, 'org', { matchId: m.id, winnerEntryId: m.entryIds[0], margin: '1 up' });
    }

    // Wait for the deadlines to finish the job.
    const closed = (x) => ['complete', 'cancelled'].includes(x.status);
    t = await get(`tournaments/${id}`);
    let settled = Date.now();
    for (let d = 0; d < 90 && !closed(t); d++) {
      await pass(12);
      settled = Date.now();
      t = await get(`tournaments/${id}`);
      if (closed(t)) break;
      const stuck = (await list('matches', 'tournamentId', id)).filter((m) => m.unreported && !['complete', 'forfeited', 'voided'].includes(m.status));
      for (const m of stuck) {
        ruled++;
        if (entries.length === 2) await call(fns.voidUnplayedMatch, 'org', { matchId: m.id });
        else await call(fns.resolveDispute, 'org', { matchId: m.id, winnerEntryId: m.entryIds.find((x) => here(byId[x])) ?? m.entryIds[0], margin: '1 up' });
      }
      if (t.status === 'inProgress' && !tpl && !s.noSharedTime && format.scoring === 'matchPlay') await playMatches();
    }

    // --- does it add up? ---------------------------------------------------------
    const mine = [...intents.values()].filter((p) => p.t === id);
    const taken = mine.filter((p) => ['taken', 'refunded'].includes(p.state)).reduce((a, p) => a + p.amount, 0);
    const back = mine.filter((p) => p.state === 'refunded').reduce((a, p) => a + p.amount, 0);
    const paid = [...transfers.values()].filter((p) => p.t === id);
    const out = paid.reduce((a, p) => a + p.amount, 0);
    const kept = taken - back - out;
    const playing = (await list('entries', 'tournamentId', id)).filter((e) => e.status !== 'withdrawn').length;
    const fee = t.maxEntries > 2 ? 400 : 300; // on a $20 stake
    if (!closed(t)) wrong.push(`never settled: still ${t.status}`);
    if (mine.some((p) => p.state === 'held')) wrong.push('a hold was left on a card');
    if (t.status === 'complete' && kept !== fee * team * playing) wrong.push(`we kept ${kept} cents, not ${fee * team * playing}`);
    if (t.status === 'cancelled' && kept !== 0) wrong.push(`cancelled, but ${kept} cents were kept`);
    if (t.status === 'complete') for (const p of paid) if (absent.has(p.uid) && s.disputes !== 'noShow') wrong.push(`${p.uid} didn't show up and was paid ${p.amount}`);
    const want = s.want;
    if (want && want !== 'any' && t.status !== want) wrong.push(`expected ${want}, got ${t.status}`);
    if (ruled > (s.rulings ?? 0)) wrong.push(`needed an organizer ${ruled} time${ruled === 1 ? '' : 's'}`);
    const hours = Math.round((settled - teed) / HOUR);
    if (s.within && hours > s.within) wrong.push(`took ${hours} hours to settle, should be ${s.within} at most`);
    const money = (c) => `$${(c / 100).toFixed(2).replace('.00', '')}`;
    return t.status === 'complete'
      ? `${paid.length} paid ${money(out)} of ${money(taken)}, settled ${hours}h after the tee time${ruled ? ', one ruling' : ''}`
      : `${t.status}, ${back ? `${money(back)} refunded` : 'nobody charged'}`;
  }
}

/** Every game in every size, then everything that goes wrong. */
function scenarios(TEMPLATES) {
  const out = [];
  const add = (name, s) => out.push({ name, ...s });
  const live = TEMPLATES.filter((t) => t.active && t.entryFeeMinCents > 0);
  const teamOf = (t) => (/twoV|twoMan/.test(t.formatId) ? 2 : 1);
  const isMatch = (t) => t.fieldSize === 2 && t.formatId !== 'nassau';
  for (const t of live) {
    const team = teamOf(t);
    const sizes = [];
    if (t.sizes) for (const z of t.sizes) for (const n of new Set([z, z === 4 ? 3 : z / 2 + 1, z === 4 ? 4 : z - 1])) sizes.push([n, z]);
    else for (const n of new Set([t.fieldSize, t.fieldSizeMin ?? t.fieldSize, Math.ceil(((t.fieldSizeMin ?? t.fieldSize) + t.fieldSize) / 2)])) sizes.push([n, null]);
    for (const [n, size] of sizes) {
      const label = `${t.name}, ${n}${size && n !== size ? ` of ${size}` : ''} ${team > 1 ? 'teams' : 'players'}`;
      const g = { tpl: t.id, players: n * team, size, want: 'complete' };
      for (const shape of t.allowedPayoutShapes) add(`${label}${t.allowedPayoutShapes.length > 1 ? `, paying ${shape}` : ''}`, { ...g, shape, within: isMatch(t) ? 8 : 5 });
      if (t.netCapable) add(`${label}, no strokes`, { ...g, strokes: 'none', within: isMatch(t) ? 8 : 5 });
      if (isMatch(t)) continue;
      add(`${label}, one no-show`, { ...g, absent: team > 1 ? [n * team - 2, n * team - 1] : [n - 1], within: 30 });
      add(`${label}, nobody confirms`, { ...g, silent: true, within: 30 });
      if (n * team >= 4) add(`${label}, half don't show`, { ...g, absent: Array.from({ length: Math.floor(n / 2) * team }, (_, i) => i), within: 30 });
      add(`${label}, only one shows up`, { ...g, absent: Array.from({ length: (n - 1) * team }, (_, i) => i + team), wontPlayAlone: true, within: 54 });
    }
    const n = t.fieldSize * team;
    const g = { tpl: t.id, players: n, size: t.sizes?.[0] };
    add(`${t.name}, nobody shows up`, { ...g, absent: Array.from({ length: n }, (_, i) => i), want: 'cancelled', rulings: isMatch(t) ? 1 : 0 });
    add(`${t.name}, not enough join`, { ...g, players: Math.max(1, (t.fieldSizeMin ?? t.fieldSize) - 1) * team, want: 'cancelled' });
    add(`${t.name}, a card is declined`, { ...g, declined: [0], daysOut: 9, want: (t.fieldSizeMin ?? t.fieldSize) < t.fieldSize ? 'complete' : 'cancelled' });
    if (team > 1) add(`${t.name}, a partner never pays`, { ...g, partnerWontPay: [0], want: (t.fieldSizeMin ?? t.fieldSize) < t.fieldSize ? 'complete' : 'cancelled' });
    if (isMatch(t)) {
      add(`${t.name}, one no-show`, { ...g, absent: team > 1 ? [2, 3] : [1], want: 'complete', within: 30 });
      add(`${t.name}, no-show disputed`, { ...g, absent: team > 1 ? [2, 3] : [1], disputes: 'noShow', rulings: 1, want: 'complete' });
      add(`${t.name}, extra holes`, { ...g, extraHoles: true, want: 'complete', within: 8 });
      add(`${t.name}, loser goes quiet`, { ...g, silent: true, want: 'complete', within: 32 });
      add(`${t.name}, winner types it in`, { ...g, typedIn: 'winner', silent: true, want: 'complete', within: 42 });
      add(`${t.name}, loser types it in`, { ...g, typedIn: 'loser', want: 'complete', within: 8 });
      add(`${t.name}, disputed`, { ...g, typedIn: 'winner', disputes: 'card', rulings: 1, want: 'complete' });
      add(`${t.name}, stops after 5 holes`, { ...g, stopsAfter: 5, rulings: 1, want: 'cancelled' });
      add(`${t.name}, nobody reports it`, { ...g, nobodyScores: [0], rulings: 1, want: 'cancelled' });
      add(`${t.name}, called off that morning`, { ...g, cancels: true, want: 'complete' });
      for (const [h, when] of [[80, 'three days'], [30, 'one day']]) {
        const c = { ...g, daysOut: 4, cancelsEarly: h };
        add(`${t.name}, called off ${when} before, nobody offers a new day`, { ...c, want: 'cancelled' });
        add(`${t.name}, called off ${when} before, only the one who called it off offers a day`, { ...c, answers: 0, want: 'cancelled' });
        add(`${t.name}, called off ${when} before, the one who called it off goes quiet`, { ...c, answers: 1, want: 'complete' });
      }
    } else {
      add(`${t.name}, everyone ties`, { ...g, tied: true, strokes: 'none', want: t.formatId === 'skins' ? 'cancelled' : 'complete' });
      add(`${t.name}, one leaves after nine`, { ...g, leavesAfter9: [n - 1], want: 'complete' });
      add(`${t.name}, nobody taps finish`, { ...g, nobodyTapsFinish: true, want: 'complete', within: 54 });
      add(`${t.name}, rained out after 5 holes`, { ...g, stopsAfter: 5, nobodyTapsFinish: true, within: 54 });
      add(`${t.name}, a score is disputed`, { ...g, disputes: 'card', rulings: 1, want: 'complete' });
      add(`${t.name}, a no-show says they were there`, { ...g, absent: team > 1 ? [n - 2, n - 1] : [n - 1], disputes: 'noShow', rulings: 1, want: 'complete' });
    }
  }
  const pots = { lowRound: true, closestHole: 6 };
  for (const [n, size] of [[3, 4], [4, 4], [8, 8], [12, 12], [16, 16]]) {
    const g = { tpl: 'skins', players: n, size, sidePots: pots, want: 'complete' };
    add(`Skins with both side pots, ${n} players`, { ...g, within: 5 });
    add(`Skins with both side pots, ${n} players, nobody hits the green`, { ...g, nobodyClosest: true, within: 5 });
    add(`Skins with both side pots, ${n} players, two no-shows`, { ...g, absent: [n - 1, n - 2], within: 30 });
  }
  add('Skins, one whole group never enters a score', { tpl: 'skins', players: 8, size: 8, nobodyScores: [1], want: 'complete', within: 54 });
  for (const n of [3, 4, 5, 6, 7, 8, 11, 16]) {
    add(`Bracket, ${n} players`, { format: 'singlesMatch', players: n, want: 'complete' });
    add(`Bracket, ${n} players, one never answers`, { format: 'singlesMatch', players: n, absent: [1], want: 'complete', rulings: 1 });
  }
  add('Bracket, 4 players, no shared time', { format: 'singlesMatch', players: 4, noSharedTime: true, rulings: 4, want: 'complete' });
  for (const n of [3, 4, 6, 8]) add(`Round robin, ${n} players`, { format: 'singlesMatch', structure: 'pods', players: n, want: 'complete' });
  for (const n of [4, 9]) {
    add(`Three rounds, ${n} players`, { format: 'multiRoundStrokePlay', structure: 'strokePlay', players: n, want: 'complete' });
    add(`Three rounds, ${n} players, one no-show`, { format: 'multiRoundStrokePlay', structure: 'strokePlay', players: n, absent: [0], want: 'complete' });
  }
  return out;
}
