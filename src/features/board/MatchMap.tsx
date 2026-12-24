/**
 * Map view of the board: move around, and the list below shows what's in view.
 * It isn't tied to one city. Rounds and open games anywhere show up.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Num, Spinner } from '@/components/ui';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { formatTeeTime } from '@/lib/format';
import { formatCents, itemizeEntry } from '@/lib/money';
import { loadCourses, type DirectoryCourse } from '@/lib/courseDirectory';
import type { RoundPost } from '@/types/models';
import { isJoinable, useFormats, useTournamentsAnywhere, type TournamentWithId } from '@/features/tournaments/useTournaments';
import { RoundPostCard } from './RoundPostCard';
import { applyFilters, dayOf, type BoardFilters, type FilterContext, type PostWithId } from './useRoundPosts';
import type { Bounds } from './MapCanvas';

const MapCanvas = lazy(() => import('./MapCanvas'));

function useOpenPosts(blockedIds: Set<string>): PostWithId[] {
  const [posts, setPosts] = useState<PostWithId[]>([]);
  useEffect(() => {
    const q = query(collection(db, 'roundPosts'), where('status', 'in', ['open', 'full']), limit(500));
    return onSnapshot(
      q,
      (s) => setPosts(s.docs.map((d) => ({ id: d.id, ...(d.data() as RoundPost) }))),
      () => setPosts([]),
    );
  }, []);
  return useMemo(() => posts.filter((p) => !blockedIds.has(p.createdBy)), [posts, blockedIds]);
}

function GameCard({ game, course }: { game: TournamentWithId; course: DirectoryCourse }) {
  const teamSize = useFormats()[game.formatId]?.teamSize ?? 1;
  const { chargeCents } = itemizeEntry(game.entryFeeCents / teamSize, game.adminFeePercent, { teamSize: 1, maxEntries: game.maxEntries });
  return (
    <Card className="p-4">
      <Link to={`/tournaments/${game.id}`} className="block">
        <p className="truncate font-display text-lg font-semibold text-ink">{game.name}</p>
        <p className="truncate text-sm font-medium text-ink">{course.name}</p>
        {game.startsAt && <p className="text-sm text-ink-soft">{formatTeeTime(game.startsAt)}</p>}
        <p className="mt-2 text-sm text-ink-soft">
          {game.entryFeeCents > 0 ? `${formatCents(chargeCents)}${teamSize > 1 ? ' each' : ''} to enter` : 'Free entry'}
          <span className="ml-4">
            <Num>{game.entryIds?.length ?? 0}</Num>/<Num>{game.maxEntries}</Num> entered
          </span>
        </p>
      </Link>
    </Card>
  );
}

export function MatchMap({
  center,
  filters,
  context,
  blockedIds,
}: {
  center: { lat: number; lng: number };
  filters: BoardFilters;
  context: FilterContext;
  blockedIds: Set<string>;
}) {
  const [courses, setCourses] = useState<DirectoryCourse[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const posts = useOpenPosts(blockedIds);
  const { fbUser } = useAuth();
  const uid = fbUser?.uid;
  const games = useTournamentsAnywhere();

  const load = useCallback(() => {
    setFailed(false);
    loadCourses().then(setCourses, () => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const byId = useMemo(() => new Map((courses ?? []).map((c) => [c.id, c])), [courses]);

  const items = useMemo(() => {
    const rounds = applyFilters(posts, filters, context).map((post) => ({
      key: `r-${post.id}`,
      isRound: true,
      course: byId.get(post.course.placeId ?? ''),
      at: post.timing.fixedTime?.toMillis() ?? Number.MAX_SAFE_INTEGER,
      card: <RoundPostCard post={post} />,
    }));
    const open = games
      .filter((g) => isJoinable(g, uid))
      .filter((g) => filters.day === 'any' || (!!g.startsAt && dayOf(g.startsAt) === filters.day))
      .filter((g) => !filters.openSlotsOnly || (g.entryIds?.length ?? 0) < g.maxEntries)
      .map((game) => {
        const course = byId.get(game.placeId ?? '');
        return {
          key: `g-${game.id}`,
          isRound: false,
          course,
          at: game.startsAt?.toMillis() ?? Number.MAX_SAFE_INTEGER,
          card: course ? <GameCard game={game} course={course} /> : null,
        };
      });
    return [...rounds, ...open].sort((a, b) => a.at - b.at);
  }, [posts, games, filters, context, byId, uid]);

  const pins = useMemo(() => {
    const counts = new Map<string, number>();
    items.forEach((i) => i.course && counts.set(i.course.id, (counts.get(i.course.id) ?? 0) + 1));
    return [...counts].map(([id, count]) => ({ course: byId.get(id)!, count }));
  }, [items, byId]);

  if (failed) {
    return (
      <div className="rounded-sm border border-dashed border-rule-strong p-8 text-center">
        <p className="text-ink-soft">The map didn't load.</p>
        <Button variant="ghost" className="mt-3" onClick={load}>
          Try again
        </Button>
      </div>
    );
  }
  if (!courses) return <Spinner />;

  const selected = selectedId ? byId.get(selectedId) : undefined;
  const shown = items.filter(({ course: c }) => {
    if (!c) return false;
    if (selected) return c.id === selected.id;
    return (
      !!bounds && c.lng >= bounds.west && c.lng <= bounds.east && c.lat >= bounds.south && c.lat <= bounds.north
    );
  });
  const unplaced = items.filter((i) => i.isRound && !i.course).length;

  return (
    <div>
      <ErrorBoundary>
        <Suspense fallback={<Spinner />}>
          <MapCanvas
            center={center}
            courses={courses}
            pins={pins}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onMove={setBounds}
          />
        </Suspense>
      </ErrorBoundary>

      <div className="mb-3 mt-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl">
            {selected ? selected.name : `${shown.length} to join in this area`}
          </h2>
          {selected && <p className="text-sm text-ink-soft">{selected.place}</p>}
        </div>
        {selected && (
          <button type="button" className="btn-quiet shrink-0 px-0" onClick={() => setSelectedId(null)}>
            Show all
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-ink-soft">
          {selected
            ? 'Nothing to join here yet. '
            : 'Zoom out or move the map to find more. '}
          <Link to="/post/new" className="text-tournament underline underline-offset-2">
            Post a round
          </Link>
        </p>
      ) : (
        <div className="space-y-3">
          {shown.map((i) => (
            <div key={i.key}>{i.card}</div>
          ))}
        </div>
      )}
      {unplaced > 0 && !selected && (
        <p className="mt-4 text-sm text-ink-soft">
          {unplaced} more {unplaced === 1 ? "hasn't" : "haven't"} picked a course yet. Switch to the list to see{' '}
          {unplaced === 1 ? 'it' : 'them'}.
        </p>
      )}
    </div>
  );
}
