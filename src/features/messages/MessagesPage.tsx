/** Your conversations, newest first, and one conversation on its own page. */
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Spinner } from '@/components/ui';
import { PlayerLink } from '@/components/PlayerLink';
import { Avatar } from '@/features/photos/Avatar';
import { ageNow } from '@/lib/age';
import { ChatThread } from '@/features/chat/ChatThread';
import { ReportBlockMenu } from '@/features/moderation/ReportBlockMenu';
import { MatchChatPlan, RoundChatPlan } from '@/features/chat/ChatPlan';
import { usePost } from '@/features/board/useRoundPosts';
import { Invitations } from '@/features/golfers/Invitations';
import { useMatch, useUsers } from '@/features/tournaments/useTournaments';
import { ChatTabs } from './ChatTabs';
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
          {t.about && <span className="block truncate font-semibold">About {t.about.title}</span>}
          {t.last ? (t.last.kind ? t.last.text : `${t.last.by === uid ? 'You' : t.last.name}: ${t.last.text}`) : 'No messages yet'}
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
      <ChatTabs on="chats" />
      <Invitations />
      {threads.length === 0 ? (
        <div className="border-[3px] border-dashed border-ink p-8 text-center">
          <p className="font-display text-xl font-bold">No messages yet</p>
          <p className="mt-1 text-sm text-ink-soft">
            When you join a round, match or event, its chat shows up here so you can sort out the course, the time and anything else.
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
  <Link to="/messages" className="btn-quiet mb-1 self-start px-0">
    ← Chats
  </Link>
);

/** The chat fills what's left of the screen between the header and the bottom bar. */
const FULL = 'mx-auto flex h-[calc(100dvh-8.5rem)] min-h-[32rem] max-w-sheet flex-col px-4 pb-3 pt-4';

function RoundChat({ t }: { t: ThreadRow }) {
  const { post } = usePost(t.id);
  return (
    <>
      {post && <RoundChatPlan post={post} />}
      <ChatThread threadId={t.id} tall teeAt={post?.timing.fixedTime?.toMillis() ?? null} />
    </>
  );
}

function MatchChat({ t }: { t: ThreadRow }) {
  const { match } = useMatch(t.id);
  return (
    <>
      {match && <MatchChatPlan match={match} people={t.memberIds} />}
      <ChatThread threadId={t.id} tall teeAt={match?.scheduling.agreedTime?.toMillis() ?? null} />
    </>
  );
}

/** A round, match, event or league chat. */
export function GroupChatPage() {
  const { threadId } = useParams();
  const threads = useThreads(useAuth().fbUser?.uid);
  if (!threads || !threadId) return <Spinner />;
  const t = threads.find((x) => x.id === threadId);
  return (
    <div className={FULL}>
      <Back />
      {!t ? (
        <p className="text-ink-soft">You're not in this chat. Join the round or event and it opens for you.</p>
      ) : (
        <>
          <h1 className="mb-3 text-2xl">{t.label}</h1>
          {(t.kind === 'event' || t.kind === 'league' || !t.kind) && t.link && (
            <Link to={t.link} className="inline-flex min-h-11 items-center text-sm font-bold underline underline-offset-4">
              Open the {(t.kind && KIND[t.kind]?.toLowerCase()) ?? 'page'}
            </Link>
          )}
          {t.kind === 'round' ? <RoundChat t={t} /> : t.kind === 'match' ? <MatchChat t={t} /> : <ChatThread threadId={t.id} tall />}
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
  const [scope, aboutId] = (useSearchParams()[0].get('about') ?? '').split(':');
  if (!threads || !uid || !otherId) return <Spinner />;
  const id = directThreadId(uid, otherId);
  const t = threads.find((x) => x.id === id);
  const them = people[otherId];
  const name = them?.displayName ?? t?.label ?? 'Player';
  if (otherId === uid) return <p className="p-8 text-center text-ink-soft">That's you.</p>;
  const about = aboutId && (scope === 'post' || scope === 'event') ? { scope: scope as 'post' | 'event', id: aboutId } : null;
  const aboutLink = about ? (about.scope === 'post' ? `/post/${about.id}` : `/tournaments/${about.id}`) : t?.about?.link;
  // The same rule the server has: a game you share, or something they posted.
  const canStart = !!t || !!about || threads.some((x) => x.memberIds.includes(otherId));
  const age = ageNow(them?.shownAge);
  const waiting = !!t && t.startedBy === uid && !t.answered;
  return (
    <div className={FULL}>
      <Back />
      <div className="flex items-start justify-between gap-3">
        <Avatar uid={otherId} name={name} fallback={them?.photoUrl} className="h-14 w-14 text-xl" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl">
            <PlayerLink uid={otherId} name={name} />
          </h1>
          {them && <p className="tnum mt-1 text-sm text-ink-soft">Handicap {formatIndex(them.handicap.index)}{age && `, age ${age}`}</p>}
        </div>
        <ReportBlockMenu targetType="user" targetId={otherId} subjectUserId={otherId} subjectName={name} />
      </div>
      {aboutLink && (
        <Link to={aboutLink} className="mt-3 flex min-h-11 items-center bg-ink px-3 py-2 text-sm font-bold text-white underline underline-offset-4">
          {!about && t?.about ? `About ${t.about.title}` : `About ${about?.scope === 'event' ? 'their event' : 'their round'}`}
        </Link>
      )}
      <ChatThread
        key={t || startedHere ? 'started' : 'new'}
        threadId={id}
        tall
        direct={{ to: otherId, about, onStarted: () => setStartedHere(true) }}
        empty={canStart ? 'Ask what you need to know before you join.' : ''}
        locked={
          !canStart
            ? `You can write to ${name} once you share a round, or from a round they posted.`
            : waiting
              ? `You can send more once ${name} answers.`
              : null
        }
      />
    </div>
  );
}
