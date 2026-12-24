/**
 * Both ends of "bring a friend": the captain sends a link, and the friend, who
 * may have no account yet, lands on the event and accepts.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card } from '@/components/ui';
import { acceptPartnerInvite, createPartnerInvite, holdSpot } from '@/lib/callable';
import { formatTeeTime } from '@/lib/format';
import type { Tournament, Ts } from '@/types/models';
import { heldSpots } from './spots';
import { rememberPage } from '@/lib/returnTo';

export interface PartnerInviteDoc {
  id: string;
  tournamentId: string;
  captainId: string;
  captainName: string;
  partnerId: string | null;
  partnerName: string | null;
  /** Picked by name from the search, so only they can accept. */
  invitedId?: string | null;
  invitedName?: string | null;
  status: 'open' | 'accepted';
  /** The link to a spot held for a friend, not a teammate. */
  friend?: boolean;
}

/** Who held the spot this link is for, or null when it isn't that kind of link. */
export function useFriendHost(inviteId: string | null): string | null {
  const [host, setHost] = useState<string | null>(null);
  useEffect(() => {
    if (!inviteId) return;
    return onSnapshot(
      doc(db, 'partnerInvites', inviteId),
      (s) => setHost(s.data()?.friend ? (s.data()!.captainId as string) : null),
      () => setHost(null),
    );
  }, [inviteId]);
  return host;
}

/** The captain's own invites for this event, newest news first: accepted beats open. */
export function useMyInvite(uid: string | undefined, tournamentId: string | undefined, friend = false): PartnerInviteDoc | null {
  const [mine, setMine] = useState<PartnerInviteDoc | null>(null);
  useEffect(() => {
    if (!uid || !tournamentId) return;
    return onSnapshot(
      query(collection(db, 'partnerInvites'), where('captainId', '==', uid)),
      (s) => {
        const all = s.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<PartnerInviteDoc, 'id'>) }))
          .filter((i) => i.tournamentId === tournamentId && !!i.friend === friend);
        setMine(all.find((i) => i.status === 'accepted') ?? all[0] ?? null);
      },
      () => setMine(null),
    );
  }, [uid, tournamentId, friend]);
  return mine;
}

export function InviteFriend({
  tournamentId,
  eventName,
  teamName,
  free,
  invite,
  heldUntil,
}: {
  tournamentId: string;
  eventName: string;
  teamName: string;
  free: boolean;
  invite: PartnerInviteDoc | null;
  /** When the team's held spot runs out, if there is one. */
  heldUntil: Ts | null;
}) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const { data } = await createPartnerInvite({ tournamentId, teamName: teamName || undefined });
      const url = `${window.location.origin}/tournaments/${tournamentId}?invite=${data.inviteId}`;
      setLink(url);
      try {
        if (navigator.share) await navigator.share({ title: eventName, text: `Be my partner in ${eventName}`, url });
        else {
          await navigator.clipboard.writeText(url);
          setCopied(true);
        }
      } catch {
        /* closed the share sheet or copying is blocked: the link is on screen */
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-md border border-rule p-3">
      <p className="text-sm font-medium text-ink">Friend not on The Draw yet?</p>
      <p className="mt-0.5 text-sm text-ink-soft">
        Send them a link. They make a free account and they're on your team.{' '}
        {free
          ? "You're both entered as soon as they accept."
          : "We'll text you when they accept. Then you pay your half, and they pay theirs."}{' '}
        {heldUntil && <span className="font-semibold text-ink">Your team's spot is held until {formatTeeTime(heldUntil)}.</span>}
      </p>
      <Button variant="ghost" className="mt-3 w-full" disabled={busy} onClick={send}>
        {busy ? '…' : invite ? 'Send the link again' : 'Invite a friend'}
      </Button>
      {link && (
        <p className="mt-2 break-all text-xs text-ink-soft">
          {copied ? 'Copied. Paste it in a text: ' : ''}
          {link}
        </p>
      )}
      {invite?.status === 'open' && !link && <p className="mt-2 text-sm text-ink-soft">Waiting for your friend to accept.</p>}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}

export function AcceptInvite({ inviteId, tournament }: { inviteId: string; tournament: Tournament }) {
  const eventName = tournament.name;
  const { fbUser } = useAuth();
  const nav = useNavigate();
  const [invite, setInvite] = useState<PartnerInviteDoc | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onSnapshot(
        doc(db, 'partnerInvites', inviteId),
        (s) => setInvite(s.exists() ? { id: s.id, ...(s.data() as Omit<PartnerInviteDoc, 'id'>) } : null),
        () => setInvite(null),
      ),
    [inviteId],
  );

  const held = heldSpots(tournament).find((h) => h.by === invite?.captainId);
  if (invite === undefined || (invite && invite.captainId === fbUser?.uid)) return null;
  const mine = !!fbUser && invite?.partnerId === fbUser.uid;
  if (!invite || (fbUser && invite.invitedId && invite.invitedId !== fbUser.uid) || (invite.status === 'accepted' && !mine)) {
    return (
      <Card className="mt-4 p-4">
        <p className="text-sm text-ink">This invite has already been used or is no longer valid.</p>
      </Card>
    );
  }
  if (invite.friend) {
    return (
      <Card className="mt-4 border-tournament p-4">
        <h2 className="text-xl">{mine ? `You're playing with ${invite.captainName}` : `${invite.captainName} is bringing you along`}</h2>
        {!mine && (
          <p className="mt-1 text-sm text-ink-soft">
            {held ? `Your spot in ${eventName} is held until ${formatTeeTime(held.until)}.` : `The hold ran out, but you can still enter ${eventName} if there's room.`}
            {fbUser ? ' Enter below.' : ' You need a free account to play.'}
          </p>
        )}
        {!fbUser && (
          <Button
            className="mt-3 w-full"
            onClick={() => {
              rememberPage();
              nav('/join');
            }}
          >
            Sign up and take the spot
          </Button>
        )}
      </Card>
    );
  }
  return (
    <Card className="mt-4 border-tournament p-4">
      <h2 className="text-xl">
        {mine ? `You're ${invite.captainName}'s partner` : `${invite.captainName} wants you as a partner`}
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        {mine
          ? `${invite.captainName} will see that you accepted. Your team shows in the field below once it's entered.`
          : `You two against another team in ${eventName}.${fbUser ? '' : ' You need a free account to play. It takes a minute, and you come right back here.'}`}
      </p>
      {!mine && (
        <Button
          className="mt-3 w-full"
          disabled={busy}
          onClick={async () => {
            if (!fbUser) {
              rememberPage();
              nav('/join');
              return;
            }
            setBusy(true);
            setError(null);
            try {
              await acceptPartnerInvite({ inviteId });
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? '…' : fbUser ? 'Accept' : 'Sign up and accept'}
        </Button>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}

/** Once you're in: keep one more spot for a friend and send them the link to it. */
export function HoldForFriend({ tournament, uid }: { tournament: Tournament & { id: string }; uid: string }) {
  const invite = useMyInvite(uid, tournament.id, true);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mine = (tournament.holds ?? []).find((h) => h.by === uid);
  const live = heldSpots(tournament).some((h) => h.by === uid);

  async function run(job: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const send = () =>
    run(async () => {
      const { data } = await holdSpot({ tournamentId: tournament.id });
      const url = `${window.location.origin}/tournaments/${tournament.id}?invite=${data.inviteId}`;
      setLink(url);
      try {
        if (navigator.share) await navigator.share({ title: tournament.name, text: `I'm holding you a spot in ${tournament.name}`, url });
        else await navigator.clipboard.writeText(url);
      } catch {
        /* closed the share sheet or copying is blocked: the link is on screen */
      }
    });

  if (invite?.status === 'accepted') return <p className="text-sm font-semibold">{invite.partnerName} is in with you.</p>;
  if (mine && !live) return null; // one hold each
  return (
    <div className="border-[3px] border-ink bg-white p-4">
      <p className="font-display text-lg font-bold">{live ? "Your friend's spot is held" : 'Bringing a friend?'}</p>
      <p className="mt-1 text-sm">
        {live
          ? `They have until ${formatTeeTime(mine!.until)} to enter with your link.`
          : `Hold them a spot for up to two days.${tournament.startsAt ? " You'll play in the same group." : ''}`}
      </p>
      <Button className="mt-3 w-full" disabled={busy} onClick={send}>
        {busy ? '…' : live ? 'Send the link again' : 'Hold a spot and send the link'}
      </Button>
      {link && <p className="mt-2 break-all text-xs">{link}</p>}
      {live && (
        <button
          type="button"
          className="mt-1 min-h-11 text-sm underline underline-offset-4"
          disabled={busy}
          onClick={() => run(async () => void (await holdSpot({ tournamentId: tournament.id, release: true })))}
        >
          Let the spot go
        </button>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}
