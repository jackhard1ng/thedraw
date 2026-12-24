/**
 * Course entry from our own US course directory.
 *
 * Courses are keyed by id, never by a name string. This component returns a
 * { placeId, name, address, location } selection and upserts a `listed` course
 * document (via a Cloud Function) keyed on that id.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { ensureCourse } from '@/lib/callable';
import { loadCourses, searchCourses, type DirectoryCourse } from '@/lib/courseDirectory';
import { cityFor } from '@/lib/markets';

export interface CoursePick {
  placeId: string;
  name: string;
  address: string;
  location: { lat: number; lng: number } | null;
  /** A private club needs a member to host. */
  isPrivate?: boolean;
}

export const pickOf = (c: DirectoryCourse): CoursePick => ({
  placeId: c.id,
  name: c.name,
  address: c.place,
  location: { lat: c.lat, lng: c.lng },
  isPrivate: c.access === 'private',
});

export function CourseSearch({
  onSelect,
  placeholder = 'Search for a course…',
}: {
  onSelect: (pick: CoursePick) => void;
  placeholder?: string;
}) {
  const { profile } = useAuth();
  const near = cityFor(profile?.marketId).center;
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(false);
  const [courses, setCourses] = useState<DirectoryCourse[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 150);
    return () => clearTimeout(t);
  }, [text]);

  // Tap the box and the courses close by are there before you type.
  const [focused, setFocused] = useState(false);
  const typing = !picked && (debounced.length >= 3 || (focused && debounced === ''));
  const hits = useMemo(
    () => (typing && courses ? searchCourses(courses, debounced, near) : []),
    [typing, courses, debounced, near],
  );

  function ensureLoaded() {
    if (courses) return;
    loadCourses().then(
      (c) => {
        setCourses(c);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }

  function choose(c: DirectoryCourse) {
    setText(c.name);
    setPicked(true);
    const pick = pickOf(c);
    onSelect(pick);
    // Upsert the listed course doc (fire-and-forget): the only write path for
    // `courses`, and what feeds weather + booking-window automation.
    ensureCourse(pick).catch(() => undefined);
  }

  return (
    <div className="relative">
      <input
        className="field-input"
        placeholder={placeholder}
        value={text}
        onFocus={() => {
          ensureLoaded();
          setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          setPicked(false);
        }}
      />
      {failed && (
        <p className="mt-1 text-xs text-error">
          Course search didn't load. Check your connection and tap the box again.
        </p>
      )}
      {typing && courses && hits.length === 0 && (
        <p className="mt-1 text-xs text-ink-soft">No course by that name. Try just part of it.</p>
      )}
      {hits.length > 0 && (
        <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-sm border border-rule-strong bg-paper-raised shadow-lg">
          {hits.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()} // keep the list open until the tap lands
                onClick={() => choose(c)}
                className="block w-full px-3 py-2 text-left text-sm hover:bg-paper-sunken"
              >
                <span className="text-ink">{c.name}</span>
                <span className="block text-xs text-ink-faint">
                  {c.place}
                  {c.access === 'private' && ', private club'}
                  {c.access === 'semiPrivate' && ', semi-private'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
