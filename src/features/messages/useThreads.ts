/** Every chat you're in: other players, your rounds, matches, events and leagues. */
import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useBlockedIds } from '@/features/moderation/useBlocks';
import type { Thread, Ts } from '@/types/models';

export type ThreadRow = Thread & { id: string; unread: boolean; otherId: string | null; label: string };

export const directThreadId = (a: string, b: string) => `dm_${[a, b].sort().join('_')}`;

export function useThreads(uid: string | undefined): ThreadRow[] | null {
  const [threads, setThreads] = useState<(Thread & { id: string })[] | null>(null);
  const [reads, setReads] = useState<Record<string, number> | null>(null);
  const blocked = useBlockedIds(uid);

  useEffect(() => {
    if (!uid) return;
    const stopThreads = onSnapshot(
      query(collection(db, 'threads'), where('memberIds', 'array-contains', uid)),
      (s) => setThreads(s.docs.map((d) => ({ id: d.id, ...(d.data() as Thread) }))),
      () => setThreads([]),
    );
    const stopReads = onSnapshot(
      collection(db, 'users', uid, 'reads'),
      (s) =>
        setReads(
          Object.fromEntries(
            s.docs.map((d) => [d.id, (d.data({ serverTimestamps: 'estimate' }) as { at: Ts | null }).at?.toMillis() ?? 0]),
          ),
        ),
      () => setReads({}),
    );
    return () => {
      stopThreads();
      stopReads();
    };
  }, [uid]);

  return useMemo(() => {
    if (!threads || !reads || !uid) return null;
    return threads
      .map((t) => {
        const otherId = t.kind === 'direct' ? (t.memberIds.find((m) => m !== uid) ?? null) : null;
        return {
          ...t,
          otherId,
          label: otherId ? (t.names?.[otherId] ?? 'Player') : (t.title ?? 'Group chat'),
          unread: !!t.last && t.last.by !== uid && t.last.at.toMillis() > (reads[t.id] ?? 0),
        };
      })
      .filter((t) => !t.otherId || !blocked.has(t.otherId))
      .sort((a, b) => (b.last?.at.toMillis() ?? 0) - (a.last?.at.toMillis() ?? 0));
  }, [threads, reads, uid, blocked]);
}
