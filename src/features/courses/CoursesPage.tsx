/** Every course around the city we've checked, public first. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Button, Choice, Num, SectionHeader, Spinner } from '@/components/ui';
import { loadCourses, loadScorecards, matches, milesBetween, type DirectoryCourse, type Scorecard } from '@/lib/courseDirectory';
import { cityFor } from '@/lib/markets';
import { ScorecardTable } from './ScorecardTable';

type Show = 'public' | 'private';
const shelf = (c: DirectoryCourse): Show => (c.access === 'private' ? 'private' : 'public');

export function CoursesPage() {
  const { profile } = useAuth();
  const city = cityFor(profile?.marketId);
  const [courses, setCourses] = useState<DirectoryCourse[] | null>(null);
  const [cards, setCards] = useState<Record<string, Scorecard>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [show, setShow] = useState<Show>('public');
  const [text, setText] = useState('');

  const load = () => {
    setFailed(false);
    loadCourses().then(setCourses, () => setFailed(true));
  };
  useEffect(() => {
    load();
    // The list works without them, so a miss here only hides the links.
    loadScorecards().then(setCards, () => undefined);
  }, []);

  const near = useMemo(
    () =>
      (courses ?? [])
        .filter((c) => c.access)
        .map((c) => ({ ...c, miles: milesBetween(c, city.center) }))
        .sort((a, b) => a.miles - b.miles),
    [courses, city],
  );
  const count = (s: Show) => near.filter((c) => shelf(c) === s).length;
  const list = near.filter((c) => shelf(c) === show && matches(c, text));

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <SectionHeader>Courses near {city.name}</SectionHeader>
      {failed ? (
        <div>
          <p className="text-ink-soft">The course list didn't load.</p>
          <Button variant="ghost" className="mt-3" onClick={load}>
            Try again
          </Button>
        </div>
      ) : !courses ? (
        <Spinner />
      ) : (
        <>
          <Choice<Show>
            options={[
              { value: 'public', label: `Public (${count('public')})` },
              { value: 'private', label: `Private (${count('private')})` },
            ]}
            value={show}
            onPick={setShow}
          />
          <p className="mt-3 text-sm text-ink-soft">
            {show === 'public'
              ? 'Anyone can book a tee time at these. Semi-private ones sell memberships too.'
              : 'You need a member to play these. Members can host a round and pick who joins.'}
          </p>
          <input
            className="field-input mt-4"
            placeholder="Find a course or town"
            aria-label="Find a course or town"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="mt-2 divide-y divide-rule">
            {list.map((c) => (
              <div key={c.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-ink">{c.name}</p>
                  <p className="text-sm text-ink-soft">
                    {c.place}, <Num>{Math.round(c.miles)}</Num> mi from downtown
                    {c.access === 'semiPrivate' && ', semi-private'}
                  </p>
                  {cards[c.id] && (
                    <button
                      type="button"
                      aria-expanded={open === c.id}
                      className="mt-1 text-sm text-tournament underline underline-offset-2"
                      onClick={() => setOpen(open === c.id ? null : c.id)}
                    >
                      {open === c.id ? 'Hide' : 'Show'} {cards[c.id].pars ? 'scorecard' : 'tee ratings'}
                    </button>
                  )}
                </div>
                <Link to={`/post/new?course=${c.id}`} className="shrink-0 text-sm text-tournament underline underline-offset-2">
                  {show === 'public' ? 'Post a round' : 'Host a round'}
                </Link>
              </div>
              {open === c.id && <ScorecardTable card={cards[c.id]} />}
              </div>
            ))}
            {list.length === 0 && <p className="py-4 text-sm text-ink-soft">No course by that name here.</p>}
          </div>
          <p className="mt-6 text-sm text-ink-soft">
            No handicap?{' '}
            <Link to="/handicap" className="text-tournament underline underline-offset-2">
              Get a rough one from your scores
            </Link>
          </p>
          <p className="mt-4 text-xs text-ink-soft">
            Tee ratings are from the{' '}
            <a href="https://ncrdb.usga.org" target="_blank" rel="noreferrer" className="underline underline-offset-2">
              USGA
            </a>
            , copied December 2026. Some hole data is from{' '}
            <a href="https://opengolfapi.org" target="_blank" rel="noreferrer" className="underline underline-offset-2">
              OpenGolfAPI
            </a>
            , used under the Open Database License. Go by the card at the course if it says something else.
          </p>
        </>
      )}
    </div>
  );
}
