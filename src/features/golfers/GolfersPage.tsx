/** Golfers you know here, so the next round doesn't start with strangers. */
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { SectionHeader, Spinner } from '@/components/ui';
import { useUsers } from '@/features/tournaments/useTournaments';
import { ChatTabs } from '@/features/messages/ChatTabs';
import type { User } from '@/types/models';
import { canInvite, useGolfers, type Golfer } from './useGolfers';
import { GolferRow } from './GolferRow';
import { Invitations } from './Invitations';

function Group({ title, note, golfers, users }: { title: string; note?: string; golfers: Golfer[]; users: Record<string, User> }) {
  if (golfers.length === 0) return null;
  return (
    <section className="mt-8">
      <SectionHeader>{title}</SectionHeader>
      {note && <p className="mb-3 text-sm text-ink-soft">{note}</p>}
      <ul className="border-b-[3px] border-ink">
        {golfers.map((g) => (
          <GolferRow key={g.uid} g={g} user={users[g.uid]}>
            {canInvite(g) && (
              <Link to={`/post/new?invite=${g.uid}`} className="btn-ghost shrink-0 px-3" aria-label={`Invite ${users[g.uid]?.displayName ?? 'this player'} to a round`}>
                Invite
              </Link>
            )}
          </GolferRow>
        ))}
      </ul>
    </section>
  );
}

export function GolfersPage() {
  const golfers = useGolfers(useAuth().fbUser?.uid);
  const users = useUsers((golfers ?? []).map((g) => g.uid));
  if (!golfers) return <Spinner />;
  const played = golfers.filter((g) => g.times > 0);
  const soon = golfers.filter((g) => !g.times && g.shared);
  const rest = golfers.filter((g) => !g.times && !g.shared);
  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-6">
      <ChatTabs on="golfers" />
      <Invitations />
      {golfers.length === 0 && (
        <div className="mt-6 border-[3px] border-dashed border-ink p-8 text-center">
          <p className="font-display text-xl font-bold">Nobody here yet</p>
          <p className="mt-1 text-sm text-ink-soft">Everyone you play with is kept here, so you can ask them to play again. You can also follow a golfer from their profile.</p>
          <Link to="/" className="btn-primary mt-4">
            See open rounds
          </Link>
        </div>
      )}
      <Group title="Played with" golfers={played} users={users} />
      <Group title="In a round or match with you" golfers={soon} users={users} />
      <Group title="You follow" note="You hear first when they post a round." golfers={rest.filter((g) => g.iFollow)} users={users} />
      <Group title="Follow you" golfers={rest.filter((g) => !g.iFollow)} users={users} />
    </div>
  );
}
