/**
 * What this match is played by, agreed by both sides before the first tee.
 * Nobody argues about a gimme on the 14th if it was settled on the 1st.
 */
import { useState } from 'react';
import { Button, Card, Field } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { agreeMatchRules, proposeMatchRules } from '@/lib/callable';
import { bothAgreed, levelTees, matchHandicaps, ratedTees, RULE_OPTIONS, rulesOf, teeKey, teeName, teesInPlay } from '@/lib/matchRules';
import type { Course, Match, MatchRuleChoices, TeePick } from '@/types/models';

type Picks = keyof typeof RULE_OPTIONS;
const LABEL: Record<Picks, string> = { strokes: 'Strokes', gimmes: 'Gimmes', lie: 'The ball' };

export function MatchRulesCard({
  match,
  myEntryId,
  oppName,
  scratchEvent,
  canChangeStrokes,
  freeEvent,
  course,
  sides,
}: {
  match: Match & { id: string };
  myEntryId: string | null;
  oppName: string;
  /** The event itself is played without strokes. */
  scratchEvent: boolean;
  /** Only a one-match event can change strokes; elsewhere the event sets them. */
  canChangeStrokes: boolean;
  /** Free events never have strokes. */
  freeEvent: boolean;
  course: Course | null;
  sides: { id: string; userIds: string[]; combinedIndex: number }[];
}) {
  const { profile } = useAuth();
  const rules = rulesOf(match);
  const [draft, setDraft] = useState<MatchRuleChoices | null>(null);
  /** Each side's tee by entry id, or null when everyone plays the same ones. */
  const [picks, setPicks] = useState<Record<string, TeePick> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agreed = bothAgreed(match);
  const started = (match.result.holes ?? []).length > 0;
  const open = ['scheduling', 'scheduled'].includes(match.status) && !started;
  const iAgreed = !!myEntryId && rules.agreed.includes(myEntryId);
  const theyAgreed = rules.agreed.some((e) => e !== myEntryId);

  // Tees can even out a match between two players, at a course whose ratings have been checked.
  const mine = sides.find((s) => s.id === myEntryId);
  const theirs = sides.find((s) => s.id !== myEntryId);
  const oneOnOne = canChangeStrokes && sides.length === 2 && sides.every((s) => s.userIds.length === 1);
  const tees = ratedTees(course);
  const canLevel = oneOnOne && !!mine && !!theirs && !!course?.teesChecked && tees.length > 1;
  const agreedTees = teesInPlay(match);

  function level() {
    if (!mine || !theirs) return;
    const women = profile?.gender === 'F' && tees.some((t) => t.women);
    const theyPlayWomens = picks?.[theirs.id]?.women ?? false;
    const best = levelTees(
      { index: mine.combinedIndex, tees: tees.filter((t) => t.women === women) },
      { index: theirs.combinedIndex, tees: tees.filter((t) => t.women === theyPlayWomens) },
    );
    if (best) setPicks({ [mine.id]: best[0], [theirs.id]: best[1] });
  }

  /** "You get 3 strokes", for whatever is picked right now. */
  function strokesWith(byEntry: Record<string, TeePick>, strokes: MatchRuleChoices['strokes']) {
    const hcp = matchHandicaps(sides, scratchEvent ? { type: 'none' } : null, strokes, byEntry);
    // A nine-hole match gives half of these, and the card above says so.
    const [me, them] = [hcp[mine!.id], hcp[theirs!.id]];
    const n = Math.abs(me - them);
    if (scratchEvent || strokes === 'none') return 'No strokes, just the tees.';
    if (n === 0) return 'These tees make it even, so nobody gets strokes.';
    return `${me > them ? 'You get' : `${oppName} gets`} ${n} stroke${n === 1 ? '' : 's'} over 18 holes from these tees.`;
  }

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await job();
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const strokesText = scratchEvent || ((!canChangeStrokes || freeEvent) && match.eventStrokes === 'none') ? 'No strokes in this event' : RULE_OPTIONS.strokes[rules.strokes];
  const rows: [string, string][] = [
    [LABEL.strokes, strokesText],
    [LABEL.gimmes, RULE_OPTIONS.gimmes[rules.gimmes]],
    [LABEL.lie, RULE_OPTIONS.lie[rules.lie]],
    ...(agreedTees
      ? sides.map((s): [string, string] => {
          const t = agreedTees[s.id];
          return [s.id === myEntryId ? 'Your tees' : `${oppName}'s tees`, `${teeName(t)}, ${t.yardage.toLocaleString()} yards`];
        })
      : [['Tees', rules.tees] as [string, string]]),
  ];

  // A finished match that never agreed played on standard rules; say nothing new.
  if (!open && !match.rules) return null;

  return (
    <Card className="mt-6 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl">Match rules</h2>
        <span className={`text-sm ${agreed ? 'font-medium text-pine' : 'text-ink-soft'}`}>
          {agreed ? 'Both sides agreed' : open ? 'Not agreed yet' : ''}
        </span>
      </div>

      {draft ? (
        <div className="mt-3 space-y-4">
          {(Object.keys(RULE_OPTIONS) as Picks[])
            .filter((k) => k !== 'strokes' || (canChangeStrokes && !scratchEvent && !freeEvent))
            .map((k) => (
              <Field key={k} label={LABEL[k]}>
                <select
                  className="field-input"
                  value={draft[k]}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                >
                  {Object.entries(RULE_OPTIONS[k]).map(([v, text]) => (
                    <option key={v} value={v}>
                      {text}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          {canLevel && (
            <div className="space-y-3">
              {picks ? (
                <>
                  {[mine!, theirs!].map((s) => (
                    <Field key={s.id} label={s === mine ? 'Your tees' : `${oppName}'s tees`}>
                      <select
                        className="field-input"
                        value={teeKey(picks[s.id])}
                        onChange={(e) => setPicks({ ...picks, [s.id]: tees.find((t) => teeKey(t) === e.target.value)! })}
                      >
                        {tees.map((t) => (
                          <option key={teeKey(t)} value={teeKey(t)}>
                            {teeName(t)}, {t.yardage.toLocaleString()} yards, {t.rating}/{t.slope}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ))}
                  <p className="text-sm text-ink">{strokesWith(picks, draft.strokes)}</p>
                  <button type="button" className="text-sm text-tournament underline underline-offset-2" onClick={() => setPicks(null)}>
                    Play the same tees instead
                  </button>
                </>
              ) : (
                <Button variant="ghost" className="w-full" onClick={level}>
                  Even it out with tees
                </Button>
              )}
            </div>
          )}
          {!picks && <Field label="Tees">
            <input
              className="field-input"
              maxLength={80}
              value={draft.tees}
              onChange={(e) => setDraft({ ...draft, tees: e.target.value })}
            />
          </Field>}
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={busy}
              onClick={() => run(() => proposeMatchRules({ matchId: match.id, ...draft, teePicks: picks && Object.fromEntries(Object.entries(picks).map(([id, t]) => [id, { name: t.name, women: t.women }])) }))}
            >
              {busy ? 'Sending…' : `Send to ${oppName}`}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <dl className="mt-3 divide-y divide-rule text-sm">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-2">
                <dt className="text-ink-soft">{k}</dt>
                <dd className="text-right text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-ink-soft">
            Everything else follows the Rules of Golf, and there are no mulligans. If you disagree on something, raise
            it before anyone tees off on the next hole and write it in the match chat. If you still can't settle it, an
            organizer decides.
          </p>
          {myEntryId && open && (
            <div className="mt-4 space-y-2">
              {!agreed && iAgreed && <p className="text-sm text-ink">You agreed. Waiting for {oppName}.</p>}
              {!iAgreed && (
                <Button
                  className="w-full"
                  disabled={busy}
                  onClick={() => run(() => agreeMatchRules({ matchId: match.id, version: rules.version }))}
                >
                  {busy ? '…' : theyAgreed ? `Agree with ${oppName}` : 'Agree to these rules'}
                </Button>
              )}
              <Button
                variant="ghost"
                className="w-full"
                disabled={busy}
                onClick={() => {
                  const { strokes, gimmes, lie, tees } = rules;
                  setDraft({ strokes, gimmes, lie, tees });
                  setPicks(agreedTees);
                }}
              >
                Suggest a change
              </Button>
              {!agreed && <p className="text-xs text-ink-soft">Live scoring opens once you both agree.</p>}
            </div>
          )}
        </>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}
