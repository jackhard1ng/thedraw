/**
 * The board — Phase 1's killer feature (spec §4). An empty board is a dead
 * product, so posting is one tap away and filters default to "show me joinable
 * rounds" rather than an empty strict query.
 */
import { FeaturedEvent } from '@/features/tournaments/HostedEvent';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useBlockedIds } from '@/features/moderation/useBlocks';
import { Button, Spinner } from '@/components/ui';
import { RoundPostCard } from './RoundPostCard';
import { DrawCard } from './DrawCard';
import { MatchMap } from './MatchMap';
import { cityFor } from '@/lib/markets';
import {
  applyFilters,
  DEFAULT_FILTERS,
  useMyRounds,
  useRoundPosts,
  type BoardFilters,
} from './useRoundPosts';

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 rounded-md border px-3 py-1.5 text-sm font-display transition-colors ${
        active
          ? 'border-ink bg-ink text-paper'
          : 'border-rule-strong text-ink-soft hover:border-ink'
      }`}
    >
      {children}
    </button>
  );
}

type View = 'list' | 'map';
const BOARD_VIEW_KEY = 'thedraw.boardView';

/** Coming back from a round returns you to the map if you left from it. */
function savedBoardView(): View {
  try {
    return sessionStorage.getItem(BOARD_VIEW_KEY) === 'map' ? 'map' : 'list';
  } catch {
    return 'list';
  }
}

export function BoardPage() {
  const { profile, fbUser } = useAuth();
  // No profile means a visitor browsing under the landing header.
  const marketId = profile?.marketId ?? 'kc';
  const blockedIds = useBlockedIds(fbUser?.uid);

  const posts = useRoundPosts(marketId, blockedIds);
  const myRounds = useMyRounds(fbUser?.uid);
  const [view, setView] = useState<View>(savedBoardView);
  const [filters, setFilters] = useState<BoardFilters>(DEFAULT_FILTERS);

  const visible = useMemo(
    () => {
      // Rounds you're in already show under "Your upcoming rounds".
      const mine = new Set((myRounds ?? []).map((p) => p.id));
      return posts ? applyFilters(posts, filters).filter((p) => !mine.has(p.id)) : [];
    },
    [posts, filters, myRounds],
  );

  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-4">
      <div className="mb-4 flex items-baseline justify-between">
        {fbUser ? (
          <h1 className="text-3xl">The board</h1>
        ) : (
          <h2 className="text-3xl">On the board now</h2>
        )}
      </div>

      {view === 'list' && <FeaturedEvent />}

      {/* Your own upcoming rounds — a drawn group is created FULL, and the
          board's default filter hides full posts, so without this section your
          own Saturday game would be invisible. */}
      {view === 'list' && myRounds && myRounds.length > 0 && (
        <div className="mb-4">
          <p className="mb-2 font-display text-sm text-ink-soft">
            Your upcoming rounds
          </p>
          <div className="space-y-3">
            {myRounds.map((p) => (
              <RoundPostCard key={p.id} post={p} />
            ))}
          </div>
        </div>
      )}

      <div className="mb-4 flex" role="group" aria-label="Board view">
        {(['list', 'map'] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => {
              setView(v);
              try {
                sessionStorage.setItem(BOARD_VIEW_KEY, v);
              } catch {
                /* storage blocked: the board opens as a list next time */
              }
            }}
            className={`flex-1 border px-3 py-2 font-display text-base font-semibold transition-colors first:rounded-l-md last:rounded-r-md ${
              view === v
                ? 'border-tournament bg-tournament text-white'
                : 'border-rule-strong text-ink-soft hover:border-ink'
            }`}
          >
            {v === 'list' ? 'List' : 'Map'}
          </button>
        ))}
      </div>

      {view === 'list' && <DrawCard />}

      <div className="mb-4 flex flex-wrap gap-2">
        <FilterChip
          active={filters.bookedOnly}
          onClick={() => setFilters((f) => ({ ...f, bookedOnly: !f.bookedOnly }))}
        >
          Booked only
        </FilterChip>
        <FilterChip
          active={filters.vibe === 'competitive'}
          onClick={() =>
            setFilters((f) => ({
              ...f,
              vibe: f.vibe === 'competitive' ? 'all' : 'competitive',
            }))
          }
        >
          Competitive
        </FilterChip>
        <FilterChip
          active={filters.vibe === 'casual'}
          onClick={() =>
            setFilters((f) => ({ ...f, vibe: f.vibe === 'casual' ? 'all' : 'casual' }))
          }
        >
          Casual
        </FilterChip>
        <FilterChip
          active={filters.stakes === 'money'}
          onClick={() =>
            setFilters((f) => ({
              ...f,
              stakes: f.stakes === 'money' ? 'all' : 'money',
            }))
          }
        >
          Stakes
        </FilterChip>
        <FilterChip
          active={filters.openSlotsOnly}
          onClick={() =>
            setFilters((f) => ({ ...f, openSlotsOnly: !f.openSlotsOnly }))
          }
        >
          Open slots
        </FilterChip>
      </div>

      {view === 'map' ? (
        <MatchMap center={cityFor(marketId).center} filters={filters} blockedIds={blockedIds} />
      ) : posts === null ? (
        <Spinner />
      ) : visible.length === 0 ? (
        <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
          <p className="font-display text-ink-soft">
            Nothing on the board right now
          </p>
          <p className="mt-1 text-sm text-ink-faint">
            Enter the draw above and we'll build you a group, or turn on
            alerts (
            <Link to="/me" className="text-tournament underline underline-offset-2">
              Alerts in your profile
            </Link>
            ) to get pinged the moment someone at your level posts. Have a tee
            time already? Post it and someone will fill it.
          </p>
          <Link to="/post/new" className="mt-4 inline-block">
            <Button variant="primary">Post a round</Button>
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((p) => (
            <RoundPostCard key={p.id} post={p} />
          ))}
        </div>
      )}

      {/* Floats ABOVE the bottom nav (nav is ~49px + safe-area at z-30) —
          the primary day-one action must never be half-covered by chrome.
          Not over the map, where it would sit on top of pins. */}
      {view === 'list' && (
        <Link
          to="/post/new"
          className="fixed inset-x-0 z-40 mx-auto block w-fit"
          style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom))' }}
        >
          <Button variant="primary" className="shadow-lg">
            + Post a round
          </Button>
        </Link>
      )}
    </div>
  );
}
