/**
 * Post a round. Say what you want to play and either the tee time you have, or
 * the courses, days and times of day that work. Without a tee time, whoever
 * joins settles the course and time with you on the round's page.
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { addDoc, collection, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db, DEFAULT_MARKET_ID } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { toLocalInput } from '@/lib/format';
import { DAYS, PARTS } from '@/lib/roundWhen';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
import { WHY_MATCH_PLAY } from '@/lib/games';
import { usePaidOpen } from '@/lib/usePaidOpen';
import { Button, Choice, Field } from '@/components/ui';
import { CourseSearch, pickOf, type CoursePick } from '@/features/courses/CourseSearch';
import { CourseListPicker } from '@/features/courses/CourseListPicker';
import { feeCents, HostClubFields, NO_TERMS, termsOk, type HostTerms } from '@/features/hosting/HostClub';
import { StakePicker } from '@/features/tournaments/GameChoices';
import { ensureCourse } from '@/lib/callable';
import { loadCourses } from '@/lib/courseDirectory';
import type { HandicapPref, RoundFormat, Vibe } from '@/types/models';

const GAMES: { id: RoundFormat; label: string; pairs?: boolean }[] = [
  { id: 'singlesMatch', label: '1v1 match' },
  { id: 'twoVTwo', label: '2v2 best ball', pairs: true },
  { id: 'scramble', label: '2v2 scramble', pairs: true },
  { id: 'skins', label: 'Skins' },
  { id: 'justGolf', label: 'Just golf' },
];

/** Tap any number of these. */
function Several({ options, value, onChange }: { options: { id: string; label: string; hint?: string }[]; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = value.includes(o.id);
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== o.id) : [...value, o.id])}
            className={`min-h-12 border-2 border-ink px-3 text-left font-bold leading-tight ${on ? 'bg-ink text-white' : 'bg-white text-ink'}`}
          >
            {o.label}
            {o.hint && <span className="block text-xs font-medium">{o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function CreatePostPage() {
  const { fbUser, profile } = useAuth();
  const nav = useNavigate();
  const paidOpen = usePaidOpen(profile?.marketId ?? DEFAULT_MARKET_ID);

  const [game, setGame] = useState(GAMES[0]);
  const [partner, setPartner] = useState<'have' | 'need'>('have'); // 2v2 only
  const [size, setSize] = useState(4); // group size, counting you
  const [already, setAlready] = useState(1); // you, plus friends already in

  const [booked, setBooked] = useState(false);
  const [courses, setCourses] = useState<CoursePick[]>([]);
  const [days, setDays] = useState<string[]>([]);
  const [parts, setParts] = useState<string[]>([]);
  const [course, setCourse] = useState<CoursePick | null>(null);
  const [terms, setTerms] = useState<HostTerms>(NO_TERMS);
  const [teeTime, setTeeTime] = useState(''); // datetime-local string
  const [recurrence, setRecurrence] = useState(false); // standing game

  const [stake, setStake] = useState<number>(0);
  const [handicapPref, setHandicapPref] = useState<HandicapPref>('any');
  const [notes, setNotes] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [title, setTitle] = useState('');
  const [vibe, setVibe] = useState<Vibe>('open');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // "Post a round" from a course arrives with the course already picked.
  const wanted = useSearchParams()[0].get('course');
  useEffect(() => {
    if (!wanted) return;
    loadCourses().then(
      (list) => {
        const c = list.find((x) => x.id === wanted);
        if (!c) return;
        if (c.access === 'private') {
          setBooked(true);
          setCourse(pickOf(c));
        } else setCourses([pickOf(c)]);
        ensureCourse(pickOf(c)).catch(() => undefined);
      },
      () => undefined,
    );
  }, [wanted]);

  const duel = game.id === 'singlesMatch';
  const slotsTotal = duel ? 2 : game.pairs ? 4 : size;
  const slotsFilled = duel ? 1 : game.pairs ? (partner === 'have' ? 2 : 1) : Math.min(already, size - 1);
  const open = slotsTotal - slotsFilled;

  // A past tee time would close on the next sweep and ask everyone for scores.
  const past = !!teeTime && new Date(teeTime).getTime() <= Date.now();
  const missing = booked
    ? !course
      ? 'Pick the course.'
      : !teeTime || past
        ? 'Add the tee time.'
        : course.isPrivate && !termsOk(terms)
          ? 'Fill in the club details.'
          : null
    : days.length === 0
      ? 'Pick at least one day.'
      : null;

  async function submit() {
    if (!fbUser || missing) return;
    setBusy(true);
    setError(null);
    try {
      const ref = await addDoc(collection(db, 'roundPosts'), {
        marketId: DEFAULT_MARKET_ID,
        createdBy: fbUser.uid,
        // On the post itself, so every card shows who you'd be joining
        // without looking each poster up.
        creatorName: profile?.displayName ?? null,
        creatorIndex: profile?.handicap.index ?? null,
        title: title.trim() || null,
        description: notes.trim() || null,
        timing: {
          mode: booked ? 'fixed' : 'flexible',
          fixedTime: booked ? Timestamp.fromDate(new Date(teeTime)) : null,
          windowStart: null,
          windowEnd: null,
          flexibleDays: booked ? null : DAYS.filter((d) => days.includes(d)),
          partsOfDay: booked || !parts.length ? null : parts,
        },
        course: {
          mode: booked ? 'specific' : 'flexible',
          placeId: booked ? course!.placeId : null,
          preferredPlaceIds: booked || !courses.length ? null : courses.map((c) => c.placeId),
        },
        booking: booked ? 'booked' : 'needsBooking',
        slotsTotal,
        slotsFilled,
        hosting:
          booked && course!.isPrivate ? { isMemberHosted: true, hostMustApprove: true, guestFeeCents: feeCents(terms) } : null,
        vibe,
        stakes: 'open',
        handicapPref,
        handicapRange: null,
        format: game.id,
        joinedUserIds: [],
        stakesAmount: null,
        stakesHandledByApp: false,
        wantsStakeCents: paidOpen && game.id !== 'justGolf' && stake > 0 ? stake : null,
        // Standing game: re-posts itself weekly when the tee time passes.
        recurrence: recurrence && booked ? 'weekly' : null,
        status: 'open',
        createdAt: serverTimestamp(),
      });
      nav(`/post/${ref.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-6">
      <h1 className="text-3xl">Post a round</h1>
      <p className="mt-2 text-ink-soft">Say what you want to play. You don't need a tee time yet.</p>

      <div className="mt-6 space-y-7">
        <Field label="What do you want to play?" group>
          <div className="grid grid-cols-2 gap-2">
            {GAMES.map((g) => (
              <button
                key={g.id}
                type="button"
                aria-pressed={game.id === g.id}
                onClick={() => setGame(g)}
                className={`btn border-2 border-ink px-2 ${game.id === g.id ? 'bg-ink text-white' : 'bg-white text-ink'}`}
              >
                {g.label}
              </button>
            ))}
          </div>
          {(duel || game.pairs) && <p className="mt-2 text-sm text-ink-soft">Match play, hole by hole. {WHY_MATCH_PLAY}</p>}
        </Field>

        {game.pairs ? (
          <Field label="Do you have a partner?" group>
            <Choice
              options={[
                { value: 'have', label: 'Yes' },
                { value: 'need', label: 'I need one' },
              ]}
              value={partner}
              onPick={setPartner}
            />
          </Field>
        ) : (
          !duel && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Group size, counting you" group>
                <Choice options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} value={size} onPick={setSize} />
              </Field>
              <Field label="Already in, counting you" group>
                <Choice
                  options={Array.from({ length: size - 1 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))}
                  value={slotsFilled}
                  onPick={setAlready}
                />
              </Field>
            </div>
          )
        )}

        <Field label="Is a tee time booked?" group>
          <Choice
            options={[
              { value: 'no', label: 'Not yet' },
              { value: 'yes', label: "Yes, it's booked" },
            ]}
            value={booked ? 'yes' : 'no'}
            onPick={(v) => setBooked(v === 'yes')}
          />
        </Field>

        {booked ? (
          <>
            <Field label="Course" group>
              <CourseSearch onSelect={setCourse} />
              {course && <p className="mt-1 text-sm text-pine">Playing {course.name}</p>}
            </Field>
            {course?.isPrivate && <HostClubFields courseName={course.name} value={terms} onChange={setTerms} />}
            <div>
              <Field label="Tee time">
                <input
                  type="datetime-local"
                  className="field-input tnum"
                  min={toLocalInput(Date.now())}
                  value={teeTime}
                  onChange={(e) => setTeeTime(e.target.value)}
                />
              </Field>
              {past && <p className="mt-1 text-sm text-error">That time has already passed.</p>}
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={recurrence} onChange={(e) => setRecurrence(e.target.checked)} className="h-5 w-5 accent-tournament" />
                Post this again every week
              </label>
            </div>
          </>
        ) : (
          <>
            <Field label="Courses you'd like to play" hint="Up to five. Leave it empty if you'll play anywhere." group>
              <CourseListPicker value={courses} onChange={setCourses} />
            </Field>
            <Field label="Days that work" group>
              <Several options={DAYS.map((d) => ({ id: d, label: d[0].toUpperCase() + d.slice(1, 3) }))} value={days} onChange={setDays} />
            </Field>
            <Field label="Times that work" hint="Leave it empty if any time is fine." group>
              <Several options={PARTS} value={parts} onChange={setParts} />
            </Field>
            <p className="border-l-[3px] border-ink pl-3 text-sm">
              When someone joins, you pick the exact course and time together on the round's page. Then one of you books it.
            </p>
          </>
        )}

        {paidOpen && game.id !== 'justGolf' && (
          <div>
            <StakePicker label="What would you play for, each?" value={stake} onPick={(c) => setStake(c === stake ? 0 : c)} />
            <p className="mt-1 text-sm text-ink-soft">
              {stake ? 'Nobody pays yet. Once your time is set, you start the game from the round page and everyone puts in their stake.' : 'Leave it blank to play for fun.'}
            </p>
          </div>
        )}

        <Field label="Who can join" group>
          <Choice
            options={[
              { value: 'any', label: 'Any handicap' },
              { value: 'similar', label: 'Within 8 of mine' },
            ]}
            value={handicapPref}
            onPick={(v) => setHandicapPref(v as HandicapPref)}
          />
        </Field>

        <Field label="Anything they should know? (optional)">
          <textarea className="field-input min-h-20" maxLength={1000} placeholder="We walk, and we play from the whites" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>

        {showMore ? (
          <>
            <Field label="Title (optional)">
              <input className="field-input" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label="How serious is it?" group>
              <Choice
                options={[
                  { value: 'open', label: 'Either' },
                  { value: 'casual', label: 'Casual' },
                  { value: 'competitive', label: 'Competitive' },
                ]}
                value={vibe}
                onPick={(v) => setVibe(v as Vibe)}
              />
            </Field>
          </>
        ) : (
          <button type="button" className="btn-quiet px-0 underline underline-offset-4" onClick={() => setShowMore(true)}>
            Add a title or say how serious it is
          </button>
        )}

        {error && <p className="text-sm text-error">{error}</p>}
        <div>
          <Button className="w-full" disabled={!!missing || busy} onClick={submit}>
            {busy ? 'Posting…' : `Post it with ${open} ${open === 1 ? 'spot' : 'spots'} open`}
          </Button>
          <p className="mt-2 text-sm text-ink-soft">{missing ?? TEE_TIME_NOTE}</p>
        </div>
      </div>
    </div>
  );
}
