/**
 * Playing at a private club: the member's side when they post, the host's list
 * of people asking to play, and the guest's side when they ask.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Card, Field, Num } from '@/components/ui';
import { answerJoinRequest, askToJoin } from '@/lib/callable';
import { formatIndex } from '@/lib/handicap';
import { formatCents } from '@/lib/money';
import type { Hosting, JoinRequest } from '@/types/models';

export interface HostTerms {
  isMember: boolean;
  /** Whole dollars as typed. Blank means the host hasn't said. */
  guestFee: string;
}
export const NO_TERMS: HostTerms = { isMember: false, guestFee: '' };
const feeOk = (s: string) => s === '' || (/^\d+$/.test(s) && Number(s) <= 1000);
export const termsOk = (t: HostTerms) => t.isMember && feeOk(t.guestFee);
export const feeCents = (t: HostTerms) => (t.guestFee === '' ? null : Number(t.guestFee) * 100);

export function HostClubFields({
  courseName,
  value,
  onChange,
}: {
  courseName: string;
  value: HostTerms;
  onChange: (t: HostTerms) => void;
}) {
  return (
    <Card className="space-y-4 p-4">
      <p className="text-ink">{courseName} is private, so a member has to host.</p>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 shrink-0 accent-tournament"
          checked={value.isMember}
          onChange={(e) => onChange({ ...value, isMember: e.target.checked })}
        />
        I'm a member there, and the club lets me bring these guests.
      </label>
      <Field label="Guest fee per player, in dollars" hint="What the club charges each guest. They pay it to you or the club, not here.">
        <input
          className="field-input tnum"
          inputMode="numeric"
          placeholder="85"
          value={value.guestFee}
          onChange={(e) => onChange({ ...value, guestFee: e.target.value.trim() })}
        />
      </Field>
      {!feeOk(value.guestFee) && <p className="text-sm text-error">Enter whole dollars, up to $1,000.</p>}
      <p className="text-sm text-ink-soft">People ask to join, and you say yes or no to each one.</p>
    </Card>
  );
}

/** What a guest needs to know before asking. */
export function GuestNote({ hosting }: { hosting: Hosting }) {
  return (
    <p className="text-sm text-ink">
      Private club, hosted by a member.{' '}
      {hosting.guestFeeCents === null ? (
        'Ask the host what the club charges guests.'
      ) : hosting.guestFeeCents === 0 ? (
        'No guest fee.'
      ) : (
        <>
          The guest fee is <Num>{formatCents(hosting.guestFeeCents)}</Num>, paid to the host or the club.
        </>
      )}
    </p>
  );
}

/** This player's own ask: null when they haven't, undefined while it loads. */
export function useMyRequest(scope: JoinRequest['scope'], id: string | undefined, uid: string | undefined, on: boolean) {
  const [status, setStatus] = useState<JoinRequest['status'] | null | undefined>(undefined);
  useEffect(() => {
    if (!on || !id || !uid) return;
    return onSnapshot(
      doc(db, 'joinRequests', `${scope}_${id}_${uid}`),
      (s) => setStatus((s.data() as JoinRequest | undefined)?.status ?? null),
      () => setStatus(null),
    );
  }, [scope, id, uid, on]);
  return status;
}

export function AskToJoin({
  scope,
  id,
  status,
  disabled = false,
}: {
  scope: JoinRequest['scope'];
  id: string;
  status: JoinRequest['status'] | null | undefined;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status === 'waiting') return <p className="text-sm text-ink">You asked to join. We'll tell you when the host answers.</p>;
  if (status === 'declined') return <p className="text-sm text-ink">The host said no this time.</p>;
  return (
    <div>
      <Button
        variant="primary"
        disabled={busy || disabled || status === undefined}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await askToJoin({ scope, id });
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Asking…' : 'Ask to join'}
      </Button>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}

/** The host's side: who's asking, with a link to look at each one first. */
export function HostRequests({ scope, id, uid }: { scope: JoinRequest['scope']; id: string; uid: string }) {
  const [asks, setAsks] = useState<(JoinRequest & { id: string })[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'joinRequests'), where('hostId', '==', uid), where('targetId', '==', id), where('scope', '==', scope)),
        (s) => setAsks(s.docs.map((d) => ({ id: d.id, ...(d.data() as JoinRequest) }))),
        () => setAsks([]),
      ),
    [scope, id, uid],
  );

  async function answer(requestId: string, accept: boolean) {
    setBusy(true);
    setError(null);
    try {
      await answerJoinRequest({ requestId, accept });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const waiting = asks.filter((a) => a.status === 'waiting');
  return (
    <Card className="mt-4 p-4">
      <h2 className="text-lg">Asking to join</h2>
      {waiting.length === 0 && <p className="mt-1 text-sm text-ink-soft">Nobody right now. We'll tell you when someone asks.</p>}
      <div className="divide-y divide-rule">
        {waiting.map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-3 py-3">
            <Link to={`/players/${a.userId}`} className="min-w-0 truncate text-ink underline underline-offset-2">
              {a.userName} <Num className="text-ink-soft">({formatIndex(a.userIndex)})</Num>
            </Link>
            <span className="flex shrink-0 gap-2">
              <Button variant="ghost" className="px-3" disabled={busy} onClick={() => answer(a.id, false)}>
                No
              </Button>
              <Button variant="primary" className="px-3" disabled={busy} onClick={() => answer(a.id, true)}>
                Yes
              </Button>
            </span>
          </div>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </Card>
  );
}
