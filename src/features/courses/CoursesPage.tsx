/** Every course around the city we've checked, public first. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Button, Choice, Num, SectionHeader, Spinner } from '@/components/ui';
import { loadCourses, matches, milesBetween, type DirectoryCourse } from '@/lib/courseDirectory';
import { cityFor } from '@/lib/markets';

type Show = 'public' | 'private';

export function CoursesPage() {
  const { profile } = useAuth();
  const city = cityFor(profile?.marketId);
  const [courses, setCourses] = useState<DirectoryCourse[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [show, setShow] = useState<Show>('public');
  const [text, setText] = useState('');

  const load = () => {
    setFailed(false);
    loadCourses().then(setCourses, () => setFailed(true));
  };
  useEffect(load, []);

  const near = useMemo(
    () =>
      (courses ?? [])
        .filter((c) => c.access)
        .map((c) => ({ ...c, miles: milesBetween(c, city.center) }))
        .sort((a, b) => a.miles - b.miles),
    [courses, city],
  );
  const count = (s: Show) => near.filter((c) => c.access === s).length;
  const list = near.filter((c) => c.access === show && matches(c, text));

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
              ? 'Anyone can book a tee time at these. Some also sell memberships.'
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
              <div key={c.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-ink">{c.name}</p>
                  <p className="text-sm text-ink-soft">
                    {c.place}, <Num>{Math.round(c.miles)}</Num> mi from downtown
                  </p>
                </div>
                <Link to={`/post/new?course=${c.id}`} className="shrink-0 text-sm text-tournament underline underline-offset-2">
                  {show === 'public' ? 'Post a round' : 'Host a round'}
                </Link>
              </div>
            ))}
            {list.length === 0 && <p className="py-4 text-sm text-ink-soft">No course by that name here.</p>}
          </div>
        </>
      )}
    </div>
  );
}
