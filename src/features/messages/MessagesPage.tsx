/** Your conversations, newest first, and one conversation on its own page. */
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Spinner } from '@/components/ui';
import { PlayerLink } from '@/components/PlayerLink';
import { ChatThread } from '@/features/chat/ChatThread';
import { ReportBlockMenu } from '@/features/moderation/ReportBlockMenu';
import { useUsers } from '@/features/tournaments/useTournaments';
import { relativeDays } from '@/lib/format';
import { formatIndex } from '@/lib/handicap';
import { directThreadId, useThreads, type ThreadRow } from './useThreads';

const KIND: Record<string, string> = { round: 'Round', match: 'Match', event: 'Event', league: 'League' };

function Row({ t, uid }: { t: ThreadRow; uid: string }) {
  return (
    <Link
      to={t.otherId ? `/messages/to/${t.otherId}` : `/messages/${t.id}`}
      className={`flex items-start justify-between gap-4 border-t-[3px] border-ink px-3 py-4 ${t.unread ? 'bg-ink text-white' : 'hover:bg-paper-raised'}`}
    >
      <span className="min-w-0">
        <span className="block break-words font-display text-lg font-bold leading-tight">{t.label}</span>
        <span className={`mt-1 block truncate text-sm ${t.unread ? 'text-paper' : 'text-ink-soft'}`}>
          {t.last ? `${t.last.by === uid ? 'You' : t.last.name}: ${t.last.text}` : 'No messages yet. Say hello.'}
        </span>
      </span>
      <span className="shrink-0 text-right text-sm">
        {t.unread ? <span className="font-bold">New</span> : t.kind && KIND[t.kind]}
        {t.last && <span className="block">{relativeDays(t.last.at)}</span>}
      </span>
    </Link>
  );
}

export function MessagesPage() {
  const uid = useAuth().fbUser?.uid;
  const threads = useThreads(uid);
  if (!threads || !uid) return <Spinner />;
  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-6">
      <h1 className="mb-5 text-3xl">Messages</h1>
      {threads.length === 0 ? (
        <div className="border-[3px] border-dashed border-ink p-8 text-center">
          <p className="font-display text-xl font-bold">No messages yet</p>
          <p className="mt-1 text-sm text-ink-soft">
            Tap any player's name and then Message. Rounds, matches and events you join get a group chat here too.
          </p>
          <Link to="/" className="btn-primary mt-4">
            See open rounds
          </Link>
        </div>
      ) : (
        <div className="border-b-[3px] border-ink">
          {threads.map((t) => (
            <Row key={t.id} t={t} uid={uid} />
          ))}
        </div>
      )}
    </div>
  );
}

const Back = () => (
  <Link to="/messages" className="btn-quiet mb-3 px-0">
    ← Messages
  </Link>
);

/** A round, match, event or league chat. */
export function GroupChatPage() {
  const { threadId } = useParams();
  const threads = useThreads(useAuth().fbUser?.uid);
  if (!threads || !threadId) return <Spinner />;
  const t = threads.find((x) => x.id === threadId);
  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-4">
      <Back />
      {!t ? (
        <p className="text-ink-soft">You're not in this chat. Join the round or event and it opens for you.</p>
      ) : (
        <>
          <h1 className="text-2xl">{t.label}</h1>
          {t.link && (
            <Link to={t.link} className="inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4">
              Open the {(t.kind && KIND[t.kind]?.toLowerCase()) ?? 'page'}
            </Link>
          )}
          <ChatThread threadId={t.id} tall />
        </>
      )}
    </div>
  );
}

/** You and one other player. The conversation starts with the first message. */
export function DirectChatPage() {
  const { uid: otherId } = useParams();
  const { fbUser } = useAuth();
  const uid = fbUser?.uid;
  const threads = useThreads(uid);
  const people = useUsers(otherId ? [otherId] : []);
  const [startedHere, setStartedHere] = useState(false);
  if (!threads || !uid || !otherId) return <Spinner />;
  const id = directThreadId(uid, otherId);
  const t = threads.find((x) => x.id === id);
  const them = people[otherId];
  const name = them?.displayName ?? t?.label ?? 'Player';
  if (otherId === uid) return <p className="p-8 text-center text-ink-soft">That's you.</p>;
  const waiting = !!t && t.startedBy === uid && !t.answered;
  return (
    <div className="mx-auto max-w-sheet px-4 pb-28 pt-4">
      <Back />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl">
            <PlayerLink uid={otherId} name={name} />
          </h1>
          {them && <p className="tnum mt-1 text-sm text-ink-soft">Handicap {formatIndex(them.handicap.index)}</p>}
        </div>
        <ReportBlockMenu targetType="user" targetId={otherId} subjectUserId={otherId} subjectName={name} />
      </div>
      <ChatThread
        key={t || startedHere ? 'started' : 'new'}
        threadId={id}
        tall
        direct={{ to: otherId, onStarted: () => setStartedHere(true) }}
        empty={`Say who you are and when you'd like to play. ${name} can answer or ignore it.`}
        locked={waiting ? `You can send more once ${name} answers.` : null}
      />
    </div>
  );
}
