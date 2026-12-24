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
import { useTournament, useUsers } from '@/features/tournaments/useTournaments';
import { useAuth } from '@/context/AuthContext';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
import { teedOff, usePost, type PostWithId } from './useRoundPosts';
import { attestRound, joinRound, leaveRound, rerunPost } from '@/lib/callable';
import { useCourseName } from '@/features/courses/useCourseName';
import { HostRoundTools } from './HostRoundTools';
import { AskToJoin, GuestNote, HostRequests, useMyRequest } from '@/features/hosting/HostClub';
import { FORMAT_LABEL, prefLabel, VIBE_LABEL } from './RoundPostCard';
import type { Round, User } from '@/types/models';
import { coursesText, useCourseNames } from '@/features/courses/CourseNames';
import { Avatar } from '@/features/photos/Avatar';
import { ageNow } from '@/lib/age';
import { daysText, giveText, wantedTime } from '@/lib/roundWhen';
import { formatCents } from '@/lib/money';
import { Confirmation } from './BookIt';
import { RoundPlan } from './RoundPlan';
import { InviteGolfers } from '@/features/golfers/InviteGolfers';
import { useMyInvites } from '@/features/golfers/invites';
import { friendsIn } from './spots';
import { PlayerLink } from '@/components/PlayerLink';
import { PushNudge } from '@/features/notifications/PushNudge';
import { ChatThread } from '@/features/chat/ChatThread';
import { ReportBlockMenu } from '@/features/moderation/ReportBlockMenu';
import { Badge, Button, Card, Choice, Field, Num, Rule, Spinner } from '@/components/ui';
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
      <p className="font-semibold mb-1 text-sm text-ink">
        Group scores
      </p>
      <p className="mb-3 text-xs text-ink-faint">
        Confirm the scores you saw. Confirmed rounds help a player qualify for bigger events.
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
              <Badge tone="fresh">Confirmed</Badge>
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
                Confirm
              </Button>
            ) : (
              <Badge tone="expired">Not confirmed</Badge>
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
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}

/** Everyone in the group with their photo, handicap and age, so you know who to look for at the course. */
function Roster({ post, users, meId }: { post: PostWithId; users: Record<string, User>; meId: string }) {
  const { hostFriends } = friendsIn(post);
  return (
    <ul className="border-b-[3px] border-ink">
      {[post.createdBy, ...post.joinedUserIds].map((u) => {
        const them = users[u];
        const friends = u === post.createdBy ? hostFriends : (post.guests?.[u] ?? 0);
        const age = ageNow(them?.shownAge);
        return (
          <li key={u} className="border-t-[3px] border-ink">
            <Link to={`/players/${u}`} className="flex items-center gap-3 py-3 hover:bg-paper-raised">
              <Avatar uid={u} name={them?.displayName} fallback={them?.photoUrl} className="h-14 w-14 text-xl" />
              <span className="min-w-0">
                <span className="block font-display text-lg font-bold leading-tight underline decoration-1 underline-offset-4">
                  {u === meId ? 'You' : (them?.displayName ?? '…')}
                </span>
                <span className="text-sm text-ink-soft">
                  {[them && `Handicap ${formatIndex(them.handicap.index)}`, age && `age ${age}`, friends > 0 && `bringing ${friends === 1 ? 'a friend' : `${friends} friends`}`]
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** "Swope Memorial or Minor Park. Saturday or Sunday, morning." */
function Wanted({ post }: { post: PostWithId }) {
  const courses = useCourseNames(post.course.placeId ? [post.course.placeId] : post.course.preferredPlaceIds);
  const time = wantedTime(post.timing);
  return (
    <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt className="text-ink-soft">Where</dt>
      <dd className="font-semibold">{coursesText(courses)}</dd>
      <dt className="text-ink-soft">When</dt>
      <dd className="font-semibold">
        {daysText(post.timing.flexibleDays)}
        {time ? `, ${time}` : ', any time'}
      </dd>
    </dl>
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
  const { fbUser, profile } = useAuth();
  const nav = useNavigate();
  const { post, loading } = usePost(postId);
  const courseName = useCourseName(post?.course.placeId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bringing, setBringing] = useState<number | null>(null);
  const users = useUsers(post && fbUser ? [post.createdBy, ...post.joinedUserIds] : []);
  const invite = useMyInvites(fbUser?.uid).find((i) => i.postId === postId);
  const request = useMyRequest('post', postId, fbUser?.uid, !!post?.hosting?.hostMustApprove);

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
  const active = post.status === 'open' || post.status === 'full';
  const closed = !active || teedOff(post);
  // Mirrors joinRound in functions/src/board.ts, so nobody taps a button that refuses them.
  const outOfRange =
    post.handicapPref === 'similar' &&
    post.creatorIndex != null &&
    invite?.by !== post.createdBy &&
    profile?.handicap != null &&
    Math.abs(profile.handicap.index - post.creatorIndex) > 8;
  const open = post.slotsTotal - post.slotsFilled;
  const pairs = post.format === 'twoVTwo' || post.format === 'scramble';
  // In a 2v2 with a whole side open, most people come as a pair.
  const friends = Math.min(bringing ?? (pairs && open === 2 ? 1 : 0), open - 1);
  const unset = post.timing.mode === 'flexible' && !post.timing.fixedTime;

  async function toggleJoin() {
    if (!postId) return;
    setBusy(true);
    setError(null);
    try {
      if (isJoined) await leaveRound({ postId });
      else await joinRound({ postId, bringing: post?.hosting ? 0 : friends });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const timing =
    post.timing.mode === 'fixed'
      ? `${formatTeeTime(post.timing.fixedTime)}${post.booking !== 'booked' && post.timing.giveMinutes ? ` ± ${giveText(post.timing.giveMinutes)}` : ''}`
      : post.timing.mode === 'window'
        ? `Any time after ${formatTeeTime(post.timing.windowStart)}`
        : post.format === 'open' ? 'Looking for a round' : FORMAT_LABEL[post.format];

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav('/')} className="btn-quiet mb-4 px-0">
        ← Board
      </button>

      {invite && !isJoined && !closed && !full && (
        <p className="mb-4 bg-ink p-4 font-display text-lg font-bold text-white">
          <PlayerLink uid={invite.by} name={invite.byName} /> invited you to this round.
        </p>
      )}

      <Card className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl">{post.title || timing}</h1>
            {!unset && courseName && <p className="mt-1 font-medium text-ink">{courseName}</p>}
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

        {unset && <Wanted post={post} />}

        <div className="mt-4 flex flex-wrap gap-2">
          {!!post.wantsStakeCents && <Badge tone="tournament">{formatCents(post.wantsStakeCents)} each</Badge>}
          {post.booking === 'booked' ? (
            <Badge tone="tournament">Booked</Badge>
          ) : (
            <Badge tone="neutral">Tee time not booked yet</Badge>
          )}
          {post.vibe !== 'open' && <Badge>{VIBE_LABEL[post.vibe]}</Badge>}
          {post.handicapPref === 'similar' && post.creatorIndex != null && <Badge>{prefLabel(post.creatorIndex)}</Badge>}
          {post.format !== 'open' && <Badge>{FORMAT_LABEL[post.format]}</Badge>}
          {post.hosting?.isMemberHosted && <Badge tone="neutral">Member-hosted</Badge>}
        </div>

        {post.description && (
          <p className="mt-4 whitespace-pre-wrap text-ink-soft">{post.description}</p>
        )}

        <div className="mt-4">{post.hosting ? <GuestNote hosting={post.hosting} /> : <p className="text-sm text-ink">{TEE_TIME_NOTE}</p>}</div>

        <Rule className="my-4" />

        {!isOwner && !isJoined && !closed && !full && !outOfRange && !post.hosting && open > 1 && uid && (
          <div className="mb-5">
            <Field label={pairs ? 'Do you have a partner?' : 'Bringing anyone?'} group>
              <Choice
                options={[
                  { value: 0, label: pairs ? "I'm on my own" : 'Just me' },
                  { value: 1, label: pairs ? 'Me and my partner' : 'Me and a friend' },
                  ...(open > 2 && !pairs ? [{ value: 2, label: 'Me and two' }] : []),
                ]}
                value={friends}
                onPick={setBringing}
              />
            </Field>
          </div>
        )}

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
              disabled={full || closed}
              onClick={() => {
                rememberPage();
                nav('/join');
              }}
            >
              {closed ? 'Closed' : full ? 'Full' : post.hosting?.hostMustApprove ? 'Ask to join' : 'Join this round'}
            </Button>
          ) : closed ? (
            <Badge tone="neutral">{post.status === 'cancelled' ? 'Canceled' : post.status === 'completed' ? 'Played' : 'Teed off'}</Badge>
          ) : post.hosting?.hostMustApprove && !isJoined && !full && !outOfRange && request !== 'accepted' ? (
            <AskToJoin scope="post" id={post.id} status={request} />
          ) : (
            <Button
              variant={isJoined ? 'ghost' : 'primary'}
              disabled={busy || (!isJoined && (full || outOfRange))}
              onClick={toggleJoin}
            >
              {isJoined ? 'Leave' : full ? 'Full' : busy ? '…' : friends > 0 && !post.hosting ? `Join with ${pairs ? 'your partner' : friends === 1 ? 'a friend' : `${friends} friends`}` : 'Join this round'}
            </Button>
          )}
        </div>
        {outOfRange && !isOwner && !isJoined && !closed && (
          <p className="mt-2 text-sm text-ink-soft">
            The host wants {prefLabel(post.creatorIndex!).toLowerCase()}. Yours is{' '}
            <Num>{formatIndex(profile!.handicap.index)}</Num>.
          </p>
        )}
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
        {uid && !isOwner && !isJoined && !closed && (
          <Link to={`/messages/to/${post.createdBy}?about=post:${post.id}`} className="btn-ghost mt-3 w-full">
            Ask {post.creatorName?.split(' ')[0] ?? 'the host'} about this round
          </Link>
        )}

        {isOwner && !closed && <HostRoundTools post={post} />}
      </Card>

      {isOwner && uid && post.hosting?.hostMustApprove && !closed && !full && <HostRequests scope="post" id={post.id} uid={uid} />}

      {uid && (isJoined || isOwner) && !closed && post.booking === 'booked' && <Confirmation id={post.id} className="mt-3" />}
      {uid && (isJoined || isOwner) && !closed && <RoundPlan post={post} uid={uid} users={users} />}
      {uid && (isJoined || isOwner) && !closed && <RoundStake post={post} />}

      {/* Who's in, so anyone can look the group over before joining. */}
      <section className="mt-8">
        <h2 className="mb-3 text-2xl">Who's playing</h2>
        {uid ? (
          <Roster post={post} users={users} meId={uid} />
        ) : (
          <p className="text-sm text-ink-soft">
            {post.slotsFilled} of {post.slotsTotal} so far. Sign up to see who they are.
          </p>
        )}
      </section>

      {uid && (isJoined || isOwner) && !closed && !full && <InviteGolfers post={post} uid={uid} />}

      {uid && (isJoined || isOwner) && post.status === 'completed' && (
        <RateGroup postId={post.id} uid={uid} userIds={[post.createdBy, ...post.joinedUserIds]} />
      )}

      {uid && post.status === 'completed' && (
        <div className="mt-6 space-y-4">
          {/* THE retention tap: one good round becomes next week's round with
              the same group pre-invited. */}
          {(isOwner || (isJoined && !post.hosting)) && <RunItBack postId={post.id} />}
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
        <div className="mt-8" id="chat">
          <h2 className="mb-3 text-2xl">Group chat</h2>
          <Card className="p-4">
            <ChatThread
              threadId={post.id}
              teeAt={post.joinedUserIds.length ? (post.timing.fixedTime?.toMillis() ?? null) : undefined}
              empty={
                post.joinedUserIds.length === 0
                  ? 'This opens up when someone joins.'
                  : 'Work out anything you need: which tees, carts, strokes, where to meet.'
              }
            />
          </Card>
        </div>
      )}

      {uid && (isJoined || isOwner) && post.slotsFilled > 1 && !unset && post.status !== 'cancelled' && (
        <TeeCost scope="post" id={post.id} uid={uid} />
      )}
    </div>
  );
}

/** The stake the poster wanted: a link to the game once it's started, or the way to start it. */
function RoundStake({ post }: { post: PostWithId }) {
  const settled = post.booking === 'booked' && post.timing.mode === 'fixed' && !!post.timing.fixedTime && !!post.course.placeId;
  const game = useTournament(post.gameId ?? undefined).tournament;
  const live = post.gameId && game?.status !== 'cancelled';
  if (!live && (!post.wantsStakeCents || !post.joinedUserIds.length || !settled)) return null;
  return (
    <div className="mt-6 border-[3px] border-ink bg-white p-4">
      {live ? (
        <>
          <p className="font-display text-lg font-bold">Your game is set up</p>
          <p className="mt-1 text-sm">Enter it before entries close, two hours before the tee time.</p>
          <Link to={`/tournaments/${post.gameId}`} className="btn-primary mt-3 w-full">
            Go to the game
          </Link>
        </>
      ) : (
        <>
          <p className="font-display text-lg font-bold">Playing for {formatCents(post.wantsStakeCents!)} each?</p>
          <p className="mt-1 text-sm">
            One of you starts the game and everyone puts in their stake.
          </p>
          <Link to={`/tournaments/new-game?round=${post.id}`} className="btn-primary mt-3 w-full">
            Start the game
          </Link>
        </>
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
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}
