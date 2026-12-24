/**
 * Tournament detail — the registration page. Everything a player needs to make
 * an informed decision is shown BEFORE any payment (spec §5/§7):
 *   - the format + scoring in plain language, glossary terms tappable inline,
 *   - the FULL payout grid by division/place (with a sum-to-100 guard),
 *   - the itemized entry fee, verbatim: "$X to enter: $Y to the prizes, $Z fee",
 *   - eligibility, with the ineligibility reasons listed word-for-word.
 *
 * Reads come straight from Firestore; the entry itself goes through the
 * enterTournament callable, which is the authoritative eligibility + money gate.
 * The client eligibility check here is a courtesy that greys out the button.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { rememberPage } from '@/lib/returnTo';
import { useAuth } from '@/context/AuthContext';
import {
  Badge,
  Button,
  Card,
  Num,
  Rule,
  SectionHeader,
  Spinner,
  Term,
} from '@/components/ui';
import { formatCents, itemizeEntry } from '@/lib/money';
import { relativeDays, formatTeeTime } from '@/lib/format';
import { flightLabel, rangeLabel } from '@/lib/handicap';
import { GLOSSARY, roundLabel, strokesRule } from '@/lib/education';
import { AMATEUR_NOTE } from '@/lib/money';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
import {
  checkEligibility,
  type DerivedStats,
} from '@/lib/eligibility';
import { confirmEntryPayment, enterTournament, payMyShare, withdrawEntry } from '@/lib/callable';
import { PayoutNudge } from '@/features/payments/PayoutNudge';
import { PaymentSheet } from '@/features/payments/PaymentSheet';
import type { Format, Scoring, StrokesSetting, Tournament } from '@/types/models';
import {
  entryIndexes,
  useFormat,
  useTournament,
  useTournamentEntries,
  useTournamentMatches,
  useUsers,
} from './useTournaments';
import { EntryLinks } from '@/components/PlayerLink';
import { strokesOf } from './GameChoices';
import { roundDates } from '@/lib/roundSlots';
import { bracketSize } from './useTournaments';
import { PayoutGrid } from './PayoutGrid';
import { heldSpots, spotsTaken } from './spots';
import { ConfirmSpot, HostNote, HostTools, Purse, purseTotal, Waitlist } from './HostedEvent';
import { AcceptInvite, HoldForFriend, InviteFriend, useFriendHost, useMyInvite } from './PartnerInvite';
import { RegistrationForm, type RegistrationValue } from './RegistrationForm';
import { ChatThread } from '@/features/chat/ChatThread';
import { AskToJoin, GuestNote, HostRequests, useMyRequest } from '@/features/hosting/HostClub';
import { gameRules, potLines, potNote } from '@/lib/games';
import { isHoleGame } from '@/lib/holegames';

const DAY = 86_400_000;

const STATUS_BADGE: Record<string, string> = {
  draft: 'Draft',
  open: 'Open',
  filled: 'Full',
  closing: 'Locking',
  inProgress: 'In play',
  completing: 'Settling',
  complete: 'Final',
  cancelled: 'Cancelled',
};

const SCORING_BLURB: Partial<Record<Scoring, string>> = {
  matchPlay: 'Played hole by hole against one opponent. Win more holes than they do, not fewer total strokes. Ties on a hole are halved.',
  strokePlay: 'Every stroke counts toward a total over the round; the lowest total wins. Hole everything out. No gimmes in stroke play, your score is against the whole field.',
  stableford: 'Points per hole against a target, rewarding aggressive play. Highest points wins.',
  scramble: 'A team format: everyone hits, you play the best ball, and repeat until holed. Putt everything out. No gimmes outside match play.',
};

/** Format explanation with the load-bearing words made tappable (§5). */
function FormatExplainer({
  format,
  net,
  strokes,
  indexRange,
  grouped,
  oneMatch,
}: {
  format: Format;
  /** Two sides, one match: no bracket to explain. */
  oneMatch: boolean;
  strokes: StrokesSetting | undefined;
  /** The event's own net division, on top of the format. */
  net: { percent: number; only: boolean } | null;
  indexRange: [number, number] | null;
  /** Split by handicap, each group with its own winner. */
  grouped: boolean;
}) {
  const straightUp = strokes === 'none' || (format.scoring !== 'matchPlay' && !format.handicapAllowance && !net);
  const divisions = format.scoring === 'strokePlay' || format.scoring === 'stableford' || format.scoring === 'scramble';
  return (
    <div className="space-y-2 text-sm text-ink-soft">
      <p>
        <span className="font-display text-ink">
          {format.name}
        </span>
        , {format.teamSize > 1 ? `${format.teamSize}-player teams` : 'singles'}
        {!oneMatch && ', '}
        {oneMatch ? null : format.advancement === 'bracket' ? (
          <>single-elimination <Term word="bracket" def={GLOSSARY.bracket} /></>
        ) : (
          { singleRound: 'one round', cumulative: 'several rounds', roundRobin: 'round robin' }[format.advancement as string] ?? ''
        )}
      </p>
      <p>
        {gameRules(format) ?? (format.scoring === 'matchPlay' && format.teamSize > 1
          ? 'Played hole by hole against another team. Partners play a scramble: you both hit, pick the better ball and play from there. The lower team score wins the hole, and ties are halved.'
          : SCORING_BLURB[format.scoring])}
        {isHoleGame(format.scoring) && ' Putt everything out.'}
      </p>

      {/* The stroke rule, stated before anyone pays — never buried (§5). */}
      <p
        className={`rounded-md border p-2.5 ${
          straightUp
            ? 'border-tournament/30 bg-tournament/5 text-ink'
            : 'border-rule bg-paper-sunken text-ink'
        }`}
      >
        <span className="font-semibold mr-1.5 text-sm text-ink-soft">
          {straightUp ? 'No strokes' : strokes === 'either' ? 'Strokes or not' : 'Strokes'}
        </span>
        {strokes === 'none'
          ? 'Everyone plays straight up, whatever their handicap.'
          : strokes === 'either'
          ? 'Whoever started this is fine either way. You two agree on it before you tee off.'
          : net && isHoleGame(format.scoring)
          ? `Everyone gets strokes off the lowest handicap in the game, on the hardest holes, at ${Math.round(net.percent * 100)}% of the difference.`
          : net
          ? `${net.only ? 'Scores are net' : 'There are two sets of standings. Gross gives no strokes. Net does'}: ${Math.round(net.percent * 100)}% of your handicap comes off your total.`
          : strokesRule(format)}
      </p>
      {indexRange ? (
        <p className="text-xs text-ink-soft">
          Open to handicaps <span className="tnum">{rangeLabel(indexRange)}</span>. Your handicap is locked in when the draw is made.
        </p>
      ) : straightUp && format.scoring === 'strokePlay' ? (
        <p className="text-xs text-pine">
          {grouped ? 'The lowest score in your handicap group wins.' : 'No handicap needed. Lowest score wins.'}
        </p>
      ) : null}
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        {format.scoring === 'matchPlay' && (
          <Term word="match play" def={GLOSSARY['match play']} />
        )}
        {format.scoring === 'strokePlay' && (
          <Term word="stroke play" def={GLOSSARY['stroke play']} />
        )}
        {format.scoring === 'skins' && <Term word="skins" def={GLOSSARY.skins} />}
        {format.scoring === 'scramble' && (
          <Term word="scramble" def={GLOSSARY.scramble} />
        )}
        {divisions && (net || format.scoringMode === 'net' || format.scoringMode === 'both') && (
          <Term word="net" def={GLOSSARY.net} />
        )}
        {divisions && !!net && !net.only && format.scoringMode !== 'net' && (
          <Term word="gross" def={GLOSSARY.gross} />
        )}
      </p>
    </div>
  );
}

/** When each round is played, shown before anyone enters. */
function RoundTimes({ tournament, field }: { tournament: Tournament; field: number }) {
  const first = tournament.firstRoundAt?.toMillis();
  const size = bracketSize(tournament.status === 'open' ? tournament.maxEntries : field);
  return (
    <div className="mt-6">
      <SectionHeader>When you play</SectionHeader>
      {first ? (
        <>
          <ol className="-mt-2 border-b-[3px] border-ink">
            {roundDates(first, Math.log2(size)).map((ms, i) => (
              <li key={ms} className="flex justify-between gap-3 border-t-[3px] border-ink py-3 first:border-t-0">
                <span className="font-display text-lg font-bold">{roundLabel(size / 2 ** i)}</span>
                <span className="tnum text-right font-semibold">{formatTeeTime(new Date(ms))}</span>
              </li>
            ))}
          </ol>
          <p className="mt-3">
            Those are the set tee times. You and your opponent get a chat and can agree to play earlier, or up to four days
            later. It locks two days before, and if you haven't agreed on another time, the set one stands. You pick the
            course together.
          </p>
        </>
      ) : (
        <p>
          You and your opponent pick the time. Once you're paired, you each have 48 hours to send at least three times you
          can play. If only one of you does, that player goes through.
        </p>
      )}
    </div>
  );
}

export function TournamentDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { profile, fbUser } = useAuth();
  const { tournament, loading } = useTournament(id);
  const format = useFormat(tournament?.formatId);
  const entries = useTournamentEntries(id);
  const matches = useTournamentMatches(
    tournament && ['inProgress', 'completing', 'complete'].includes(tournament.status) ? id : undefined,
  );
  const creator = useUsers(tournament?.createdBy ? [tournament.createdBy] : []);
  const [params, setParams] = useSearchParams();
  const [courseName, setCourseName] = useState<string | null>(null);
  useEffect(() => {
    const pid = tournament?.placeId;
    if (!pid) return;
    getDoc(doc(db, 'courses', pid))
      .then((snap) => setCourseName((snap.data() as { name?: string } | undefined)?.name ?? null))
      .catch(() => setCourseName(null));
  }, [tournament?.placeId]);

  const myInvite = useMyInvite(fbUser?.uid, id);
  const inviteId = params.get('invite');
  const friendHost = useFriendHost(inviteId);
  const [reg, setReg] = useState<RegistrationValue>({ partnerId: '', teamName: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A paid entry in progress: the server has reserved the slot and handed back
  // a clientSecret; the card form below completes (or abandons) it.
  const [pendingPayment, setPendingPayment] = useState<{
    entryId: string;
    clientSecret: string;
    paymentMode: 'authorize' | 'setup';
  } | null>(null);
  const payRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pendingPayment) payRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [pendingPayment]);
  const [justEntered, setJustEntered] = useState(false);
  const [asked, setAsked] = useState(false);
  const request = useMyRequest('event', id, fbUser?.uid, !!tournament?.hosting?.hostMustApprove);
  const [shareCopied, setShareCopied] = useState(false);

  // Best-effort derived stats for the courtesy eligibility check. The Cloud
  // Function recomputes these authoritatively; here we approximate and lean
  // permissive on anything we cannot compute client-side (spec note).
  const [attestedRounds, setAttestedRounds] = useState<number | null>(null);
  useEffect(() => {
    const uid = fbUser?.uid;
    if (!uid) return;
    getDocs(
      query(
        collection(db, 'rounds'),
        where('userId', '==', uid),
        where('source', '==', 'attested'),
      ),
    )
      .then((snap) => setAttestedRounds(snap.size))
      .catch(() => setAttestedRounds(0));
  }, [fbUser?.uid]);

  // The creator lands here straight from "Start a game" with ?join=1: start
  // their own entry immediately (a game the creator isn't in is nobody's game).
  // Singles only — a team entry needs a partner picked first. The server
  // re-checks eligibility and shows its reason if it refuses.
  const [autoJoinFired, setAutoJoinFired] = useState(false);
  useEffect(() => {
    const me = fbUser?.uid;
    if (autoJoinFired || params.get('join') !== '1') return;
    if (!tournament || !format || entries === null || !me || !profile) return;
    setAutoJoinFired(true);
    params.delete('join');
    setParams(params, { replace: true });
    if (tournament.createdBy !== me || tournament.status !== 'open' || (format.teamSize ?? 1) > 1) return;
    if (entries.some((e) => e.userIds.includes(me) && e.status !== 'withdrawn')) return;
    void onEnter(); // hoisted declaration; this render passed the loading guard
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoJoinFired, tournament, format, entries, fbUser?.uid, profile]);

  if (loading || !tournament) {
    return loading ? (
      <Spinner />
    ) : (
      <div className="mx-auto max-w-sheet px-4 py-10 text-center text-ink-soft">
        <p>This tournament could not be found.</p>
        <Button variant="ghost" className="mt-4" onClick={() => nav('/tournaments')}>
          Back to tournaments
        </Button>
      </div>
    );
  }

  const uid = fbUser?.uid;
  const myEntry = entries?.find((e) => uid && e.userIds.includes(uid) && e.status !== 'withdrawn');
  const isCreator = !!uid && tournament.createdBy === uid;
  const free = tournament.entryFeeCents === 0;
  const winnerTakeAll =
    (tournament.payoutTable?.length ?? 0) > 0 &&
    (tournament.payoutTable ?? []).every((r) => r.place === 1);
  const hasAddedPrize =
    tournament.prizeType === 'sponsoredPrizes' && (tournament.sponsoredPrizes?.length ?? 0) > 0;
  const teamSize = format?.teamSize ?? 1;
  // What one player pays. Partners each pay their own half.
  const item = itemizeEntry(tournament.entryFeeCents / teamSize, tournament.adminFeePercent, {
    teamSize: 1,
    maxEntries: tournament.maxEntries,
  });
  const field = tournament.entryIds?.length ?? 0;
  const held = heldSpots(tournament);
  // A held spot is open to the friend whose link this is, and to the captain who held it.
  const full = spotsTaken(tournament) - (held.some((h) => h.by === uid || h.by === friendHost) ? 1 : 0) >= tournament.maxEntries;
  const projectedN = Math.max(field, tournament.minEntries);
  const projectedPool = tournament.entryFeeCents * projectedN;
  const oneMatch = tournament.maxEntries === 2;
  const hosted = purseTotal(tournament) > 0;
  const runsIt = profile?.role === 'admin' || (profile?.role === 'organizer' && isCreator);

  // Derived stats — real where cheap, permissive otherwise (courtesy only).
  const derived: DerivedStats | null = profile
    ? {
        // Count the user's non-withdrawn entries as a proxy for completed events.
        eventsCompleted: (entries ?? []).filter(
          (e) => uid && e.userIds.includes(uid) && e.status !== 'withdrawn',
        ).length,
        attestedRounds: attestedRounds ?? 0,
        // Attendance can't be reconstructed client-side — pass a permissive 1.
        attendanceRate: 1,
        accountAgeDays: profile.createdAt
          ? (Date.now() - profile.createdAt.toMillis()) / DAY
          : 9999,
        // Card details are collected inline at entry — never a blocker.
        hasPaymentMethod: true,
      }
    : null;

  const elig =
    profile && derived
      ? checkEligibility(profile, tournament, derived)
      : { eligible: false, reasons: ['Sign in to check eligibility.'] };

  const regValid = teamSize <= 1 || reg.partnerId.length > 0;
  const isMatchPlay = format?.scoring === 'matchPlay';
  const isSkins = format?.scoring === 'skins';
  const pots = potLines(format?.scoring, projectedPool, tournament.sidePots);
  const hosting = tournament.hosting?.hostMustApprove ? tournament.hosting : null;
  const mustAsk = !!hosting && !isCreator && request !== 'accepted';
  const creatorName = tournament.creatorName ?? creator[tournament.createdBy]?.displayName ?? null;
  const ready = (s?: string) => ['authorized', 'methodSaved', 'captured'].includes(s ?? '');
  const myShare = uid ? myEntry?.shares?.[uid]?.paymentStatus : undefined;
  const partnerIdx = myEntry?.shares ? myEntry.userIds.findIndex((u) => u !== uid) : -1;
  const partner = partnerIdx >= 0 ? (myEntry!.displayNames?.[partnerIdx] ?? 'Your partner') : null;
  const needsMyHalf = !!myEntry && !!partner && !ready(myShare);
  const partnerPaid = partnerIdx >= 0 && ready(myEntry!.shares![myEntry!.userIds[partnerIdx]]?.paymentStatus);
  const startsAt = tournament.startsAt ?? null;

  async function onEnter() {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      const res = await enterTournament({
        tournamentId: id,
        ...(inviteId ? { inviteId } : {}),
        ...(teamSize > 1
          ? { partnerId: reg.partnerId, teamName: reg.teamName || undefined }
          : {}),
      });
      if (res.data.invited) {
        setAsked(true); // a free team: in once the partner accepts
      } else if (res.data.entryId && res.data.clientSecret && res.data.paymentMode) {
        setPendingPayment({
          entryId: res.data.entryId,
          clientSecret: res.data.clientSecret,
          paymentMode: res.data.paymentMode,
        });
      } else {
        setJustEntered(true); // free event — entered outright
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Accept a paid team, or finish a card form left half done. */
  async function onPayShare() {
    if (!myEntry) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await payMyShare({ entryId: myEntry.id });
      if (data.clientSecret) setPendingPayment({ ...data, clientSecret: data.clientSecret });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onWithdraw() {
    if (!myEntry) return;
    if (!window.confirm(partner ? `Take your team out? ${partner} will be told, and nobody is charged.` : 'Withdraw your entry?')) return;
    setBusy(true);
    setError(null);
    try {
      await withdrawEntry({ entryId: myEntry.id });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav('/tournaments')} className="btn-quiet mb-4 px-0">
        ← Tournaments
      </button>

      {inviteId && <div className="mb-6"><AcceptInvite inviteId={inviteId} tournament={tournament} /></div>}

      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl">{tournament.name}</h1>
          <p className="mt-1 text-sm text-ink-faint">
            <Num>{field}</Num> of <Num>{tournament.maxEntries}</Num> {teamSize > 1 ? 'teams' : 'players'} in{held.length > 0 && `, ${held.length} held for ${held.length === 1 ? 'a friend' : 'friends'}`}
            {tournament.minEntries < tournament.maxEntries && (
              <>
{', runs with '}<Num>{tournament.minEntries}</Num> or more
              </>
            )}
            {creatorName && (
              <>
{', by '}
                <Link to={`/players/${tournament.createdBy}`} className="underline underline-offset-2">
                  {creatorName}
                </Link>
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {tournament.status === 'open' && (
            <button
              className="btn-quiet px-2 py-1 text-xs"
              onClick={async () => {
                const url = window.location.href;
                const shareData = { title: tournament.name, text: hosted
                    ? `${tournament.name}: free entry, ${formatCents(purseTotal(tournament))} in prizes`
                    : `Join my game on The Draw: ${tournament.name}`, url };
                try {
                  if (navigator.share) await navigator.share(shareData);
                  else {
                    await navigator.clipboard.writeText(url);
                    setShareCopied(true);
                    setTimeout(() => setShareCopied(false), 2000);
                  }
                } catch {
                  /* user dismissed the share sheet */
                }
              }}
            >
              {shareCopied ? 'Link copied' : 'Share'}
            </button>
          )}
          <Badge tone={tournament.status === 'open' && !full ? 'fresh' : 'neutral'}>
            {tournament.status === 'open' && full ? 'Full' : (STATUS_BADGE[tournament.status] ?? tournament.status)}
          </Badge>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="bg-ink px-3 py-1 font-bold text-white">{strokesOf(tournament, format ?? undefined)}</span>
        <span className="font-semibold">{free ? 'Free to enter' : `${formatCents(item.chargeCents)} to enter`}</span>
        <Link to="/how" className="inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4">
          How it works
        </Link>
      </div>
      {!myEntry && !justEntered && !asked && !pendingPayment && !full && tournament.status === 'open' && (
        <Button className="mt-2 w-full" onClick={() => payRef.current?.scrollIntoView({ behavior: 'smooth' })}>
          {free ? 'Enter free' : `Enter for ${formatCents(item.chargeCents)}`}
        </Button>
      )}

      <HostNote tournament={tournament} host={creator[tournament.createdBy]} />

      {/* When and where — for an instant game the creator already booked the
          tee time; the field needs to see it before they commit. */}
      {startsAt && (
        <div className="mt-3 rounded-sm border border-rule-strong bg-paper-raised p-3 text-sm">
          <div className="flex justify-between gap-3">
            <span className="text-ink-soft">Tee time</span>
            <span className="text-right text-ink">
              {formatTeeTime(startsAt)}, {relativeDays(startsAt)}
            </span>
          </div>
          <div className="mt-1 flex justify-between gap-3">
            <span className="text-ink-soft">Course</span>
            <span className="text-right text-ink">
              {courseName ?? (tournament.placeId ? 'Loading…' : 'Not picked yet')}
            </span>
          </div>
          <p className="mt-2 border-t border-rule pt-2 text-xs text-ink-faint">
            {tournament.seriesId ? 'Each group books its own' : tournament.isInstant && !hosting ? 'Whoever started it books the' : 'The host books the'} tee time with the course
            {tournament.isInstant && tournament.maxEntries * teamSize > 4 ? ', one for each group of up to four' : ''}.{' '}
            <span className="text-ink">{TEE_TIME_NOTE}</span>
          </p>
          {hosting && (
            <div className="mt-2">
              <GuestNote hosting={hosting} />
            </div>
          )}
        </div>
      )}

      {format?.advancement === 'bracket' && !startsAt && tournament.maxEntries > 2 && (
        <RoundTimes tournament={tournament} field={field} />
      )}

      {uid && !isCreator && !myEntry && creatorName && tournament.status === 'open' && (
        <Link to={`/messages/to/${tournament.createdBy}?about=event:${tournament.id}`} className="btn-ghost mt-3 w-full">
          Ask {creatorName} a question
        </Link>
      )}

      {isCreator && !hosted && !myEntry && tournament.status === 'open' && !pendingPayment && !justEntered && (
        <div className="mt-3 rounded-sm border border-tournament bg-tournament/5 p-3 text-sm text-ink">
          You started this game but you’re not in it yet.{' '}
          <span className="text-ink-soft">Enter below to take your spot.</span>
        </div>
      )}

      {/* Up top: a partner arrives from a text and has a day to answer. */}
      {needsMyHalf && !pendingPayment && (
        <Card className="mt-4 border-tournament p-4">
          <h2 className="text-xl">
            {uid === myEntry.captainId ? 'Finish paying your half' : `${partner} wants you as a partner`}
          </h2>
          <p className="mt-1 text-sm text-ink-soft">
            Your half is <Num className="text-ink">{formatCents(item.chargeCents)}</Num>, held now and only charged if
            the game is on. {partnerPaid ? `${partner} already paid theirs.` : `${partner} pays their own.`}
          </p>
          {tournament.status === 'open' && (
            <div className="mt-4 flex gap-3">
              <Button variant="primary" className="flex-1" disabled={busy} onClick={onPayShare}>
                {busy ? '…' : uid === myEntry.captainId ? 'Pay my half' : 'Accept and pay'}
              </Button>
              <Button variant="ghost" className="flex-1" disabled={busy} onClick={onWithdraw}>
                {uid === myEntry.captainId ? 'Withdraw' : 'No thanks'}
              </Button>
            </div>
          )}
        </Card>
      )}

      {hosting && isCreator && uid && tournament.status === 'open' && <HostRequests scope="event" id={tournament.id} uid={uid} />}
      {myEntry && <ConfirmSpot tournament={tournament} entry={myEntry} />}
      {runsIt && (
        <HostTools
          tournament={tournament}
          entries={(entries ?? []).filter((e) => e.status !== 'withdrawn')}
        />
      )}

      {tournament.description && !tournament.description.startsWith('Instant event') && (
        <p className="mt-3 whitespace-pre-wrap text-ink-soft">
          {tournament.description}
        </p>
      )}

      {(tournament.status === 'inProgress' || tournament.status === 'complete') && !(oneMatch && isMatchPlay) && (
        <div className="mt-4 flex gap-2">
          {format?.advancement === 'bracket' ? (
            <Button variant="ghost" className="flex-1" onClick={() => nav(`/tournaments/${tournament.id}/bracket`)}>
              View bracket
            </Button>
          ) : (
            <Button variant="ghost" className="flex-1" onClick={() => nav(`/tournaments/${tournament.id}/leaderboard`)}>
              Leaderboard
            </Button>
          )}
        </div>
      )}

      {/* Enter your score — for a stroke-play event this is THE action after the
          round, and the form lives on its own page nothing else linked to. */}
      {myEntry &&
        tournament.status === 'inProgress' &&
        !!format &&
        format.advancement !== 'bracket' && (
          <Button
            variant="primary"
            className="mt-4 w-full"
            onClick={() => nav(`/tournaments/${tournament.id}/scorecard`)}
          >
            Enter your score
          </Button>
        )}

      {/* The player's live match — the single most important link on this page.
          Every deadline in the forfeit ladder counts down on the other side of it. */}
      {myEntry &&
        (() => {
          const mine = (matches ?? []).filter((m) => m.entryIds.includes(myEntry.id));
          const live =
            mine.find((m) =>
              ['scheduling', 'scheduled', 'awaitingResult', 'awaitingConfirmation'].includes(m.status),
            ) ?? null;
          if (!live) {
            const last = mine.find((m) => ['complete', 'forfeited', 'voided', 'voidedWeather'].includes(m.status));
            if (!last) return null;
            return (
              <button
                onClick={() => nav(`/matches/${last.id}`)}
                className="mt-4 flex w-full items-center justify-between rounded-sm border border-rule-strong bg-paper-raised p-3 text-left"
              >
                <span className="font-semibold text-sm text-ink">Your match result</span>
                <span className="text-tournament">→</span>
              </button>
            );
          }
          const needsAction =
            live.status === 'scheduling' || live.status === 'awaitingConfirmation';
          return (
            <button
              onClick={() => nav(`/matches/${live.id}`)}
              className={`mt-4 flex w-full items-center justify-between rounded-sm border p-3 text-left ${
                needsAction ? 'border-tournament bg-tournament/5' : 'border-rule-strong bg-paper-raised'
              }`}
            >
              <span>
                <span className="font-semibold text-sm text-ink">
                  Your match
                </span>
                <span className="block text-xs text-ink-soft">
                  {live.status === 'scheduling' && live.scheduling.defaultTime
                    ? `You play ${formatTeeTime(live.scheduling.defaultTime)} unless you two agree on another time.`
                    : live.status === 'scheduling'
                    ? 'Needs scheduling. Post your availability before the deadline.'
                    : live.status === 'scheduled'
                      ? 'Set. Book the tee time, chat, and keep score inside.'
                      : live.status === 'awaitingResult'
                        ? 'In play. Live scoring and the result are inside.'
                        : 'A result is waiting on confirmation.'}
                </span>
              </span>
              <span className="text-tournament">→</span>
            </button>
          );
        })()}

      {/* Format + scoring, plain language */}
      <div className="mt-6">
        <SectionHeader>Format</SectionHeader>
        {format ? (
          <FormatExplainer
            format={format}
            net={
              tournament.handicapAllowanceOverride
                ? { percent: tournament.handicapAllowanceOverride.percent, only: tournament.divisionMode === 'netOnly' }
                : null
            }
            strokes={tournament.strokes}
            oneMatch={oneMatch}
            indexRange={tournament.eligibility.indexRange}
            grouped={!!tournament.handicapGroups}
          />
        ) : (
          <p className="text-sm text-ink-faint">Loading format…</p>
        )}
      </div>

      {/* House rules — argued on the first tee exactly never, because they're
          stated here, before anyone enters. */}
      {tournament.rules && (
        <div className="mt-6">
          <SectionHeader>House rules</SectionHeader>
          <Card className="p-4">
            <p className="whitespace-pre-wrap text-sm text-ink-soft">{tournament.rules}</p>
          </Card>
        </div>
      )}

      {/* Payout grid */}
      <div className="mt-6">
        <SectionHeader
          right={
            <span className="text-xs text-ink-faint">
              {hosted || hasAddedPrize ? 'Put up by the host' : free ? '' : 'From player stakes'}
            </span>
          }
        >
          Payouts
        </SectionHeader>
        {/* A free event has no pot — a percentage grid would be meaningless. */}
        {free ? (
          !hasAddedPrize && !hosted && <p className="text-sm text-ink-soft">No prizes in this one.</p>
        ) : pots ? (
          <div className="divide-y divide-rule">
            {pots.map((p) => (
              <div key={p.label} className="flex justify-between gap-3 py-2 text-ink">
                <span>{p.label}</span>
                <Num>{formatCents(p.cents)}</Num>
              </div>
            ))}
          </div>
        ) : (
          <PayoutGrid rows={tournament.payoutTable} poolCents={projectedPool} />
        )}
        {!free && teamSize > 1 && <p className="mt-1 text-sm text-ink-soft">Partners split it evenly, and each is paid their own half.</p>}
        {!free && (
          <p className="mt-1 text-xs text-ink-faint">
            {tournament.maxEntries > 2 && (
              <>
                That's with <Num>{projectedN}</Num> {teamSize > 1 ? 'teams' : 'players'} in
                {tournament.status === 'open' && projectedN < tournament.maxEntries ? ', and it grows as more join' : ''}.{' '}
              </>
            )}
            {pots ? potNote(format?.scoring, tournament.sidePots) : !isMatchPlay && 'Players who tie split those places evenly.'}
          </p>
        )}
        {tournament.handicapGroups && (
          <div className="mb-3">
            <p className="text-sm">
              {tournament.handicapGroups.length} handicap groups, each with its own winners{purseTotal(tournament) > 0 && ' and prizes'}.
              {teamSize > 1 && ' Partners go by the average of their two handicaps.'}
            </p>
            <ul className="mt-2 grid gap-2 sm:grid-cols-3">
              {tournament.handicapGroups.map((g) => {
                const mine = teamSize === 1 && !!profile && profile.handicap.index >= g.min && profile.handicap.index <= g.max + 0.05;
                return (
                  <li key={g.min} className={`border-2 border-ink px-3 py-2 text-sm font-bold ${mine ? 'bg-ink text-white' : 'bg-white'}`}>
                    {rangeLabel([g.min, g.max])}
                    {mine && <span className="block font-medium">Your group</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <Purse tournament={tournament} />
        {tournament.prizeType === 'sponsoredPrizes' && tournament.sponsoredPrizes && (
          <div className="mt-2 divide-y divide-rule text-sm">
            {tournament.sponsoredPrizes.map((p) => (
              <div key={p.place} className="flex justify-between py-1.5">
                <span className="text-ink">
                  {p.place}. {p.description}
                </span>
                <span className="text-ink-faint">{p.value}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Entry fee itemization (§7) — skipped for free events */}
      <div className="mt-6">
        <SectionHeader>Cost to enter</SectionHeader>
        {free ? (
          <Card className="p-4">
            <p className="text-lg text-pine">Free to enter</p>
            {(hasAddedPrize || hosted) && (
              <p className="mt-2 text-sm text-ink-soft">The host puts up the prizes.</p>
            )}
            {!startsAt && <p className="mt-2 text-sm text-ink">{TEE_TIME_NOTE}</p>}
          </Card>
        ) : (
          <Card className="p-4">
            <p className="text-ink">
              <Num className="text-lg">{item.line}</Num>
            </p>
            {teamSize > 1 && <p className="mt-1 text-sm text-ink-soft">That's per player. Partners each pay their own.</p>}
            <Rule className="my-3" />
            <div className="space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-ink-soft">Goes to the prizes</span>
                <Num className="text-pine">{formatCents(item.prizeCents)}</Num>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-soft">Fee</span>
                <Num>{formatCents(item.adminCents)}</Num>
              </div>
              <div className="flex justify-between border-t border-rule pt-1 font-semibold">
                <span className="text-ink">You pay</span>
                <Num>{formatCents(item.chargeCents)}</Num>
              </div>
            </div>
            {/* What the fee buys — shown at the moment of payment, so nobody
                wonders. $3 to $20 a player: the fee prices the work, not the pot. */}
            <p className="mt-3 border-t border-rule pt-2 text-xs text-ink-faint">
              The fee pays for running the game, settling disputes and sending
              the winner their money. It is never more than $20 per player.
            </p>
            <p className="mt-2 text-xs text-pine">
              You're only charged if the game is on. If it doesn't fill or it's
              canceled, you pay nothing.
            </p>
            <p className="mt-2 text-sm text-ink">
              {TEE_TIME_NOTE}
            </p>
          </Card>
        )}
      </div>

      {/* The field — who you'd be playing against, BEFORE you enter. Names and
          frozen indexes are public by design (denormalized on entries), and a
          league is the same faces weekly: show them. */}
      {(entries ?? []).filter((e) => e.status !== 'withdrawn').length > 0 && (
        <div className="mt-6">
          <SectionHeader>Who's in</SectionHeader>
          <div className="divide-y divide-rule">
            {(entries ?? [])
              .filter((e) => e.status !== 'withdrawn')
              .sort((a, b) => a.combinedIndex - b.combinedIndex)
              .map((e) => (
                <div key={e.id} className="flex items-center justify-between py-1.5 text-sm">
                  <span className="min-w-0 truncate text-ink">
                    <EntryLinks entry={e} users={{}} />{' '}
                    {e.flight && <Badge tone="neutral">{flightLabel(e.flight)}</Badge>}
                  </span>
                  <span className="ml-3 shrink-0 text-right text-ink-faint">
                    <Num>{entryIndexes(e)}</Num>
                    {e.shares && !ready(e.paymentStatus) && <span className="block">Waiting on a partner</span>}
                  </span>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Registration window */}
      <div className="mt-6">
        <SectionHeader>Entries</SectionHeader>
        <div className="space-y-1 text-sm text-ink-soft">
          <div className="flex justify-between">
            <span>Opens</span>
            <span className="text-ink">{formatTeeTime(tournament.registrationOpens)}</span>
          </div>
          <div className="flex justify-between">
            <span>Closes</span>
            <span className="text-ink">
              {formatTeeTime(tournament.registrationCloses)} ·{' '}
              {relativeDays(tournament.registrationCloses)}
            </span>
          </div>
        </div>
      </div>

      {/* Stake mechanics — shown to a prospective joiner on a paid event, so
          the hold → capture-at-lock → payout → release story is clear before
          they commit a card. */}
      {!free && !myEntry && tournament.status === 'open' && (
        <Card className="mt-6 p-4">
          <p className="font-semibold text-sm text-ink-faint">
            How the stake works
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-soft">
            <li>
              Your <Num className="text-ink">{formatCents(item.chargeCents)}</Num> is{' '}
              <span className="text-ink">held, not charged</span>, when you join.
            </li>
            <li>It's charged only once entries close and the game is on.</li>
            <li>
              {winnerTakeAll
                ? 'The winner gets the whole pot.'
                : isSkins && !tournament.sidePots
                  ? 'The whole pot goes to whoever wins skins.'
                  : 'The whole pot goes to the prizes above.'}{' '}
              The fee is already in your price.
            </li>
            <li>
              {isMatchPlay
                ? "When the match is over, one side reports the score and the other confirms it. If the loser reports it, it's final right away. A win typed in needs a photo of the scorecard and gives the other side 24 hours. A dispute holds the money until an organizer decides."
                : 'Scores are confirmed by someone else in the game before anyone is paid. A dispute holds the money until an organizer decides.'}
            </li>
            <li>If it doesn't fill or is canceled, the hold is released. You pay nothing.</li>
          </ul>
          <p className="mt-3 border-t border-rule pt-3 text-sm text-ink-soft">{AMATEUR_NOTE}</p>
        </Card>
      )}

      <Rule className="my-8" />

      {/* Field chat — self-serve events organize their own tee times here.
          Entered players AND the creator (who's a thread member from creation,
          so they can organize before paying their own entry). */}
      {(myEntry || isCreator) && (tournament.status === 'open' || tournament.status === 'inProgress') && (
        <div className="mb-8">
          <SectionHeader>Event chat</SectionHeader>
          <p className="mb-2 text-xs text-ink-faint">
            Everyone who's in can post here.
          </p>
          <Card className="p-4">
            <ChatThread threadId={tournament.id} />
          </Card>
        </div>
      )}

      {/* Eligibility + enter */}
      <div ref={payRef} />
      {pendingPayment ? (
        <Card className="p-4">
          <p className="font-semibold mb-1 text-sm text-ink">
            {pendingPayment.paymentMode === 'authorize'
              ? `Hold ${formatCents(item.chargeCents)} on your card`
              : 'Save your card for this entry'}
          </p>
          <p className="mb-4 text-xs text-ink-faint">
            {pendingPayment.paymentMode === 'authorize'
              ? "Your card is held, not charged. It's charged only once entries close; if it doesn't fill or is canceled, the hold is released in full."
              : 'Registration closes more than 5 days out, so your card is saved now and charged only once entries close. If it doesn’t fill or is canceled, nothing is charged.'}
          </p>
          <PaymentSheet
            clientSecret={pendingPayment.clientSecret}
            mode={pendingPayment.paymentMode}
            submitLabel={
              pendingPayment.paymentMode === 'authorize'
                ? `Hold ${formatCents(item.chargeCents)}`
                : 'Save card & enter'
            }
            onSuccess={async () => {
              await confirmEntryPayment({ entryId: pendingPayment.entryId });
              setPendingPayment(null);
              setJustEntered(true);
            }}
            onCancel={async () => {
              // On a team, closing the form isn't a no: they can still pay or say no below.
              if (myEntry?.shares && uid !== myEntry.captainId) {
                setPendingPayment(null);
                return;
              }
              // Abandoning the card form abandons the entry — release the slot
              // instead of leaving a pending entry to lapse at close.
              try {
                await withdrawEntry({ entryId: pendingPayment.entryId });
              } catch {
                /* close may have passed; the lapse sweep cleans up */
              }
              setPendingPayment(null);
            }}
          />
        </Card>
      ) : needsMyHalf ? null : myEntry ? (
        <div className="space-y-3">
          <div className="rounded-sm border border-pine/40 bg-pine/10 p-3 text-sm text-pine">
            {partner && !partnerPaid ? (
              <>
                Your half is set. Waiting for {partner} to accept and pay theirs. If they don't within 24 hours, your
                spot is released and you aren't charged.
              </>
            ) : myEntry.paymentStatus === 'pendingAuthorization' ? (
              <>Your spot is reserved but payment was never completed. Withdraw and re-enter to fix it.</>
            ) : (
              <>
                You're in.{' '}
                {free
                  ? ''
                  : (myShare ?? myEntry.paymentStatus) === 'authorized'
                  ? 'Your stake is held on your card. Charged only once entries close.'
                  : (myShare ?? myEntry.paymentStatus) === 'methodSaved'
                    ? 'Your card is saved. Charged only once entries close.'
                    : myEntry.paymentStatus === 'captured'
                      ? 'Entries are closed and your stake is in the pot.'
                      : ''}
                {myEntry.seed && !oneMatch ? (
                  <>
                    {' '}Seed <Num>{myEntry.seed}</Num>.
                  </>
                ) : null}
              </>
            )}
          </div>
          {uid && teamSize === 1 && tournament.status === 'open' && !tournament.isInstant && !hosting && !oneMatch && (
            <HoldForFriend tournament={tournament} uid={uid} />
          )}
          {tournament.status === 'open' && (
            <Button variant="ghost" className="w-full" disabled={busy} onClick={onWithdraw}>
              {busy ? '…' : 'Withdraw entry'}
            </Button>
          )}
        </div>
      ) : asked ? (
        <div className="rounded-sm border border-pine/40 bg-pine/10 p-4 text-sm text-ink">
          We asked your partner. You're both in as soon as they accept, and we'll tell you when they do.
        </div>
      ) : justEntered ? (
        <div className="rounded-sm border border-pine/40 bg-pine/10 p-4 text-sm text-pine">
          <p className="font-display">You're in</p>
          <p className="mt-1 text-ink-soft">
            {free
              ? 'You are entered.'
              : "You're entered. Your card is held and charged only once entries close."}
            {isMatchPlay && ' Once your opponent is in, your match page opens here. Book the tee time and chat there.'}
          </p>
        </div>
      ) : !fbUser ? (
        <Button
          variant="primary"
          className="w-full"
          disabled={full || tournament.status !== 'open'}
          onClick={() => {
            rememberPage();
            nav('/join');
          }}
        >
          {full
            ? 'Full'
            : tournament.status !== 'open'
              ? 'Entries closed'
              : free
                ? 'Enter free'
                : `Enter for ${formatCents(item.chargeCents)}`}
        </Button>
      ) : (
        <div className="space-y-4">
          {!elig.eligible && (
            <div className="rounded-sm border border-tournament/30 bg-tournament/10 p-3">
              <p className="font-semibold text-sm text-tournament">
                Not eligible yet
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-soft">
                {elig.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          {mustAsk && elig.eligible && tournament.status === 'open' && !full && (
            <div className="space-y-2">
              <p className="text-sm text-ink-soft">The host picks who plays. If they say yes, you enter and pay here.</p>
              <AskToJoin scope="event" id={tournament.id} status={request} />
            </div>
          )}

          {teamSize > 1 && (
            <RegistrationForm
              teamSize={teamSize}
              halfCents={free ? 0 : item.chargeCents}
              value={reg}
              onChange={setReg}
              acceptedPartner={
                myInvite?.partnerId ? { id: myInvite.partnerId, name: myInvite.partnerName ?? 'Your friend' } : null
              }
            >
              <InviteFriend
                tournamentId={tournament.id}
                eventName={tournament.name}
                teamName={reg.teamName}
                free={free}
                invite={myInvite}
                heldUntil={held.find((h) => h.by === uid)?.until ?? null}
              />
            </RegistrationForm>
          )}

          {mustAsk && elig.eligible && !full && tournament.status === 'open' ? null : full && free && uid && teamSize === 1 && tournament.status === 'open' ? (
            <Waitlist tournament={tournament} uid={uid} />
          ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || full || !elig.eligible || !regValid || tournament.status !== 'open'}
            onClick={onEnter}
          >
            {busy
              ? 'Entering…'
              : full
                ? 'Full'
                : tournament.status !== 'open'
                  ? 'Entries closed'
                  : free
                    ? 'Enter free'
                    : `Enter for ${formatCents(item.chargeCents)}`}
          </Button>
          )}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-error">{error}</p>}
      {/* Last on the page: it matters once you win, not before you know when you tee off. */}
      {myEntry && !free && ['open', 'filled', 'closing', 'inProgress'].includes(tournament.status) && <PayoutNudge />}
    </div>
  );
}

