/**
 * Two private questions about each person you just played with. The answers
 * only ever count toward totals, so nobody has to call anyone out in person.
 */
import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Card } from '@/components/ui';
import { ratePlayer } from '@/lib/callable';

type Fit = 'better' | 'right' | 'worse';
const FIT: Record<Fit, string> = { better: 'Better than it', right: 'About right', worse: 'Worse than it' };

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`flex-1 rounded-md border px-2 py-2 text-sm ${
        on ? 'border-tournament bg-tournament text-white' : 'border-rule-strong text-ink-soft hover:border-ink'
      }`}
    >
      {children}
    </button>
  );
}

function RateOne({ scope, id, uid, about }: { scope: 'match' | 'post'; id: string; uid: string; about: { id: string; name: string } }) {
  const [state, setState] = useState<'loading' | 'open' | 'done'>('loading');
  const [fit, setFit] = useState<Fit | null>(null);
  const [again, setAgain] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getDoc(doc(db, 'playerFeedback', `${scope}_${id}_${uid}_${about.id}`)).then(
      (s) => live && setState(s.exists() ? 'done' : 'open'),
      () => live && setState('open'),
    );
    return () => {
      live = false;
    };
  }, [scope, id, uid, about.id]);

  if (state === 'loading') return null;
  if (state === 'done') {
    return <p className="py-3 text-sm text-ink-soft">Thanks for answering about {about.name}.</p>;
  }
  return (
    <div className="space-y-3 py-3">
      <div>
        <p className="mb-1.5 text-sm text-ink">How did {about.name} play against their handicap?</p>
        <div className="flex gap-2">
          {(Object.keys(FIT) as Fit[]).map((f) => (
            <Choice key={f} on={fit === f} onClick={() => setFit(f)}>
              {FIT[f]}
            </Choice>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-sm text-ink">Would you play with them again?</p>
        <div className="flex gap-2">
          <Choice on={again === true} onClick={() => setAgain(true)}>
            Yes
          </Choice>
          <Choice on={again === false} onClick={() => setAgain(false)}>
            No
          </Choice>
        </div>
      </div>
      <Button
        className="w-full"
        disabled={busy || !fit || again === null}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await ratePlayer({ scope, id, aboutId: about.id, fit: fit!, again: again! });
            setState('done');
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Saving…' : 'Send privately'}
      </Button>
      {error && <p className="text-sm text-tournament">{error}</p>}
    </div>
  );
}

export function RatePlayers({
  scope,
  id,
  uid,
  others,
}: {
  scope: 'match' | 'post';
  id: string;
  uid: string;
  others: { id: string; name: string }[];
}) {
  if (others.length === 0) return null;
  return (
    <Card className="mt-6 p-4">
      <h2 className="text-xl">Was it a fair game?</h2>
      <p className="mt-1 text-sm text-ink-soft">
        This is private. They won't see your answer, and neither will the organizer. Only totals from everyone they've
        played are used.
      </p>
      <div className="mt-1 divide-y divide-rule">
        {others.map((o) => (
          <RateOne key={o.id} scope={scope} id={id} uid={uid} about={o} />
        ))}
      </div>
    </Card>
  );
}
