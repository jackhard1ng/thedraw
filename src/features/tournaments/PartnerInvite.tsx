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
import { acceptPartnerInvite, createPartnerInvite } from '@/lib/callable';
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
}

/** The captain's own invites for this event, newest news first: accepted beats open. */
export function useMyInvite(uid: string | undefined, tournamentId: string | undefined): PartnerInviteDoc | null {
  const [mine, setMine] = useState<PartnerInviteDoc | null>(null);
  useEffect(() => {
    if (!uid || !tournamentId) return;
    return onSnapshot(
      query(collection(db, 'partnerInvites'), where('captainId', '==', uid)),
      (s) => {
        const all = s.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<PartnerInviteDoc, 'id'>) }))
          .filter((i) => i.tournamentId === tournamentId);
        setMine(all.find((i) => i.status === 'accepted') ?? all[0] ?? null);
      },
      () => setMine(null),
    );
  }, [uid, tournamentId]);
  return mine;
}

export function InviteFriend({
  tournamentId,
  eventName,
  teamName,
  free,
  invite,
}: {
  tournamentId: string;
  eventName: string;
  teamName: string;
  free: boolean;
  invite: PartnerInviteDoc | null;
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
        Your spot isn't held until then.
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

export function AcceptInvite({ inviteId, eventName }: { inviteId: string; eventName: string }) {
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

  if (invite === undefined || (invite && invite.captainId === fbUser?.uid)) return null;
  const mine = !!fbUser && invite?.partnerId === fbUser.uid;
  if (!invite || (fbUser && invite.invitedId && invite.invitedId !== fbUser.uid) || (invite.status === 'accepted' && !mine)) {
    return (
      <Card className="mt-4 p-4">
        <p className="text-sm text-ink">This invite has already been used or is no longer valid.</p>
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
