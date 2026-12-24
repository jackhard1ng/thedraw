/**
 * The tournament board — open / in-progress / complete events for a market,
 * rendered as draw-sheet cards (spec §8). Each card leads with the three things
 * that decide an entry: what it is, what it costs, and how long you have to get
 * in. Everything numeric is tabular.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, documentId, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Badge, Card, Num, Spinner } from '@/components/ui';
import type { BadgeTone } from '@/components/ui';
import { formatCents, itemizeEntry } from '@/lib/money';
import { formatTeeTime, relativeDays } from '@/lib/format';
import { formatIndex, rangeLabel } from '@/lib/handicap';
import { canTake, DEFAULT_GAME_FILTERS, GameFilterBar, type GameFilters } from './GameFilterBar';
import type { Format, Tournament, TournamentStatus } from '@/types/models';
import {
  isJoinable,
  useFormats,
  useTournaments,
  useUserEntries,
  type TournamentWithId,
} from './useTournaments';
import { strokesOf } from './GameChoices';
import { PlayerLink } from '@/components/PlayerLink';
import { LeagueRows } from '@/features/tour/LeagueRows';
import { purseTotal } from './HostedEvent';
import { spotsTaken } from './spots';

type Tab = 'open' | 'live' | 'past';

const TAB_STATUSES: Record<Tab, TournamentStatus[]> = {
  open: ['open', 'filled'],
  live: ['closing', 'inProgress', 'completing'],
  past: ['complete'],
};

const STATUS_LABEL: Record<TournamentStatus, string> = {
  draft: 'Draft',
  open: 'Open',
  filled: 'Full',
  closing: 'Locking',
  inProgress: 'Live',
  completing: 'Settling',
  complete: 'Complete',
  cancelled: 'Cancelled',
};

function statusTone(s: TournamentStatus): BadgeTone {
  if (s === 'inProgress') return 'live';
  if (s === 'open') return 'fresh';
  return 'neutral';
}

function TournamentCard({
  t,
  format,
}: {
  t: TournamentWithId;
  format: Format | undefined;
}) {
  const teamSize = format?.teamSize ?? 1;
  const formatName = format?.name ?? t.formatId;
  const stake = t.entryFeeCents / teamSize;
  // A player's own game says who they'd be up against. The format repeats its name.
  const what = t.isInstant ? (t.gameName && t.gameName !== t.name ? t.gameName : null) : formatName;
  const field = t.entryIds?.length ?? 0;
  const free = t.entryFeeCents === 0;
  const isFull = t.status === 'filled' || (t.status === 'open' && spotsTaken(t) >= t.maxEntries);
  const price = itemizeEntry(stake, t.adminFeePercent, { teamSize: 1, maxEntries: t.maxEntries }).chargeCents;
  return (
    <Card className="relative p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="break-words font-display text-lg font-bold leading-tight text-ink">
              <Link to={`/tournaments/${t.id}`} className="after:absolute after:inset-0">
                {t.name}
              </Link>
            </p>
            {what && what !== t.name && <p className="text-sm text-ink-soft">{what}</p>}
            {t.creatorName && (
              <p className="text-sm text-ink">
                <PlayerLink uid={t.createdBy} name={t.creatorName} className="relative z-10" />
                {t.creatorIndex != null && <Num className="text-ink-soft"> ({formatIndex(t.creatorIndex)})</Num>}
              </p>
            )}
          </div>
          <Badge tone={isFull ? 'neutral' : statusTone(t.status)}>{isFull ? 'Full' : STATUS_LABEL[t.status]}</Badge>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-soft">
          <span className="bg-ink px-2 py-0.5 font-bold text-white">{strokesOf(t, format)}</span>
          <span>
            {free ? (
              <span className="text-pine">Free to enter</span>
            ) : (
              <>
                <Num className="text-ink">{formatCents(stake)}</Num> stake{teamSize > 1 ? ' each' : ''},{' '}
                <Num>{formatCents(price)}</Num> with the fee
              </>
            )}
          </span>
          <span>
            <Num>{field}</Num>/<Num>{t.maxEntries}</Num> {teamSize > 1 ? 'teams' : 'players'}
          </span>
          {t.handicapGroups && <span>{t.handicapGroups.length} handicap groups</span>}
          {t.eligibility?.indexRange && <span>Handicaps {rangeLabel(t.eligibility.indexRange)}</span>}
          {purseTotal(t) > 0 && (
            <span className="font-medium text-ink">
              <Num>{formatCents(purseTotal(t))}</Num> in prizes
            </span>
          )}
          {t.startsAt && <span>Tees off {formatTeeTime(t.startsAt)}</span>}
          {t.firstRoundAt && <span>One round a week from {formatTeeTime(t.firstRoundAt)}</span>}
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-rule pt-2 text-xs text-ink-faint">
          <span>
            {t.status === 'open'
              ? isFull
                ? 'No spots left'
                : `Entries close ${relativeDays(t.registrationCloses)}`
              : `${STATUS_LABEL[t.status]}`}
          </span>
          {t.status === 'open' && (
            <span className="font-display text-tournament">
              View
            </span>
          )}
        </div>
    </Card>
  );
}

/** The games you're in that aren't settled yet — the first thing you look for. */
function YourGames({ uid, formats }: { uid: string; formats: ReturnType<typeof useFormats> }) {
  const entries = useUserEntries(uid);
  const ids = useMemo(
    () =>
      [...new Set((entries ?? []).filter((e) => e.status !== 'withdrawn').map((e) => e.tournamentId))]
        .sort()
        .join(','),
    [entries],
  );
  const [rows, setRows] = useState<TournamentWithId[]>([]);
  useEffect(() => {
    const list = ids ? ids.split(',') : [];
    if (list.length === 0) {
      setRows([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const out: TournamentWithId[] = [];
      for (let i = 0; i < list.length; i += 30) {
        const snap = await getDocs(
          query(collection(db, 'tournaments'), where(documentId(), 'in', list.slice(i, i + 30))),
        );
        snap.docs.forEach((d) => out.push({ id: d.id, ...(d.data() as Tournament) }));
      }
      if (!cancelled) setRows(out.filter((t) => !['complete', 'cancelled'].includes(t.status)));
    })().catch(() => {
      if (!cancelled) setRows([]);
    });
    return () => {
      cancelled = true;
    };
  }, [ids]);
  if (rows.length === 0) return null;
  return (
    <div className="mb-6">
      <p className="font-semibold mb-2 text-sm text-ink-soft">Your games</p>
      <div className="space-y-3">
        {rows.map((t) => (
          <TournamentCard key={t.id} t={t} format={formats[t.formatId]} />
        ))}
      </div>
    </div>
  );
}

export function TournamentListPage() {
  const { profile, fbUser } = useAuth();
  const marketId = profile?.marketId ?? 'kc';
  const [tab, setTab] = useState<Tab>('open');
  const tournaments = useTournaments(marketId, TAB_STATUSES[tab]);
  const formats = useFormats();

  const [filters, setFilters] = useState<GameFilters>(DEFAULT_GAME_FILTERS);
  const uid = fbUser?.uid;
  const all = useMemo(
    () => tournaments?.filter((t) => tab !== 'open' || isJoinable(t, uid)) ?? null,
    [tournaments, tab, uid],
  );
  const sorted = useMemo(() => {
    if (!all) return null;
    return all
      .filter((t) => tab !== 'open' || canTake(t, formats[t.formatId]?.teamSize ?? 1, filters, profile))
      .sort((a, b) => a.registrationCloses.toMillis() - b.registrationCloses.toMillis());
  }, [all, tab, filters, formats, profile]);

  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h1 className="text-3xl">Compete</h1>
        <Link to="/tournaments/new-game" className="btn-primary shrink-0">
          Start a game
        </Link>
      </div>
      <p className="mb-6 text-sm">
        <Link to="/how" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">
          Rules, strokes and fees
        </Link>
      </p>

      {fbUser && <YourGames uid={fbUser.uid} formats={formats} />}

      <LeagueRows marketId={marketId} />

      <div className="mb-4 flex gap-2">
        {(['open', 'live', 'past'] as Tab[]).map((tb) => (
          <button
            key={tb}
            type="button"
            onClick={() => setTab(tb)}
            className={`flex-1 rounded-sm border px-3 py-2 text-sm font-display transition-colors ${
              tab === tb
                ? 'border-ink bg-ink text-paper'
                : 'border-rule-strong text-ink-soft hover:border-ink'
            }`}
          >
            {tb === 'open' ? 'Open' : tb === 'live' ? 'Live' : 'Past'}
          </button>
        ))}
      </div>

      {tab === 'open' && !!all?.length && (
        <GameFilterBar filters={filters} setFilters={setFilters} hasIndex={!!profile} />
      )}

      {sorted === null ? (
        <Spinner />
      ) : sorted.length === 0 && all!.length > 0 ? (
        <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
          <p className="font-display text-ink-soft">No games match those filters</p>
          <p className="mt-1 text-sm text-ink-soft">Start one the way you want it, and it opens for others to join.</p>
          <div className="mt-4 flex justify-center gap-3">
            <Link to="/tournaments/new-game" className="btn-primary">
              Start a game
            </Link>
            <button type="button" className="btn-ghost" onClick={() => setFilters(DEFAULT_GAME_FILTERS)}>
              Clear filters
            </button>
          </div>
        </div>
      ) : sorted.length === 0 ? (
        <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
          <p className="font-display text-ink-soft">
            No {tab === 'open' ? 'open' : tab === 'live' ? 'live' : 'past'} events
          </p>
          {tab === 'open' && (
            <>
              <p className="mx-auto mt-2 max-w-xs text-sm text-ink-faint">
                Start a one-on-one match or a small tournament. Your card is only
                charged if the game is on.
              </p>
              <Link
                to="/tournaments/new-game"
                className="font-semibold mt-4 inline-block rounded-sm bg-ink px-4 py-2 text-sm text-paper"
              >
                Start a game
              </Link>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {sorted.map((t) => (
            <TournamentCard
              key={t.id}
              t={t}
              format={formats[t.formatId]}
            />
          ))}
        </div>
      )}
    </div>
  );
}
