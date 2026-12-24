/**
 * Host a one-day event that's free to enter, with prize money you put up. The
 * launch tournament in one screen: where, when, how many, and what it pays.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Field, Num } from '@/components/ui';
import { CourseSearch } from '@/features/courses/CourseSearch';
import { createTournament, publishTournament } from '@/lib/callable';
import { formatCents } from '@/lib/money';
import { HandicapRange, useHandicapRange } from './HandicapRange';

const GAMES = [
  { id: 'grossFoursome', label: '18 holes, low score wins', team: false },
  { id: 'twilightNine', label: '9 holes, low score wins', team: false },
  { id: 'twoManScramble', label: 'Two-player scramble, 18 holes', team: true },
];
const HOUR = 3_600_000;

export function HostEventForm() {
  const nav = useNavigate();
  const [game, setGame] = useState(GAMES[0]);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [course, setCourse] = useState<{ placeId: string; name: string } | null>(null);
  const [when, setWhen] = useState('');
  const [spots, setSpots] = useState('24');
  const who = useHandicapRange();
  const cashRisksStatus = who.range !== null && who.range[0] > -10;
  const [prizes, setPrizes] = useState(['', '', '']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startsAt = when ? new Date(when).getTime() : 0;
  const max = Number(spots);
  const paid = prizes.map((p) => p.trim()).filter(Boolean);
  const purse = paid.map((p) => Number(p.replace('$', '')) * 100);
  const purseOk = purse.every((c, i) => c >= 100 && c <= 100_000 && c % 100 === 0 && (i === 0 || c <= purse[i - 1]));
  const total = purse.reduce((a, b) => a + b, 0);
  const soon = !!startsAt && startsAt < Date.now() + 48 * HOUR;
  const valid = name.trim() && course && startsAt && !soon && Number.isInteger(max) && max >= 4 && max <= 144 && purseOk && who.valid;

  async function submit() {
    if (!valid || !course) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await createTournament({
        formatId: game.id,
        name: name.trim(),
        description: note.trim(),
        entryFeeCents: 0,
        adminFeePercent: 0,
        payoutTable: [],
        divisionMode: 'grossOnly',
        doubleDipRule: 'onePrizePerPlayer',
        prizeType: 'sponsoredPrizes',
        minEntries: 2,
        maxEntries: max,
        registrationOpens: Date.now() - 60_000,
        registrationCloses: startsAt - 24 * HOUR,
        structure: 'singleRound',
        roundDeadlineDays: 1,
        placeId: course.placeId,
        startsAt,
        hostPurse: purse,
        strokes: 'none',
        ...(who.range ? { eligibility: { indexRange: who.range, requiresGhinVerified: who.verifiedOnly } } : {}),
      });
      await publishTournament({ tournamentId: data.tournamentId });
      nav(`/tournaments/${data.tournamentId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <h1 className="text-3xl">Host an event</h1>
      <p className="mt-2 text-ink-soft">
        Free to enter and played without strokes, with prizes you pay for. Book the tee times with the course before you publish.
      </p>

      <div className="mt-6 space-y-5">
        <Field label="Event name">
          <input className="field-input" maxLength={80} placeholder="Opening Day at Swope" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Game">
          <select className="field-input" value={game.id} onChange={(e) => setGame(GAMES.find((g) => g.id === e.target.value)!)}>
            {GAMES.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </Field>
        <HandicapRange value={who} team={game.team} askVerified />
        <Field label="Course" group>
          <CourseSearch onSelect={setCourse} />
          {course && <p className="mt-1 text-sm text-pine">Selected: {course.name}</p>}
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="First tee time" hint={soon ? 'Pick a time at least 2 days away.' : undefined}>
            <input type="datetime-local" className="field-input tnum" value={when} onChange={(e) => setWhen(e.target.value)} />
          </Field>
          <Field label={game.team ? 'Teams' : 'Players'}>
            <input className="field-input tnum" inputMode="numeric" value={spots} onChange={(e) => setSpots(e.target.value)} />
          </Field>
        </div>

        <div>
          <p className="field-label">Prizes you're putting up</p>
          <div className="grid grid-cols-3 gap-3">
            {prizes.map((p, i) => (
              <label key={i} className="block text-sm text-ink-soft">
                {['1st', '2nd', '3rd'][i]}
                <input
                  className="field-input tnum mt-1"
                  inputMode="numeric"
                  placeholder={['$150', '$75', '$25'][i]}
                  value={p}
                  onChange={(e) => setPrizes((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
                />
              </label>
            ))}
          </div>
          {!purseOk ? (
            <p className="mt-2 text-sm text-error">
              Use whole dollars, up to $1,000 a place, with the biggest prize first.
            </p>
          ) : (
            total > 0 && (
              <p className="mt-2 text-sm text-ink">
                <Num>{formatCents(total)}</Num> in all{game.team ? ', split evenly between partners' : ''}.
              </p>
            )
          )}
          <p className="mt-2 text-sm text-ink-soft">
            {cashRisksStatus &&
              'An event with a lowest handicap counts as a handicap event under USGA rules. Amateurs who take cash there risk their status, so pro shop credit or a store gift card is safer. '}
            You pay winners yourself. The Draw takes nothing and tracks what you still owe.
          </p>
        </div>

        <Field label="Anything players should know (optional)">
          <textarea className="field-input min-h-20" maxLength={600} placeholder="Green fee, carts, where to meet" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>

        <div className="rounded-md border border-rule p-4 text-sm text-ink-soft">
          <p className="font-medium text-ink">How no-shows are handled</p>
          <p className="mt-1">
            Three days before, everyone gets a text asking if they're still playing. Anyone who hasn't confirmed 36 hours
            before loses the spot
            {game.team ? '.' : ', and it goes to the waitlist.'} Entries close the day before. Someone who still doesn't
            show can't enter a prize event for 60 days.
          </p>
        </div>

        {error && <p className="text-sm text-error">{error}</p>}
        <Button className="w-full" disabled={!valid || busy} onClick={submit}>
          {busy ? 'Publishing…' : 'Publish event'}
        </Button>
      </div>
    </div>
  );
}
