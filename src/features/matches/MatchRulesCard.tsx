/**
 * What this match is played by, agreed by both sides before the first tee.
 * Nobody argues about a gimme on the 14th if it was settled on the 1st.
 */
import { useState } from 'react';
import { Button, Card, Field } from '@/components/ui';
import { agreeMatchRules, proposeMatchRules } from '@/lib/callable';
import { bothAgreed, RULE_OPTIONS, rulesOf } from '@/lib/matchRules';
import type { Match, MatchRuleChoices } from '@/types/models';

type Picks = keyof typeof RULE_OPTIONS;
const LABEL: Record<Picks, string> = { strokes: 'Strokes', gimmes: 'Gimmes', lie: 'The ball' };

export function MatchRulesCard({
  match,
  myEntryId,
  oppName,
  scratchEvent,
  canChangeStrokes,
}: {
  match: Match & { id: string };
  myEntryId: string | null;
  oppName: string;
  /** The event itself is played without strokes. */
  scratchEvent: boolean;
  /** Only a one-match event can change strokes; elsewhere the event sets them. */
  canChangeStrokes: boolean;
}) {
  const rules = rulesOf(match);
  const [draft, setDraft] = useState<MatchRuleChoices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agreed = bothAgreed(match);
  const started = (match.result.holes ?? []).length > 0;
  const open = ['scheduling', 'scheduled'].includes(match.status) && !started;
  const iAgreed = !!myEntryId && rules.agreed.includes(myEntryId);
  const theyAgreed = rules.agreed.some((e) => e !== myEntryId);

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

  const strokesText = scratchEvent || (!canChangeStrokes && match.eventStrokes === 'none') ? 'No strokes in this event' : RULE_OPTIONS.strokes[rules.strokes];
  const rows: [string, string][] = [
    [LABEL.strokes, strokesText],
    [LABEL.gimmes, RULE_OPTIONS.gimmes[rules.gimmes]],
    [LABEL.lie, RULE_OPTIONS.lie[rules.lie]],
    ['Tees', rules.tees],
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
            .filter((k) => k !== 'strokes' || (canChangeStrokes && !scratchEvent))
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
          <Field label="Tees">
            <input
              className="field-input"
              maxLength={80}
              value={draft.tees}
              onChange={(e) => setDraft({ ...draft, tees: e.target.value })}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={busy}
              onClick={() => run(() => proposeMatchRules({ matchId: match.id, ...draft }))}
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
