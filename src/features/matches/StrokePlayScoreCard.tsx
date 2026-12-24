/**
 * Stroke-play scorecard actions (gross foursome, multi-round stroke play).
 * Submit your own round score, and confirm a playing partner's — mirroring the
 * match-result confirmation flow, where silence auto-confirms (§P1). Writes go
 * through the submitRoundScore / confirmRoundScore callables.
 *
 * Cards are PRE-CREATED at the draw (that's where the stroke rule freezes), so
 * "may I submit?" is a question about the card's STATUS — awaitingResult means
 * the form; anything later means the read-only view.
 */
import { useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Num, Rule } from '@/components/ui';
import { relativeDays } from '@/lib/format';
import { submitRoundScore, confirmRoundScore, disputeRoundScore } from '@/lib/callable';
import { useScoreGroups, useTournamentEntries, useTournamentScorecards } from '@/features/tournaments/useTournaments';

const CARD_STATUS_LABEL: Record<string, string> = {
  awaitingResult: 'Waiting on your score',
  awaitingConfirmation: 'Waiting for someone in your group to confirm it',
  complete: 'Official',
  disputed: 'Disputed. An organizer is deciding',
  dnf: 'Did not finish',
};

export function StrokePlayScoreCard({
  tournamentId,
  rounds,
  byHole,
}: {
  tournamentId: string;
  rounds: number;
  byHole: boolean;
}) {
  const { fbUser } = useAuth();
  const uid = fbUser?.uid;
  const cards = useTournamentScorecards(tournamentId);
  const entries = useTournamentEntries(tournamentId);

  const groups = useScoreGroups(tournamentId);

  const [rnd, setRnd] = useState(1);
  const [gross, setGross] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // "My card" is the TEAM's card — matched by entry membership, not by the
  // card's userId (which is just the captain). The partner submits too.
  const myEntryId = useMemo(
    () => (entries ?? []).find((e) => uid && e.userIds.includes(uid))?.id ?? null,
    [entries, uid],
  );
  const myCard = useMemo(
    () => cards?.find((c) => c.entryId === myEntryId && c.round === rnd) ?? null,
    [cards, myEntryId, rnd],
  );

  const nameForEntry = (entryId: string) => {
    const e = (entries ?? []).find((x) => x.id === entryId);
    return e?.teamName || (e as { displayNames?: string[] } | undefined)?.displayNames?.join(' / ') || 'A partner';
  };

  // Cards I can vouch for: anyone else's card I didn't post, plus MY OWN card
  // when my group's scorekeeper (someone off my team) posted it — that's me
  // attesting the marker's numbers. Mirrors the server's canAttestCard.
  const myTeam = useMemo(
    () => (entries ?? []).find((e) => e.id === myEntryId)?.userIds ?? [],
    [entries, myEntryId],
  );
  const toConfirm = useMemo(
    () =>
      (cards ?? []).filter((c) => {
        if (c.status !== 'awaitingConfirmation' || !uid || c.submittedBy === uid) return false;
        if (c.entryId !== myEntryId) return !c.noShow; // they answer for themselves
        const by = c.submittedBy as string | null | undefined;
        return !!by && by !== 'auto' && !myTeam.includes(by);
      }),
    [cards, uid, myEntryId, myTeam],
  );

  async function submit() {
    const g = Number(gross);
    if (!Number.isInteger(g) || g <= 0) {
      setError('Enter your total as a whole number.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await submitRoundScore({
        tournamentId,
        round: rnd,
        gross: g,
      });
      setGross('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // While the group's scorekeeper is entering holes, that's the one place scores go in.
  const groupLive = (groups ?? []).some((g) => g.status === 'live' && g.round === rnd && myEntryId && g.entryIds.includes(myEntryId));
  const submittable = myCard != null && myCard.status === 'awaitingResult' && !groupLive && !byHole;

  return (
    <div className="space-y-6">
      <Card className="p-4">
        <div className="flex items-center justify-between">
          <p className="font-display text-ink">Your card</p>
          {rounds > 1 && <div className="flex items-center gap-2 text-sm">
            <span className="text-ink-faint">Round</span>
            <input
              type="number"
              min={1}
              className="field-input tnum w-16 px-2 py-1"
              max={rounds}
              value={rnd}
              onChange={(e) => setRnd(Math.min(rounds, Math.max(1, Number(e.target.value))))}
            />
          </div>}
        </div>

        <Rule className="my-3" />

        {myCard == null ? (
          <p className="text-sm text-ink-faint">No scorecard for this round.</p>
        ) : myCard.status === 'awaitingResult' && !submittable ? (
          <p className="text-sm text-ink-soft">
            {groupLive
              ? "Your group's scorekeeper is entering scores above. You confirm yours when they finish."
              : 'Your scores haven’t been entered yet.'}
          </p>
        ) : submittable ? (
          <div className="space-y-3">
            {myCard.courseHandicap != null && (
              <p className="text-xs text-ink-soft">
                You get <Num>{myCard.courseHandicap}</Num> strokes. Enter your actual score and we take them off.
              </p>
            )}
            <input
              type="number"
              className="field-input tnum"
              placeholder="Total strokes, like 84"
              aria-label="Your total"
              value={gross}
              onChange={(e) => setGross(e.target.value)}
            />
            <Button variant="primary" className="w-full" disabled={busy} onClick={submit}>
              {busy ? 'Submitting…' : 'Submit my score'}
            </Button>
          </div>
        ) : myCard.noShow || myCard.walkover ? (
          <p className="text-sm text-ink">
            {myCard.walkover
              ? "You were the only one there, so you win without playing. It's final once the others have had 24 hours to answer."
              : myCard.status === 'dnf'
                ? "You were marked as a no-show, so your stake stayed in the pot."
                : myCard.status === 'disputed'
                  ? 'You said you were there. An organizer is deciding.'
                  : "Your group says you didn't show up. Answer below."}
          </p>
        ) : (
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-ink-soft">Score</span>
              <Num className="text-lg text-ink">{myCard.gross}</Num>
            </div>
            {myCard.net != null && !byHole && (
              <div className="flex justify-between">
                <span className="text-ink-soft">After strokes</span>
                <Num className="text-ink">{myCard.net}</Num>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <span className="text-ink-soft">Status</span>
              <span className="text-right text-ink">{CARD_STATUS_LABEL[myCard.status] ?? myCard.status}</span>
            </div>
          </div>
        )}
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
      </Card>

      {toConfirm.length > 0 && (
        <div>
          <p className="font-semibold mb-2 text-sm text-ink-soft">
            Confirm a card
          </p>
          <p className="mb-2 text-xs text-ink-faint">
            Say yes only if you saw the round, or if it's your own card and the scorekeeper got it right.
          </p>
          <div className="space-y-2">
            {toConfirm.map((c) => (
              <ConfirmRow
                key={`${c.entryId}_${c.round}`}
                scorecardId={`${c.tournamentId}_${c.entryId}_${c.round}`}
                playerName={nameForEntry(c.entryId)}
                gross={c.gross}
                noShow={!!c.noShow}
                round={c.round}
                rounds={rounds}
                deadline={c.confirmDeadline?.toMillis() ?? null}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ConfirmRow({
  scorecardId,
  playerName,
  gross,
  noShow,
  round,
  rounds,
  deadline,
}: {
  scorecardId: string;
  playerName: string;
  gross: number;
  noShow: boolean;
  round: number;
  rounds: number;
  deadline: number | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState('');
  return (
    <Card className="p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm">
          <span className="text-ink">
            {noShow ? "You didn't show up" : <>{playerName}, <Num>{gross}</Num></>}
            {rounds > 1 && ` (round ${round})`}
          </span>
          {deadline && (
            <span className="ml-2 text-xs text-ink-faint">
              final {relativeDays(new Date(deadline))}
            </span>
          )}
          {error && <p className="text-xs text-error">{error}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button
            className="text-xs text-ink-faint underline underline-offset-2"
            onClick={() => setDisputing((d) => !d)}
          >
            {disputing ? 'Cancel' : noShow ? 'I was there' : 'Dispute'}
          </button>
          <Button
            variant="ghost"
            disabled={busy || disputing}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await confirmRoundScore({ scorecardId });
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {noShow ? "That's right" : 'Confirm'}
          </Button>
        </div>
      </div>
      {disputing && (
        <div className="mt-3 space-y-2 border-t border-rule pt-3">
          <p className="text-xs text-ink-faint">
            Say what's wrong. The event and any prize money wait until an organizer decides.
          </p>
          <input
            className="field-input text-sm"
            placeholder={noShow ? 'I played the round and shot 88' : 'I had them at 6 on the 9th, not 5'}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || !note.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await disputeRoundScore({ scorecardId, note: note.trim() });
                setDisputing(false);
                setNote('');
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Sending…' : 'Send dispute'}
          </Button>
        </div>
      )}
    </Card>
  );
}
