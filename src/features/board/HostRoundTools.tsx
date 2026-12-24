/** The host's own controls: change the details, or call the round off. Players already in are told. */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Choice, Field } from '@/components/ui';
import { cancelRound, editRound, ensureCourse } from '@/lib/callable';
import { toLocalInput } from '@/lib/format';
import { useCourseName } from '@/features/courses/useCourseName';
import { CourseSearch, type CoursePick } from '@/features/courses/CourseSearch';
import type { PostWithId } from './useRoundPosts';

export function HostRoundTools({ post }: { post: PostWithId }) {
  const nav = useNavigate();
  const [open, setOpen] = useState<'edit' | 'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setTime = post.timing.mode === 'fixed' ? (post.timing.fixedTime?.toMillis() ?? null) : null;
  const [title, setTitle] = useState(post.title ?? '');
  const [notes, setNotes] = useState(post.description ?? '');
  const [when, setWhen] = useState(setTime ? toLocalInput(setTime) : '');
  const [course, setCourse] = useState<CoursePick | null>(null);
  const [slots, setSlots] = useState(post.slotsTotal);
  const [pref, setPref] = useState<'any' | 'similar'>(post.handicapPref === 'similar' ? 'similar' : 'any');
  const courseName = useCourseName(post.course.placeId);
  const others = post.joinedUserIds.length;
  const whenMs = when ? new Date(when).getTime() : null;
  const past = whenMs !== null && whenMs <= Date.now();

  async function run(job: () => Promise<unknown>, after: () => void) {
    setBusy(true);
    setError(null);
    try {
      await job();
      after();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(
      async () => {
        if (course) await ensureCourse(course);
        await editRound({
          postId: post.id,
          title: title.trim() || null,
          description: notes.trim() || null,
          slotsTotal: slots,
          handicapPref: pref,
          ...(setTime && whenMs ? { teeTime: whenMs } : {}),
          ...(course ? { placeId: course.placeId } : {}),
        });
      },
      () => setOpen(null),
    );

  return (
    <div className="mt-4 border-t border-rule pt-3">
      <div className="flex gap-2">
        <Button variant="ghost" className="flex-1" aria-expanded={open === 'edit'} onClick={() => setOpen(open === 'edit' ? null : 'edit')}>
          Edit
        </Button>
        <Button variant="ghost" className="flex-1" aria-expanded={open === 'cancel'} onClick={() => setOpen(open === 'cancel' ? null : 'cancel')}>
          Cancel this round
        </Button>
      </div>

      {open === 'edit' && (
        <div className="mt-4 space-y-4">
          {setTime && (
            <div>
              <Field label="Tee time">
                <input type="datetime-local" className="field-input tnum" min={toLocalInput(Date.now())} value={when} onChange={(e) => setWhen(e.target.value)} />
              </Field>
              {past && <p className="mt-1 text-sm text-error">That time has already passed.</p>}
            </div>
          )}
          <Field label="Course" group>
            <CourseSearch onSelect={setCourse} />
            <p className="mt-1 text-sm text-ink-soft">{course ? `Changing to ${course.name}` : (courseName ?? 'Not picked yet')}</p>
          </Field>
          <Field label="Group size" hint="Counting you." group>
            <Choice
              options={[2, 3, 4].map((n) => ({ value: n, label: String(n), disabled: n < post.slotsFilled }))}
              value={slots}
              onPick={setSlots}
            />
          </Field>
          <Field label="Who can join" group>
            <Choice
              options={[
                { value: 'any', label: 'Any handicap' },
                { value: 'similar', label: 'Within 8 of mine' },
              ]}
              value={pref}
              onPick={setPref}
            />
          </Field>
          <Field label="Title">
            <input className="field-input" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Notes">
            <textarea className="field-input min-h-20" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <Button className="w-full" disabled={busy || past || (!!setTime && !when)} onClick={save}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      )}

      {open === 'cancel' && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-ink-soft">
            {others > 0 ? `The ${others === 1 ? 'player' : `${others} players`} who joined will be told.` : 'It comes off the board.'}
            {post.recurrence ? ' It also stops repeating every week.' : ''}
            {post.booking === 'booked' ? ' Remember to cancel the tee time with the course.' : ''}
          </p>
          <Button className="w-full" disabled={busy} onClick={() => run(() => cancelRound({ postId: post.id }), () => nav('/'))}>
            {busy ? 'Canceling…' : 'Yes, cancel it'}
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}
