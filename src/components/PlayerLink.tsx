/** A player's name, tappable to their profile. Visitors can't open profiles, so they see plain text. */
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { entryDisplay, type EntryWithId } from '@/features/tournaments/useTournaments';
import type { Entry, User } from '@/types/models';

const TAP = 'underline decoration-1 underline-offset-4 hover:decoration-2';

export function PlayerLink({ uid, name, className = '' }: { uid: string | null | undefined; name: string; className?: string }) {
  const { fbUser } = useAuth();
  if (!fbUser || !uid) return <span className={className}>{name}</span>;
  return (
    <Link to={`/players/${uid}`} className={`${TAP} ${className}`}>
      {name}
    </Link>
  );
}

/** One side of a match: the player, or both partners under their team name. */
export function EntryLinks({ entry, users, className = '' }: { entry: EntryWithId | Entry; users: Record<string, User>; className?: string }) {
  const names = entry.userIds.map((u, i) => entry.displayNames?.[i] ?? users[u]?.displayName ?? 'Player');
  if (entry.userIds.length === 1) return <PlayerLink uid={entry.userIds[0]} name={entryDisplay(entry, users).name} className={className} />;
  return (
    <span className={className}>
      {entry.teamName && <>{entry.teamName}: </>}
      {entry.userIds.map((u, i) => (
        <span key={u}>
          {i > 0 && ' and '}
          <PlayerLink uid={u} name={names[i]} />
        </span>
      ))}
    </span>
  );
}
