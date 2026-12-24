/** The golfers you know here: people you've played with, have a game coming up with, or follow. */
import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useBlockedIds } from '@/features/moderation/useBlocks';
import { useThreads } from '@/features/messages/useThreads';
import type { PlayerResult, RoundPost, Ts } from '@/types/models';

export interface Golfer {
  uid: string;
  /** Finished rounds and matches together. */
  times: number;
  last: number | null;
  /** The course of the last round you played together, if we know it. */
  lastCourse: string | null;
  /** In a round or match chat with you right now, or before. */
  shared: boolean;
  iFollow: boolean;
  followsMe: boolean;
}

interface Meeting {
  ids: string[];
  at: number;
  course: string | null;
}

export function useGolfers(uid: string | undefined): Golfer[] | null {
  const threads = useThreads(uid);
  const blocked = useBlockedIds(uid);
  const [posted, setPosted] = useState<Meeting[] | null>(null);
  const [joined, setJoined] = useState<Meeting[] | null>(null);
  const [matches, setMatches] = useState<Meeting[] | null>(null);
  const [following, setFollowing] = useState<string[] | null>(null);
  const [followers, setFollowers] = useState<string[] | null>(null);

  useEffect(() => {
    if (!uid) return;
    const rounds = collection(db, 'roundPosts');
    const played = (docs: { data: () => unknown }[]) =>
      docs
        .map((d) => d.data() as RoundPost)
        .filter((p) => p.status === 'completed')
        .map((p) => ({ ids: [p.createdBy, ...p.joinedUserIds], at: (p.timing.fixedTime ?? p.createdAt).toMillis(), course: p.course.placeId }));
    const stops = [
      onSnapshot(query(rounds, where('createdBy', '==', uid)), (s) => setPosted(played(s.docs)), () => setPosted([])),
      onSnapshot(query(rounds, where('joinedUserIds', 'array-contains', uid)), (s) => setJoined(played(s.docs)), () => setJoined([])),
      onSnapshot(
        query(collection(db, 'playerResults'), where('userId', '==', uid)),
        (s) =>
          setMatches(
            s.docs
              .map((d) => d.data() as PlayerResult)
              .filter((r) => r.kind === 'match')
              .map((r) => ({ ids: r.opponentUserIds, at: (r.playedAt as Ts).toMillis(), course: null })),
          ),
        () => setMatches([]),
      ),
      onSnapshot(
        query(collection(db, 'follows'), where('followerId', '==', uid)),
        (s) => setFollowing(s.docs.map((d) => (d.data() as { targetId: string }).targetId)),
        () => setFollowing([]),
      ),
      onSnapshot(
        query(collection(db, 'follows'), where('targetId', '==', uid)),
        (s) => setFollowers(s.docs.map((d) => (d.data() as { followerId: string }).followerId)),
        () => setFollowers([]),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, [uid]);

  return useMemo(() => {
    if (!uid || !threads || !posted || !joined || !matches || !following || !followers) return null;
    const all = new Map<string, Golfer>();
    const of = (id: string) => {
      let g = all.get(id);
      if (!g) all.set(id, (g = { uid: id, times: 0, last: null, lastCourse: null, shared: false, iFollow: false, followsMe: false }));
      return g;
    };
    for (const m of [...posted, ...joined, ...matches]) {
      for (const id of new Set(m.ids)) {
        const g = of(id);
        g.times += 1;
        if (!g.last || m.at > g.last) {
          g.last = m.at;
          g.lastCourse = m.course;
        }
      }
    }
    // An event's chat can hold a hundred strangers, so only the small ones count.
    for (const t of threads) if (t.kind === 'round' || t.kind === 'match') t.memberIds.forEach((id) => (of(id).shared = true));
    following.forEach((id) => (of(id).iFollow = true));
    followers.forEach((id) => (of(id).followsMe = true));
    return [...all.values()]
      .filter((g) => g.uid !== uid && !blocked.has(g.uid))
      .sort((a, b) => b.times - a.times || (b.last ?? 0) - (a.last ?? 0));
  }, [uid, threads, posted, joined, matches, following, followers, blocked]);
}

/** The same rule the server has: a game you've shared, or they follow you. */
export const canInvite = (g: Golfer) => g.times > 0 || g.shared || g.followsMe;
