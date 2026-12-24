/** Whether this city has paid play switched on. Null while loading. */
import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';

export function usePaidOpen(marketId: string): boolean | null {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'markets', marketId),
        (snap) => setOpen(snap.data()?.paidEventsEnabled === true),
        () => setOpen(false),
      ),
    [marketId],
  );
  return open;
}
