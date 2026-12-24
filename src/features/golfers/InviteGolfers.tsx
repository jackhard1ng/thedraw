/** On a round with open spots: ask golfers you know to fill them. */
import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button } from '@/components/ui';
import { inviteToRound } from '@/lib/callable';
import { useUsers } from '@/features/tournaments/useTournaments';
import type { PostWithId } from '@/features/board/useRoundPosts';
import type { RoundInvite } from '@/types/models';
import { canInvite, useGolfers } from './useGolfers';
import { GolferRow } from './GolferRow';

const AT_FIRST = 4;

export function InviteGolfers({ post, uid }: { post: PostWithId; uid: string }) {
  const golfers = useGolfers(uid);
  const [asked, setAsked] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only your own invitations: who else was asked is in the chat.
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'roundInvites'), where('by', '==', uid), where('postId', '==', post.id)),
        (s) => setAsked(new Set(s.docs.map((d) => (d.data() as RoundInvite).to))),
        () => setAsked(new Set()),
      ),
    [uid, post.id],
  );
  const inIt = [post.createdBy, ...post.joinedUserIds];
  const list = (golfers ?? []).filter((g) => canInvite(g) && !inIt.includes(g.uid));
  const shown = all ? list : list.slice(0, AT_FIRST);
  const users = useUsers(shown.map((g) => g.uid));
  if (list.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="text-2xl">Invite golfers you know</h2>
      <p className="mb-3 mt-1 text-sm text-ink-soft">They get a notice and can join if it suits them. The first to join gets the spot.</p>
      <ul className="border-y-[3px] border-ink">
        {shown.map((g) => (
          <GolferRow key={g.uid} g={g} user={users[g.uid]}>
            {asked.has(g.uid) ? (
              <span className="shrink-0 px-3 text-sm font-bold">Invited</span>
            ) : (
              <Button
                variant="ghost"
                className="shrink-0 px-3"
                disabled={busy !== null}
                aria-label={`Invite ${users[g.uid]?.displayName ?? 'this player'}`}
                onClick={async () => {
                  setBusy(g.uid);
                  setError(null);
                  try {
                    const r = await inviteToRound({ postId: post.id, userIds: [g.uid] });
                    if (!r.data.invited) setError(`${users[g.uid]?.displayName ?? 'They'} can't be invited to this one. Someone may have asked them already.`);
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                Invite
              </Button>
            )}
          </GolferRow>
        ))}
      </ul>
      {list.length > shown.length && (
        <button className="btn-quiet px-0 underline underline-offset-4" onClick={() => setAll(true)}>
          Show all {list.length}
        </button>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </section>
  );
}
