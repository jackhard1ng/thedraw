/**
 * A single round post. Join/leave runs through a Cloud Function so slotsFilled
 * and joinedUserIds stay authoritative and blocks are enforced (§3, §5). Once a
 * player has joined they get the chat thread to coordinate.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { collection, doc, getDoc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { rememberPage } from '@/lib/returnTo';
import { TeeCost } from '@/features/payments/TeeCost';
import { RatePlayers } from '@/features/moderation/RatePlayers';
import { useUsers } from '@/features/tournaments/useTournaments';
import { useAuth } from '@/context/AuthContext';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
import { usePost } from './useRoundPosts';
import { attestRound, confirmTeeTime, joinRound, leaveRound, rerunPost } from '@/lib/callable';
import { useCourseName } from '@/features/courses/useCourseName';
import { FORMAT_LABEL, VIBE_LABEL } from './RoundPostCard';
import type { Round } from '@/types/models';
import { CourseSearch, type CoursePick } from '@/features/courses/CourseSearch';
import { PushNudge } from '@/features/notifications/PushNudge';
import { ChatThread } from '@/features/chat/ChatThread';
import { ReportBlockMenu } from '@/features/moderation/ReportBlockMenu';
import { Badge, Button, Card, Num, Rule, Spinner } from '@/components/ui';
import { formatTeeTime, relativeDays } from '@/lib/format';
import { formatIndex } from '@/lib/handicap';

/**
 * After the tee time passes, the post completes and this section runs the
 * attestation funnel (§P3): each player logs a score; a groupmate attests it.
 * Attested rounds count toward money-event eligibility.
 */
function GroupScores({
  postId,
  placeId,
  uid,
  inGroup,
}: {
  postId: string;
  placeId: string | null;
  uid: string | undefined;
  inGroup: boolean;
}) {
  const [rounds, setRounds] = useState<(Round & { id: string })[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = query(collection(db, 'rounds'), where('roundPostId', '==', postId));
    return onSnapshot(q, (snap) =>
      setRounds(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Round) }))),
    );
  }, [postId]);

  // Attesting an anonymous number is meaningless — resolve whose score it is.
  useEffect(() => {
    const missing = [...new Set(rounds.map((r) => r.userId))].filter((u) => !(u in names));
    if (missing.length === 0) return;
    missing.forEach(async (u) => {
      try {
        const snap = await getDoc(doc(db, 'users', u));
        setNames((n) => ({ ...n, [u]: (snap.data() as { displayName?: string } | undefined)?.displayName ?? 'Player' }));
      } catch {
        setNames((n) => ({ ...n, [u]: 'Player' }));
      }
    });
  }, [rounds, names]);

  const mine = rounds.find((r) => r.userId === uid);

  return (
    <Card className="p-4">
      <p className="mb-1 font-display text-sm text-ink">
        Group scores
      </p>
      <p className="mb-3 text-xs text-ink-faint">
        Attested rounds count toward money-event eligibility. Vouch for the
        scores you watched happen.
      </p>
      {rounds.length === 0 && (
        <p className="text-sm text-ink-faint">No scores logged yet.</p>
      )}
      <div className="divide-y divide-rule">
        {rounds.map((r) => (
          <div key={r.id} className="flex items-center justify-between py-2 text-sm">
            <span className="text-ink">
              <Link to={`/players/${r.userId}`} className="mr-2 text-ink underline-offset-2 hover:underline">
                {r.userId === uid ? 'You' : (names[r.userId] ?? '…')}
              </Link>
              <Num className="text-lg">{r.totalScore}</Num>
              <span className="ml-2 text-ink-faint">({r.holes} holes)</span>
            </span>
            {r.source === 'attested' ? (
              <Badge tone="fresh">Attested</Badge>
            ) : inGroup && r.userId !== uid ? (
              <Button
                variant="ghost"
                className="px-3 py-1.5 text-xs"
                onClick={async () => {
                  setError(null);
                  try {
                    await attestRound({ roundId: r.id });
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                Attest
              </Button>
            ) : (
              <Badge tone="expired">Unattested</Badge>
            )}
          </div>
        ))}
      </div>
      {inGroup && !mine && (
        <Link
          to={`/rounds/new?postId=${postId}${placeId ? `&placeId=${placeId}` : ''}`}
          className="mt-3 block"
        >
          <Button variant="primary" className="w-full">
            Log my score
          </Button>
        </Link>
      )}
      {error && <p className="mt-2 text-sm text-tournament">{error}</p>}
    </Card>
  );
}

/**
 * The booker locks in the real tee time. Flips the post to booked/fixed and
 * SMS-notifies everyone in the group — "chat says 7:40" becomes official.
 */
function ConfirmTeeTime({ postId, hasCourse }: { postId: string; hasCourse: boolean }) {
  const [openForm, setOpenForm] = useState(false);
  const [when, setWhen] = useState('');
  const [course, setCourse] = useState<CoursePick | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!openForm) {
    return (
      <Button variant="primary" className="mt-4 w-full" onClick={() => setOpenForm(true)}>
        Confirm the tee time
      </Button>
    );
  }

  async function submit() {
    const ms = new Date(when).getTime();
    if (!when || Number.isNaN(ms)) {
      setError('Pick a date and time.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await confirmTeeTime({
        postId,
        teeTime: ms,
        placeId: course?.placeId ?? null,
        courseName: course?.name ?? null,
      });
      setOpenForm(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-sm border border-rule bg-paper-sunken p-3">
      <p className="mb-2 text-sm text-ink">
        Lock it in. Everyone in the group gets a text.
      </p>
      <input
        type="datetime-local"
        value={when}
        onChange={(e) => setWhen(e.target.value)}
        className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
      />
      {!hasCourse && (
        <div className="mt-2">
          <CourseSearch onSelect={setCourse} />
          {course && <p className="mt-1 text-sm text-pine">Selected: {course.name}</p>}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button variant="primary" className="flex-1" disabled={busy} onClick={submit}>
          {busy ? '…' : 'Confirm tee time'}
        </Button>
        <Button variant="ghost" onClick={() => setOpenForm(false)}>
          Cancel
        </Button>
      </div>
      {error && <p className="mt-2 text-sm text-tournament">{error}</p>}
    </div>
  );
}

/** The group's members as tappable player cards — vetting before you commit. */
function Roster({ userIds, meId }: { userIds: string[]; meId: string | undefined }) {
  const [people, setPeople] = useState<Record<string, { name: string; index: number | null }>>({});
  useEffect(() => {
    userIds.forEach(async (u) => {
      try {
        const snap = await getDoc(doc(db, 'users', u));
        const d = snap.data() as { displayName?: string; handicap?: { index: number } } | undefined;
        setPeople((p) => ({ ...p, [u]: { name: d?.displayName ?? 'Player', index: d?.handicap?.index ?? null } }));
      } catch {
        setPeople((p) => ({ ...p, [u]: { name: 'Player', index: null } }));
      }
    });
  }, [userIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="divide-y divide-rule">
      {userIds.map((u) => (
        <Link key={u} to={`/players/${u}`} className="flex items-center justify-between py-2 text-sm">
          <span className="text-ink">
            {u === meId ? 'You' : people[u]?.name ?? '…'}
          </span>
          {people[u]?.index != null && (
            <Num className="text-ink-faint">{formatIndex(people[u].index!)}</Num>
          )}
        </Link>
      ))}
    </div>
  );
}

function RateGroup({ postId, uid, userIds }: { postId: string; uid: string; userIds: string[] }) {
  const users = useUsers(userIds);
  return (
    <RatePlayers
      scope="post"
      id={postId}
      uid={uid}
      others={userIds.filter((u) => u !== uid).map((u) => ({ id: u, name: users[u]?.displayName ?? 'this player' }))}
    />
  );
}

export function PostDetailPage() {
  const { postId } = useParams();
  const { fbUser } = useAuth();
  const nav = useNavigate();
  const { post, loading } = usePost(postId);
  const courseName = useCourseName(post?.course.placeId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) return <Spinner />;
  if (!post) {
    return (
      <div className="mx-auto max-w-sheet px-4 py-10 text-center text-ink-soft">
        <p>This round is no longer on the board.</p>
        <Button variant="ghost" className="mt-4" onClick={() => nav('/')}>
          Back to the board
        </Button>
      </div>
    );
  }

  const uid = fbUser?.uid;
  const isOwner = post.createdBy === uid;
  const isJoined = !!uid && post.joinedUserIds.includes(uid);
  const full = post.slotsFilled >= post.slotsTotal;
  const guests = post.slotsFilled - post.joinedUserIds.length - 1;

  async function toggleJoin() {
    if (!postId) return;
    setBusy(true);
    setError(null);
    try {
      if (isJoined) await leaveRound({ postId });
      else await joinRound({ postId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const timing =
    post.timing.mode === 'fixed'
      ? formatTeeTime(post.timing.fixedTime)
      : post.timing.mode === 'window'
        ? `From ${formatTeeTime(post.timing.windowStart)}`
        : `Flexible · ${post.timing.flexibleDays?.join(', ') ?? ''}`;

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav('/')} className="btn-quiet mb-4 px-0">
        ← Board
      </button>

      <Card className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl">{post.title || timing}</h1>
            {courseName && <p className="mt-1 font-medium text-ink">{courseName}</p>}
            {post.title && <p className="mt-1 text-ink-soft">{timing}</p>}
            {post.creatorName && (
              <p className="mt-1 text-sm text-ink-soft">
                Posted by{' '}
                <Link
                  to={`/players/${post.createdBy}`}
                  className="text-tournament underline underline-offset-2"
                >
                  {post.creatorName}
                </Link>
                {post.creatorIndex != null && (
                  <Num className="ml-1 text-ink-faint">({formatIndex(post.creatorIndex)})</Num>
                )}
              </p>
            )}
          </div>
          {uid && !isOwner && (
            <ReportBlockMenu
              targetType="post"
              targetId={post.id}
              subjectUserId={post.createdBy}
            />
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {post.booking === 'booked' ? (
            <Badge tone="tournament">Booked</Badge>
          ) : (
            <Badge tone="neutral">Needs booking</Badge>
          )}
          {post.vibe !== 'open' && <Badge>{VIBE_LABEL[post.vibe]}</Badge>}
          {post.stakes === 'money' && <Badge tone="neutral">Stakes welcome</Badge>}
          {post.format !== 'open' && <Badge>{FORMAT_LABEL[post.format]}</Badge>}
          {post.hosting?.isMemberHosted && <Badge tone="neutral">Member-hosted</Badge>}
        </div>

        {post.description && (
          <p className="mt-4 whitespace-pre-wrap text-ink-soft">{post.description}</p>
        )}

        {post.stakes === 'money' && (
          <p className="mt-4 rounded-sm border border-rule bg-paper-sunken p-3 text-xs text-ink-soft">
            This game has player-arranged stakes, settled between
            the players. The Draw never touches the money. Want it guaranteed?{' '}
            <Link to="/tournaments/new-game" className="text-tournament underline underline-offset-2">
              Make it an official match
            </Link>
            . Each stake is held on the player's card, charged once the match is set, and the winner is paid automatically.
          </p>
        )}

        <p className="mt-4 text-sm text-ink">{TEE_TIME_NOTE}</p>

        <Rule className="my-4" />

        <div className="flex items-center justify-between">
          <div className="text-sm text-ink-soft">
            <Num className="text-lg text-ink">{post.slotsFilled}</Num>
            <span className="text-ink-faint"> / </span>
            <Num className="text-lg text-ink">{post.slotsTotal}</Num> filled
            <p className="text-xs text-ink-faint">Posted {relativeDays(post.createdAt)}</p>
          </div>
          {isOwner ? (
            <Badge tone="neutral">Your post</Badge>
          ) : !uid ? (
            <Button
              variant="primary"
              disabled={full}
              onClick={() => {
                rememberPage();
                nav('/join');
              }}
            >
              {full ? 'Full' : 'Join this round'}
            </Button>
          ) : (
            <Button
              variant={isJoined ? 'ghost' : 'primary'}
              disabled={busy || (!isJoined && full)}
              onClick={toggleJoin}
            >
              {isJoined ? 'Leave' : full ? 'Full' : busy ? '…' : 'Join this round'}
            </Button>
          )}
        </div>
        {error && <p className="mt-2 text-sm text-tournament">{error}</p>}

        {isOwner &&
          post.booking === 'needsBooking' &&
          (post.status === 'open' || post.status === 'full') && (
            <ConfirmTeeTime postId={post.id} hasCourse={!!post.course.placeId} />
          )}
      </Card>

      {/* Who's in — so a shy or cautious player can VET the group before
          committing (and reach each person's profile / report menu). */}
      {post.slotsFilled > 1 && (
        <div className="mt-4">
          <p className="mb-1 font-display text-sm text-ink-soft">
            In this group
          </p>
          {uid ? (
            <>
              <Roster userIds={[post.createdBy, ...post.joinedUserIds]} meId={uid} />
              {guests > 0 && (
                <p className="mt-1 text-sm text-ink-soft">
                  Plus {guests} {guests === 1 ? 'friend' : 'friends'} of {post.creatorName ?? 'the host'}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-soft">
              {post.slotsFilled} players so far. Sign up to see who they are.
            </p>
          )}
        </div>
      )}

      {uid && (isJoined || isOwner) && post.slotsFilled > 1 && post.status !== 'cancelled' && (
        <TeeCost scope="post" id={post.id} uid={uid} />
      )}

      {uid && (isJoined || isOwner) && post.status === 'completed' && (
        <RateGroup postId={post.id} uid={uid} userIds={[post.createdBy, ...post.joinedUserIds]} />
      )}

      {uid && post.status === 'completed' && (
        <div className="mt-6 space-y-4">
          {/* THE retention tap: one good round becomes next week's round with
              the same group pre-invited. */}
          {(isJoined || isOwner) && <RunItBack postId={post.id} />}
          <GroupScores
            postId={post.id}
            placeId={post.course.placeId}
            uid={uid}
            inGroup={isJoined || isOwner}
          />
        </div>
      )}

      {isJoined && post.status !== 'completed' && (
        <PushNudge context="Turn on notifications for tee-time confirmations and group chat." />
      )}

      {/* Chat lives as long as the group does — a good round's thread is where
          "same time next week?" happens, so completion must not kill it. */}
      {(isJoined || isOwner) && post.status !== 'cancelled' && (
        <div className="mt-6">
          <h2 className="mb-2 text-lg">
            {post.status === 'completed' ? 'Group chat' : 'Coordinate'}
          </h2>
          <Card className="p-4">
            <ChatThread threadId={post.id} />
          </Card>
        </div>
      )}
    </div>
  );
}

/** One tap re-creates this post one week out with the same group invited. */
function RunItBack({ postId }: { postId: string }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="border-tournament/30 p-4">
      <p className="text-sm text-ink">Good group?</p>
      <p className="mt-1 text-xs text-ink-faint">
        One tap posts the same round for next week. Everyone here is invited
        automatically and gets a text.
      </p>
      <Button
        variant="primary"
        className="mt-3 w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const res = await rerunPost({ postId });
            nav(`/post/${res.data.postId}`);
          } catch (e) {
            setError((e as Error).message);
            setBusy(false);
          }
        }}
      >
        {busy ? '…' : 'Run it back next week'}
      </Button>
      {error && <p className="mt-2 text-sm text-tournament">{error}</p>}
    </Card>
  );
}
