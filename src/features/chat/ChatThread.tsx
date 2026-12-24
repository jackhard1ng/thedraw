/**
 * Chat thread — threads/{threadId}/messages. Append-only (firestore.rules).
 * threadId === postId for a round post. Messages are the coordination surface
 * once players have joined a round.
 */
import { useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui';
import type { ChatMessage } from '@/types/models';

export function ChatThread({ threadId }: { threadId: string }) {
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

  const [sendError, setSendError] = useState<string | null>(null);

  async function send() {
    const body = text.trim();
    if (!body || !fbUser) return;
    setText('');
    setSendError(null);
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
      <div ref={list} className="max-h-80 space-y-2 overflow-y-auto py-2">
        {messages.length === 0 && (
          <p className="py-4 text-center text-sm text-ink-faint">
            No messages yet.
          </p>
        )}
        {messages.map((m) => {
          const mine = m.authorId === fbUser?.uid;
          return (
            <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[80%] rounded-sm px-3 py-2 text-sm ${
                  mine ? 'bg-ink text-paper' : 'bg-paper-sunken text-ink'
                }`}
              >
                {!mine && (
                  <p className="font-semibold mb-0.5 text-sm text-ink-faint">
                    {m.authorName}
                  </p>
                )}
                {m.text}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex gap-2">
        <input
          className="field-input"
          placeholder="Message…"
          aria-label="Message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        <Button variant="primary" onClick={send} disabled={!text.trim()}>
          Send
        </Button>
      </div>
      {sendError && <p className="mt-1 text-xs text-error">{sendError}</p>}
    </div>
  );
}
