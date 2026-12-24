/** The plan at the top of a round's or match's chat: where, when, who, and what's left to do. */
import { Link } from 'react-router-dom';
import { Avatar } from '@/features/photos/Avatar';
import { teedOff, type PostWithId } from '@/features/board/useRoundPosts';
import { coursesText, useCourseNames } from '@/features/courses/CourseNames';
import { useCourseName } from '@/features/courses/useCourseName';
import { useUsers, type MatchWithId } from '@/features/tournaments/useTournaments';
import { formatTeeTime } from '@/lib/format';
import { daysText, giveText } from '@/lib/roundWhen';

function Plan({ when, where, next, people, link, kind }: { when: string; where: string; next: string; people: string[]; link: string; kind: string }) {
  const users = useUsers(people);
  return (
    <div className="bg-ink p-4 text-white">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-display text-lg font-bold leading-tight">{when}</p>
          <p className="break-words font-semibold">{where}</p>
        </div>
        <div className="flex shrink-0">
          {people.slice(0, 4).map((u) => (
            <Link key={u} to={`/players/${u}`} aria-label={users[u]?.displayName ?? 'Player'}>
              <Avatar uid={u} name={users[u]?.displayName} fallback={users[u]?.photoUrl} className="h-9 w-9 !border-2 !border-white text-sm" />
            </Link>
          ))}
        </div>
      </div>
      <p className="mt-2 text-sm">
        {next}{' '}
        <Link to={link} className="inline-block py-1 font-bold underline underline-offset-4">
          Open the {kind}
        </Link>
      </p>
    </div>
  );
}

function nextStep(p: PostWithId): string {
  if (p.status === 'cancelled') return 'This round was cancelled.';
  if (p.status === 'completed' || teedOff(p)) return 'This round has been played.';
  if (!p.timing.fixedTime) return p.joinedUserIds.length ? 'Nothing is agreed yet. Suggest a course and time.' : 'Waiting for someone to join.';
  return p.booking === 'booked' ? 'The tee time is booked.' : 'Nobody has booked it yet.';
}

export function RoundChatPlan({ post }: { post: PostWithId }) {
  const names = useCourseNames(post.course.placeId ? [post.course.placeId] : post.course.preferredPlaceIds);
  return (
    <Plan
      kind="round"
      link={`/post/${post.id}`}
      when={post.timing.fixedTime ? `${formatTeeTime(post.timing.fixedTime)}${post.booking !== 'booked' && post.timing.giveMinutes ? ` ± ${giveText(post.timing.giveMinutes)}` : ''}` : daysText(post.timing.flexibleDays)}
      where={coursesText(names)}
      next={nextStep(post)}
      people={[post.createdBy, ...post.joinedUserIds]}
    />
  );
}

export function MatchChatPlan({ match, people }: { match: MatchWithId; people: string[] }) {
  const course = useCourseName(match.scheduling.placeId);
  const at = match.scheduling.agreedTime;
  const next =
    match.status === 'scheduling'
      ? 'Pick a time you can both play.'
      : match.status === 'scheduled'
        ? match.teeBooked
          ? 'The tee time is booked.'
          : 'Nobody has booked it yet.'
        : match.status === 'awaitingResult'
          ? 'The result still has to go in.'
          : 'This match is finished.';
  return <Plan kind="match" link={`/matches/${match.id}`} when={at ? formatTeeTime(at) : 'No tee time yet'} where={course ?? 'Course not picked yet'} next={next} people={people} />;
}
