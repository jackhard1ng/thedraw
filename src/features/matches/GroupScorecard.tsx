/**
 * Live group scorecard (stroke play). The group's scorekeeper enters everyone's
 * gross hole-by-hole; the rest of the group watches it fill and can take over
 * scoring with one tap. "Finish" posts each card into the normal confirm flow.
 *
 * Shown on /tournaments/:id/scorecard above the viewer's personal card.
 */
import { useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Num } from '@/components/ui';
import {
  useScoreGroups,
  useTournamentEntries,
  useTournamentScorecards,
  useUsers,
  entryDisplay,
} from '@/features/tournaments/useTournaments';
import { claimScorekeeper, saveStrokeHole, finalizeGroup, postGroupTotals, setClosest } from '@/lib/callable';

export function GroupScorecard({
  tournamentId,
  byHole,
  closest,
}: {
  tournamentId: string;
  byHole: boolean;
  /** The closest to the pin prize, when the game has one. */
  closest: { hole: number; entryId: string | null } | null;
}) {
  const { fbUser } = useAuth();
  const uid = fbUser?.uid;
  const groups = useScoreGroups(tournamentId);
  const entries = useTournamentEntries(tournamentId);
  const cards = useTournamentScorecards(tournamentId);
  const users = useUsers((entries ?? []).flatMap((e) => e.userIds));

  const myEntryId = useMemo(
    () => (entries ?? []).find((e) => uid && e.userIds.includes(uid))?.id ?? null,
    [entries, uid],
  );
  const group = useMemo(
    () => (groups ?? []).find((g) => myEntryId && g.entryIds.includes(myEntryId)) ?? null,
    [groups, myEntryId],
  );

  const [picked, setHole] = useState<number | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [paper, setPaper] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [away, setAway] = useState<string[]>([]);
  const [totals, setTotals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!group) return null; // no live group (e.g. match-play event, or not closed yet)

  const isKeeper = group.scorekeeperUid === uid;
  const holesOf = (entryId: string): number[] =>
    cards?.find((c) => c.entryId === entryId && c.round === group.round)?.holes ?? [];
  const nameOf = (entryId: string) => {
    const e = (entries ?? []).find((x) => x.id === entryId);
    return e ? entryDisplay(e, users).name : 'Player';
  };
  const grossOf = (entryId: string) => holesOf(entryId).filter((s) => s > 0).reduce((a, b) => a + b, 0);
  const thruOf = (entryId: string) => holesOf(entryId).filter((s) => s > 0).length;

  // Open on the first hole nobody has a score for yet.
  const firstEmpty = Array.from({ length: group.holeCount }, (_, i) => i + 1).find((n) =>
    group.entryIds.every((eid) => !((holesOf(eid)[n - 1] ?? 0) > 0)),
  );
  const hole = picked ?? firstEmpty ?? group.holeCount;

  const missingOf = (entryId: string) => {
    const h = holesOf(entryId);
    return Array.from({ length: group.holeCount }, (_, i) => i + 1).filter((n) => !((h[n - 1] ?? 0) > 0));
  };
  // Settled hole by hole, so a hole you picked up on just can't be won.
  const blank = (eid: string) => missingOf(eid).length === group.holeCount;
  const unfinished = byHole ? [] : group.entryIds.filter((eid) => missingOf(eid).length > 0 && !blank(eid));
  // Someone with no scores at all either never came or was forgotten, so ask.
  const noScores = group.entryIds.filter((eid) => blank(eid) && eid !== myEntryId);
  const noShow = noScores.filter((eid) => away.includes(eid));
  // One group and nobody else in it: they win without playing alone.
  const alone = groups?.length === 1 && group.entryIds.length > 1 && noShow.length === group.entryIds.length - 1;

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      await finalizeGroup({ groupId: group!.id, pickedUp: unfinished, noShow, closestUnknown: !!closest && !closest.entryId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveHole() {
    setBusy(true);
    setError(null);
    try {
      const scores: Record<string, number> = {};
      for (const eid of group!.entryIds) {
        const v = Number(vals[eid]);
        if (vals[eid] && Number.isInteger(v) && v > 0) scores[eid] = v;
      }
      if (Object.keys(scores).length === 0) {
        setError('Enter at least one score for this hole.');
        setBusy(false);
        return;
      }
      await saveStrokeHole({ groupId: group!.id, hole, scores });
      setVals({});
      if (hole < group!.holeCount) setHole(hole + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (group.status === 'closed') {
    return (
      <Card className="p-4">
        <p className="font-semibold text-sm text-ink-faint">Your group</p>
        <p className="mt-1 text-sm text-ink-soft">
          Cards are posted. Confirm yours below. Final scores:
        </p>
        <div className="mt-2 divide-y divide-rule text-sm">
          {group.entryIds.map((eid) => (
            <div key={eid} className="flex justify-between py-1.5">
              <span className="text-ink">{nameOf(eid)}</span>
              <Num className="text-ink">
                {grossOf(eid) || (cards?.find((c) => c.entryId === eid && c.round === group.round)?.noShow ? 'Didn’t show up' : '–')}
              </Num>
            </div>
          ))}
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <p className="font-semibold text-sm text-tournament">
          Your group, live
        </p>
        {!isKeeper && (
          <button
            className="text-xs text-ink-faint underline underline-offset-2"
            onClick={async () => {
              try {
                await claimScorekeeper({ scope: 'group', id: group.id });
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Take over scoring
          </button>
        )}
      </div>

      {/* Running totals — everyone sees these update live. */}
      <div className="mt-3 divide-y divide-rule text-sm">
        {group.entryIds.map((eid) => (
          <div key={eid} className="flex items-center justify-between py-1.5">
            <span className="text-ink">{nameOf(eid)}</span>
            <span className="flex items-center gap-3 text-ink-faint">
              <span>
                thru <Num>{thruOf(eid)}</Num>
              </span>
              <Num className="text-ink">{grossOf(eid) || '–'}</Num>
            </span>
          </div>
        ))}
      </div>

      {isKeeper ? (
        <div className="mt-4 border-t border-rule pt-3">
          {!byHole && <div className="mb-3 flex gap-2 text-xs">
            <button
              className={`flex-1 rounded-sm border px-2 py-1 font-display ${!paper ? 'border-ink bg-ink text-paper' : 'border-rule-strong text-ink-soft'}`}
              onClick={() => setPaper(false)}
            >
              Hole by hole
            </button>
            <button
              className={`flex-1 rounded-sm border px-2 py-1 font-display ${paper ? 'border-ink bg-ink text-paper' : 'border-rule-strong text-ink-soft'}`}
              onClick={() => setPaper(true)}
            >
              Totals only
            </button>
          </div>}

          {!paper || byHole ? (
            <>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-sm text-ink-soft">
                  Enter hole
                </span>
                <div className="flex items-center gap-2 text-sm">
                  <button
                    className="btn-quiet px-2"
                    onClick={() => setHole(Math.max(1, hole - 1))}
                    disabled={hole <= 1}
                  >
                    −
                  </button>
                  <span className="tnum w-6 text-center text-ink">{hole}</span>
                  <button
                    className="btn-quiet px-2"
                    onClick={() => setHole(Math.min(group.holeCount, hole + 1))}
                    disabled={hole >= group.holeCount}
                  >
                    +
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                {group.entryIds.map((eid) => {
                  const existing = holesOf(eid)[hole - 1];
                  return (
                    <div key={eid} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-sm text-ink">{nameOf(eid)}</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={20}
                        className="field-input tnum w-16 px-2 py-1 text-center"
                        placeholder={existing ? String(existing) : '–'}
                        value={vals[eid] ?? ''}
                        onChange={(e) => setVals((v) => ({ ...v, [eid]: e.target.value }))}
                      />
                    </div>
                  );
                })}
              </div>
              {closest && hole >= closest.hole && (
                <label className="mt-4 block border-t border-rule pt-3 text-sm">
                  <span className="mb-1 block text-ink">Closest to the pin, hole {closest.hole}</span>
                  <select
                    className="field-input"
                    disabled={busy}
                    value={closest.entryId ?? ''}
                    onChange={async (e) => {
                      setBusy(true);
                      setError(null);
                      try {
                        await setClosest({ tournamentId, entryId: e.target.value || null });
                      } catch (err) {
                        setError((err as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <option value="">Nobody yet</option>
                    {(entries ?? [])
                      .filter((e) => e.status !== 'withdrawn')
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {nameOf(e.id)}
                        </option>
                      ))}
                  </select>
                  <span className="mt-1 block text-ink-soft">
                    Only a ball on the green counts. Leave a marker with the name on it for the next group.
                  </span>
                </label>
              )}
              {error && <p className="mt-2 text-sm text-error">{error}</p>}
              <div className="mt-3 flex gap-2">
                <Button variant="primary" className="flex-1" disabled={busy} onClick={saveHole}>
                  {busy ? 'Saving…' : `Save hole ${hole}`}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-expanded={finishing}
                  onClick={() => setFinishing(!finishing)}
                >
                  Finish
                </Button>
              </div>
              {finishing && (
                <div className="mt-3 rounded-sm border border-rule-strong p-3 text-sm">
                  {noScores.length > 0 && (
                    <fieldset className="mb-3 border-b border-rule pb-3">
                      <legend className="text-ink">No scores yet. Did they show up?</legend>
                      {noScores.map((eid) => (
                        <label key={eid} className="mt-2 flex min-h-11 items-center gap-3 text-ink">
                          <input
                            type="checkbox"
                            className="h-5 w-5 accent-tournament"
                            checked={away.includes(eid)}
                            onChange={(e) => setAway((a) => (e.target.checked ? [...a, eid] : a.filter((x) => x !== eid)))}
                          />
                          {nameOf(eid)} didn't show up
                        </label>
                      ))}
                      <p className="mt-1 text-ink-soft">
                        If they did, go back and enter their scores. They get 24 hours to say you're wrong, and their
                        stake stays in the pot.
                      </p>
                    </fieldset>
                  )}
                  {unfinished.length > 0 ? (
                    <>
                      <p className="text-ink">These cards have holes missing:</p>
                      <ul className="mt-1 list-disc pl-5 text-ink-soft">
                        {unfinished.map((eid) => (
                          <li key={eid}>
                            {nameOf(eid)}, {missingOf(eid).length === 1 ? 'hole' : 'holes'} {missingOf(eid).join(', ')}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 text-ink-soft">
                        Go back and fill them in, or finish anyway. A card with holes missing counts as picked up and
                        can't win a prize.
                      </p>
                    </>
                  ) : (
                    <p className="text-ink-soft">
                      {closest && `Closest to the pin: ${closest.entryId ? nameOf(closest.entryId) : 'nobody yet'}. `}
                      {alone && myEntryId && blank(myEntryId)
                        ? "You're the only one here, so you win without playing. It's final in 24 hours."
                        : "Everyone gets 24 hours to confirm their own card. You can't change scores after this."}
                    </p>
                  )}
                  <Button variant="primary" className="mt-3 w-full" disabled={busy || noShow.length < noScores.length} onClick={finish}>
                    {unfinished.length > 0 ? 'Finish, they picked up' : 'Post the cards'}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="mb-2 text-xs text-ink-faint">
                Kept a paper card? Enter each player’s total. They confirm it the same way.
              </p>
              <div className="space-y-2">
                {group.entryIds.map((eid) => (
                  <div key={eid} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-sm text-ink">{nameOf(eid)}</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      className="field-input tnum w-20 px-2 py-1 text-center"
                      placeholder="total"
                      value={totals[eid] ?? ''}
                      onChange={(e) => setTotals((v) => ({ ...v, [eid]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
              {error && <p className="mt-2 text-sm text-error">{error}</p>}
              <Button
                variant="primary"
                className="mt-3 w-full"
                disabled={busy}
                onClick={async () => {
                  const t: Record<string, number> = {};
                  for (const eid of group.entryIds) {
                    const n = Number(totals[eid]);
                    if (totals[eid] && Number.isInteger(n) && n > 0) t[eid] = n;
                  }
                  if (Object.keys(t).length === 0) {
                    setError('Enter at least one total.');
                    return;
                  }
                  if (!confirm('Post these totals? Players then confirm their own.')) return;
                  setBusy(true);
                  setError(null);
                  try {
                    await postGroupTotals({ groupId: group.id, totals: t });
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? 'Posting…' : 'Post totals'}
              </Button>
            </>
          )}
        </div>
      ) : (
        <p className="mt-3 border-t border-rule pt-3 text-xs text-ink-faint">
          {nameOf((entries ?? []).find((e) => e.userIds.includes(group.scorekeeperUid))?.id ?? '') ||
            'The scorekeeper'}{' '}
          is keeping score. Watch it update, or take over above.
        </p>
      )}
    </Card>
  );
}
