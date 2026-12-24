/**
 * Chat thread — threads/{threadId}/messages. Append-only (firestore.rules).
 * threadId === postId for a round post. Messages are the coordination surface
 * once players have joined a round.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui';
import { PlayerLink } from '@/components/PlayerLink';
import { Avatar } from '@/features/photos/Avatar';
import { sendDirectMessage } from '@/lib/callable';
import type { ChatMessage } from '@/types/models';

const inKC = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'America/Chicago' });
const DAY = inKC({ weekday: 'long', month: 'short', day: 'numeric' });
const TIME = inKC({ hour: 'numeric', minute: '2-digit' });
const dayOf = (ms: number) => (DAY.format(ms) === DAY.format(Date.now()) ? 'Today' : DAY.format(ms));

const HOUR = 3_600_000;
const NO_TIME = ['What days work for you?', 'Which course do you like?', 'I can book it'];
const BEFORE = ['Which tees are we playing?', 'Are we walking or riding?', 'Where should we meet?'];
const ON_THE_DAY = ['On my way', 'Running 10 minutes late', "I'm at the first tee", "I'm wearing "];

/** What golfers type most, for a game with this tee time. Nothing once it's long over. */
function quickLines(teeAt: number | null): string[] {
  if (!teeAt) return NO_TIME;
  const left = teeAt - Date.now();
  return left < -HOUR ? [] : left < 12 * HOUR ? ON_THE_DAY : BEFORE;
}

export function ChatThread({
  threadId,
  tall = false,
  direct,
  empty = 'No messages yet.',
  locked = null,
  teeAt,
}: {
  threadId: string;
  /** Fill the screen, when the chat is the whole page. */
  tall?: boolean;
  /** Writing to one player: goes through the server, which checks blocks and limits. */
  direct?: { to: string; about?: { scope: 'post' | 'event'; id: string } | null; onStarted: () => void };
  empty?: string;
  /** Why they can't write right now. */
  locked?: string | null;
  /** The game's tee time, or null while there isn't one. Left out where there's no game to plan. */
  teeAt?: number | null;
}) {
  const { fbUser, profile } = useAuth();
  const [messages, setMessages] = useState<(ChatMessage & { id: string })[]>([]);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = query(
      collection(db, 'threads', threadId, 'messages'),
      orderBy('createdAt', 'asc'),
    );
    return onSnapshot(
      q,
      (snap) => {
        setMessages(snap.docs.map((d) => ({ id: d.id, ...(d.data({ serverTimestamps: 'estimate' }) as ChatMessage) })));
      },
      () => setMessages([]), // not a member (rules) — render empty, not stuck
    );
  }, [threadId]);

  useEffect(() => {
    // Scroll the messages only; scrollIntoView would drag the whole page down.
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages.length]);

  // Seen once it's on screen: these sit at the bottom of long pages.
  const lastFromThem = [...messages].reverse().find((m) => m.authorId !== fbUser?.uid)?.id;
  const uid = fbUser?.uid;
  useEffect(() => {
    if (!uid || !lastFromThem || !list.current) return;
    const watch = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      watch.disconnect();
      setDoc(doc(db, 'users', uid, 'reads', threadId), { at: serverTimestamp() }).catch(() => undefined);
    });
    watch.observe(list.current);
    return () => watch.disconnect();
  }, [uid, threadId, lastFromThem]);

  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  async function send() {
    const body = text.trim();
    if (!body || !fbUser || busy) return;
    setText('');
    setSendError(null);
    if (direct) {
      setBusy(true);
      try {
        await sendDirectMessage({ to: direct.to, text: body, about: direct.about ?? null });
        direct.onStarted();
      } catch (e) {
        setText(body);
        setSendError((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      await addDoc(collection(db, 'threads', threadId, 'messages'), {
        authorId: fbUser.uid,
        authorName: profile?.displayName ?? 'Player',
        text: body,
        createdAt: serverTimestamp(),
      });
    } catch {
      // A rejected write must not eat the message — restore it for retry.
      setText(body);
      setSendError("Message didn't send. Check your connection and try again.");
    }
  }

  const quick = teeAt === undefined ? [] : quickLines(teeAt).filter((q) => !messages.some((m) => m.text === q && (m.authorId === uid || !ON_THE_DAY.includes(q))));

  return (
    <div className={`flex flex-col ${tall ? 'min-h-0 flex-1' : ''}`}>
      <div ref={list} className={`${tall ? 'min-h-32 flex-1' : 'max-h-96'} overflow-y-auto py-2`}>
        {messages.length === 0 && (
          <p className="py-4 text-center text-sm text-ink-faint">
            {empty}
          </p>
        )}
        {messages.map((m, i) => {
          const mine = m.authorId === fbUser?.uid;
          const at = m.createdAt.toMillis();
          const before = messages[i - 1];
          const after = messages[i + 1];
          const newDay = !before || dayOf(before.createdAt.toMillis()) !== dayOf(at);
          const sameRun = (o: ChatMessage | undefined) =>
            !!o && !o.kind && o.authorId === m.authorId && Math.abs(o.createdAt.toMillis() - at) < 10 * 60_000;
          const first = newDay || !sameRun(before);
          return (
            <Fragment key={m.id}>
              {newDay && <p className="pb-1 pt-4 text-center text-sm font-bold">{dayOf(at)}</p>}
              {m.kind === 'update' ? (
                <p className="my-3 border-l-[3px] border-ink pl-3 text-sm">
                  {m.text} <span className="whitespace-nowrap text-ink-soft">{TIME.format(at)}</span>
                </p>
              ) : (
                <div className={`flex gap-2 ${first ? 'mt-3' : 'mt-1'} ${mine ? 'justify-end' : ''}`}>
                  {!mine && (first ? <Avatar uid={m.authorId} name={m.authorName} className="h-9 w-9 text-sm" /> : <span className="w-9 shrink-0" />)}
                  <div className="min-w-0 max-w-[80%]">
                    {!mine && first && (
                      <p className="mb-0.5 text-sm font-semibold">
                        <PlayerLink uid={m.authorId} name={m.authorName} />
                      </p>
                    )}
                    <div className={`w-fit whitespace-pre-wrap break-words border-2 border-ink px-3 py-2 ${mine ? 'ml-auto bg-ink text-white' : 'bg-white text-ink'}`}>{m.text}</div>
                    {!sameRun(after) && <p className={`mt-0.5 text-xs text-ink-soft ${mine ? 'text-right' : ''}`}>{TIME.format(at)}</p>}
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
      {locked ? (
        <p className="mt-2 border-t-2 border-ink pt-3 text-sm">{locked}</p>
      ) : (
      <>
      {quick.length > 0 && !text && (
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Quick messages">
          {quick.map((q) => (
            <button
              key={q}
              type="button"
              className="min-h-11 shrink-0 border-2 border-ink bg-white px-3 text-sm font-semibold"
              onClick={() => {
                setText(q); // they still press Send, so a slip of the thumb sends nothing
                box.current?.focus();
              }}
            >
              {q.trim()}
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <input
          ref={box}
          className="field-input"
          placeholder="Write a message"
          maxLength={2000}
          aria-label="Message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        <Button variant="primary" onClick={send} disabled={busy || !text.trim()}>
          Send
        </Button>
      </div>
      </>
      )}
      {sendError && <p className="mt-1 text-sm text-error">{sendError}</p>}
    </div>
  );
}
