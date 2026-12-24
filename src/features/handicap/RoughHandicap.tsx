/**
 * Type in recent scores, pick the course and tees for each, and see a rough
 * handicap. Used on its own page and at sign-up. The scores are kept on this
 * device until they're saved, so a visitor can try it before making an account.
 */
import { useEffect, useMemo, useState } from 'react';
import { Num } from '@/components/ui';
import { loadCourses, loadScorecards, type Scorecard } from '@/lib/courseDirectory';
import { formatIndex } from '@/lib/handicap';
import { bestOf, MAX_SCORES, MIN_SCORES, roughHandicap, type RatedScore, type RoughRound } from '@/lib/roughHandicap';

const KEY = 'thedraw.roughRounds';
const ELSEWHERE = 'elsewhere';

/** A line as it's being filled in. */
export interface Line {
  course: string; // a course id, ELSEWHERE, or blank
  tee: string; // "m:Blue" or "w:Red"
  par: string;
  score: string;
}

const blank = (last?: Line): Line => ({ course: last?.course ?? '', tee: last?.tee ?? '', par: last?.par ?? '72', score: '' });

export const linesFrom = (rounds: RoughRound[]): Line[] =>
  rounds.map((r) => ({
    course: r.placeId ?? ELSEWHERE,
    tee: r.tee ? `${r.women ? 'w' : 'm'}:${r.tee}` : '',
    par: String(r.par),
    score: String(r.score),
  }));

function stored(): Line[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(v) && v.every((l) => l && typeof l.course === 'string' && typeof l.tee === 'string' && typeof l.score === 'string' && typeof l.par === 'string')) return v;
  } catch {
    /* start over */
  }
  return [];
}

export const forgetLines = () => localStorage.removeItem(KEY);

type Cards = Record<string, Scorecard>;

/** The finished lines, both as the server wants them and rated for the math here. */
function finished(lines: Line[], cards: Cards): { rounds: RoughRound[]; rated: RatedScore[] } {
  const rounds: RoughRound[] = [];
  const rated: RatedScore[] = [];
  for (const l of lines) {
    const score = Number(l.score);
    if (!Number.isInteger(score) || score < 50 || score > 200) continue;
    if (l.course === ELSEWHERE) {
      const par = Number(l.par);
      if (!Number.isInteger(par) || par < 54 || par > 75) continue;
      rounds.push({ placeId: null, tee: null, women: false, par, score });
      rated.push({ score, rating: par, slope: 113 });
      continue;
    }
    const women = l.tee.startsWith('w:');
    const tee = (women ? cards[l.course]?.women : cards[l.course]?.tees)?.find(([n]) => n === l.tee.slice(2));
    if (!tee) continue;
    rounds.push({ placeId: l.course, tee: tee[0], women, par: 72, score });
    rated.push({ score, rating: tee[2], slope: tee[3] });
  }
  return { rounds, rated };
}

export function RoughHandicap({
  start,
  onChange,
}: {
  /** Scores saved earlier, used when there are none on this device. */
  start?: Line[];
  onChange: (index: number | null, rounds: RoughRound[]) => void;
}) {
  const [lines, setLines] = useState<Line[]>(() => {
    const had = stored();
    if (had.length) return had;
    return start?.length ? start : [blank(), blank(), blank()];
  });
  const [cards, setCards] = useState<Cards | null>(null);
  const [names, setNames] = useState<[string, string][]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    Promise.all([loadCourses(), loadScorecards()]).then(
      ([courses, c]) => {
        setNames(
          courses
            .filter((x) => c[x.id]?.tees)
            .map((x): [string, string] => [x.id, x.name])
            .sort((a, b) => a[1].localeCompare(b[1])),
        );
        setCards(c);
      },
      () => setFailed(true),
    );
  }, []);

  const { rounds, rated } = useMemo(() => finished(lines, cards ?? {}), [lines, cards]);
  const index = roughHandicap(rated);

  useEffect(() => {
    if (cards) onChange(index, rounds);
    // onChange is a new function on every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, rounds, cards]);

  function update(next: Line[]) {
    setLines(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  }
  const edit = (i: number, patch: Partial<Line>) => update(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  if (failed) return <p className="text-sm text-error">The course list didn't load. Check your connection and open this page again.</p>;
  if (!cards) return <p className="text-sm text-ink-soft">Loading courses…</p>;

  const need = MIN_SCORES - rated.length;
  const { best } = bestOf(rated.length);
  return (
    <div>
      <ol className="space-y-3">
        {lines.map((l, i) => {
          const card = cards[l.course];
          return (
            <li key={i} className="rounded-md border border-rule p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-ink">Round {i + 1}</span>
                {lines.length > 1 && (
                  <button
                    type="button"
                    className="text-sm text-ink-soft underline underline-offset-2"
                    aria-label={`Remove round ${i + 1}`}
                    onClick={() => update(lines.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                )}
              </div>
              <select
                className="field-input mt-2"
                aria-label={`Course for round ${i + 1}`}
                value={l.course}
                onChange={(e) => edit(i, { course: e.target.value, tee: '' })}
              >
                <option value="">Pick a course</option>
                {names.map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
                <option value={ELSEWHERE}>Somewhere else</option>
              </select>
              <div className="mt-2 grid grid-cols-[1fr_6rem] gap-2">
                {l.course === ELSEWHERE ? (
                  <label className="flex items-center gap-2 text-sm text-ink-soft">
                    Par
                    <input
                      className="field-input tnum"
                      inputMode="numeric"
                      aria-label={`Course par for round ${i + 1}`}
                      value={l.par}
                      onChange={(e) => edit(i, { par: e.target.value.trim() })}
                    />
                  </label>
                ) : (
                  <select
                    className="field-input"
                    aria-label={`Tees for round ${i + 1}`}
                    value={l.tee}
                    disabled={!card}
                    onChange={(e) => edit(i, { tee: e.target.value })}
                  >
                    <option value="">Tees</option>
                    {card?.tees?.map(([n, y]) => (
                      <option key={`m${n}`} value={`m:${n}`}>{`${n}, ${y.toLocaleString()} yards`}</option>
                    ))}
                    {card?.women && (
                      <optgroup label="Women's ratings">
                        {card.women.map(([n, y]) => (
                          <option key={`w${n}`} value={`w:${n}`}>{`${n}, ${y.toLocaleString()} yards`}</option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                )}
                <input
                  className="field-input tnum"
                  inputMode="numeric"
                  placeholder="Score"
                  aria-label={`18-hole score for round ${i + 1}`}
                  value={l.score}
                  onChange={(e) => edit(i, { score: e.target.value.trim() })}
                />
              </div>
            </li>
          );
        })}
      </ol>
      {lines.length < MAX_SCORES && (
        <button
          type="button"
          className="mt-3 text-sm text-tournament underline underline-offset-2"
          onClick={() => update([...lines, blank(lines[lines.length - 1])])}
        >
          Add another round
        </button>
      )}

      <div className="mt-4 rounded-md bg-paper-sunken p-4" aria-live="polite">
        {index === null ? (
          <p className="text-sm text-ink-soft">
            {need === 1 ? 'One more score' : `${need} more scores`} and you'll see your rough handicap.
          </p>
        ) : (
          <>
            <p className="text-sm text-ink-soft">Rough handicap</p>
            <p className="font-display text-3xl text-ink"><Num>{formatIndex(index)}</Num></p>
            <p className="mt-1 text-sm text-ink-soft">
              From your best {best === 1 ? 'round' : `${best} rounds`} of {rated.length}.{' '}
              {rated.length < 8
                ? 'A few more scores will make it a lot closer.'
                : rated.length < MAX_SCORES
                  ? 'More scores make it closer, up to 20.'
                  : ''}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
