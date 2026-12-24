/**
 * The competitor's match hub. The auto-generated PRE-MATCH EDUCATION CARD sits at
 * the top (spec §5 — the highest-leverage retention feature): who, the indexes,
 * how many strokes fall and where, and the match-play primer. Below it the
 * scheduling / result state machine is driven entirely by `match.status`:
 *
 *   scheduling         → multi-date availability + 48h deadline + extension
 *   scheduled          → agreed time/place, then submit the result
 *   awaitingResult     → submit the result
 *   awaitingConfirmation → the other party confirms or disputes (silence = auto)
 *   complete/forfeited/voidedWeather → the outcome
 *
 * Reads are realtime; every state transition goes through a callable so the
 * ladder stays deterministic and authoritative (§5).
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import {
  Badge,
  Button,
  Card,
  Num,
  Rule,
  SectionHeader,
  Spinner,
} from '@/components/ui';
import { preMatchCard } from '@/lib/education';
import { formatTeeTime } from '@/lib/format';
import { cancelScheduledMatch, markTeeBooked, reportNoShow } from '@/lib/callable';
import { EntryLinks } from '@/components/PlayerLink';
import { Avatar } from '@/features/photos/Avatar';
import { BookIt, Confirmation } from '@/features/board/BookIt';
import { USUAL_GIVE } from '@/lib/roundWhen';
import { ChatThread } from '@/features/chat/ChatThread';
import {
  bracketSize,
  entriesRemainingAt,
  entryDisplay,
  useMatch,
  useFormat,
  useTournament,
  useTournamentEntries,
  useUsers,
} from '@/features/tournaments/useTournaments';
import type { Course } from '@/types/models';
import { StopMatch } from './StopMatch';
import { MatchLiveScore } from './MatchLiveScore';
import { ConfirmDispute, ResultForm, ScorecardPhoto } from './MatchResult';
import { MatchCourse, MatchTimes } from './MatchTimes';
import { MatchRulesCard } from './MatchRulesCard';
import { formatCents } from '@/lib/money';
import { PayoutNudge } from '@/features/payments/PayoutNudge';
import { TeeCost } from '@/features/payments/TeeCost';
import { RatePlayers } from '@/features/moderation/RatePlayers';
import { bothAgreed, matchHandicaps, rulesOf, teesInPlay } from '@/lib/matchRules';

/** What this match paid me, once the event settled (awards carry my share). */
function MyWinnings({ tournamentId, uid }: { tournamentId: string; uid: string }) {
  const [cents, setCents] = useState<number | null>(null);
  useEffect(() => {
    getDocs(query(collection(db, 'awards'), where('tournamentId', '==', tournamentId), where('userId', '==', uid)))
      .then((snap) => {
        const total = snap.docs.reduce((a, d) => a + ((d.data() as { amountCents?: number | null }).amountCents ?? 0), 0);
        setCents(total);
      })
      .catch(() => setCents(null));
  }, [tournamentId, uid]);
  if (!cents) return null;
  return (
    <p className="mt-2 text-sm text-ink">
      You won <span className="tnum">{formatCents(cents)}</span>. It's sent to your payout account
      automatically.{' '}
      <Link to="/winnings" className="text-tournament underline underline-offset-2">
        See your winnings
      </Link>
    </p>
  );
}

export function MatchPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { fbUser } = useAuth();
  const { match, loading } = useMatch(id);
  const { tournament } = useTournament(match?.tournamentId);
  const format = useFormat(tournament?.formatId);
  const entryList = useTournamentEntries(match?.tournamentId);
  const users = useUsers((entryList ?? []).flatMap((e) => e.userIds));
  const [course, setCourse] = useState<Course | null>(null);
  const [error, setError] = useState<string | null>(null);

  const placeId = match?.scheduling.placeId ?? null;
  useEffect(() => {
    if (!placeId) {
      setCourse(null);
      return;
    }
    getDoc(doc(db, 'courses', placeId))
      .then((s) => setCourse(s.exists() ? (s.data() as Course) : null))
      .catch(() => setCourse(null));
  }, [placeId]);

  if (loading || !match) {
    return loading ? (
      <Spinner />
    ) : (
      <div className="mx-auto max-w-sheet px-4 py-10 text-center text-ink-soft">
        <p>Match not found.</p>
      </div>
    );
  }

  const uid = fbUser?.uid;
  const twoEntries = (entryList ?? []).filter((e) => match.entryIds.includes(e.id));
  const myEntry = twoEntries.find((e) => uid && e.userIds.includes(uid));
  const youEntry = myEntry ?? twoEntries[0];
  const oppEntry = twoEntries.find((e) => e.id !== youEntry?.id) ?? twoEntries[1];

  const you = youEntry ? entryDisplay(youEntry, users) : { name: 'You', index: 0, indexText: '' };
  const opp = oppEntry ? entryDisplay(oppEntry, users) : { name: 'Opponent', index: 0, indexText: '' };

  const size = bracketSize(entryList?.length ?? 2);
  const remaining = entriesRemainingAt(match.round, size);

  const allowance = format?.handicapAllowance as { type?: string } | null | undefined;
  // A suggested change isn't in force until both sides agree to it.
  const strokeRule = bothAgreed(match) ? rulesOf(match).strokes : (match.eventStrokes ?? 'full');
  const hcp = matchHandicaps(twoEntries, allowance, strokeRule, bothAgreed(match) ? teesInPlay(match) : null);

  const card = preMatchCard({
    youHcp: youEntry ? hcp[youEntry.id] : 0,
    oppHcp: oppEntry ? hcp[oppEntry.id] : 0,
    agreedStrokes: strokeRule === 'full' ? null : strokeRule,
    entriesRemaining: remaining,
    oneMatch: tournament?.maxEntries === 2,
    teams: (oppEntry?.userIds.length ?? 1) > 1,
    youIndexText: you.indexText,
    oppIndexText: opp.indexText,
    youName: you.name,
    oppName: opp.name,
    youIndex: you.index,
    oppIndex: opp.index,
    courseName: course?.name ?? null,
    holeHandicapOrder: course?.holeHandicapOrder ?? null,
    // An explicitly-scratch format (allowance type 'none') gives no strokes —
    // without this a "scratch nine" would still promise a 12-stroke spread.
    scratch:
      (format?.handicapAllowance as { type?: string } | null)?.type === 'none',
    holes: format?.holes ?? 18,
  });

  // The server gates ONE extension per tournament (on the entry), not per match.
  const myExtensionUsed = (myEntry as { extensionUsed?: boolean } | undefined)?.extensionUsed ?? false;
  const teedOff = (match.scheduling.agreedTime?.toMillis() ?? Infinity) <= Date.now();
  const started = (match.result.holes ?? []).length > 0;
  // On the course, the score comes first and everything about getting there is out of the way.
  const playing = match.status === 'scheduled' && teedOff && bothAgreed(match);
  const stake = tournament?.entryFeeCents ?? 0;
  // What each winner gets, when this match alone decides the pot.
  const potShare = stake > 0 && tournament?.maxEntries === 2 ? (stake * 2) / (myEntry?.userIds.length ?? 1) : 0;
  const iWon = !!myEntry && match.result.winnerEntryId === myEntry.id;

  const entryName = (eid: string) => {
    const e = twoEntries.find((x) => x.id === eid);
    return e ? entryDisplay(e, users).name : eid.slice(0, 6);
  };

  const outcome =
    match.status === 'complete'
      ? `${entryName(match.result.winnerEntryId ?? '')} won ${match.result.margin ?? ''}`.trim()
      : match.status === 'forfeited'
        ? `${match.forfeitedBy ? `${entryName(match.forfeitedBy)} forfeited` : 'Forfeited'}. ${entryName(match.result.winnerEntryId ?? '')} advances${match.forfeitReason ? `. ${match.forfeitReason}` : ''}`
        : match.status === 'voided'
          ? 'Voided. Match not played. Any stakes were refunded in full.'
          : 'Voided: weather';

  const STATUS_LABEL: Record<string, string> = {
    pendingOpponent: 'Waiting on an opponent',
    scheduling: 'Scheduling',
    scheduled: 'Scheduled',
    awaitingResult: 'Awaiting result',
    awaitingConfirmation: match.result?.disputed ? 'Disputed, on hold' : 'Awaiting confirmation',
    complete: 'Final',
    forfeited: 'Forfeited',
    voidedWeather: 'Voided: weather',
    voided: 'Voided, refunded',
  };

  // submittedBy is an ENTRY id, not a uid — compare against my entry.
  const iSubmitted = !!myEntry && match.result.submittedBy === myEntry.id;

  const rulesCard = twoEntries.length === 2 && (
    <MatchRulesCard
      match={match}
      myEntryId={myEntry?.id ?? null}
      oppName={opp.name}
      scratchEvent={allowance?.type === 'none'}
      canChangeStrokes={(tournament?.maxEntries ?? 0) === 2}
      freeEvent={stake === 0}
      course={course}
      sides={twoEntries}
    />
  );

  const stop = myEntry && oppEntry && (
    <StopMatch match={match} mySide={myEntry.id} opponent={opp.name} single={tournament?.maxEntries === 2} paid={stake > 0} />
  );
  const liveScore = <MatchLiveScore match={match} entries={twoEntries} course={course} nameOf={entryName} />;

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav(`/tournaments/${match.tournamentId}`)} className="btn-quiet mb-4 px-0">
        ← {tournament?.name ?? 'Event'}
      </button>

      {/* Pre-match education card — only once BOTH competitors exist. Against a
          TBD slot it would invent "Opponent: 0.0 — you get 8 strokes". */}
      {match.status === 'pendingOpponent' || twoEntries.length < 2 ? (
        <Card className="p-5">
          <p className="font-display text-ink">
            Waiting on your opponent
          </p>
          <p className="mt-2 text-sm text-ink-soft">
            The other side of the draw hasn't finished. You'll get a text when
            your opponent and tee time are set.
          </p>
        </Card>
      ) : (
      <Card className="border-tournament/40 p-5">
        <div className="mb-3 flex gap-2">
          {twoEntries.flatMap((e) => e.userIds).map((u) => (
            <Avatar key={u} uid={u} name={users[u]?.displayName} fallback={users[u]?.photoUrl} className="h-16 w-16 text-2xl" />
          ))}
        </div>
        <p className="font-display text-xl font-bold leading-tight">
          {card.heading.split(' · ').length > 1 && <span className="mb-1 block font-sans text-sm font-semibold">{card.heading.split(' · ')[0]}</span>}
          {twoEntries.map((e, i) => (
            <span key={e.id}>
              {i > 0 && ' vs. '}
              <EntryLinks entry={e} users={users} />
            </span>
          ))}
        </p>
        <p className="mt-2">
          <Num className="text-ink">{card.indexes}</Num>
        </p>
        <p className="mt-2 text-ink">{card.strokes}</p>
        {card.strokeHoles && <p className="mt-1 text-sm text-ink-soft">{card.strokeHoles}</p>}
        {!playing && (
          <>
            <Rule className="my-3" />
            <p className="text-sm text-ink-soft">{card.primer}</p>
          </>
        )}
      </Card>
      )}

      {playing && (
        <div className="mt-4 space-y-2">
          {match.stopAskedBy && stop}
          {liveScore}
          {!match.stopAskedBy && stop}
        </div>
      )}

      <div className="mt-4 flex items-center justify-between">
        <Badge tone={match.status === 'complete' ? 'tournament' : 'neutral'}>
          {STATUS_LABEL[match.status] ?? match.status}
        </Badge>
        {tournament && (
          <span className="text-xs text-ink-faint">{tournament.name}</span>
        )}
      </div>

      {match.status !== 'scheduling' && rulesCard}

      {myEntry && uid && match.status === 'scheduled' && <TeeCost scope="match" id={match.id} uid={uid} />}

      {myEntry && uid && match.status === 'complete' && (
        <RatePlayers
          scope="match"
          id={match.id}
          uid={uid}
          others={twoEntries.flatMap((e) =>
            e.userIds.flatMap((u, i) =>
              u === uid ? [] : [{ id: u, name: e.displayNames?.[i] ?? users[u]?.displayName ?? 'this player' }],
            ),
          )}
        />
      )}

      <div className="mt-6">
        <SectionHeader>Match</SectionHeader>

        {['scheduling', 'scheduled'].includes(match.status) && myEntry && !started && (
          <div className="mb-4">
            <MatchCourse matchId={match.id} courseName={course?.name ?? null} onError={setError} />
          </div>
        )}

        {match.status === 'scheduling' && oppEntry && (
          <MatchTimes
            match={match}
            myEntryId={myEntry?.id ?? null}
            oppEntryId={oppEntry.id}
            oppName={opp.name}
            extensionUsed={myExtensionUsed}
            onError={setError}
          />
        )}

        {match.status === 'scheduled' && (
          <div className="space-y-4">
            <div className="rounded-sm border border-pine/40 bg-pine/10 p-3 text-sm">
              <p className="text-pine">
                Tee time: {formatTeeTime(match.scheduling.agreedTime)}
                {course ? ` · ${course.name}` : ''}
              </p>
            </div>

            {/* Book the tee time (#3) — the one step the app can't do for you. */}
            {!playing && (
            <div className="rounded-sm border border-rule p-3">
              <p className="font-semibold text-sm text-ink-soft">
                Book the tee time
              </p>
              {match.teeBooked ? (
                <>
                  <p className="mt-1 text-sm">Booked by {users[match.teeBooked.by]?.displayName ?? 'a player'}. You're set.</p>
                  {myEntry && <Confirmation id={match.id} />}
                </>
              ) : (
                <>
                  <p className="mt-1 text-xs text-ink-faint">
                    One of you books it. The exact time can be up to an hour either side.
                  </p>
                  {course?.bookingUrl ? (
                    <a
                      href={course.bookingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold mt-2 inline-block text-sm text-tournament underline underline-offset-2"
                    >
                      Book at {course.name} ↗
                    </a>
                  ) : course?.bookingPlatform ? (
                    <p className="mt-2 text-xs text-ink-faint">Book via {course.bookingPlatform}.</p>
                  ) : (
                    <p className="mt-2 text-xs text-ink-faint">Book directly with the course.</p>
                  )}
                </>
              )}
              {myEntry && match.teeBooked && (
                <button
                  className="min-h-11 text-sm underline underline-offset-4"
                  onClick={async () => {
                    setError(null);
                    try {
                      await markTeeBooked({ matchId: match.id, booked: false });
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  It's not booked after all
                </button>
              )}
              {myEntry && !match.teeBooked && match.scheduling.agreedTime && !teedOff && (
                <BookIt
                  agreed={(match.scheduling.agreedAround ?? match.scheduling.agreedTime).toMillis()}
                  give={USUAL_GIVE}
                  onBook={(teeTime, photo) => markTeeBooked({ matchId: match.id, booked: true, teeTime, photo })}
                />
              )}
            </div>
            )}

            {!playing && liveScore}
            {myEntry && (
              <>
                {teedOff && oppEntry && (
                  <Card className="p-4">
                    <p className="mb-3 font-display text-lg font-semibold text-ink">
                      Didn't score it here? Report the result
                    </p>
                    <ResultForm
                      matchId={match.id}
                      myEntryId={myEntry.id}
                      oppEntryId={oppEntry.id}
                      oppName={opp.name}
                      team={myEntry.userIds.length > 1}
                      holes={format?.holes ?? 18}
                      paid={stake > 0}
                      onError={setError}
                    />
                  </Card>
                )}
                {teedOff && !playing && stop}
                {!started && oppEntry && (match.scheduling.agreedTime?.toMillis() ?? Infinity) + 15 * 60_000 <= Date.now() && (
                  <Button
                    variant="ghost"
                    className="w-full"
                    onClick={async () => {
                      const them = oppEntry.userIds.length > 1 ? 'They have' : `${opp.name} has`;
                      if (!window.confirm(`Say ${opp.name} didn't show up?\n\n${them} 24 hours to say you're wrong. After that you win the match.`)) return;
                      setError(null);
                      try {
                        await reportNoShow({ matchId: match.id });
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    {opp.name} didn't show up
                  </Button>
                )}
                {/* The published cancellation ladder (§5) — deterministic. */}
                {!playing && (
                <button
                  className="w-full py-2 text-center text-xs text-ink-faint underline underline-offset-2 hover:text-tournament"
                  onClick={async () => {
                    if (
                      !window.confirm(
                        'Cancel this tee time?\n\nMore than 72 hours out, you can reschedule once a season with no mark on your record.\n\nBetween 24 and 72 hours, you can reschedule, but it goes on your record as a late cancel.\n\nUnder 24 hours, you forfeit the match.\n\nIf you booked the tee time, cancel it with the course too.',
                      )
                    )
                      return;
                    setError(null);
                    try {
                      await cancelScheduledMatch({ matchId: match.id });
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  Need to cancel?
                </button>
                )}
              </>
            )}
          </div>
        )}

        {match.status === 'awaitingResult' && (
          <div className="space-y-4">
            {myEntry && oppEntry ? (
              <ResultForm
                matchId={match.id}
                myEntryId={myEntry.id}
                oppEntryId={oppEntry.id}
                oppName={opp.name}
                team={myEntry.userIds.length > 1}
                holes={format?.holes ?? 18}
                paid={stake > 0}
                onError={setError}
              />
            ) : (
              <p className="text-sm text-ink-faint">Waiting on the competitors to report.</p>
            )}
          </div>
        )}

        {match.status === 'awaitingConfirmation' && (
          <div className="space-y-4">
            <div className="rounded-sm border border-rule bg-paper-sunken p-3 text-ink">
              <p>
                {match.result.noShow ? (
                  <>
                    {entryName(match.result.winnerEntryId ?? '')} says {iSubmitted || !myEntry ? opp.name : 'you'} didn't show up.
                  </>
                ) : (
                  <>
                    Reported: {entryName(match.result.winnerEntryId ?? '')} won <Num>{match.result.margin}</Num>.
                  </>
                )}
              </p>
              {myEntry && match.result.hasPhoto && <ScorecardPhoto matchId={match.id} />}
            </div>
            {iWon && potShare > 0 && (
              <div className="rounded-md bg-tournament p-4 text-white">
                <p className="font-display text-3xl font-semibold">
                  <Num>{formatCents(potShare)}</Num> pending
                </p>
                <p className="mt-1 text-sm">
                  {match.result.disputed
                    ? 'On hold until an organizer rules on the dispute.'
                    : 'Yours once the result is final. It is sent to your payout account automatically.'}
                </p>
              </div>
            )}
            {match.result.disputed ? (
              <div className="rounded-sm border border-rule-strong p-3 text-sm">
                <p className="text-base font-semibold text-ink">Disputed, on hold</p>
                <p className="mt-1 text-ink-soft">
                  An organizer is looking at both sides' records and any photo of the card. Nothing is final and nobody
                  is paid until they decide. You'll both hear what they decide.
                </p>
              </div>
            ) : myEntry && !iSubmitted ? (
              <ConfirmDispute matchId={match.id} deadline={match.result.confirmDeadline} onError={setError} />
            ) : (
              <p className="text-sm text-ink-soft">
                Waiting for {myEntry ? opp.name : 'the other side'} to {match.result.noShow ? 'answer' : 'confirm'}.{' '}
                {match.result.confirmDeadline &&
                  `If they don't answer, it's final on ${formatTeeTime(match.result.confirmDeadline)}.`}
              </p>
            )}
          </div>
        )}

        {(match.status === 'complete' ||
          match.status === 'forfeited' ||
          match.status === 'voided' ||
          match.status === 'voidedWeather') && (
          <div className="rounded-sm border border-tournament/30 bg-tournament/10 p-4">
            <p className="font-display text-tournament">{outcome}</p>
            {myEntry && match.result.hasPhoto && <ScorecardPhoto matchId={match.id} />}
            {(match.status === 'complete' || match.status === 'forfeited') && uid && <MyWinnings tournamentId={match.tournamentId} uid={uid} />}
            {(match.result.disputed || (match.result as { resolvedByOrganizer?: boolean }).resolvedByOrganizer) && (
              <p className="mt-2 text-xs text-ink-soft">This result was disputed and ruled by an organizer.</p>
            )}
          </div>
        )}

        {error && <p className="mt-3 text-sm text-error">{error}</p>}
      </div>

      {match.status === 'scheduling' && rulesCard}

      {myEntry && stake > 0 && !['voided', 'voidedWeather'].includes(match.status) && <PayoutNudge />}

      {/* The coordination surface (Jack's rule: organizing a tee time needs a
          conversation, not just an availability log). Competitors only. */}
      {myEntry && !['complete', 'forfeited', 'voided', 'voidedWeather'].includes(match.status) && (
        <div className="mt-6">
          <SectionHeader>Match chat</SectionHeader>
          <Card className="p-4">
            <ChatThread threadId={match.id} teeAt={match.scheduling.agreedTime?.toMillis() ?? null} />
          </Card>
        </div>
      )}
    </div>
  );
}
