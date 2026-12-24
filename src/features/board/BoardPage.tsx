/**
 * The board — Phase 1's killer feature (spec §4). An empty board is a dead
 * product, so posting is one tap away and filters default to "show me joinable
 * rounds" rather than an empty strict query.
 */
import { FeaturedEvent } from '@/features/tournaments/HostedEvent';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBlockedIds } from '@/features/moderation/useBlocks';
import { Button, Spinner } from '@/components/ui';
import { RoundPostCard } from './RoundPostCard';
import { DrawCard } from './DrawCard';
import { MatchMap } from './MatchMap';
import { cityFor } from '@/lib/markets';
import { areaAt } from '@/lib/areas';
import { loadCourses, type DirectoryCourse } from '@/lib/courseDirectory';
import { BoardFilterBar } from './BoardFilterBar';
import {
  applyFilters,
  DEFAULT_FILTERS,
  useMyRounds,
  useRoundPosts,
  type BoardFilters,
  type FilterContext,
} from './useRoundPosts';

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

  // The course list is only needed once someone filters by area.
  const [courses, setCourses] = useState<Map<string, DirectoryCourse> | null>(null);
  const wantsArea = filters.area !== 'any';
  useEffect(() => {
    if (!wantsArea || courses) return;
    loadCourses().then(
      (list) => setCourses(new Map(list.map((c) => [c.id, c]))),
      () => setFilters((f) => ({ ...f, area: 'any' })), // no list, no area filter
    );
  }, [wantsArea, courses]);
  const myIndex = profile?.handicap?.index ?? null;
  const filterContext = useMemo<FilterContext>(
    () => ({
      myIndex,
      areaOfCourse: (id) => {
        const c = courses?.get(id);
        return c ? areaAt(marketId, c) : courses ? null : undefined;
      },
    }),
    [myIndex, courses, marketId],
  );

  const visible = useMemo(
    () => {
      // Rounds you're in already show under "Your upcoming rounds".
      const mine = new Set((myRounds ?? []).map((p) => p.id));
      return posts ? applyFilters(posts, filters, filterContext).filter((p) => !mine.has(p.id)) : [];
    },
    [posts, filters, filterContext, myRounds],
  );

  const filtersOn = (Object.keys(DEFAULT_FILTERS) as (keyof BoardFilters)[]).some(
    (k) => filters[k] !== DEFAULT_FILTERS[k],
  );

  return (
    <div className="mx-auto max-w-sheet px-4 pb-10 pt-4">
      <div className="mb-4 flex items-center justify-between gap-3">
        {fbUser ? (
          <h1 className="text-3xl">The board</h1>
        ) : (
          <h2 className="text-3xl">On the board now</h2>
        )}
        <Link to="/post/new" className="btn-primary shrink-0">
          Post a round
        </Link>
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
      <p className="-mt-2 mb-4 text-right text-sm">
        <Link to="/courses" className="text-tournament underline underline-offset-2">
          All {cityFor(marketId).name} courses
        </Link>
      </p>

      {view === 'list' && <DrawCard />}

      <BoardFilterBar
        filters={filters}
        setFilters={setFilters}
        marketId={marketId}
        hasIndex={filterContext.myIndex != null}
        onMap={view === 'map'}
      />

      {view === 'map' ? (
        <MatchMap center={cityFor(marketId).center} filters={{ ...filters, area: 'any' }} context={filterContext} blockedIds={blockedIds} />
      ) : posts === null || (wantsArea && !courses) ? (
        <Spinner />
      ) : visible.length === 0 && filtersOn ? (
        <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
          <p className="font-display text-ink-soft">No rounds match those filters</p>
          <p className="mt-1 text-sm text-ink-soft">
            Post the round you're looking for, or use "Need a group?" above and we'll match you with one.
          </p>
          <div className="mt-4 flex justify-center gap-3">
            <Link to="/post/new" className="btn-primary">
              Post a round
            </Link>
            <Button variant="ghost" onClick={() => setFilters(DEFAULT_FILTERS)}>
              Clear filters
            </Button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
          <p className="font-display text-ink-soft">
            Nothing on the board right now
          </p>
          <p className="mt-1 text-sm text-ink-faint">
            Use "Need a group?" above and we'll find you one, or turn on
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
    </div>
  );
}
