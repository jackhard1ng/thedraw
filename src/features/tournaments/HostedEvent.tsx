/** The parts of an event page that only a hosted event has. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Num, SectionHeader } from '@/components/ui';
import { confirmAttendance, hostPrizes, joinWaitlist, markHostPrizePaid, markNoShow, type HostPrize } from '@/lib/callable';
import { Avatar } from '@/features/photos/Avatar';
import { formatCents } from '@/lib/money';
import { formatTeeTime } from '@/lib/format';
import type { Entry, Tournament } from '@/types/models';
import { spotsTaken } from './spots';
import { useTournamentsAnywhere } from './useTournaments';

const HOUR = 3_600_000;
/** USGA Rule 3: turning away players below a handicap makes it a handicap event, and amateurs can't take cash there. */
export const cashRisksStatus = (t: Pick<Tournament, 'eligibility' | 'handicapGroups'>) =>
  !!t.handicapGroups || (t.eligibility?.indexRange?.[0] ?? -10) > -10;

export const purseTotal = (t: Pick<Tournament, 'hostPurse' | 'handicapGroups'>) =>
  (t.hostPurse ?? []).reduce((a, b) => a + b, 0) * (t.handicapGroups?.length ?? 1);

/** Runs a server call and keeps its busy and error state. */
function useJob() {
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
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
  };
}

/** The next event with prize money, at the top of the board. */
export function FeaturedEvent() {
  const all = useTournamentsAnywhere();
  const next = (all ?? [])
    .filter((t) => t.status === 'open' && purseTotal(t) > 0)
    .sort((a, b) => (a.startsAt?.toMillis() ?? Infinity) - (b.startsAt?.toMillis() ?? Infinity))[0];
  if (!next) return null;
  const left = next.maxEntries - spotsTaken(next);
  return (
    <Link to={`/tournaments/${next.id}`} className="mb-6 block bg-ink p-5 text-white hover:bg-tournament-soft">
      <span className="block font-display text-2xl font-extrabold leading-tight">{next.name}</span>
      <span className="mt-1 block">
        <Num>{formatCents(purseTotal(next))}</Num> in prizes, free to enter
      </span>
      <span className="mt-1 block text-sm">
        {next.startsAt && `${formatTeeTime(next.startsAt)}. `}
        {left > 0 ? `${left} ${left === 1 ? 'spot' : 'spots'} left` : 'Full, join the waitlist'}
      </span>
    </Link>
  );
}

/** Free entry with real prizes makes people look for the catch, so the host says why. */
export function HostNote({ tournament, host }: { tournament: Tournament; host?: { displayName: string } }) {
  if (!tournament.hostNote) return null;
  return (
    <div className="mt-4 flex items-start gap-3 border-[3px] border-ink bg-white p-4">
      <Avatar uid={tournament.createdBy} name={host?.displayName ?? tournament.creatorName} />
      <div className="min-w-0">
        <p className="font-display text-lg font-bold">Why it's free</p>
        <p className="mt-1 whitespace-pre-line">{tournament.hostNote}</p>
        {host && (
          <Link to={`/players/${tournament.createdBy}`} className="mt-1 inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4">
            {host.displayName}
          </Link>
        )}
      </div>
    </div>
  );
}

export function Purse({ tournament }: { tournament: Tournament }) {
  if (!purseTotal(tournament)) return null;
  return (
    <div className="divide-y divide-rule">
      {tournament.handicapGroups && <p className="py-2 font-semibold">In each group. A group with fewer than four plays with the next one.</p>}
      {tournament.hostPurse!.map((c, i) => (
        <div key={i} className="flex justify-between py-2">
          <span className="text-ink">{['1st', '2nd', '3rd'][i] ?? `${i + 1}th`}</span>
          <Num className="font-medium text-pine">{formatCents(c)}</Num>
        </div>
      ))}
      <p className="pt-2 text-sm text-ink-soft">
        Put up by the host, who pays winners directly.
        {cashRisksStatus(tournament) &&
          ' Keeping amateur status? USGA rules don’t let amateurs take cash in an event set up by handicap, so ask the host about pro shop credit instead.'}{' '}
        Ties split the prizes for those places.
      </p>
    </div>
  );
}

export function ConfirmSpot({ tournament, entry }: { tournament: Tournament; entry: Entry & { id: string } }) {
  const { busy, error, run } = useJob();
  const at = tournament.startsAt?.toMillis();
  if (!tournament.confirmRequired || !at || tournament.status !== 'open') return null;
  if (entry.confirmed) return <p className="mt-4 text-sm font-medium text-pine">You're confirmed. See you there.</p>;
  if (at - Date.now() > 72 * HOUR) {
    return (
      <p className="mt-4 text-sm text-ink-soft">
        We'll text you three days before to confirm. If you don't, your spot goes to someone else.
      </p>
    );
  }
  return (
    <Card className="mt-4 border-tournament p-4">
      <h2 className="text-xl">Still playing?</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Confirm at least 36 hours before the first tee time or your spot goes to someone else. Can't make it? Withdraw
        below, no hard feelings.
      </p>
      <Button className="mt-3 w-full" disabled={busy} onClick={() => run(() => confirmAttendance({ entryId: entry.id }))}>
        {busy ? '…' : "Yes, I'll be there"}
      </Button>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}

export function Waitlist({ tournament, uid }: { tournament: Tournament & { id: string }; uid: string }) {
  const { busy, error, run } = useJob();
  const place = (tournament.waitlist ?? []).indexOf(uid);
  return (
    <div>
      {place >= 0 && (
        <p className="mb-2 text-sm text-ink">
          You're number <Num>{place + 1}</Num> on the waitlist. If a spot opens you're entered and we'll text you.
        </p>
      )}
      <Button
        variant={place >= 0 ? 'ghost' : 'primary'}
        className="w-full"
        disabled={busy}
        onClick={() => run(() => joinWaitlist({ tournamentId: tournament.id, leave: place >= 0 }))}
      >
        {busy ? '…' : place >= 0 ? 'Leave the waitlist' : 'Join the waitlist'}
      </Button>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}

/** For the host: who didn't show, and who still has to be paid. */
export function HostTools({
  tournament,
  entries,
}: {
  tournament: Tournament & { id: string };
  entries: (Entry & { id: string; displayNames?: string[] })[];
}) {
  const { busy, error, run } = useJob();
  const [prizes, setPrizes] = useState<HostPrize[]>([]);
  const [tick, setTick] = useState(0);
  const done = tournament.status === 'complete';
  useEffect(() => {
    if (!done || !purseTotal(tournament)) return;
    let live = true;
    hostPrizes({ tournamentId: tournament.id }).then(
      (r) => live && setPrizes(r.data.prizes),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, tournament.id, tick]);

  const started = (tournament.startsAt?.toMillis() ?? Infinity) < Date.now();
  const nameOf = (e: { teamName?: string | null; displayNames?: string[] }) =>
    e.teamName ?? e.displayNames?.join(' / ') ?? 'Player';

  if (done && prizes.length > 0) {
    return (
      <Card className="mt-6 p-4">
        <SectionHeader>Prizes to pay</SectionHeader>
        <div className="divide-y divide-rule">
          {prizes.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate text-ink">
                {p.name} <Num className="ml-1 font-medium">{formatCents(p.amountCents)}</Num>
              </span>
              {p.paid ? (
                <span className="shrink-0 text-sm text-pine">Paid</span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  className="shrink-0 text-sm text-tournament underline underline-offset-2"
                  onClick={() => run(async () => {
                    await markHostPrizePaid({ prizeId: p.id });
                    setTick((n) => n + 1);
                  })}
                >
                  I paid this
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
      </Card>
    );
  }
  if (tournament.confirmRequired && tournament.status === 'open') {
    const yes = entries.filter((e) => e.confirmed).length;
    return (
      <p className="mt-4 text-sm text-ink-soft">
        <Num className="text-ink">{yes}</Num> of <Num className="text-ink">{entries.length}</Num> confirmed,{' '}
        <Num className="text-ink">{tournament.waitlist?.length ?? 0}</Num> on the waitlist.
      </p>
    );
  }
  if (tournament.confirmRequired && tournament.status === 'inProgress' && started) {
    return (
      <Card className="mt-6 p-4">
        <SectionHeader>Who didn't show?</SectionHeader>
        <div className="divide-y divide-rule">
          {entries.map((e) => (
            <div key={e.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate text-ink">{nameOf(e)}</span>
              {e.noShow ? (
                <span className="text-sm text-ink-soft">No-show</span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  className="shrink-0 text-sm text-tournament underline underline-offset-2"
                  onClick={() => run(() => markNoShow({ entryId: e.id }))}
                >
                  Mark no-show
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
      </Card>
    );
  }
  return null;
}
