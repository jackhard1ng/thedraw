/**
 * Tournament completion (spec §4/§5/§7). Computes final standings, writes the
 * append-only awards (placements, not just wins), and pays out from the FROZEN
 * payout table — percentage of the prize fund, integer cents, straight to the
 * winner's own connected account. The platform never keeps a balance of players' money.
 *
 * Brackets become immutable on completion; the trophy links to the frozen draw.
 */
import { db, FieldValue, Timestamp, getPrivate, writeLedger } from './shared';
import { computePayouts, type PayoutRow, type Standings } from './engine/payout';
import { dollars as money, itemizeEntry } from './engine/money';
import { refundShares, type PayableEntry } from './entrypay';
import { HOST_OWED } from './hostprizes';
import { accountPayoutsEnabled, isInsufficientFunds, payout as stripePayout, stripeEnabled } from './lib/stripe';
import { isHoleGame, payPots, potsWon, settleHoleGame, type HoleGame, type Settled, type SidePots } from './engine/holegames';
import { rankPod } from './engine/pods';
import { notify } from './lib/notify';

interface EntryLite {
  id: string;
  userIds: string[];
  teamId: string | null;
  teamName: string | null;
  combinedIndex: number;
  seed: number;
  status: string;
  flight?: string | null; // assigned at close for flighted stroke play
}

async function entryName(e: EntryLite): Promise<string> {
  if (e.teamName) return e.teamName;
  const names = await Promise.all(
    e.userIds.map(async (u) => {
      const d = (await db.doc(`users/${u}`).get()).data() as { displayName?: string } | undefined;
      return d?.displayName ?? 'Player';
    }),
  );
  return names.join(' / ');
}

function seasonLabel(closeMs: number): string {
  const d = new Date(closeMs);
  const month = d.getUTCMonth();
  const part = month >= 6 ? 'Fall' : 'Spring';
  return `${d.getUTCFullYear()} ${part}`;
}

/** Decide whether a tournament is finished and, if so, finalize it. */
export async function maybeCompleteTournament(tournamentId: string) {
  const tRef = db.doc(`tournaments/${tournamentId}`);
  const t = (await tRef.get()).data() as any;
  const STALE_MS = 10 * 60_000;
  const isStale = (x: any) =>
    x?.status === 'completing' && (x.completingAt?.toMillis?.() ?? 0) < Date.now() - STALE_MS;
  if (!t || (t.status !== 'inProgress' && !isStale(t))) return;

  const format = (await db.doc(`formats/${t.formatId}`).get()).data() as any;
  const entriesSnap = await db.collection('entries').where('tournamentId', '==', tournamentId).get();
  const entries: EntryLite[] = entriesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

  let standings: Standings = { gross: [], net: [] };
  let game: Settled | null = null;
  const awardsToWrite: { entryId: string; placement: string; flight: string | null; path: any[] }[] = [];

  if (format?.scoring === 'matchPlay' && t.structure !== 'pods') {
    const done = await completeBracket(tournamentId, t.bracketRounds, entries);
    if (!done) return; // final not in yet
    standings = done.standings;
    awardsToWrite.push(...done.awards);
  } else if (t.structure === 'pods' || format?.advancement === 'roundRobin') {
    const done = await completePods(tournamentId, entries);
    if (!done) return;
    standings = done.standings;
    awardsToWrite.push(...done.awards);
  } else if (isHoleGame(format?.scoring)) {
    const done = await completeHoleGame(tournamentId, entries, t, format.scoring, format.holes ?? 18);
    if (!done) return;
    game = done.settled;
    standings = done.standings;
    awardsToWrite.push(...done.awards);
  } else {
    const done = await completeStrokePlay(tournamentId, entries, format?.rounds ?? 1);
    if (!done) return;
    standings = done.standings;
    awardsToWrite.push(...done.awards);
  }

  // CLAIM completion before any money moves. The last two confirms, or a
  // confirm racing the auto-confirm job, can both get here; only the one
  // that flips inProgress → completing pays. A crash mid-payout is re-claimable
  // after 10 minutes — every transfer and ledger row below is idempotent.
  const claimed = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(tRef)).data() as any;
    if (!cur || (cur.status !== 'inProgress' && !isStale(cur))) return false;
    tx.update(tRef, { status: 'completing', completingAt: Timestamp.now() });
    return true;
  });
  if (!claimed) return;

  // Nobody posted a score, or every skin was tied with no side pot won: there's no winner to pay, so the
  // captured entries go back in full instead of the pot sitting on the platform.
  const isCashEvent = t.entryFeeCents > 0 && t.prizeType === 'cashPurse';
  if (isCashEvent && standings.gross.length === 0 && standings.net.length === 0) {
    for (const e of entries.filter((x) => x.status !== 'withdrawn')) {
      const ed = (await db.doc(`entries/${e.id}`).get()).data() as PayableEntry | undefined;
      if (ed) await refundShares(e.id, ed);
      await db.doc(`entries/${e.id}`).update({ paymentStatus: 'refunded' });
      for (const u of e.userIds) {
        await notify({ userId: u, title: `${t.name}: refunded`, body: `${game?.pots[0]?.key === 'skins' ? 'Nobody won a skin' : 'Nobody posted a score'}, so there's no winner. Every entry was refunded in full.`, deadlineCritical: true, link: `/tournaments/${tournamentId}` });
      }
    }
    await tRef.update({ status: 'cancelled' });
    return;
  }

  // --- Payout math first, so awards can carry each member's real share ------
  // memberShare: `${entryId}:${uid}` → cents. Empty for free events.
  const memberShare = new Map<string, number>();
  let assignments: { entryId: string; amountCents: number; division: string; place: number }[] = [];
  const isCash = t.entryFeeCents > 0 && t.prizeType === 'cashPurse';
  if (isCash) {
    const activeCount = entries.filter((e) => e.status !== 'withdrawn').length;
    // The fee was charged on top, so every stake goes to the prizes.
    const pool = t.entryFeeCents * activeCount;
    assignments = game
      ? [...payPots(pool, game.pots)].map(([entryId, amountCents]) => ({ entryId, amountCents, division: format.scoring, place: 1 }))
      : computePayouts(pool, t.payoutTable as PayoutRow[], standings, t.doubleDipRule);
  }
  // Prize money the host put up. A place nobody finished in stays with the
  // host rather than growing someone else's published prize.
  // With handicap groups, every group plays for the same prizes.
  const byGroup = t.handicapGroups?.length ? Object.keys(standings).filter((k) => k.startsWith('flight:')) : [];
  const divisions = byGroup.length ? byGroup : ['gross'];
  const isHosted = !isCash && (t.hostPurse ?? []).length > 0;
  if (isHosted) {
    for (const division of divisions) {
      const purse = (t.hostPurse as number[]).slice(0, standings[division].flat().length);
      const total = purse.reduce((a, b) => a + b, 0);
      if (!total) continue;
      const table = purse.map((c, i) => ({ division, place: i + 1, sharePercent: (c / total) * 100 }));
      assignments.push(...computePayouts(total, table, standings, 'onePrizePerPlayer'));
    }
  }
  if (assignments.length > 0) {
    for (const a of assignments) {
      const e = entries.find((x) => x.id === a.entryId);
      if (!e) continue;
      // Addendum §3: team prizes split EVENLY and paid INDIVIDUALLY.
      const base = Math.floor(a.amountCents / e.userIds.length);
      e.userIds.forEach((u, i) =>
        memberShare.set(
          `${a.entryId}:${u}`,
          (memberShare.get(`${a.entryId}:${u}`) ?? 0) +
            (i === 0 ? a.amountCents - base * (e.userIds.length - 1) : base),
        ),
      );
    }
  }

  // --- Awards (append-only) ---
  const season = seasonLabel((t.registrationCloses as Timestamp).toMillis());
  for (const a of awardsToWrite) {
    const e = entries.find((x) => x.id === a.entryId)!;
    for (const u of e.userIds) {
      // Deterministic id: a retried completion overwrites, never duplicates.
      await db.doc(`awards/${tournamentId}_${a.entryId}_${u}_${a.placement}`).set({
        userId: u,
        teamId: e.teamId,
        partnerId: e.userIds.find((x) => x !== u) ?? null,
        tournamentId,
        tournamentName: t.name,
        season,
        flight: a.flight,
        placement: a.placement,
        path: a.path,
        // The member's own dollar share (ties and team splits already applied),
        // so "champion · $162" needs no reconciliation against the payout grid.
        amountCents: memberShare.get(`${a.entryId}:${u}`) ?? null,
        awardedAt: FieldValue.serverTimestamp(),
      });
    }
  }

  // --- Payouts (only for cash-purse events) ---
  if (isCash) {
    const activeCount = entries.filter((e) => e.status !== 'withdrawn').length;
    const { adminCents, chargeCents } = itemizeEntry(t.entryFeeCents, t.adminFeePercent, { teamSize: format?.teamSize ?? 1, maxEntries: t.maxEntries });
    const collectedCents = chargeCents * activeCount;
    const adminTotal = adminCents * activeCount;
    // (The prize pool itself was computed above, before awards were written.)

    // City-organizer revenue share (spec Phase 5): the market's organizer —
    // the human doing the regulation labor (verifying handicaps, resolving
    // disputes, recruiting courses) — earns a percentage of EVERY admin fee in
    // their market, including instant events they never touched. This is the
    // franchise incentive that lets city #4 run without Jack. The event
    // CREATOR never shares in the fee (§7.4 stays intact).
    const market = (await db.doc(`markets/${t.marketId}`).get()).data() as
      | { marketOrganizerId?: string | null; organizerSharePercent?: number }
      | undefined;
    if (market?.marketOrganizerId && (market.organizerSharePercent ?? 0) > 0) {
      // Share is computed on the fee NET of card processing (~2.9% + 30¢ per
      // entry). On a small match the processing eats a big part of
      // the fee, and sharing the gross would put the platform underwater.
      const processingCents = Math.round(collectedCents * 0.029) + 30 * activeCount;
      const orgBase = Math.max(0, adminTotal - processingCents);
      const orgCut = Math.round((orgBase * market.organizerSharePercent!) / 100);
      if (orgCut > 0) {
        const orgPriv = await getPrivate(market.marketOrganizerId);
        let stripeRef = 'pending-onboarding';
        if (stripeEnabled() && orgPriv.stripeConnectId) {
          try {
            const tr = await stripePayout({ amountCents: orgCut, destinationConnectId: orgPriv.stripeConnectId, tournamentId, toUserId: market.marketOrganizerId, idempotencyKey: `orgshare_${tournamentId}` });
            stripeRef = tr.id;
          } catch (err) {
            console.error(`organizer share failed: ${(err as Error).message}`);
          }
        }
        await writeLedger({ type: 'adminFee', amountCents: orgCut, fromUserId: null, toUserId: market.marketOrganizerId, tournamentId, matchId: null, stripeRef, note: `market organizer share (${market.organizerSharePercent}% of admin)` }, `orgshare_${tournamentId}`);
      }
    }
    for (const a of assignments) {
      const e = entries.find((x) => x.id === a.entryId);
      if (!e) continue;
      const members = e.userIds;
      for (let i = 0; i < members.length; i++) {
        const member = members[i];
        const share = memberShare.get(`${a.entryId}:${member}`) ?? 0;
        if (share <= 0) continue;
        const dollars = money(share);
        const payoutKey = `payout_${tournamentId}_${a.entryId}_${member}_${a.division}${a.place}`;
        const memberPriv = await getPrivate(member);
        let stripeRef = 'pending-onboarding';
        let settleAttempt = 0;
        if (stripeEnabled() && memberPriv.stripeConnectId) {
          try {
            const tr = await stripePayout({ amountCents: share, destinationConnectId: memberPriv.stripeConnectId, tournamentId, toUserId: member, idempotencyKey: payoutKey });
            stripeRef = tr.id;
            await notify({
              userId: member,
              title: `You won ${dollars}`,
              body: `${t.name}: your prize is on its way to your bank.`,
              deadlineCritical: true,
              link: '/winnings',
            });
          } catch (err) {
            // Two different reasons, and only one is the winner's to fix. Card
            // payments take a couple of days to clear before Stripe lets us
            // send them on; or the account never finished setup. The row stays
            // pending either way and the hourly sweep retries until it lands.
            console.error(`payout failed for ${member}: ${(err as Error).message}`);
            if (isInsufficientFunds(err)) settleAttempt = 1;
            const ready = await accountPayoutsEnabled(memberPriv.stripeConnectId).catch(() => memberPriv.connectOnboarded);
            await notify({
              userId: member,
              title: ready ? `You won ${dollars}` : `You won ${dollars}: finish payout setup`,
              body: ready
                ? `${t.name}: it's sent to you automatically once the card payments clear, usually within 2 business days.`
                : `${t.name}: Stripe needs a few more details before it can pay you. Your prize is sent automatically after that.`,
              deadlineCritical: true,
              link: ready ? '/winnings' : '/payouts',
            });
          }
        } else {
          await notify({
            userId: member,
            title: `You won ${dollars}: set up payouts`,
            body: `${t.name}: set up payouts to receive your prize. It pays out to your own account automatically once you're set up.`,
            deadlineCritical: true,
            link: '/payouts',
          });
        }
        await writeLedger({ type: 'payout', amountCents: share, fromUserId: null, toUserId: member, tournamentId, matchId: null, stripeRef, note: game ? `won: ${potsWon(a.entryId, game.pots)}` : `${a.division} place ${a.place}${members.length > 1 ? ` (team split ${i + 1}/${members.length})` : ''}`, settleAttempt }, payoutKey);
      }
    }
  }

  if (isHosted) {
    for (const a of assignments) {
      for (const member of entries.find((x) => x.id === a.entryId)?.userIds ?? []) {
        const share = memberShare.get(`${a.entryId}:${member}`) ?? 0;
        if (share <= 0) continue;
        await writeLedger({ type: 'hostPrize', amountCents: share, fromUserId: t.createdBy, toUserId: member, tournamentId, matchId: null, stripeRef: HOST_OWED, note: `host prize, place ${a.place}` }, `hostprize_${tournamentId}_${member}`);
        await notify({ userId: member, title: `You won ${money(share)}`, body: `${t.name}: the host pays this prize directly. Tell them how to pay you in the event chat.`, deadlineCritical: true, link: `/tournaments/${tournamentId}` });
      }
    }
    await notify({ userId: t.createdBy, title: `Prizes to pay: ${t.name}`, body: 'The results are final. Pay your winners and mark each prize as sent on the event page.', deadlineCritical: true, link: `/tournaments/${tournamentId}` });
  }

  // Recent form for the player card. Never allowed to block completion or
  // payouts — a failed history write is logged, not thrown.
  try {
    await writePlayerResults(tournamentId, t, format, entries, awardsToWrite, memberShare, game);
  } catch (err) {
    console.error(`playerResults write failed for ${tournamentId}: ${(err as Error).message}`);
  }

  await tRef.update({ status: 'complete' });
}

// --- recent form (playerResults) ---------------------------------------------
const PLACEMENT_TEXT: Record<string, string> = {
  champion: 'Champion',
  runnerUp: 'Runner-up',
  semifinalist: 'Semifinalist',
  quarterfinalist: 'Quarterfinalist',
  podWinner: 'Pod winner',
  flightWinner: 'Flight winner',
};

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/**
 * One row per player per completed event — `playerResults/{tid}_{uid}`, a
 * deterministic id so a re-run overwrites instead of duplicating. This is what
 * a stranger reads before agreeing to play: who they faced (and at what index),
 * how it went, and what was on it.
 */
async function writePlayerResults(
  tournamentId: string,
  t: any,
  format: any,
  entries: EntryLite[],
  awards: { entryId: string; placement: string }[],
  memberShare: Map<string, number>,
  game: Settled | null,
) {
  const active = entries.filter((e) => e.status !== 'withdrawn');
  if (active.length === 0) return;
  const playedAt = (t.startsAt as Timestamp | undefined) ?? Timestamp.now();
  const byId = new Map(active.map((e) => [e.id, e]));
  const names = new Map<string, string>();
  for (const e of active) names.set(e.id, await entryName(e));
  const awardOf = (eid: string) => awards.find((a) => a.entryId === eid)?.placement ?? null;

  type Outcome = 'won' | 'lost' | 'placed' | 'dnf';
  const rows = new Map<string, { outcome: Outcome; label: string; opp: EntryLite[]; gross: number | null }>();
  const isMatch = format?.scoring === 'matchPlay' && t.structure !== 'pods';
  const isPods = !isMatch && (t.structure === 'pods' || format?.advancement === 'roundRobin');

  if (isMatch || isPods) {
    const snap = await db.collection('matches').where('tournamentId', '==', tournamentId).get();
    const matches = snap.docs
      .map((d) => d.data() as any)
      .filter((m) => m.status === 'complete' || m.status === 'forfeited');
    for (const e of active) {
      const mine = matches
        .filter((m) => (m.entryIds as string[]).includes(e.id))
        .sort((a, b) => (a.round ?? 0) - (b.round ?? 0));
      const opp = mine
        .map((m) => byId.get((m.entryIds as string[]).find((x) => x && x !== e.id) ?? ''))
        .filter((x): x is EntryLite => !!x);
      if (isMatch && active.length === 2 && mine.length === 1) {
        // Heads-up: the result IS the match.
        const m = mine[0];
        const won = m.result?.winnerEntryId === e.id;
        const margin = m.result?.margin ? ` ${m.result.margin}` : '';
        rows.set(e.id, {
          outcome: won ? 'won' : 'lost',
          label: m.status === 'forfeited' ? (won ? 'Won by forfeit' : 'Forfeited') : `${won ? 'Won' : 'Lost'}${margin}`,
          opp,
          gross: null,
        });
      } else {
        const p = awardOf(e.id);
        const wins = mine.filter((m) => m.result?.winnerEntryId === e.id).length;
        const losses = mine.filter((m) => m.result?.winnerEntryId && m.result.winnerEntryId !== e.id).length;
        rows.set(e.id, {
          outcome: p === 'champion' || p === 'podWinner' ? 'won' : 'placed',
          label: `${p ? PLACEMENT_TEXT[p] ?? p : `${wins}–${losses}`} · ${isMatch ? `${active.length}-player bracket` : 'pod play'}`,
          opp,
          gross: null,
        });
      }
    }
  } else if (game) {
    const top = game.ladder[0] ?? [];
    for (const e of active) {
      const won = potsWon(e.id, game.pots);
      const paid = game.pots.some((p) => p.winners.has(e.id) && p.winners.size < active.length);
      rows.set(e.id, {
        outcome: paid && (game.pots[0].key === 'skins' || top.includes(e.id)) ? 'won' : 'placed',
        label: gameLabel(format.scoring, e.id, game, won),
        opp: active.length === 2 ? active.filter((x) => x.id !== e.id) : [],
        gross: null,
      });
    }
  } else {
    // Stroke play: rank by total gross within the player's flight (or the field).
    const snap = await db.collection('scorecards').where('tournamentId', '==', tournamentId).get();
    const total = new Map<string, number>();
    const dnf = new Set<string>();
    for (const d of snap.docs) {
      const c = d.data() as { entryId: string; gross: number; status: string };
      if (c.status === 'dnf') dnf.add(c.entryId);
      if (c.status === 'complete') total.set(c.entryId, (total.get(c.entryId) ?? 0) + c.gross);
    }
    for (const e of active) {
      if (dnf.has(e.id) || !total.has(e.id)) {
        rows.set(e.id, { outcome: 'dnf', label: 'DNF', opp: [], gross: null });
        continue;
      }
      const peers = active.filter(
        (x) => (x.flight ?? null) === (e.flight ?? null) && total.has(x.id) && !dnf.has(x.id),
      );
      const mine = total.get(e.id)!;
      const pos = peers.filter((x) => total.get(x.id)! < mine).length + 1;
      const tied = peers.filter((x) => total.get(x.id)! === mine).length > 1;
      rows.set(e.id, {
        outcome: pos === 1 && !tied ? 'won' : 'placed',
        // Golf convention: "T3 of 8" for a tie, "3rd of 8" outright.
        label: `${tied ? `T${pos}` : ordinal(pos)} of ${peers.length}${e.flight ? /^[+\d]/.test(e.flight) ? `, handicaps ${e.flight}` : `, flight ${e.flight}` : ''}`,
        opp: [],
        gross: mine,
      });
    }
  }

  if (!isMatch && !isPods) {
    const cards = await db.collection('scorecards').where('tournamentId', '==', tournamentId).get();
    for (const d of cards.docs) {
      const c = d.data() as { entryId: string; noShow?: boolean; walkover?: boolean };
      if (c.noShow) rows.set(c.entryId, { outcome: 'dnf', label: 'Didn’t show up', opp: [], gross: null });
      if (c.walkover) rows.set(c.entryId, { outcome: 'won', label: 'Won, nobody else showed up', opp: [], gross: null });
    }
  }

  const batch = db.batch();
  for (const e of active) {
    const r = rows.get(e.id);
    if (!r) continue;
    for (const u of e.userIds) {
      batch.set(db.doc(`playerResults/${tournamentId}_${u}`), {
        userId: u,
        tournamentId,
        tournamentName: t.name,
        kind: isMatch ? 'match' : isPods ? 'pods' : 'stroke',
        playedAt,
        outcome: r.outcome,
        label: r.label,
        opponentNames: r.opp.map((o) => names.get(o.id) ?? 'Player'),
        opponentUserIds: r.opp.flatMap((o) => o.userIds),
        opponentIndexes: r.opp.map((o) => o.combinedIndex),
        fieldSize: active.length,
        indexAtEntry: e.combinedIndex,
        gross: r.gross,
        perPlayerCents: Math.round((t.entryFeeCents ?? 0) / Math.max(1, e.userIds.length)),
        wonCents: memberShare.get(`${e.id}:${u}`) ?? null,
      });
    }
  }
  await batch.commit();
}

// --- bracket ---------------------------------------------------------------
async function completeBracket(tournamentId: string, bracketRounds: number, entries: EntryLite[]) {
  const finalId = `${tournamentId}_r${bracketRounds}_m0`;
  const finalSnap = await db.doc(`matches/${finalId}`).get();
  const fin = finalSnap.data() as any;
  // A forfeit is a finished match too (the opponent advances / is paid) — a
  // final decided by forfeit must complete the event, or the stake is frozen.
  const finished = (st: string) => st === 'complete' || st === 'forfeited';
  if (!fin || !finished(fin.status) || !fin.result?.winnerEntryId) return null;

  const matchesSnap = await db.collection('matches').where('tournamentId', '==', tournamentId).get();
  const matches = matchesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
  const bySeed = (id: string) => entries.find((e) => e.id === id)?.seed ?? 999;

  const champion = fin.result.winnerEntryId as string;
  const runnerUp = fin.entryIds.find((e: string) => e && e !== champion) as string;

  // Losers by round → placement by depth.
  const losersInRound = (round: number) =>
    matches
      .filter((m) => m.round === round && finished(m.status) && m.result?.winnerEntryId)
      .map((m) => m.entryIds.find((e: string) => e && e !== m.result.winnerEntryId) as string)
      .filter(Boolean)
      .sort((a, b) => bySeed(a) - bySeed(b));

  const awards: { entryId: string; placement: string; flight: string | null; path: any[] }[] = [];
  const pathFor = async (entryId: string) => {
    const wins = matches
      .filter((m) => m.result?.winnerEntryId === entryId)
      .sort((a, b) => a.round - b.round);
    return Promise.all(
      wins.map(async (m) => {
        const opp = m.entryIds.find((e: string) => e && e !== entryId) as string;
        const oe = entries.find((x) => x.id === opp);
        return { round: m.round, opponentName: oe ? await entryName(oe) : 'Bye', result: m.result?.margin ?? '' };
      }),
    );
  };

  awards.push({ entryId: champion, placement: 'champion', flight: null, path: await pathFor(champion) });
  awards.push({ entryId: runnerUp, placement: 'runnerUp', flight: null, path: await pathFor(runnerUp) });
  if (bracketRounds >= 2) for (const e of losersInRound(bracketRounds - 1)) awards.push({ entryId: e, placement: 'semifinalist', flight: null, path: await pathFor(e) });
  if (bracketRounds >= 3) for (const e of losersInRound(bracketRounds - 2)) awards.push({ entryId: e, placement: 'quarterfinalist', flight: null, path: await pathFor(e) });

  const standings: Standings = {
    gross: [champion, runnerUp, ...losersInRound(bracketRounds - 1)],
    net: [],
  };
  return { standings, awards };
}

// --- pods ------------------------------------------------------------------
async function completePods(tournamentId: string, entries: EntryLite[]) {
  const matchesSnap = await db.collection('matches').where('tournamentId', '==', tournamentId).get();
  const matches = matchesSnap.docs.map((d) => d.data() as any);
  if (matches.some((m) => m.status !== 'complete' && m.status !== 'forfeited' && m.status !== 'voidedWeather')) {
    return null; // not every pod match is in yet
  }
  const podIndexes = [...new Set(matches.map((m) => m.podIndex))].filter((p) => p !== undefined) as number[];
  const winners: string[] = [];
  const awards: { entryId: string; placement: string; flight: string | null; path: any[] }[] = [];
  for (const pi of podIndexes) {
    const podMatches = matches.filter((m) => m.podIndex === pi);
    const pod = [...new Set(podMatches.flatMap((m) => m.entryIds))].filter(Boolean) as string[];
    const results = podMatches
      .filter((m) => m.result?.winnerEntryId)
      .map((m) => ({ winnerEntryId: m.result.winnerEntryId, loserEntryId: m.entryIds.find((e: string) => e !== m.result.winnerEntryId) }));
    const ranked = rankPod(pod, results);
    if (ranked[0]) {
      winners.push(ranked[0].entryId);
      awards.push({ entryId: ranked[0].entryId, placement: 'podWinner', flight: `Pod ${pi + 1}`, path: [] });
    }
  }
  return { standings: { gross: winners, net: [] } as Standings, awards };
}

/**
 * One player turned up and everyone else was a no-show: they win without
 * playing. If an organizer then finds someone else was there after all, there
 * was no game to settle and everyone gets their money back.
 */
function onlyOneThere(cards: { entryId: string; status: string; walkover?: boolean }[]): string | null {
  const there = cards.find((c) => c.walkover);
  if (!there) return null;
  return cards.some((c) => c.status === 'complete' && !c.walkover) ? 'unplayed' : there.entryId;
}

// --- games settled hole by hole ----------------------------------------------
async function completeHoleGame(
  tournamentId: string,
  entries: EntryLite[],
  t: { placeId?: string | null; sidePots?: SidePots | null; closestEntryId?: string | null },
  game: HoleGame,
  totalHoles: number,
) {
  const snap = await db.collection('scorecards').where('tournamentId', '==', tournamentId).get();
  const cards = snap.docs.map((d) => d.data() as { entryId: string; status: string; holes: number[] | null; courseHandicap: number | null; walkover?: boolean });
  const finished = cards.filter((c) => c.status === 'complete' || c.status === 'dnf').length;
  if (finished < entries.filter((e) => e.status !== 'withdrawn').length) return null;
  const only = onlyOneThere(cards);
  if (only) {
    if (only === 'unplayed') return { settled: null, standings: { gross: [], net: [] } as Standings, awards: [] };
    const settled: Settled = { pots: [{ key: 'winner', percent: 100, winners: new Map([[only, 1]]) }], ladder: [[only]], score: new Map() };
    return { settled, standings: { gross: [only], net: [] } as Standings, awards: [{ entryId: only, placement: 'champion', flight: null, path: [] as any[] }] };
  }

  const course = t.placeId ? ((await db.doc(`courses/${t.placeId}`).get()).data() as { holeHandicapOrder: number[] | null } | undefined) : undefined;
  const played = cards.filter((c) => c.status === 'complete').map((c) => ({ entryId: c.entryId, holes: c.holes ?? [], courseHandicap: c.courseHandicap }));
  const settled = settleHoleGame(game, played, course?.holeHandicapOrder ?? null, totalHoles, t.sidePots, t.closestEntryId);

  // Someone can win only a side pot, and that still finishes the event.
  const sideWinners = settled.pots.flatMap((p) => [...p.winners.keys()]);
  const ladder = settled.ladder.length ? settled.ladder : sideWinners.length ? [[...new Set(sideWinners)]] : [];
  const top = settled.ladder[0] ?? [];
  // Everyone level means nobody won it.
  const champions = game !== 'skins' && top.length === played.length && top.length > 1 ? [] : top;
  const awards = champions.map((id) => ({ entryId: id, placement: 'champion', flight: null, path: [] as any[] }));
  return { settled, standings: { gross: ladder, net: [] } as Standings, awards };
}

/** The one-line result on a player's record. */
function gameLabel(scoring: HoleGame, id: string, game: Settled, won: string): string {
  if (scoring === 'skins') return won || 'No skins';
  if (scoring === 'nassau') {
    const n = game.score.get(id) ?? 0;
    return `Nassau, won ${n} of 3 bets`;
  }
  const n = game.score.get(id);
  if (n === undefined) return 'DNF';
  const pos = game.ladder.findIndex((g) => g.includes(id));
  const place = game.ladder.slice(0, pos).reduce((a, g) => a + g.length, 0) + 1;
  const text = `${game.ladder[pos].length > 1 ? `T${place}` : ordinal(place)} of ${game.score.size}`;
  return scoring === 'sixes' ? `${text}, ${n} points` : text;
}

// --- stroke play -----------------------------------------------------------
async function completeStrokePlay(tournamentId: string, entries: EntryLite[], rounds: number) {
  const scSnap = await db.collection('scorecards').where('tournamentId', '==', tournamentId).get();
  const cards = scSnap.docs.map((d) => d.data() as any);
  const expected = entries.filter((e) => e.status !== 'withdrawn').length * rounds;
  const complete = cards.filter((c) => c.status === 'complete');
  // DNF cards (closed by the deadline sweep) count toward "everything is in" —
  // one absent player must never freeze an event — but a DNF entry posts no
  // total and takes no place.
  const settled = complete.length + cards.filter((c) => c.status === 'dnf').length;
  if (settled < expected) return null; // still waiting on scorecards
  const only = onlyOneThere(cards);
  if (only) {
    if (only === 'unplayed') return { standings: { gross: [], net: [] } as Standings, awards: [] };
    return { standings: { gross: [only], net: [] } as Standings, awards: [{ entryId: only, placement: 'champion', flight: null, path: [] as any[] }] };
  }
  const dnfEntries = new Set(cards.filter((c) => c.status === 'dnf').map((c) => c.entryId));

  const grossByEntry = new Map<string, number>();
  const netByEntry = new Map<string, number>();
  let anyNet = false;
  for (const e of entries) {
    if (dnfEntries.has(e.id)) continue;
    const mine = complete.filter((c) => c.entryId === e.id);
    if (mine.length === 0) continue;
    grossByEntry.set(e.id, mine.reduce((a, c) => a + c.gross, 0));
    if (mine.every((c) => c.net != null)) {
      anyNet = true;
      netByEntry.set(e.id, mine.reduce((a, c) => a + (c.net as number), 0));
    }
  }

  // SANDBAGGING SIGNAL → organizer alert. A player who shoots dramatically
  // better than their claimed index predicts (gross ≥ ~6 under par+index per
  // round) is the tell; surface it to the market organizer as EVIDENCE (not an
  // auto-verdict) so catching a hustler isn't 100% manual eyeballing. Uses the
  // designated course's par when rated, else 72.
  const t = (await db.doc(`tournaments/${tournamentId}`).get()).data() as
    | { marketId: string; name: string; placeId?: string | null; handicapGroups?: unknown[] }
    | undefined;
  let par = 72;
  const parCourseId = (t as { placeId?: string } | undefined)?.placeId;
  if (parCourseId) {
    const c = (await db.doc(`courses/${parCourseId}`).get()).data() as
      | { teeSets?: { par: number }[] | null }
      | undefined;
    if (c?.teeSets?.length) par = c.teeSets[0].par;
  }
  for (const e of entries) {
    const total = grossByEntry.get(e.id);
    if (total == null) continue;
    const perRound = total / rounds;
    const expected = par + e.combinedIndex;
    if (perRound <= expected - 6) {
      const under = Math.round(expected - perRound);
      for (const u of e.userIds) {
        await db.collection('reports').add({
          reportedBy: 'system',
          targetType: 'user',
          targetId: u,
          marketId: t?.marketId ?? '',
          reason: `Possible sandbagging: shot ~${under} strokes better than a ${e.combinedIndex.toFixed(1)} index predicts in ${t?.name ?? 'an event'}.`,
          context: `avg gross ${perRound.toFixed(0)} vs expected ~${expected.toFixed(0)} (par ${par} + index). Review their history and consider a Tour Index.`,
          createdAt: FieldValue.serverTimestamp(),
          status: 'open',
          system: true,
        });
      }
    }
  }

  // Group equal totals into tie groups (addendum §3: ties split the combined
  // prize for the tied places evenly).
  const toTieGroups = (byEntry: Map<string, number>): string[][] => {
    const sorted = [...byEntry.entries()].sort((a, b) => a[1] - b[1]);
    const groups: string[][] = [];
    for (const [id, total] of sorted) {
      const last = groups[groups.length - 1];
      if (last && byEntry.get(last[0]) === total) last.push(id);
      else groups.push([id]);
    }
    return groups;
  };

  const grossGroups = toTieGroups(grossByEntry);
  const netGroups = anyNet ? toTieGroups(netByEntry) : [];

  const awards: { entryId: string; placement: string; flight: string | null; path: any[] }[] = [];
  const placeName = ['champion', 'runnerUp', 'semifinalist'];
  // Everyone in a tied group gets the placement for the group's first place.
  const awardPlaces = (ladder: string[][], flight: string) => {
    let place = 0;
    for (const group of ladder) {
      if (place >= 3) break;
      for (const id of group) awards.push({ entryId: id, placement: placeName[Math.min(place, 2)], flight, path: [] });
      place += group.length;
    }
  };
  // Handicap groups crown a champion each, and nobody wins the whole field.
  const byGroup = !!t?.handicapGroups?.length;
  if (!byGroup) awardPlaces(grossGroups, 'gross');
  if (netGroups.length) {
    for (const id of netGroups[0]) awards.push({ entryId: id, placement: 'flightWinner', flight: 'net', path: [] });
  }

  // FLIGHTS — each band competes among itself, GROSS. The band IS the
  // equalizer: a 14 against 12–16s needs no strokes, and handing them out
  // anyway double-corrects (Jack's rule: not everyone should always get
  // strokes — divisions first, strokes only in the dedicated net division).
  // Standings gain a `flight:X` division per band so a payout table can pay
  // flights directly; each band's low gross earns a flightWinner award.
  const standings: Standings = { gross: grossGroups, net: netGroups };
  const flightNames = [...new Set(entries.map((e) => e.flight).filter(Boolean))] as string[];
  for (const f of flightNames.sort()) {
    const inFlight = new Set(entries.filter((e) => e.flight === f).map((e) => e.id));
    const scoped = new Map([...grossByEntry].filter(([id]) => inFlight.has(id)));
    if (scoped.size === 0) continue;
    const ladder = toTieGroups(scoped);
    standings[`flight:${f}`] = ladder;
    if (byGroup) awardPlaces(ladder, f);
    else for (const id of ladder[0]) awards.push({ entryId: id, placement: 'flightWinner', flight: `Flight ${f}`, path: [] });
  }

  return { standings, awards };
}
