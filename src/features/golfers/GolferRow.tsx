/** One golfer in a list: photo, name, handicap and a line on how you know them. */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Avatar } from '@/features/photos/Avatar';
import { useCourseName, shortCourse } from '@/features/courses/useCourseName';
import { formatDay } from '@/lib/format';
import { formatIndex } from '@/lib/handicap';
import type { User } from '@/types/models';
import type { Golfer } from './useGolfers';

/** "Played together 3 times, last on Sat, Nov 8 at Swope Memorial" */
export function useTogether(g: Golfer | undefined): string | null {
  const course = useCourseName(g?.lastCourse);
  if (!g?.times || !g.last) return null;
  const last = formatDay({ toMillis: () => g.last! });
  return `Played together ${g.times === 1 ? 'once' : g.times === 2 ? 'twice' : `${g.times} times`}, ${g.times > 1 ? 'last ' : ''}on ${last}${course ? ` at ${shortCourse(course)}` : ''}`;
}

export function GolferRow({ g, user, children }: { g: Golfer; user: User | undefined; children?: ReactNode }) {
  const together = useTogether(g);
  return (
    <li className="flex items-center gap-3 border-t-[3px] border-ink py-3 first:border-t-0">
      <Link to={`/players/${g.uid}`} className="flex min-w-0 flex-1 items-center gap-3">
        <Avatar uid={g.uid} name={user?.displayName} fallback={user?.photoUrl} className="h-14 w-14 text-xl" />
        <span className="min-w-0">
          <span className="block break-words font-display text-lg font-bold leading-tight underline decoration-1 underline-offset-4">{user?.displayName ?? '…'}</span>
          <span className="block text-sm text-ink-soft">
            {user && `Handicap ${formatIndex(user.handicap.index)}`}
            {g.followsMe && (g.iFollow ? ', you follow each other' : ', follows you')}
          </span>
          {together && <span className="block text-sm text-ink-soft">{together}</span>}
        </span>
      </Link>
      {children}
    </li>
  );
}
