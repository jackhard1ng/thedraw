/**
 * Splitting a tee time one player pays for up front. The Draw doesn't move this
 * money: it keeps track of who's in, who has paid, and how to pay them back.
 */
import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Card, Field, Num } from '@/components/ui';
import { markTeeShare, setTeeCost } from '@/lib/callable';
import { formatCents } from '@/lib/money';
import { useUsers } from '@/features/tournaments/useTournaments';

type Share = 'asked' | 'agreed' | 'paid' | 'settled';
interface Tab {
  payerId: string;
  payerName: string;
  perPlayerCents: number;
  payTo: string;
  memberIds: string[];
  shares: Record<string, Share>;
}
const SHARE: Record<Share, string> = {
  asked: 'Not answered',
  agreed: 'Good for it',
  paid: 'Says they paid',
  settled: 'Received',
};

export function TeeCost({ scope, id, uid }: { scope: 'match' | 'post'; id: string; uid: string }) {
  const [tab, setTab] = useState<Tab | null | undefined>(undefined);
  const [form, setForm] = useState<{ price: string; payTo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const users = useUsers(tab?.memberIds ?? []);

  useEffect(
    () =>
      onSnapshot(
        doc(db, 'teeCosts', `${scope}_${id}`),
        (s) => setTab(s.exists() ? (s.data() as Tab) : null),
        () => setTab(null),
      ),
    [scope, id],
  );

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await job();
      setForm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (tab === undefined) return null;
  const cents = Math.round(Number(form?.price) * 100);
  const mine = tab?.shares[uid];
  const payer = tab?.payerId === uid;
  const waiting = tab ? Object.values(tab.shares).filter((s) => s === 'asked').length : 0;

  return (
    <Card className="mt-6 p-4">
      <h2 className="text-xl">Tee time cost</h2>

      {form ? (
        <div className="mt-3 space-y-4">
          <Field label="Price per player" hint="What the course charges for each spot, cart included if it comes with one.">
            <input
              className="field-input tnum"
              inputMode="decimal"
              placeholder="45"
              value={form.price}
              onChange={(e) => setForm({ ...form, price: e.target.value })}
            />
          </Field>
          <Field label="How to pay you back" hint="Only this group sees it.">
            <input
              className="field-input"
              maxLength={80}
              placeholder="Venmo, Cash App, Zelle or cash"
              value={form.payTo}
              onChange={(e) => setForm({ ...form, payTo: e.target.value })}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={busy || !(cents >= 100) || !form.payTo.trim()}
              onClick={() => run(() => setTeeCost({ scope, id, perPlayerCents: cents, payTo: form.payTo }))}
            >
              {busy ? 'Sending…' : 'Ask the group'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setForm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : !tab ? (
        <>
          <p className="mt-1 text-sm text-ink-soft">
            Does the course want everything paid up front? Post the price here first, so everyone agrees to their share
            before you book.
          </p>
          <Button variant="ghost" className="mt-3 w-full" onClick={() => setForm({ price: '', payTo: '' })}>
            I'm paying up front
          </Button>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink">
            {payer ? 'You are' : `${tab.payerName} is`} paying the course. <Num>{formatCents(tab.perPlayerCents)}</Num> each.
          </p>
          <p className="text-sm text-ink-soft">
            Pay {payer ? 'you' : 'them'} back by: {tab.payTo}
          </p>
          <div className="mt-3 divide-y divide-rule border-t border-rule">
            {Object.entries(tab.shares).map(([u, s]) => (
              <div key={u} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate text-ink">{u === uid ? 'You' : users[u]?.displayName ?? 'Player'}</span>
                {payer && s !== 'settled' && s !== 'asked' ? (
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="text-ink-soft">{SHARE[s]}</span>
                    <button
                      type="button"
                      disabled={busy}
                      className="text-tournament underline underline-offset-2"
                      onClick={() => run(() => markTeeShare({ scope, id, userId: u, share: 'settled' }))}
                    >
                      Got it
                    </button>
                  </span>
                ) : (
                  <span className={s === 'settled' ? 'font-medium text-pine' : 'text-ink-soft'}>{SHARE[s]}</span>
                )}
              </div>
            ))}
          </div>
          {payer && waiting > 0 && (
            <p className="mt-2 text-sm text-ink">
              Wait to book until everyone is good for it. {waiting} still {waiting === 1 ? "hasn't" : "haven't"} answered.
            </p>
          )}
          {mine === 'asked' && (
            <Button className="mt-3 w-full" disabled={busy} onClick={() => run(() => markTeeShare({ scope, id, userId: uid, share: 'agreed' }))}>
              I'm good for{' '}<Num>{formatCents(tab.perPlayerCents)}</Num>
            </Button>
          )}
          {mine === 'agreed' && (
            <Button className="mt-3 w-full" disabled={busy} onClick={() => run(() => markTeeShare({ scope, id, userId: uid, share: 'paid' }))}>
              I paid them back
            </Button>
          )}
          {payer && (
            <button
              type="button"
              className="mt-3 text-sm text-ink-soft underline underline-offset-2"
              onClick={() => setForm({ price: String(tab.perPlayerCents / 100), payTo: tab.payTo })}
            >
              Change the price or add new players
            </button>
          )}
        </>
      )}
      <p className="mt-3 text-xs text-ink-soft">Everyone pays for their own tee time. If one player has to pay the course up front, this keeps track of who owes them. The Draw never handles green fees. If plans change, the course's refund policy applies.</p>
      {error && <p className="mt-2 text-sm text-tournament">{error}</p>}
    </Card>
  );
}
