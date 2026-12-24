/**
 * Set up a league season ONCE (organizer): pick the night, the length, the
 * course rotation, and the money — week 1 goes live immediately and the
 * scheduler creates every following week automatically. Rotating courses and
 * best-N-weeks scoring are first-class: a league without a home course, where
 * missing a week doesn't end your season.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Choice, Field, Num, SectionHeader } from '@/components/ui';
import { createTourSeries } from '@/lib/callable';
import { useAuth } from '@/context/AuthContext';
import { StakePicker } from '@/features/tournaments/GameChoices';
import { CourseSearch, type CoursePick } from '@/features/courses/CourseSearch';

export function CreateLeagueForm() {
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [season, setSeason] = useState('');
  const [firstTee, setFirstTee] = useState(''); // datetime-local — fixes the weeknight
  const isAdmin = useAuth().profile?.role === 'admin';
  // 18 holes takes over four hours, so an afternoon start plays nine unless you say otherwise.
  const [pickedHoles, setHoles] = useState<9 | 18 | null>(null);
  const late = !!firstTee && new Date(firstTee).getHours() >= 15;
  const holes = pickedHoles ?? (late ? 9 : 18);
  const [weeks, setWeeks] = useState(12);
  const [countBest, setCountBest] = useState(9);
  const [stake, setStake] = useState<number | null>(null);
  const [feePct, setFeePct] = useState(6);
  const [maxEntries, setMaxEntries] = useState(32);
  const [courses, setCourses] = useState<CoursePick[]>([]);
  const [flightCut, setFlightCut] = useState(''); // optional index split, e.g. "12"
  const [rules, setRules] = useState(
    'Everyone pays for their own tee time, at the course, each week. What you pay here covers your stake and the fee only. ' +
      'No gimmes. Putt everything out. ' +
      'Double par is the max on any hole: pick up and write it down. ' +
      'Play it as it lies; agree any local relief on the first tee. ' +
      'Scores are attested by your group.',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid =
    name.trim().length >= 3 && season.trim().length >= 2 && !!firstTee && courses.length >= 1 && stake !== null;

  async function submit() {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const cut = flightCut ? Number(flightCut) : null;
      const res = await createTourSeries({
        name: name.trim(),
        season: season.trim(),
        rules: rules.trim(),
        schedule: {
          firstStartAt: new Date(firstTee).getTime(),
          weeks,
          countBest: Math.min(countBest, weeks),
          holes,
          entryFeeCents: stake ?? 0,
          adminFeePercent: feePct,
          maxEntries,
          placeIds: courses.map((c) => c.placeId),
          flights: cut && Number.isFinite(cut) ? [{ min: 0, max: cut }, { min: cut + 0.1, max: 54 }] : [],
        },
      });
      nav('/tour');
      void res;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav('/organizer')} className="btn-quiet mb-4 px-0">
        ← Organizer
      </button>
      <SectionHeader>Start a league season</SectionHeader>
      <p className="mb-5 text-sm text-ink-soft">
        Set it up once. Week 1 opens immediately; every following week creates
        itself on schedule, rotating through your course list. Players' best{' '}
        <Num>{Math.min(countBest, weeks)}</Num> of <Num>{weeks}</Num> weeks
        count, so a missed Tuesday never ends a season.
      </p>

      <div className="space-y-5">
        <Field label="League name" hint='e.g. "KC Tuesday Night League"'>
          <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Season label" hint='e.g. "2026 Summer"'>
          <input className="field-input" value={season} onChange={(e) => setSeason(e.target.value)} />
        </Field>
        <Field
          label="Week 1 first tee"
          hint="This fixes the league night. Every week repeats 7 days later."
        >
          <input
            type="datetime-local"
            className="field-input tnum"
            value={firstTee}
            onChange={(e) => setFirstTee(e.target.value)}
          />
        </Field>

        <Field
          label="Holes"
          hint={
            holes === 18 && late
              ? 'Eighteen holes takes over four hours. Starting then, most groups will run out of light.'
              : holes === 9
                ? 'Nine holes, no strokes. Lowest score wins the week.'
                : stake
                  ? 'Prizes for the lowest score and the lowest after strokes. Players need a verified GHIN.'
                  : 'No strokes. Lowest score wins the week.'
          }
          group
        >
          <Choice<9 | 18>
            options={[
              { value: 9, label: '9 holes' },
              { value: 18, label: '18 holes' },
            ]}
            value={holes}
            onPick={setHoles}
          />
        </Field>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Weeks">
            <input
              type="number" min={1} max={30}
              className="field-input tnum"
              value={weeks}
              onChange={(e) => setWeeks(Math.max(1, Math.min(30, Number(e.target.value))))}
            />
          </Field>
          <Field label="Weeks that count" hint="Each player's best ones.">
            <input
              type="number" min={1} max={weeks}
              className="field-input tnum"
              value={countBest}
              onChange={(e) => setCountBest(Math.max(1, Number(e.target.value)))}
            />
          </Field>
        </div>

        <StakePicker label="Weekly stake per player" value={stake} onPick={setStake} allowFree={isAdmin} forOthers />

        <div className="grid grid-cols-2 gap-4">
          <Field label="Fee (%)" hint="6 is standard: adds $4 to a $20 stake.">
            <input
              type="number" min={0} max={30}
              className="field-input tnum"
              value={feePct}
              onChange={(e) => setFeePct(Math.max(0, Math.min(30, Number(e.target.value))))}
            />
          </Field>
          <Field label="Max field">
            <input
              type="number" min={4} max={60}
              className="field-input tnum"
              value={maxEntries}
              onChange={(e) => setMaxEntries(Math.max(4, Number(e.target.value)))}
            />
          </Field>
        </div>

        <Field
          label="Course rotation"
          hint="Add courses in order. Week 1 plays the first, week 2 the second, and it loops. One course = same place every week."
        >
          <CourseSearch onSelect={(c) => setCourses((cs) => [...cs, c])} />
          {courses.length > 0 && (
            <div className="mt-2 space-y-1">
              {courses.map((c, i) => (
                <div key={`${c.placeId}_${i}`} className="flex items-center justify-between text-sm">
                  <span className="text-ink">
                    <Num className="mr-2 text-ink-faint">{i + 1}.</Num>
                    {c.name}
                  </span>
                  <button
                    className="text-xs text-tournament underline"
                    onClick={() => setCourses((cs) => cs.filter((_, j) => j !== i))}
                  >
                    remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </Field>

        <Field
          label="Flight split (optional)"
          hint="An index cutoff, e.g. 15. Makes two flights (A/B: 15.0 & under, C/D: 15.1+) that compete separately each week. 8 or 24 split at the other tier lines."
        >
          <input
            className="field-input tnum"
            inputMode="decimal"
            placeholder="15"
            value={flightCut}
            onChange={(e) => setFlightCut(e.target.value)}
          />
        </Field>

        <Field
          label="House rules"
          hint="Shown on every week's page before anyone enters. Edit freely. Rules go league to league; these defaults keep the arguments off the green."
        >
          <textarea
            className="field-input min-h-28"
            value={rules}
            onChange={(e) => setRules(e.target.value)}
          />
        </Field>

        {error && <p className="text-sm text-error">{error}</p>}
        <Card className="p-3 text-xs text-ink-soft">
          Season standings count each player's best {Math.min(countBest, weeks)} weeks and show on the Leagues page, with one
          chat for the whole league.
        </Card>
        <Button variant="primary" className="w-full" disabled={!valid || busy} onClick={submit}>
          {busy ? 'Creating season…' : 'Create the season. Week 1 goes live now'}
        </Button>
      </div>
    </div>
  );
}
