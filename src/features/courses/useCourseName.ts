/** Course name for a place id. Names rarely change, so each is read once per visit. */
import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';

/** "Swope Memorial Golf Course" to "Swope Memorial", where the full name is too long. */
export const shortCourse = (name: string) => name.replace(/ (Municipal )?Golf (Course|Club)$/, '') || name;

const cache = new Map<string, Promise<string | null>>();

export function loadCourseName(placeId: string): Promise<string | null> {
  let hit = cache.get(placeId);
  if (!hit) {
    hit = getDoc(doc(db, 'courses', placeId))
      .then((s) => (s.data()?.name as string | undefined) ?? null)
      .catch(() => {
        cache.delete(placeId); // let a later render retry
        return null;
      });
    cache.set(placeId, hit);
  }
  return hit;
}

export function useCourseName(placeId: string | null | undefined): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setName(null);
    if (placeId) loadCourseName(placeId).then((n) => live && setName(n));
    return () => {
      live = false;
    };
  }, [placeId]);
  return name;
}
