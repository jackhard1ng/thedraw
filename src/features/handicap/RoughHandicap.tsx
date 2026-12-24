/**
 * Type in your last five scores and see a handicap estimate. The course is
 * optional and makes it closer; without one we go by a par of 72. Used on its own page and at sign-up. The scores are kept on this
 * device until they're saved, so a visitor can try it before making an account.
 */
import { useEffect, useMemo, useState } from 'react';
import { Num } from '@/components/ui';
import { loadCourses, loadScorecards, type Scorecard } from '@/lib/courseDirectory';
import { formatIndex } from '@/lib/handicap';
import { MIN_SCORES, roughHandicap, type RatedScore, type RoughRound } from '@/lib/roughHandicap';

const KEY = 'thedraw.roughRounds';
const ROUNDS = 5;

/** A line as it's being filled in. */
export interface Line {
  course: string; // a course id, or blank for one we don't rate
  tee: string; // "m:Blue" or "w:Red"
  par: string;
  score: string;
}

const blank = (): Line => ({ course: '', tee: '', par: '72', score: '' });

/** Always at least five rows, however many were saved. */
const fill = (had: Line[]) => [...had, ...Array.from({ length: Math.max(0, ROUNDS - had.length) }, blank)];

/** A sensible first guess at the tees: the middle set on the card. */
const middleTee = (card: Scorecard | undefined) => (card?.tees?.length ? `m:${card.tees[Math.floor(card.tees.length / 2)][0]}` : '');

export const linesFrom = (rounds: RoughRound[]): Line[] =>
  rounds.map((r) => ({
    course: r.placeId ?? '',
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
    if (!cards[l.course]) {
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
    return fill(had.length ? had : (start ?? []));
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
  return (
    <div>
      <ol className="border-b-2 border-ink">
        {lines.map((l, i) => {
          const card = cards[l.course];
          return (
            <li key={i} className="grid grid-cols-[6.5rem_1fr] gap-2 border-t-2 border-ink py-3">
              <input
                className="field-input tnum text-lg font-bold"
                inputMode="numeric"
                placeholder={`Round ${i + 1}`}
                aria-label={`18-hole score for round ${i + 1}`}
                value={l.score}
                onChange={(e) => edit(i, { score: e.target.value.trim() })}
              />
              <select
                className="field-input min-w-0"
                aria-label={`Course for round ${i + 1}, optional`}
                value={l.course}
                onChange={(e) => edit(i, { course: e.target.value, tee: middleTee(cards[e.target.value]) })}
              >
                <option value="">Course (optional)</option>
                {names.map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
              {card && (
                <select
                  className="field-input col-start-2 min-w-0"
                  aria-label={`Tees for round ${i + 1}`}
                  value={l.tee}
                  onChange={(e) => edit(i, { tee: e.target.value })}
                >
                  {card.tees?.map(([n, y]) => (
                    <option key={`m${n}`} value={`m:${n}`}>{`${n} tees, ${y.toLocaleString()} yards`}</option>
                  ))}
                  {card.women && (
                    <optgroup label="Women's ratings">
                      {card.women.map(([n, y]) => (
                        <option key={`w${n}`} value={`w:${n}`}>{`${n} tees, ${y.toLocaleString()} yards`}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
              )}
            </li>
          );
        })}
      </ol>

      <div className={`mt-4 p-4 ${index === null ? 'border-[3px] border-ink bg-white' : 'bg-ink text-white'}`} aria-live="polite">
        {index === null ? (
          <p>
            {need === 1 ? 'One more score' : `${need} more scores`} and you'll see your estimate. Five is best.
          </p>
        ) : (
          <>
            <p className="font-display text-5xl font-extrabold text-white"><Num>{formatIndex(index)}</Num></p>
            <p className="mt-1">
              An estimate from {rated.length} scores. It's not verified, and it's never used for strokes.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
