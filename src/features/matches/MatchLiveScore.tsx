/**
 * Live match-play scoring. One player keeps score hole by hole and everyone
 * else watches "2 up thru 7" update. Each hole says who gets a stroke, and a
 * hole can be given without scores. "Finish" works out the final margin.
 */
import { useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Field, Num } from '@/components/ui';
import { useFormat, useTournament, type EntryWithId } from '@/features/tournaments/useTournaments';
import { claimScorekeeper, checkMatchHoles, saveMatchHole, finalizeMatchScores } from '@/lib/callable';
import { matchStrokes, netMatchState } from '@/lib/matchplay';
import { bothAgreed, matchHandicaps, rulesOf, teesInPlay } from '@/lib/matchRules';
import type { Course, Match } from '@/types/models';

type MatchWithId = Match & { id: string };

export function MatchLiveScore({
  match,
  entries,
  course,
  nameOf,
}: {
  match: MatchWithId;
  entries: EntryWithId[];
  course: Course | null;
  nameOf: (entryId: string) => string;
}) {
  const { fbUser } = useAuth();
  const uid = fbUser?.uid;
  const { tournament } = useTournament(match.tournamentId);
  const format = useFormat(tournament?.formatId);

  const [a, b] = match.entryIds;
  const totalHoles = format?.holes ?? course?.holePars?.length ?? 18;
  const strokes = rulesOf(match).strokes;
  const tees = teesInPlay(match);
  const chByEntry = useMemo(
    () => matchHandicaps(entries, format?.handicapAllowance as { type?: string } | null, strokes, tees),
    [entries, format, strokes, tees],
  );

  const holes = match.result?.holes ?? [];
  const order = course?.holeHandicapOrder ?? null;
  const state = netMatchState(holes, match.entryIds, chByEntry, order, totalHoles);
  const given = matchStrokes(match.entryIds, chByEntry, order, totalHoles);

  // After an all-square round, sudden-death extra holes open up.
  const maxHole = state.allSquareAfterRegulation || state.thru > totalHoles ? Math.min(totalHoles + 9, 27) : totalHoles;
  const isKeeper = match.scorekeeperUid === uid;
  const agreed = bothAgreed(match);
  const inMatch = entries.some((e) => uid && e.userIds.includes(uid));
  const teeMs = match.scheduling.agreedTime?.toMillis() ?? 0;
  const open = Date.now() >= teeMs - 30 * 60_000;

  // Pick up where the card left off.
  const [hole, setHole] = useState(() => Math.min(totalHoles, Math.max(0, ...holes.map((h) => h.hole)) + 1));
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mySide = entries.find((e) => uid && e.userIds.includes(uid))?.id;
  const keeperIsOurs = !!entries.find((e) => e.id === mySide)?.userIds.includes(match.scorekeeperUid ?? '');
  const flagged = holes.filter((h) => h.check === 'wrong');
  // What the other side typed in and we haven't answered.
  const toCheck = mySide ? holes.filter((h) => h.by && h.by !== mySide && h.check !== 'ok').sort((x, y) => x.hole - y.hole) : [];
  const notChecked = state.winnerEntryId === mySide && holes.some((h) => h.by === mySide && h.check !== 'ok');
  const saved = holes.find((h) => h.hole === hole);
  const valueOf = (eid: string) => draft[eid] ?? (saved?.scores[eid] != null ? String(saved.scores[eid]) : '');
  const strokesHere = given.holes[(hole - 1) % totalHoles] ?? 0;

  const leadLine = state.allSquareAfterRegulation
    ? `All square after ${totalHoles}. Keep playing from hole ${totalHoles + 1} until someone wins one.`
    : state.winnerEntryId && state.margin
      ? `${nameOf(state.winnerEntryId)} wins ${state.margin}`
      : state.thru === 0
        ? 'Not started'
        : state.up === 0
          ? `All square thru ${state.thru}`
          : `${nameOf(state.up > 0 ? a : b)} ${Math.abs(state.up)} up thru ${state.thru}`;

  function goTo(h: number) {
    setHole(Math.min(maxHole, Math.max(1, h)));
    setDraft({});
  }

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const save = (wonBy: string | null) =>
    run(async () => {
      const scores: Record<string, number> = {};
      for (const eid of match.entryIds) {
        const n = Number(valueOf(eid));
        if (Number.isInteger(n) && n > 0) scores[eid] = n;
      }
      if (!wonBy && Object.keys(scores).length < 2) throw new Error('Enter both scores, or say who was given the hole.');
      await saveMatchHole({ matchId: match.id, hole, scores: wonBy ? {} : scores, wonBy });
      goTo(hole + 1);
    });

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <p className="font-display text-lg font-semibold text-ink">Live score</p>
        {inMatch && !isKeeper && (
          <button
            className="btn-quiet px-0"
            onClick={() => run(() => claimScorekeeper({ scope: 'match', id: match.id }))}
          >
            Keep score
          </button>
        )}
      </div>

      <p className="mt-1 font-display text-2xl font-bold leading-tight">{leadLine}</p>

      {inMatch && flagged.length > 0 && (
        <p className="mt-3 border-l-[3px] border-ink pl-3 font-semibold">
          {flagged.map((h) => `Hole ${h.hole}`).join(', ')} {flagged.length === 1 ? "doesn't" : "don't"} match. Sort it out before you play on.
        </p>
      )}
      {match.status === 'scheduled' && toCheck.length > 0 && (
        <div className="mt-4 border-[3px] border-ink bg-white p-4">
          <p className="font-display text-lg font-bold">Are these right?</p>
          <ul className="mt-2 border-b-2 border-ink">
            {toCheck.map((h) => (
              <li key={h.hole} className="flex items-center justify-between gap-3 border-t-2 border-ink py-1 text-sm">
                <span className="min-w-0">
                  <span className="font-bold">Hole {h.hole}</span>{' '}
                  {h.winnerEntryId ? `given to ${nameOf(h.winnerEntryId)}` : match.entryIds.map((id) => `${id === mySide ? 'You' : nameOf(id)} ${h.scores[id]}`).join(', ')}
                </span>
                {h.check === 'wrong' ? (
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="font-bold">Wrong</span>
                    <button type="button" className="min-h-11 underline underline-offset-4" disabled={busy} onClick={() => run(() => checkMatchHoles({ matchId: match.id, rightHole: h.hole }))}>
                      Undo
                    </button>
                  </span>
                ) : (
                  <button type="button" className="min-h-11 shrink-0 underline underline-offset-4" disabled={busy} onClick={() => run(() => checkMatchHoles({ matchId: match.id, wrongHole: h.hole }))}>
                    Wrong
                  </button>
                )}
              </li>
            ))}
          </ul>
          {toCheck.some((h) => h.check !== 'wrong') && (
            <Button className="mt-3 w-full" disabled={busy} onClick={() => run(() => checkMatchHoles({ matchId: match.id }))}>
              {flagged.length ? 'The rest are right' : toCheck.length === 1 ? "Yes, that's right" : 'Yes, all right'}
            </Button>
          )}
        </div>
      )}

      {isKeeper && !agreed && (
        <p className="mt-3 border-t border-rule pt-3 text-sm text-ink-soft">
          Scoring opens once both sides agree on the match rules.
        </p>
      )}
      {isKeeper && agreed && !open && (
        <p className="mt-3 border-t border-rule pt-3 text-sm text-ink-soft">
          You're keeping score. It opens 30 minutes before the tee time.
        </p>
      )}
      {isKeeper && agreed && open && (
        <div className="mt-4 border-t border-rule pt-3">
          <div className="flex items-center justify-between">
            <button className="btn-quiet px-2" aria-label="Previous hole" onClick={() => goTo(hole - 1)} disabled={hole <= 1}>
              −
            </button>
            <span className="font-display text-xl font-semibold text-ink">
              Hole <Num>{hole}</Num>
            </span>
            <button className="btn-quiet px-2" aria-label="Next hole" onClick={() => goTo(hole + 1)} disabled={hole >= maxHole}>
              +
            </button>
          </div>
          <p className="mt-1 text-center text-sm text-ink-soft">
            {strokesHere > 0
              ? `${nameOf(given.receiver)} gets ${strokesHere === 1 ? 'a stroke' : `${strokesHere} strokes`} here. Enter actual scores.`
              : 'No strokes on this hole.'}
          </p>
          <div className="mt-3 space-y-2">
            {match.entryIds.map((eid) => (
              <label key={eid} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate text-ink">{nameOf(eid)}</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={20}
                  className="field-input tnum w-20 text-center"
                  value={valueOf(eid)}
                  onChange={(e) => setDraft({ ...draft, [eid]: e.target.value })}
                />
              </label>
            ))}
          </div>
          {saved?.winnerEntryId && (
            <p className="mt-2 text-sm text-ink-soft">Saved as given to {nameOf(saved.winnerEntryId)}.</p>
          )}
          <Button variant="primary" className="mt-3 w-full" disabled={busy} onClick={() => save(null)}>
            {busy ? 'Saving…' : `Save hole ${hole}`}
          </Button>
          <div className="mt-4">
            <Field label="Someone picked up? Give the hole to" group>
              <div className="flex gap-2">
                {match.entryIds.map((eid) => (
                  <Button key={eid} variant="ghost" className="min-w-0 flex-1" disabled={busy} onClick={() => save(eid)}>
                    <span className="truncate">{nameOf(eid)}</span>
                  </Button>
                ))}
              </div>
            </Field>
          </div>
          {state.winnerEntryId && (
            <div className="mt-4 border-t border-rule pt-3">
              <Button
                variant="primary"
                className="w-full"
                disabled={busy}
                onClick={() => run(() => finalizeMatchScores({ matchId: match.id }))}
              >
                Finish: {nameOf(state.winnerEntryId)} won {state.margin}
              </Button>
              <p className="mt-2 text-sm text-ink-soft">
                {notChecked ? 'Ask your opponent to check the holes on their phone first. Then it’s final right away. Otherwise they get 24 hours.' : 'This is final right away.'}
              </p>
            </div>
          )}
        </div>
      )}
      {!isKeeper && inMatch && (
        <p className="mt-3 border-t border-rule pt-3 text-sm text-ink-soft">
          {match.scorekeeperUid
            ? (match.result.holes ?? []).length > 0
              ? keeperIsOurs
                ? 'Your partner is keeping score.'
                : 'Your opponent is keeping score. Check each hole as they save it.'
              : 'Someone else in the match is set to keep score. Tap Keep score if you want to do it.'
            : 'Nobody is keeping score yet.'}
        </p>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}
