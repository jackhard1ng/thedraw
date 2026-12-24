/**
 * Settling when and where to play. Each side offers times; tapping one the
 * other side offered sets the tee time. If nobody taps, the deadline sets the
 * earliest pair of times within an hour of each other.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Field, Num } from '@/components/ui';
import { ensureCourse, requestExtension, setAgreedTime, setMatchCourse, submitAvailability } from '@/lib/callable';
import { formatTeeTime, relativeDays, toLocalInput } from '@/lib/format';
import { CourseSearch, type CoursePick } from '@/features/courses/CourseSearch';
import type { Match } from '@/types/models';

const HOUR = 3_600_000;

export function MatchTimes({
  match,
  myEntryId,
  oppEntryId,
  oppName,
  extensionUsed,
  onError,
}: {
  match: Match & { id: string };
  myEntryId: string | null;
  oppEntryId: string;
  oppName: string;
  extensionUsed: boolean;
  onError: (m: string | null) => void;
}) {
  const offered = (entryId: string | null) =>
    (match.scheduling.availabilityLog ?? []).filter((l) => l.entryId === entryId).flatMap((l) => l.dates.map((d) => d.toMillis()));
  const setTime = match.scheduling.defaultTime ?? null;
  const minTimes = setTime ? 1 : 3;
  const mine = offered(myEntryId);
  const theirs = offered(oppEntryId)
    .filter((ms) => ms > Date.now())
    .sort((a, b) => a - b);

  const [times, setTimes] = useState<number[]>(() => mine.filter((ms) => ms > Date.now()).sort((a, b) => a - b));
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const draftMs = draft ? new Date(draft).getTime() : NaN;
  const draftPast = draftMs <= Date.now();
  const changed = times.join() !== [...mine].sort((a, b) => a - b).join();

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    onError(null);
    try {
      await job();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-sm border border-rule bg-paper-sunken p-3 text-sm">
        {setTime ? (
          <>
            <p className="font-display text-xl font-bold text-ink">You play {formatTeeTime(setTime)}</p>
            <p className="mt-2 text-ink-soft">
              That stands unless you two agree on another time by {formatTeeTime(match.scheduling.deadline)}. You can play
              earlier, or as late as {formatTeeTime(match.scheduling.playBy ?? null)}. Nobody loses for not answering.
            </p>
            <Link to={`/messages/${match.id}`} className="btn-primary mt-3">
              Message {oppName}
            </Link>
          </>
        ) : (
          <>
        <p className="text-ink">
          Set a tee time by {formatTeeTime(match.scheduling.deadline)} ({relativeDays(match.scheduling.deadline)}).
        </p>
        <p className="mt-2 text-ink-soft">
          Each side sends at least {minTimes} times. At the deadline, two times within an hour of each other become the
          tee time. If only one side has sent times, that side wins the match. If neither has, the higher seed goes through.
        </p>
          </>
        )}
      </div>

      {myEntryId && theirs.length > 0 && (
        <div>
          <p className="field-label">Times {oppName} can play</p>
          <p className="mb-2 text-sm text-ink-soft">Tap one to set the tee time for you both.</p>
          <div className="space-y-2">
            {theirs.map((ms) => (
              <Button
                key={ms}
                variant="ghost"
                className="w-full justify-between"
                disabled={busy}
                onClick={() => run(() => setAgreedTime({ matchId: match.id, agreedTime: ms }))}
              >
                <span>{formatTeeTime(new Date(ms))}</span>
                {mine.some((m) => Math.abs(m - ms) <= HOUR) && <Badge tone="fresh">Works for you too</Badge>}
              </Button>
            ))}
          </div>
        </div>
      )}
      {theirs.length === 0 && <p className="text-sm text-ink-soft">{setTime ? `${oppName} hasn't suggested another time.` : `${oppName} hasn't sent any times yet.`}</p>}

      {myEntryId && (
        <div className="space-y-3">
          <Field label={setTime ? 'Suggest another time' : 'Times you can play'} group>
            <div className="flex gap-2">
              <input
                type="datetime-local"
                aria-label="Add a time you can play"
                className="field-input tnum"
                min={toLocalInput(Date.now())}
                max={match.scheduling.playBy ? toLocalInput(match.scheduling.playBy.toMillis()) : undefined}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <Button
                variant="ghost"
                disabled={!draft || draftPast}
                onClick={() => {
                  setTimes((t) => [...new Set([...t, draftMs])].sort((a, b) => a - b));
                  setDraft('');
                }}
              >
                Add
              </Button>
            </div>
          </Field>
          {draftPast && <p className="text-sm text-error">That time has already passed.</p>}
          {times.length > 0 && (
            <ul className="divide-y divide-rule text-sm">
              {times.map((ms) => (
                <li key={ms} className="flex items-center justify-between py-1.5">
                  <span className="text-ink">{formatTeeTime(new Date(ms))}</span>
                  <button className="text-ink-soft underline underline-offset-2" onClick={() => setTimes((t) => t.filter((v) => v !== ms))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || times.length < minTimes || !changed}
            onClick={() => run(() => submitAvailability({ matchId: match.id, dates: times }))}
          >
            {mine.length === 0 ? (times.length === 1 ? 'Send this time' : 'Send my times') : changed ? 'Send my new times' : 'Times sent'}
          </Button>
          {!setTime && times.length < minTimes && (
            <p className="text-sm text-ink-soft">
              Add <Num>{minTimes - times.length}</Num> more to send them.
            </p>
          )}
        </div>
      )}

      {myEntryId && !setTime && !extensionUsed && (
        <Button variant="quiet" className="w-full" disabled={busy} onClick={() => run(() => requestExtension({ matchId: match.id }))}>
          Need longer? Add 3 days (once per tournament)
        </Button>
      )}
    </div>
  );
}

/** Which course. Strokes go to its hardest holes, so it's set before scoring starts. */
export function MatchCourse({
  matchId,
  courseName,
  onError,
}: {
  matchId: string;
  courseName: string | null;
  onError: (m: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function pick(c: CoursePick) {
    setBusy(true);
    onError(null);
    try {
      await ensureCourse(c); // the match can only point at a course that's on file
      await setMatchCourse({ matchId, placeId: c.placeId });
      setOpen(false);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-ink">
          <span className="text-ink-soft">Course: </span>
          {courseName ?? 'not picked yet'}
        </p>
        <button className="btn-quiet shrink-0 px-0" onClick={() => setOpen(!open)}>
          {open ? 'Close' : courseName ? 'Change' : 'Pick a course'}
        </button>
      </div>
      {open && (
        <div className="mt-2">
          <CourseSearch onSelect={(c) => void pick(c)} />
          <p className="mt-1 text-sm text-ink-soft">
            {busy ? 'Saving…' : 'Your opponent is told which course you picked.'}
          </p>
        </div>
      )}
    </div>
  );
}
