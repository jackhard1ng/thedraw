/** Rounds other golfers asked you into. */
import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { RoundInvite } from '@/types/models';

export function useMyInvites(uid: string | undefined): RoundInvite[] {
  const [invites, setInvites] = useState<RoundInvite[]>([]);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      query(collection(db, 'roundInvites'), where('to', '==', uid)),
      (s) => setInvites(s.docs.map((d) => d.data() as RoundInvite)),
      () => setInvites([]),
    );
  }, [uid]);
  return invites;
}

export const dropInvite = (i: RoundInvite) => deleteDoc(doc(db, 'roundInvites', `${i.postId}_${i.to}`));
