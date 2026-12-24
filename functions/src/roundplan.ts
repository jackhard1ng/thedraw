/**
 * Settling a posted round. Someone can post the game they want with the courses
 * and times that suit them, before booking anything. Once others join, anyone in
 * the group suggests a course and time, the rest say yes, and one of them books it.
 *
 * roundPlans/{postId} holds the suggestions. Only the group can read it.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireAuth, requireActive, threadLabel, postUpdate } from './shared';
import { assertOpenCourse, type Hosting } from './hosting';
import { notify } from './lib/notify';
import { teeText } from './lib/when';
import { bookedTime, checkPhoto, GIVES, giveText, saveConfirmation, USUAL_GIVE } from './lib/booking';

const MAX_EACH = 3;
const MAX_DAYS_OUT = 60;

interface Post {
  createdBy: string;
  joinedUserIds: string[];
  status: string;
  booking: string;
  hosting: Hosting | null;
  timing: { fixedTime: Timestamp | null; giveMinutes?: number | null };
  course: { placeId: string | null };
}
export interface Suggestion {
  id: string;
  by: string;
  placeId: string;
  at: Timestamp;
  /** Minutes either side that work too. */
  give?: number;
  /** Everyone it works for, the one who suggested it included. */
  okBy: string[];
}
interface Plan {
  suggestions: Suggestion[];
}

const groupOf = (p: Post) => [p.createdBy, ...p.joinedUserIds];
const postRef = (id: string) => db.doc(`roundPosts/${id}`);
const planRef = (id: string) => db.doc(`roundPlans/${id}`);

function checkOpen(p: Post | undefined, uid: string): Post {
  if (!p) throw new HttpsError('not-found', 'This round is gone.');
  if (!groupOf(p).includes(uid)) throw new HttpsError('permission-denied', 'Join the round first.');
  if (p.status !== 'open' && p.status !== 'full') throw new HttpsError('failed-precondition', 'This round is closed.');
  if (p.booking === 'booked') throw new HttpsError('failed-precondition', 'The tee time is already booked.');
  return p;
}

const courseName = async (placeId: string) =>
  ((await db.doc(`courses/${placeId}`).get()).data() as { name: string } | undefined)?.name;

const tell = (uids: string[], postId: string, title: string, body: string) =>
  Promise.all(uids.map((userId) => notify({ userId, title, body, deadlineCritical: true, link: `/post/${postId}` })));

export const suggestTeeTime = onCall<{ postId: string; placeId: string; teeTime: number; give?: number }>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await requireActive(uid);
  const { postId, placeId, teeTime } = req.data;
  const give = req.data.give ?? USUAL_GIVE;
  if (!GIVES.includes(give)) throw new HttpsError('invalid-argument', 'Say how much earlier or later works.');
  if (!postId || !placeId) throw new HttpsError('invalid-argument', 'Pick a course.');
  if (!Number.isFinite(teeTime) || teeTime <= Date.now() || teeTime > Date.now() + MAX_DAYS_OUT * 86_400_000) {
    throw new HttpsError('invalid-argument', `Pick a time in the next ${MAX_DAYS_OUT} days.`);
  }
  const post = checkOpen((await postRef(postId).get()).data() as Post | undefined, uid);
  const name = await courseName(placeId);
  if (!name) throw new HttpsError('not-found', 'We don’t have that course. Pick one from the list.');
  await assertOpenCourse(placeId, post.hosting);

  await db.runTransaction(async (tx) => {
    checkOpen((await tx.get(postRef(postId))).data() as Post | undefined, uid);
    const { suggestions = [] } = ((await tx.get(planRef(postId))).data() ?? {}) as Partial<Plan>;
    if (suggestions.some((s) => s.placeId === placeId && s.at.toMillis() === teeTime)) {
      throw new HttpsError('already-exists', 'That one is already on the list. Say it works for you.');
    }
    if (suggestions.filter((s) => s.by === uid).length >= MAX_EACH) {
      throw new HttpsError('failed-precondition', `You have ${MAX_EACH} suggestions up. Take one down first.`);
    }
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    tx.set(planRef(postId), { suggestions: [...suggestions, { id, by: uid, placeId, at: Timestamp.fromMillis(teeTime), give, okBy: [uid] }] });
  });
  await postUpdate(postId, uid, me.displayName, `${me.displayName} suggested ${name}, ${teeText(teeTime)}, give or take ${giveText(give)}.`);
  await tell(
    groupOf(post).filter((u) => u !== uid),
    postId,
    `${me.displayName} suggested a tee time`,
    `${name}, ${teeText(teeTime)}, give or take ${giveText(give)}. Say if it works, or suggest another.`,
  );
  return { ok: true };
});

/**
 * yes / no: whether it works for you. drop: take your own down.
 * settle: the host goes with it without waiting for everyone.
 */
export const answerTeeTime = onCall<{ postId: string; suggestionId: string; answer: 'yes' | 'no' | 'drop' | 'settle' }>(
  async (req) => {
    const uid = requireAuth(req.auth);
    const me = await requireActive(uid);
    const { postId, suggestionId, answer } = req.data;
    if (!postId || !['yes', 'no', 'drop', 'settle'].includes(answer)) throw new HttpsError('invalid-argument', 'Pick an answer.');
    const settled = await db.runTransaction(async (tx) => {
      const post = checkOpen((await tx.get(postRef(postId))).data() as Post | undefined, uid);
      const { suggestions = [] } = ((await tx.get(planRef(postId))).data() ?? {}) as Partial<Plan>;
      const s = suggestions.find((x) => x.id === suggestionId);
      if (!s) throw new HttpsError('not-found', 'That suggestion was taken down.');
      if (answer === 'drop') {
        if (s.by !== uid) throw new HttpsError('permission-denied', 'Only the player who suggested it can take it down.');
        tx.set(planRef(postId), { suggestions: suggestions.filter((x) => x.id !== s.id) });
        return null;
      }
      if (answer !== 'no' && s.at.toMillis() <= Date.now()) {
        throw new HttpsError('failed-precondition', 'That time has passed.');
      }
      if (answer === 'settle' && post.createdBy !== uid) {
        throw new HttpsError('permission-denied', 'Only the player who posted the round can do that.');
      }
      const others = s.okBy.filter((u) => u !== uid);
      const okBy = answer === 'no' ? others : [...others, uid];
      const group = groupOf(post);
      if (answer !== 'settle' && (group.length < 2 || !group.every((u) => okBy.includes(u)))) {
        tx.set(planRef(postId), { suggestions: suggestions.map((x) => (x.id === s.id ? { ...x, okBy } : x)) });
        return null;
      }
      // The list starts over, so if this one can't be booked they can suggest again.
      tx.set(planRef(postId), { suggestions: [] });
      tx.update(postRef(postId), {
        'timing.mode': 'fixed',
        'timing.fixedTime': s.at,
        'timing.giveMinutes': s.give ?? USUAL_GIVE,
        'course.placeId': s.placeId,
        'course.mode': 'specific',
        bookerNudgeSent: false,
      });
      return { s, group };
    });
    if (settled) {
      await relabel(postId);
      const course = await courseName(settled.s.placeId);
      const when = `${teeText(settled.s.at.toMillis())}, give or take ${giveText(settled.s.give ?? USUAL_GIVE)}`;
      await postUpdate(postId, uid, me.displayName, answer === 'settle' ? `${me.displayName} went with ${course}, ${when}.` : `Everyone agreed on ${course}, ${when}.`);
      await tell(
        settled.group.filter((u) => u !== uid),
        postId,
        answer === 'settle' ? `${me.displayName} picked the tee time` : 'You all agreed on a tee time',
        `${course}, ${when}. One of you needs to book it with the course.`,
      );
    }
    return { settled: !!settled };
  },
);

/** Whoever booked enters the tee time the course gave them, and the round is on. */
export const markRoundBooked = onCall<{ postId: string; teeTime?: number; photo?: string | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await requireActive(uid);
  const { postId, photo } = req.data;
  checkPhoto(photo);
  const { post, at } = await db.runTransaction(async (tx) => {
    const p = checkOpen((await tx.get(postRef(postId))).data() as Post | undefined, uid);
    if (!p.timing.fixedTime || !p.course.placeId) throw new HttpsError('failed-precondition', 'Agree on a course and time first.');
    const at = bookedTime(req.data.teeTime, p.timing.fixedTime.toMillis(), p.timing.giveMinutes ?? USUAL_GIVE);
    if (at <= Date.now()) throw new HttpsError('failed-precondition', 'That time has passed.');
    tx.update(postRef(postId), { booking: 'booked', bookedBy: uid, 'timing.fixedTime': Timestamp.fromMillis(at), 'timing.giveMinutes': null });
    return { post: p, at };
  });
  await postUpdate(postId, uid, me.displayName, `${me.displayName} booked ${teeText(at)}.`);
  await saveConfirmation(postId, uid, photo);
  await relabel(postId);
  await tell(
    groupOf(post).filter((u) => u !== uid),
    postId,
    `${me.displayName} booked the tee time`,
    `${await courseName(post.course.placeId!)}, ${teeText(at)}. You’re set.`,
  );
  return { ok: true };
});

/** The chat's name says where the round is, once that's known. */
async function relabel(postId: string) {
  const label = await threadLabel(postId);
  if (label) await db.doc(`threads/${postId}`).set(label, { merge: true });
}
