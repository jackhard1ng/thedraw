/**
 * One player asking another about a round or event, before joining it. This
 * isn't open messaging: a conversation starts from something the other player
 * posted, or between two people who already share a game. A first message waits
 * for an answer before a second can go out, a block stops it both ways, and
 * nobody can start more than ten a day.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db, Timestamp, requireAuth, requireActive, getUser, threadLabel } from './shared';

const MAX_CHARS = 2000;
const NEW_PER_DAY = 10;

export const directThreadId = (a: string, b: string) => `dm_${[a, b].sort().join('_')}`;

interface DirectThread {
  memberIds: string[];
  startedBy: string;
  answered: boolean;
}

/** Do these two already share a round, match, event or league? */
export async function sharesAGame(a: string, b: string): Promise<boolean> {
  const mine = await db.collection('threads').where('memberIds', 'array-contains', a).get();
  return mine.docs.some((d) => {
    const t = d.data() as { memberIds: string[]; kind?: string };
    return t.kind !== 'direct' && t.memberIds.includes(b);
  });
}

interface About {
  scope: 'post' | 'event';
  id: string;
}

/** The round or event being asked about, if it really is theirs. */
async function aboutTheirs(about: About | null | undefined, to: string): Promise<{ title: string; link: string } | null> {
  if (!about?.id || String(about.id).includes('/') || !['post', 'event'].includes(about.scope)) return null;
  const host = (await db.doc(`${about.scope === 'post' ? 'roundPosts' : 'tournaments'}/${about.id}`).get()).data()?.createdBy;
  if (host !== to) return null;
  const label = await threadLabel(about.id);
  return label && { title: label.title, link: label.link };
}

export const sendDirectMessage = onCall<{ to: string; text: string; about?: About | null }>(async (req) => {
  const uid = requireAuth(req.auth);
  const me = await requireActive(uid);
  const to = String(req.data.to ?? '');
  const text = String(req.data.text ?? '').trim();
  if (!to || to === uid || to.includes('/')) throw new HttpsError('invalid-argument', 'Pick a player to message.');
  if (!text || text.length > MAX_CHARS) throw new HttpsError('invalid-argument', `Write a message of up to ${MAX_CHARS} characters.`);

  const them = (await getUser(to)) as { displayName: string; status: string; messagesFrom?: string };
  const [iBlocked, theyBlocked] = await Promise.all([db.doc(`blocks/${uid}_${to}`).get(), db.doc(`blocks/${to}_${uid}`).get()]);
  if (iBlocked.exists) throw new HttpsError('failed-precondition', 'You blocked this player. Unblock them on the Me page to message them.');
  // The same words whatever the reason, so a block stays private.
  const closed = new HttpsError('failed-precondition', `${them.displayName} isn’t taking messages.`);
  if (theyBlocked.exists || them.status === 'banned') throw closed;

  const ref = db.doc(`threads/${directThreadId(uid, to)}`);
  const about = await aboutTheirs(req.data.about, to);
  if (!(await ref.get()).exists) {
    const together = await sharesAGame(uid, to);
    if (!together && !about) {
      throw new HttpsError('failed-precondition', `You can write to ${them.displayName} once you share a round, or from a round they posted.`);
    }
    if (them.messagesFrom === 'played' && !together) throw closed;
    const dayAgo = Date.now() - 86_400_000;
    const started = await db.collection('threads').where('startedBy', '==', uid).get();
    if (started.docs.filter((d) => (d.data().createdAt as Timestamp).toMillis() > dayAgo).length >= NEW_PER_DAY) {
      throw new HttpsError('resource-exhausted', `You can start ${NEW_PER_DAY} new conversations a day. Try again tomorrow.`);
    }
  }

  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as DirectThread | undefined;
    if (cur && !cur.answered && cur.startedBy === uid) {
      throw new HttpsError('failed-precondition', `You can send more once ${them.displayName} answers.`);
    }
    const now = Timestamp.now();
    if (!cur) {
      tx.set(ref, {
        kind: 'direct',
        memberIds: [uid, to],
        names: { [uid]: me.displayName, [to]: them.displayName },
        startedBy: uid,
        ...(about ? { about } : {}),
        answered: false,
        createdAt: now,
      });
    } else {
      tx.update(ref, { answered: true, ...(about ? { about } : {}) });
    }
    tx.set(ref.collection('messages').doc(), { authorId: uid, authorName: me.displayName, text, createdAt: now });
  });
  return { ok: true };
});
