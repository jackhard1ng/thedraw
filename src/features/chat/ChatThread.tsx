/**
 * Chat thread — threads/{threadId}/messages. Append-only (firestore.rules).
 * threadId === postId for a round post. Messages are the coordination surface
 * once players have joined a round.
 */
import { useEffect, useRef, useState } from 'react';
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
import { sendDirectMessage } from '@/lib/callable';
import type { ChatMessage } from '@/types/models';

export function ChatThread({
  threadId,
  tall = false,
  direct,
  empty = 'No messages yet.',
  locked = null,
}: {
  threadId: string;
  /** Fill the screen, when the chat is the whole page. */
  tall?: boolean;
  /** Writing to one player: goes through the server, which checks blocks and limits. */
  direct?: { to: string; about?: { scope: 'post' | 'event'; id: string } | null; onStarted: () => void };
  empty?: string;
  /** Why they can't write right now. */
  locked?: string | null;
}) {
  const { fbUser, profile } = useAuth();
  const [messages, setMessages] = useState<(ChatMessage & { id: string })[]>([]);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query(
      collection(db, 'threads', threadId, 'messages'),
      orderBy('createdAt', 'asc'),
    );
    return onSnapshot(
      q,
      (snap) => {
        setMessages(snap.docs.map((d) => ({ id: d.id, ...(d.data() as ChatMessage) })));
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

  return (
    <div className="flex flex-col">
      <div ref={list} className={`${tall ? 'h-[calc(100dvh-27rem)] min-h-40' : 'max-h-80'} space-y-2 overflow-y-auto py-2`}>
        {messages.length === 0 && (
          <p className="py-4 text-center text-sm text-ink-faint">
            {empty}
          </p>
        )}
        {messages.map((m) => {
          const mine = m.authorId === fbUser?.uid;
          return (
            <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[80%] whitespace-pre-wrap break-words px-3 py-2 ${
                  mine ? 'bg-ink text-white' : 'border-2 border-ink bg-white text-ink'
                }`}
              >
                {!mine && (
                  <p className="font-semibold mb-0.5 text-sm">
                    <PlayerLink uid={m.authorId} name={m.authorName} />
                  </p>
                )}
                {m.text}
              </div>
            </div>
          );
        })}
      </div>
      {locked ? (
        <p className="mt-2 border-t-2 border-ink pt-3 text-sm">{locked}</p>
      ) : (
      <div className="mt-2 flex gap-2">
        <input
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
      )}
      {sendError && <p className="mt-1 text-sm text-error">{sendError}</p>}
    </div>
  );
}
