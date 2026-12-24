/** Player photos: one small square picture each, read once per visit. */
import { useEffect, useState } from 'react';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';

const MAX_CHARS = 60_000; // matches firestore.rules
const cache = new Map<string, Promise<string | null>>();
const watchers = new Set<(uid: string, data: string | null) => void>();

function load(uid: string): Promise<string | null> {
  let hit = cache.get(uid);
  if (!hit) {
    hit = getDoc(doc(db, 'photos', uid))
      .then((s) => (s.data()?.data as string | undefined) ?? null)
      .catch(() => {
        cache.delete(uid); // let a later render retry
        return null;
      });
    cache.set(uid, hit);
  }
  return hit;
}

function changed(uid: string, data: string | null) {
  cache.set(uid, Promise.resolve(data));
  watchers.forEach((tell) => tell(uid, data));
}

export function usePhoto(uid: string | undefined): string | null {
  const [data, setData] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    if (!uid) return;
    let live = true;
    load(uid).then((d) => live && setData(d));
    const watch = (id: string, d: string | null) => id === uid && setData(d);
    watchers.add(watch);
    return () => {
      live = false;
      watchers.delete(watch);
    };
  }, [uid]);
  return data;
}

/** Cuts the middle square out of a picture and shrinks it until it's small enough to keep. */
export async function squarePhoto(file: File): Promise<string> {
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error("That file didn't open as a picture. Try a JPEG or PNG.");
  }
  const side = Math.min(picture.width, picture.height);
  for (const [px, quality] of [[320, 0.85], [320, 0.7], [240, 0.7], [160, 0.6]]) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; // behind a see-through PNG
    ctx.fillRect(0, 0, px, px);
    // A little above the middle, where a face usually is in a tall photo.
    const top = (picture.height - side) * 0.35;
    ctx.drawImage(picture, (picture.width - side) / 2, top, side, side, 0, 0, px, px);
    const data = canvas.toDataURL('image/jpeg', quality);
    if (data.length <= MAX_CHARS) return data;
  }
  throw new Error("That picture couldn't be made small enough. Try another one.");
}

export async function savePhoto(uid: string, data: string) {
  await setDoc(doc(db, 'photos', uid), { data, at: serverTimestamp() });
  changed(uid, data);
}

export async function removePhoto(uid: string) {
  await deleteDoc(doc(db, 'photos', uid));
  changed(uid, null);
}
