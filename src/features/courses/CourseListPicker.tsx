/** Pick a few courses you'd play. Each one shows as a block you can take off. */
import { useState } from 'react';
import { CourseSearch, type CoursePick } from './CourseSearch';
import { shortCourse } from './useCourseName';

export function CourseListPicker({ value, onChange, most = 5, anyClub = false }: { value: CoursePick[]; onChange: (next: CoursePick[]) => void; most?: number; /** Private clubs are fine too. */ anyClub?: boolean }) {
  const [round, setRound] = useState(0); // a new search box after each pick
  const [note, setNote] = useState<string | null>(null);
  return (
    <div>
      {value.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2">
          {value.map((c) => (
            <li key={c.placeId}>
              <button
                type="button"
                className="btn min-h-11 bg-ink px-3 py-2 text-sm text-white"
                aria-label={`Remove ${c.name}`}
                onClick={() => onChange(value.filter((x) => x.placeId !== c.placeId))}
              >
                {shortCourse(c.name)} <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {value.length < most && (
        <CourseSearch
          key={round}
          placeholder={value.length ? 'Add another course' : 'Search for a course'}
          onSelect={(c) => {
            setNote(null);
            if (c.isPrivate && !anyClub) setNote(`${c.name} is a private club. If you're a member, book the tee time first, then pick "Yes, it's booked".`);
            else if (!value.some((x) => x.placeId === c.placeId)) onChange([...value, c]);
            setRound((r) => r + 1);
          }}
        />
      )}
      {note && <p className="mt-1 text-sm text-error">{note}</p>}
    </div>
  );
}
