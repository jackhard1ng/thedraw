/**
 * The exact tee time the course gave. Players agree on a time give or take a
 * bit, because courses hand out times like 9:07. Whoever books enters the real
 * one, and it has to land in the range everyone said yes to.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp } from '../shared';
import { teeText } from './when';

const PHOTO_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const MAX_PHOTO_CHARS = 900_000;

/** Minutes either side someone can offer. */
export const GIVES = [15, 30, 60, 120];
/** For times agreed without saying how much give there was, and set tournament times. */
export const USUAL_GIVE = 60;

export const giveText = (minutes: number) => (minutes < 60 ? `${minutes} min` : minutes === 60 ? '1 hour' : `${minutes / 60} hours`);

/** The booked time, checked against what was agreed. The agreed time itself when none is given. */
export function bookedTime(exact: number | null | undefined, agreed: number, give: number): number {
  if (exact === null || exact === undefined) return agreed;
  if (!Number.isFinite(exact) || exact <= Date.now()) throw new HttpsError('invalid-argument', 'That time has already passed.');
  if (Math.abs(exact - agreed) > give * 60_000) {
    throw new HttpsError('failed-precondition', `You agreed on ${teeText(agreed)}, give or take ${giveText(give)}. Check with the others first.`);
  }
  return exact;
}

export function checkPhoto(photo: string | null | undefined) {
  if (photo && (typeof photo !== 'string' || photo.length > MAX_PHOTO_CHARS || !PHOTO_RE.test(photo))) {
    throw new HttpsError('invalid-argument', 'That picture didn’t work. Try another one.');
  }
}

/** The confirmation screenshot, which only the people in the chat can open. Replaces or clears the last one. */
export async function saveConfirmation(threadId: string, by: string, photo: string | null | undefined) {
  const ref = db.doc(`bookingPhotos/${threadId}`);
  if (photo) await ref.set({ by, photo, at: Timestamp.now() });
  else await ref.delete();
}
