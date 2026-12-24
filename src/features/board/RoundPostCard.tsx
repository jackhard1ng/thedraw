/**
 * One round on the board, laid out like a line on a tee sheet: the time, the
 * course, then a box for each spot. When the last spot goes, the boxes close up
 * into one solid block.
 */
import { Link } from 'react-router-dom';
import { PlayerLink } from '@/components/PlayerLink';
import { useUsers } from '@/features/tournaments/useTournaments';
import { useAuth } from '@/context/AuthContext';
import { relativeDays } from '@/lib/format';
import { formatIndex } from '@/lib/handicap';
import { shortCourse, useCourseName } from '@/features/courses/useCourseName';
import { coursesText, useCourseNames } from '@/features/courses/CourseNames';
import { spotsOf, whenOf } from './spots';
import type { PostWithId } from './useRoundPosts';

export const VIBE_LABEL: Record<string, string> = {
  casual: 'Casual',
  competitive: 'Competitive',
  open: 'Any vibe',
};
export const FORMAT_LABEL: Record<string, string> = {
  justGolf: 'Just golf',
  singlesMatch: '1v1 match',
  twoVTwo: '2v2 best ball',
  scramble: '2v2 scramble',
  skins: 'Skins',
  open: 'Open format',
};

/** "Handicaps 5 to 21": who the host will take, matching the server's 8 either side. */
export function prefLabel(hostIndex: number): string {
  return `Handicaps ${formatIndex(hostIndex - 8)} to ${formatIndex(hostIndex + 8)}`;
}

export function RoundPostCard({ post }: { post: PostWithId }) {
  const { fbUser } = useAuth();
  const courseName = useCourseName(post.course.placeId);
  const wanted = useCourseNames(post.course.placeId ? null : post.course.preferredPlaceIds);
  const full = post.slotsFilled >= post.slotsTotal;
  const inIt = !!fbUser && (post.createdBy === fbUser.uid || post.joinedUserIds.includes(fbUser.uid));
  const users = useUsers(fbUser ? post.joinedUserIds : []);
  const when = whenOf(post);
  const facts = [
    post.format !== 'open' && post.format !== 'justGolf' && FORMAT_LABEL[post.format],
    post.vibe !== 'open' && VIBE_LABEL[post.vibe],
    !!post.wantsStakeCents && `$${post.wantsStakeCents / 100} each`,
    post.booking === 'booked' ? 'Tee time booked' : post.timing.fixedTime ? 'Tee time not booked yet' : 'Pick the tee time together',
    post.handicapPref === 'similar' && post.creatorIndex != null && prefLabel(post.creatorIndex),
    post.hosting?.isMemberHosted && 'Hosted by a member',
  ]
    .filter((x): x is string => !!x)
    .map((x, i) => (i ? x[0].toLowerCase() + x.slice(1) : x));

  return (
    <article className="group relative flex flex-col gap-x-9 gap-y-3.5 border-t-[3px] border-ink py-5 md:flex-row md:items-center">
      <div className="flex min-w-0 items-start gap-4 md:w-[24rem] md:shrink-0">
        <div className="w-[7rem] shrink-0">
          <p className="tnum font-display text-4xl font-extrabold leading-none">{when.big}</p>
          <p className="mt-1.5 text-sm font-semibold leading-snug">{when.small}</p>
        </div>
        <div className="min-w-0">
          <p className="break-words text-lg font-bold leading-tight">
            {/* Covers the whole row, with the players' names on top of it. */}
            <Link to={`/post/${post.id}`} className="after:absolute after:inset-0">
              {courseName ? shortCourse(courseName) : post.course.placeId ? 'Round' : coursesText(wanted)}
            </Link>
          </p>
          {post.title && <p className="mt-0.5 break-words text-sm font-medium">{post.title}</p>}
          <p className="mt-0.5 text-sm text-ink-soft">{facts.join(', ')}</p>
          <p className="mt-0.5 text-sm text-ink-soft">Posted {relativeDays(post.createdAt)}</p>
        </div>
      </div>
      <div className={`grid min-w-0 flex-1 sm:grid-cols-2 ${full ? '' : 'gap-2'}`}>
        {spotsOf(post, fbUser?.uid, users).map((s, i) =>
          s.name ? (
            <span key={i} className="spot-taken">
              <PlayerLink uid={s.uid} name={s.name} className="relative z-10 min-w-0 truncate py-1 font-display text-lg font-bold" />
              {s.index != null && <span className="tnum text-sm font-semibold text-sky">{formatIndex(s.index)}</span>}
            </span>
          ) : (
            <span key={i} className="spot-open group-hover:bg-paper-raised">
              <span className="font-display text-lg font-bold">Open</span>
              {!inIt && <span className="text-sm font-bold underline underline-offset-4">Join</span>}
            </span>
          ),
        )}
      </div>
    </article>
  );
}
