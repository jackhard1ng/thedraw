/**
 * Where and when: how a group that joined without a tee time settles one. Anyone
 * suggests a course and time, the rest say yes, and one of them books it. The
 * chat sits right below for everything else.
 */
import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { answerTeeTime, confirmTeeTime, markRoundBooked, suggestTeeTime } from '@/lib/callable';
import { formatTeeTime, toLocalInput } from '@/lib/format';
import { Button, Choice, Field } from '@/components/ui';
import { PlayerLink } from '@/components/PlayerLink';
import { CourseSearch } from '@/features/courses/CourseSearch';
import { useCourseNames } from '@/features/courses/CourseNames';
import { shortCourse, useCourseName } from '@/features/courses/useCourseName';
import { GIVES, giveText, USUAL_GIVE } from '@/lib/roundWhen';
import { BookIt } from './BookIt';
import type { TeeSuggestion, User } from '@/types/models';
import type { PostWithId } from './useRoundPosts';

/** Runs one server call at a time and shows what went wrong. */
function useCall() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    run: async (job: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await job();
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

function PickTime({ post, label, exact = false, onPick, onCancel }: { post: PostWithId; label: string; exact?: boolean; onPick: (placeId: string, at: number, give: number) => Promise<boolean>; onCancel: () => void }) {
  const wanted = post.course.placeId ? [post.course.placeId] : (post.course.preferredPlaceIds ?? []);
  const names = useCourseNames(wanted);
  const [course, setCourse] = useState<{ id: string; name: string } | null>(null);
  const [other, setOther] = useState(false);
  const [when, setWhen] = useState('');
  const [give, setGive] = useState<number>(post.timing.giveMinutes ?? USUAL_GIVE);
  const [busy, setBusy] = useState(false);
  const at = when ? new Date(when).getTime() : 0;
  const past = !!at && at <= Date.now();
  const placeId = course?.id ?? (!other && wanted.length === 1 ? wanted[0] : null);
  return (
    <div className="mt-4 space-y-4 border-[3px] border-ink bg-white p-4">
      <Field label="Course" group>
        {wanted.length > 0 && names.length === wanted.length && (
          <div className="mb-2 flex flex-wrap gap-2">
            {wanted.map((id, i) => (
              <button
                key={id}
                type="button"
                aria-pressed={placeId === id}
                className={`btn min-h-11 border-2 border-ink px-3 py-2 text-sm ${placeId === id ? 'bg-ink text-white' : 'bg-white text-ink'}`}
                onClick={() => {
                  setOther(false);
                  setCourse({ id, name: names[i] });
                }}
              >
                {names[i]}
              </button>
            ))}
            <button type="button" className={`btn min-h-11 border-2 border-ink px-3 py-2 text-sm ${other ? 'bg-ink text-white' : 'bg-white text-ink'}`} onClick={() => { setOther(true); setCourse(null); }}>
              Another course
            </button>
          </div>
        )}
        {(other || wanted.length === 0) && <CourseSearch onSelect={(c) => setCourse({ id: c.placeId, name: c.name })} />}
        {other && course && <p className="mt-1 text-sm">{course.name}</p>}
      </Field>
      <Field label={exact ? 'Exact tee time' : 'Around when?'}>
        <input type="datetime-local" className="field-input tnum" min={toLocalInput(Date.now())} value={when} onChange={(e) => setWhen(e.target.value)} />
      </Field>
      {past && <p className="text-sm text-error">That time has already passed.</p>}
      {!exact && (
        <Field label="Give or take" group>
          <Choice options={GIVES.map((g) => ({ value: g as number, label: giveText(g) }))} value={give} onPick={setGive} />
        </Field>
      )}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={!placeId || !at || past || busy}
          onClick={async () => {
            setBusy(true);
            if (!(await onPick(placeId!, at, give))) setBusy(false);
          }}
        >
          {busy ? 'Saving…' : label}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function SuggestionRow({ s, post, uid, users, call }: { s: TeeSuggestion; post: PostWithId; uid: string; users: Record<string, User>; call: ReturnType<typeof useCall> }) {
  const course = useCourseName(s.placeId);
  const group = [post.createdBy, ...post.joinedUserIds];
  const nameOf = (u: string) => (u === uid ? 'you' : (users[u]?.displayName ?? 'a player').split(' ')[0]);
  const waiting = group.filter((u) => !s.okBy.includes(u));
  const yes = s.okBy.includes(uid);
  const answer = (a: 'yes' | 'no' | 'drop' | 'settle') => call.run(() => answerTeeTime({ postId: post.id, suggestionId: s.id, answer: a }));
  const past = s.at.toMillis() <= Date.now();
  return (
    <li className="border-t-[3px] border-ink py-4">
      <p className="font-display text-lg font-bold leading-tight">{formatTeeTime(s.at)} ± {giveText(s.give ?? USUAL_GIVE)}</p>
      <p className="mt-0.5 font-semibold">{course ? shortCourse(course) : ''}</p>
      <p className="mt-0.5 text-sm text-ink-soft">
        {s.by === uid ? 'You suggested this' : <>Suggested by <PlayerLink uid={s.by} name={users[s.by]?.displayName ?? 'a player'} /></>}
        {past ? '. That time has passed.' : waiting.length > 0 && `. Waiting on ${waiting.map(nameOf).join(' and ')}.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {!past && !yes && (
          <Button disabled={call.busy} onClick={() => answer('yes')}>
            Works for me
          </Button>
        )}
        {!past && yes && post.createdBy === uid && waiting.length > 0 && group.length > 2 && (
          <Button variant="ghost" disabled={call.busy} onClick={() => answer('settle')}>
            Go with this one
          </Button>
        )}
        {s.by === uid ? (
          <Button variant="ghost" disabled={call.busy} onClick={() => answer('drop')}>
            Take it down
          </Button>
        ) : (
          yes && (
            <Button variant="ghost" disabled={call.busy} onClick={() => answer('no')}>
              Can't make it after all
            </Button>
          )
        )}
      </div>
    </li>
  );
}

export function RoundPlan({ post, uid, users }: { post: PostWithId; uid: string; users: Record<string, User> }) {
  const [plan, setPlan] = useState<TeeSuggestion[]>([]);
  const [form, setForm] = useState<'suggest' | 'set' | null>(null);
  const call = useCall();
  const course = useCourseName(post.course.placeId);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'roundPlans', post.id),
        (s) => setPlan((s.data()?.suggestions as TeeSuggestion[] | undefined) ?? []),
        () => setPlan([]),
      ),
    [post.id],
  );
  if (post.booking === 'booked') return null;
  const alone = post.joinedUserIds.length === 0;
  const isHost = post.createdBy === uid;
  const agreed = !!post.timing.fixedTime && !!post.course.placeId;

  return (
    <section className="mt-8">
      <h2 className="text-2xl">{agreed ? 'Book the tee time' : 'Pick a course and time'}</h2>
      {agreed ? (
        <>
        <div className="mt-3 bg-ink p-4 text-white">
          <p className="font-display text-xl font-bold leading-tight">{formatTeeTime(post.timing.fixedTime)} ± {giveText(post.timing.giveMinutes ?? USUAL_GIVE)}</p>
          <p className="font-semibold">{course ?? ''}</p>
          <p className="mt-2 text-sm">One of you books it with the course.</p>
        </div>
        <BookIt
          agreed={post.timing.fixedTime!.toMillis()}
          give={post.timing.giveMinutes ?? USUAL_GIVE}
          onBook={(teeTime, photo) => markRoundBooked({ postId: post.id, teeTime, photo })}
        />
        </>
      ) : (
        <p className="mt-1 text-sm text-ink-soft">
          {alone
            ? 'You settle this together once someone joins.'
            : 'Once everyone says yes, one of you books it.'}
        </p>
      )}

      {plan.length > 0 && (
        <ul className="mt-4 border-b-[3px] border-ink">
          {[...plan].sort((a, b) => a.at.toMillis() - b.at.toMillis()).map((s) => (
            <SuggestionRow key={s.id} s={s} post={post} uid={uid} users={users} call={call} />
          ))}
        </ul>
      )}
      {call.error && <p className="mt-2 text-sm text-error">{call.error}</p>}

      {form ? (
        <PickTime
          post={post}
          exact={form === 'set'}
          label={form === 'set' ? 'Set the tee time' : 'Suggest it'}
          onCancel={() => setForm(null)}
          onPick={async (placeId, at, give) => {
            const ok = await call.run(() =>
              form === 'set' ? confirmTeeTime({ postId: post.id, teeTime: at, placeId, courseName: null }) : suggestTeeTime({ postId: post.id, placeId, teeTime: at, give }),
            );
            if (ok) setForm(null);
            return ok;
          }}
        />
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {!alone && (
            <Button variant={agreed || plan.length ? 'ghost' : 'primary'} onClick={() => setForm('suggest')}>
              {agreed ? 'That time is gone, suggest another' : plan.length ? 'Suggest another' : 'Suggest a course and time'}
            </Button>
          )}
          {isHost && !agreed && (
            <Button variant="ghost" onClick={() => setForm('set')}>
              I already booked one
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
