/** How someone plays, in their own words: shown on their profile, edited on Me. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { doc, updateDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Choice, Field, Several } from '@/components/ui';
import { CourseListPicker } from '@/features/courses/CourseListPicker';
import { loadCourseName } from '@/features/courses/useCourseName';
import { useCourseNames } from '@/features/courses/CourseNames';
import { DAYS, PARTS, daysText, partsText } from '@/lib/roundWhen';
import type { CoursePick } from '@/features/courses/CourseSearch';
import type { AboutGolfer, User } from '@/types/models';

const MAX_LINE = 160;
const GETS = { walk: 'Walks', ride: 'Rides', either: 'Walks or rides' };
const PLAYS = { fun: 'For fun', money: 'For a stake', either: 'For fun or a stake' };

export const hasAbout = (a: AboutGolfer | null | undefined) =>
  !!a && !!(a.line || a.courses?.length || a.days?.length || a.parts?.length || a.gets || a.plays);

export function HowTheyPlay({ about }: { about: AboutGolfer | null | undefined }) {
  const courses = useCourseNames(about?.courses);
  if (!about || !hasAbout(about)) return null;
  const parts = partsText(about.parts);
  const rows: [string, string][] = [];
  if (courses.length) rows.push([courses.length === 1 ? 'Home course' : 'Home courses', courses.join(', ')]);
  if (about.days?.length || parts) rows.push(['Usually free', `${daysText(about.days)}${parts ? `, ${parts}` : ''}`]);
  if (about.gets) rows.push(['Getting around', GETS[about.gets]]);
  if (about.plays) rows.push(['Plays', PLAYS[about.plays]]);
  return (
    <div>
      {about.line && <p className="break-words text-lg">{about.line}</p>}
      {rows.length > 0 && (
        <dl className={`grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 ${about.line ? 'mt-3' : ''}`}>
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-soft">{k}</dt>
              <dd className="font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

const NUDGE_KEY = 'thedraw.profileNudge';

/** On the board until they've said how they play, or closed it. */
export function ProfileNudge({ user }: { user: User }) {
  const [closed, setClosed] = useState(() => localStorage.getItem(NUDGE_KEY) === 'closed');
  if (closed || hasAbout(user.about)) return null;
  return (
    <div className="mb-6 border-[3px] border-ink bg-white p-4 sm:flex sm:items-center sm:justify-between sm:gap-6">
      <div>
        <p className="font-display text-lg font-bold">Tell people how you play</p>
        <p className="mt-1 text-sm text-ink-soft">Your home course, the days you're free, walking or riding. It helps someone decide to join you.</p>
      </div>
      <div className="mt-3 flex shrink-0 gap-2 sm:mt-0">
        <Link to="/me?edit=play" className="btn-primary">
          Add it
        </Link>
        <button
          className="btn-quiet"
          onClick={() => {
            localStorage.setItem(NUDGE_KEY, 'closed');
            setClosed(true);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}

export function EditHowYouPlay({ userId, about, onDone }: { userId: string; about: AboutGolfer; onDone: () => void }) {
  const [line, setLine] = useState(about.line ?? '');
  const [courses, setCourses] = useState<CoursePick[] | null>(about.courses?.length ? null : []);
  const [days, setDays] = useState(about.days ?? []);
  const [parts, setParts] = useState(about.parts ?? []);
  const [gets, setGets] = useState(about.gets ?? null);
  const [plays, setPlays] = useState(about.plays ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only ids are kept on the profile, so look the names up once.
  const [asked, setAsked] = useState(false);
  if (courses === null && !asked) {
    setAsked(true);
    void Promise.all(about.courses!.map(async (placeId) => ({ placeId, name: (await loadCourseName(placeId)) ?? 'Course', address: '', location: null }))).then(setCourses);
  }

  async function save() {
    setBusy(true);
    setError(null);
    const next: AboutGolfer = {
      ...(line.trim() ? { line: line.trim() } : {}),
      ...(courses?.length ? { courses: courses.map((c) => c.placeId) } : {}),
      ...(days.length ? { days: DAYS.filter((d) => days.includes(d)) } : {}),
      ...(parts.length ? { parts } : {}),
      ...(gets ? { gets } : {}),
      ...(plays ? { plays } : {}),
    };
    try {
      await updateDoc(doc(db, 'users', userId), { about: hasAbout(next) ? next : null });
      onDone();
    } catch {
      setError("That didn't save. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Field label="A line about you" hint={`${line.length} of ${MAX_LINE}`}>
        <textarea
          className="field-input min-h-24"
          maxLength={MAX_LINE}
          placeholder="Been playing ten years, slow on the greens, always up for a match before work."
          value={line}
          onChange={(e) => setLine(e.target.value)}
        />
      </Field>
      <Field label="Home courses" hint="Up to three." group>
        <CourseListPicker value={courses ?? []} onChange={setCourses} most={3} anyClub />
      </Field>
      <Field label="Days you're usually free" group>
        <Several options={DAYS.map((d) => ({ id: d, label: d[0].toUpperCase() + d.slice(1, 3) }))} value={days} onChange={setDays} />
      </Field>
      <Field label="Times you're usually free" group>
        <Several options={PARTS} value={parts} onChange={setParts} />
      </Field>
      <Field label="Walk or ride?" group>
        <Choice
          options={[
            { value: 'walk', label: 'Walk' },
            { value: 'ride', label: 'Ride' },
            { value: 'either', label: 'Either' },
          ]}
          value={gets}
          onPick={(v) => setGets(v === gets ? null : v)}
        />
      </Field>
      <Field label="What do you like to play for?" group>
        <Choice
          options={[
            { value: 'fun', label: 'Fun' },
            { value: 'money', label: 'A stake' },
            { value: 'either', label: 'Either' },
          ]}
          value={plays}
          onPick={(v) => setPlays(v === plays ? null : v)}
        />
      </Field>
      {error && <p className="text-sm text-error">{error}</p>}
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || courses === null} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
