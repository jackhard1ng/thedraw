/** On a golfer's profile: ask them into a round you're in, or post a new one with them in mind. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui';
import { inviteToRound } from '@/lib/callable';
import { useMyRounds, teedOff, type PostWithId } from '@/features/board/useRoundPosts';
import { coursesText, useCourseNames } from '@/features/courses/CourseNames';
import { formatTeeTime } from '@/lib/format';
import { daysText } from '@/lib/roundWhen';
import { canInvite, type Golfer } from './useGolfers';

function RoundChoice({ post, onPick, busy }: { post: PostWithId; onPick: () => void; busy: boolean }) {
  const courses = useCourseNames(post.course.placeId ? [post.course.placeId] : post.course.preferredPlaceIds);
  return (
    <button type="button" disabled={busy} onClick={onPick} className="block w-full border-t-[3px] border-ink px-1 py-3 text-left hover:bg-paper-raised">
      <span className="block font-display text-lg font-bold leading-tight">{post.timing.fixedTime ? formatTeeTime(post.timing.fixedTime) : daysText(post.timing.flexibleDays)}</span>
      <span className="text-sm">{coursesText(courses)}</span>
    </button>
  );
}

export function InviteThem({ golfer, name, viewerId }: { golfer: Golfer; name: string; viewerId: string }) {
  const rounds = useMyRounds(viewerId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!canInvite(golfer)) return null;
  const first = name.split(' ')[0];
  const mine = (rounds ?? []).filter((p) => p.status === 'open' && !teedOff(p) && ![p.createdBy, ...p.joinedUserIds].includes(golfer.uid));
  if (mine.length === 0) {
    return (
      <Link to={`/post/new?invite=${golfer.uid}`} className="btn-ghost mt-3 w-full">
        Invite {first} to a round
      </Link>
    );
  }
  async function pick(postId: string) {
    setBusy(true);
    try {
      const r = await inviteToRound({ postId, userIds: [golfer.uid] });
      setNote(r.data.invited ? `${first} has your invitation.` : `${first} can't be invited to that one. Someone may have asked them already.`);
      setOpen(false);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3">
      <Button variant="ghost" className="w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
        Invite {first} to a round
      </Button>
      {open && (
        <div className="mt-3 border-b-[3px] border-ink">
          {mine.map((p) => (
            <RoundChoice key={p.id} post={p} busy={busy} onPick={() => void pick(p.id)} />
          ))}
          <Link to={`/post/new?invite=${golfer.uid}`} className="block border-t-[3px] border-ink px-1 py-3 font-bold underline underline-offset-4">
            Post a new round for {first}
          </Link>
        </div>
      )}
      {note && <p className="mt-2 text-sm font-semibold">{note}</p>}
    </div>
  );
}
