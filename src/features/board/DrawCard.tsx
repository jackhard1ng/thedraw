/**
 * Enter the Draw — the board's headline act. One tap puts you in a day's draw;
 * the hourly sweep groups you with players near your index and names a booker.
 * The card shows live "N in the draw" counts so entering feels like joining
 * something already moving.
 */
import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Num } from '@/components/ui';
import { enterDraw, leaveDraw } from '@/lib/callable';
import { PushNudge } from '@/features/notifications/PushNudge';
import { areaLabel } from '@/lib/areas';
import type { PlayRequest } from '@/types/models';
import { Link, useNavigate } from 'react-router-dom';
import { rememberPage } from '@/lib/returnTo';

// All seven days — the server and matcher were always day-agnostic; showing
// only the weekend excluded the biggest free-time cohort in golf (weekday
// morning players). Weekend defaults first for the casual crowd.
const DAYS: { key: string; label: string }[] = [
  { key: 'saturday', label: 'Sat' },
  { key: 'sunday', label: 'Sun' },
  { key: 'monday', label: 'Mon' },
  { key: 'tuesday', label: 'Tue' },
  { key: 'wednesday', label: 'Wed' },
  { key: 'thursday', label: 'Thu' },
  { key: 'friday', label: 'Fri' },
];

export function DrawCard() {
  const { fbUser, profile } = useAuth();
  const nav = useNavigate();
  const marketId = profile?.marketId ?? 'kc';
  const [open, setOpen] = useState<(PlayRequest & { id: string })[]>([]);
  const [day, setDay] = useState('saturday');
  const [willingToBook, setWillingToBook] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!fbUser) return; // the entrant list is members-only
    const q = query(
      collection(db, 'playRequests'),
      where('marketId', '==', marketId),
      where('status', '==', 'open'),
    );
    return onSnapshot(
      q,
      (snap) => setOpen(snap.docs.map((d) => ({ id: d.id, ...(d.data() as PlayRequest) }))),
      () => setOpen([]),
    );
  }, [marketId, fbUser]);

  const mine = open.find((r) => r.userId === fbUser?.uid && r.day === day);
  // Count only entrants matchable WITH HIM (±8 index) — "5 in for Sat" would
  // over-promise when all five are scratch players he can never group with.
  const myIndex = profile?.handicap.index ?? 0;
  const countForDay = open.filter(
    (r) => r.day === day && r.userId !== fbUser?.uid && Math.abs(r.index - myIndex) <= 8,
  ).length;

  const dayName = day[0].toUpperCase() + day.slice(1);

  async function toggle() {
    if (!fbUser) {
      rememberPage();
      nav('/join');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mine) await leaveDraw({ day });
      else await enterDraw({ day, willingToBook });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-ink bg-sky p-5">
      <h2 className="text-3xl">Need a group?</h2>
      <p className="mt-2 max-w-2xl">
        Pick a day you can play. We'll find 1 to 3 other players near your handicap who are free that day, put you in a group chat and choose who books the tee time.
      </p>
      {fbUser && (
      <p className="mt-1 text-sm text-ink">
        {(profile?.areas?.length ?? 0) > 0 ? (
          <>Matching in: {profile!.areas!.map((a) => areaLabel(marketId, a)).join(', ')}. </>
        ) : (
          <>Matching anywhere in the metro. </>
        )}
        <Link to="/me" className="text-tournament underline underline-offset-2">
          Set your areas
        </Link>
      </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {DAYS.map((d) => (
          <button
            key={d.key}
            type="button"
            onClick={() => setDay(d.key)}
            aria-pressed={day === d.key}
            className={`min-h-11 shrink-0 border-2 border-ink px-3 text-sm font-bold ${
              day === d.key ? 'bg-ink text-white' : 'bg-white text-ink'
            }`}
          >
            {d.label}
          </button>
        ))}
      </div>
      {fbUser && countForDay > 0 && (
        <p className="mt-2 text-sm text-ink-soft">
          <Num className="font-medium text-ink">{countForDay}</Num> near your handicap{' '}
          {countForDay === 1 ? 'wants' : 'want'} to play {dayName}.
        </p>
      )}
      <label className="mt-2 flex items-center gap-1.5 text-sm text-ink">
        <input
          type="checkbox"
          checked={willingToBook}
          onChange={(e) => setWillingToBook(e.target.checked)}
          disabled={!!mine}
          className="h-4 w-4 accent-tournament"
        />
        I'm willing to book the tee time
      </label>

      <Button
        variant={mine ? 'ghost' : 'primary'}
        className="mt-4 w-full sm:w-auto"
        disabled={busy}
        onClick={toggle}
      >
        {busy
          ? '…'
          : mine
            ? `Stop looking for ${dayName}`
            : `Find me a ${dayName} group`}
      </Button>
      {mine && (
        <p className="mt-2 text-sm text-ink">
          You're on the list for {dayName}. We check for a match every hour and
          tell you as soon as you have a group. If nobody fits within 7 days, you
          come off the list.
        </p>
      )}
      {mine && (
        <PushNudge context="Turn on notifications so you know when you have a group." />
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}
