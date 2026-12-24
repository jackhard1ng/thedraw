/** Invitations waiting for an answer. Each goes away once the round fills, tees off or you join. */
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { PlayerLink } from '@/components/PlayerLink';
import { teedOff, usePost } from '@/features/board/useRoundPosts';
import { coursesText, useCourseNames } from '@/features/courses/CourseNames';
import { formatTeeTime } from '@/lib/format';
import { daysText } from '@/lib/roundWhen';
import type { RoundInvite } from '@/types/models';
import { dropInvite, useMyInvites } from './invites';

function Invitation({ invite }: { invite: RoundInvite }) {
  const { post } = usePost(invite.postId);
  const courses = useCourseNames(post ? (post.course.placeId ? [post.course.placeId] : post.course.preferredPlaceIds) : null);
  if (!post || post.status !== 'open' || teedOff(post) || post.joinedUserIds.includes(invite.to)) return null;
  return (
    <div className="mb-3 bg-ink p-4 text-white">
      <p className="font-display text-lg font-bold leading-tight">
        <PlayerLink uid={invite.by} name={invite.byName} /> invited you to a round
      </p>
      <p className="mt-1">
        {coursesText(courses)}, {post.timing.fixedTime ? formatTeeTime(post.timing.fixedTime) : daysText(post.timing.flexibleDays)}
      </p>
      <div className="mt-3 flex gap-2">
        <Link to={`/post/${post.id}`} className="btn bg-white text-ink">
          See the round
        </Link>
        <button className="btn border-2 border-white text-white" onClick={() => void dropInvite(invite)}>
          Not this time
        </button>
      </div>
    </div>
  );
}

export function Invitations() {
  const invites = useMyInvites(useAuth().fbUser?.uid);
  return (
    <>
      {invites.map((i) => (
        <Invitation key={i.postId} invite={i} />
      ))}
    </>
  );
}
