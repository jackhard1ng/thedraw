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
import { Invitations } from '@/features/golfers/Invitations';
import { ProfileNudge } from '@/features/profile/HowYouPlay';
import { RoundPostCard } from './RoundPostCard';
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
  type PostWithId,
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

/** Soonest first, like a tee sheet. Rounds without a time yet go last. */
const teeAt = (p: PostWithId) => (p.timing.fixedTime ?? p.timing.windowStart)?.toMillis() ?? Infinity;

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
      return posts ? applyFilters(posts, filters, filterContext).filter((p) => !mine.has(p.id)).sort((a, b) => teeAt(a) - teeAt(b)) : [];
    },
    [posts, filters, filterContext, myRounds],
  );

  const filtersOn = (Object.keys(DEFAULT_FILTERS) as (keyof BoardFilters)[]).some(
    (k) => filters[k] !== DEFAULT_FILTERS[k],
  );

  return (
    <div className="mx-auto max-w-wide px-4 pb-10 pt-7">
      <div className="mb-6 flex items-center justify-between gap-3">
        {fbUser ? (
          <h1 className="text-[1.9rem] leading-tight sm:text-5xl">Open rounds</h1>
        ) : (
          <h2 className="text-[1.9rem] leading-tight sm:text-5xl">Open rounds</h2>
        )}
        <Link to="/post/new" className="btn-primary shrink-0 px-3 sm:px-4">
          Post a round
        </Link>
      </div>

      {view === 'list' && fbUser && <Invitations />}
      {view === 'list' && profile && <ProfileNudge user={profile} />}
      {view === 'list' && <FeaturedEvent />}

      {/* Your own upcoming rounds — a drawn group is created FULL, and the
          board's default filter hides full posts, so without this section your
          own Saturday game would be invisible. */}
      {view === 'list' && myRounds && myRounds.length > 0 && (
        <div className="mb-9">
          <h2 className="mb-3 text-2xl">Your upcoming rounds</h2>
          <div className="border-b-[3px] border-ink">
            {myRounds.map((p) => (
              <RoundPostCard key={p.id} post={p} />
            ))}
          </div>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-2 sm:max-w-sm" role="group" aria-label="Board view">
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
            className={`min-h-12 border-[3px] border-ink px-3 font-bold ${
              view === v ? 'bg-ink text-white' : 'bg-white text-ink hover:bg-paper-raised'
            }`}
          >
            {v === 'list' ? 'List' : 'Map'}
          </button>
        ))}
      </div>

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
        <div className="border-[3px] border-dashed border-ink p-8 text-center">
          <p className="font-display text-xl font-bold">No rounds match those filters</p>
          <p className="mt-1 text-sm text-ink-soft">
            Post the round you're looking for. You don't need a tee time yet, just the days you can play.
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
        <div className="border-[3px] border-dashed border-ink p-8 text-center">
          <p className="font-display text-xl font-bold">
            Nothing on the board right now
          </p>
          <p className="mt-1 text-sm text-ink-faint">
            Post the days you can play, even without a tee time, and someone
            can join you. Or turn on alerts (
            <Link to="/me" className="text-tournament underline underline-offset-2">
              Alerts in your profile
            </Link>
            ) to hear when someone near your level posts.
          </p>
          <Link to="/post/new" className="mt-4 inline-block">
            <Button variant="primary">Post a round</Button>
          </Link>
        </div>
      ) : (
        <div className="border-b-[3px] border-ink">
          {visible.map((p) => (
            <RoundPostCard key={p.id} post={p} />
          ))}
        </div>
      )}
    </div>
  );
}
