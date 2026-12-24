/**
 * Winnings: every cash prize this player has won and whether it has been sent.
 * A history, not a wallet. The Draw never holds a balance, so there is nothing
 * to withdraw; a prize only waits when payout setup isn't finished.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Num, SectionHeader, Skeleton, Spinner } from '@/components/ui';
import { myWinnings, type Winnings } from '@/lib/callable';
import { formatCents } from '@/lib/money';
import { formatTeeTime } from '@/lib/format';

/** undefined = loading, null = couldn't load. */
function useWinnings(): [Winnings | null | undefined, () => void] {
  const [data, setData] = useState<Winnings | null | undefined>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setData(undefined);
    myWinnings({})
      .then((r) => live && setData(r.data))
      .catch(() => live && setData(null));
    return () => {
      live = false;
    };
  }, [attempt]);
  return [data, () => setAttempt((n) => n + 1)];
}

const shortDate = (ms: number) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'America/Chicago',
  }).format(ms);

const pendingCents = (w: Winnings) => w.pending.reduce((sum, p) => sum + p.amountCents, 0);

/** The card near the top of the player's own profile. */
export function WinningsCard() {
  const [w] = useWinnings();
  if (w === undefined) return <Skeleton className="mt-4 h-20" />;
  return (
    <Link to="/winnings" className="mt-4 block rounded-md bg-tournament p-4 text-white">
      <span className="flex items-center justify-between gap-3">
        <span>
          <span className="font-semibold block text-sm">Winnings</span>
          <span className="block font-display text-3xl font-semibold">
            {w ? <Num>{formatCents(w.totalCents)}</Num> : 'View'}
          </span>
        </span>
        {w && w.pending.length > 0 ? (
          <span className="rounded-sm bg-flag px-2 py-1 text-sm font-medium text-ink">
            <Num>{formatCents(pendingCents(w))}</Num> pending
          </span>
        ) : w && w.waitingCents > 0 ? (
          <span className="rounded-sm bg-flag px-2 py-1 text-sm font-medium text-ink">
            <Num>{formatCents(w.waitingCents)}</Num> waiting
          </span>
        ) : (
          <span className="text-sm underline underline-offset-4">See all</span>
        )}
      </span>
    </Link>
  );
}

export function WinningsPage() {
  const [w, retry] = useWinnings();

  if (w === undefined) return <Spinner />;
  if (w === null) {
    return (
      <div className="mx-auto max-w-sheet px-4 py-6">
        <h1 className="text-3xl">Winnings</h1>
        <p className="mt-3 text-ink-soft">Your winnings didn't load. Your money isn't affected.</p>
        <Button variant="ghost" className="mt-4" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  const sentCents = w.totalCents - w.waitingCents - w.hostOwesCents;
  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <h1 className="text-3xl">Winnings</h1>

      <div className="mt-4 rounded-md bg-tournament p-5 text-white">
        <p className="font-semibold text-sm">Total won</p>
        <p className="font-display text-5xl font-semibold">
          <Num>{formatCents(w.totalCents)}</Num>
        </p>
        {w.totalCents > 0 && (
          <p className="mt-2 text-sm">
            <Num>{formatCents(sentCents)}</Num> sent to you
          </p>
        )}
      </div>

      {w.pending.length > 0 && (
        <Card className="mt-4 p-4">
          <p className="font-display text-lg font-semibold text-ink">
            <Num>{formatCents(pendingCents(w))}</Num> pending
          </p>
          <div className="mt-2 divide-y divide-rule">
            {w.pending.map((p) => (
              <Link key={p.matchId} to={`/matches/${p.matchId}`} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-ink">{p.eventName}</span>
                  <span className="block text-sm text-ink-soft">
                    {p.confirmsAt
                      ? `Final when your opponent confirms, or on ${formatTeeTime(new Date(p.confirmsAt))}`
                      : 'Disputed. An organizer is deciding it.'}
                  </span>
                </span>
                <Num className="shrink-0 font-medium text-ink">{formatCents(p.amountCents)}</Num>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {w.waitingCents > 0 && (
        <Card className="mt-4 p-4">
          <p className="font-display text-lg font-semibold text-ink">
            <Num>{formatCents(w.waitingCents)}</Num> is waiting for you
          </p>
          {w.payoutsReady ? (
            <p className="mt-1 text-sm text-ink-soft">
              Your payout account is ready. This is sent once the card payments behind it clear, usually about 2
              business days.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-ink-soft">
                Add your bank details with Stripe and we'll send it automatically. You only do this
                once.
              </p>
              <Link to="/payouts" className="btn-primary mt-3 w-full">
                {w.payoutsStarted ? 'Finish payout setup' : 'Set up payouts'}
              </Link>
            </>
          )}
        </Card>
      )}

      <div className="mt-8">
        <SectionHeader>Prizes</SectionHeader>
        {w.prizes.length === 0 ? (
          <p className="text-ink-soft">
            No cash prizes yet. When you win one, it shows up here.{' '}
            <Link to="/tournaments" className="text-tournament underline underline-offset-2">
              Find a match
            </Link>
          </p>
        ) : (
          <div className="divide-y divide-rule">
            {w.prizes.map((p) => (
              <Link
                key={p.id}
                to={p.tournamentId ? `/tournaments/${p.tournamentId}` : '/winnings'}
                className="flex items-center justify-between gap-3 py-3"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-ink">{p.eventName}</span>
                  {p.wonAt && <span className="text-sm text-ink-faint">{shortDate(p.wonAt)}</span>}
                </span>
                <span className="shrink-0 text-right">
                  <Num className="block font-medium text-ink">{formatCents(p.amountCents)}</Num>
                  <Badge tone={p.sent ? 'fresh' : 'live'}>{p.sent ? 'Sent' : p.fromHost ? 'Host owes you' : 'Waiting'}</Badge>
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <p className="mt-6 text-sm text-ink-faint">
        You get the full amount of each prize. A prize put up by an event's host is paid by the host. Other prizes go to your own Stripe account, which pays your
        bank on its own schedule.
      </p>
    </div>
  );
}
