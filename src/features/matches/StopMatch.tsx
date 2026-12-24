/** For a match that can't be finished. It takes both sides, so nobody can walk away from one they're losing. */
import { useState } from 'react';
import { Button } from '@/components/ui';
import { stopMatch } from '@/lib/callable';
import type { Match } from '@/types/models';

export function StopMatch({ match, mySide, opponent, single, paid }: { match: Match & { id: string }; mySide: string; opponent: string; single: boolean; paid: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = match.stopAskedBy ?? null;
  const after = single
    ? paid
      ? 'The match is off and everyone gets their money back, fee included.'
      : 'The match is off and nothing goes on either record.'
    : 'You pick another day and carry on from the same hole.';

  async function run(answer?: 'yes' | 'no') {
    setBusy(true);
    setError(null);
    try {
      await stopMatch({ matchId: match.id, answer });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {!asked ? (
        <button
          type="button"
          className="min-h-11 w-full text-center text-sm underline underline-offset-4"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Ask ${opponent} to stop here?\n\nUse this for rain, dark or an injury. ${opponent} has to agree. ${after}`)) void run();
          }}
        >
          Can't finish the match?
        </button>
      ) : asked === mySide ? (
        <div className="border-[3px] border-ink bg-white p-4 text-sm">
          <p>You asked to stop. Waiting for {opponent} to agree.</p>
          <button type="button" className="min-h-11 underline underline-offset-4" disabled={busy} onClick={() => run('no')}>
            Never mind, we're still playing
          </button>
        </div>
      ) : (
        <div className="border-[3px] border-ink bg-white p-4">
          <p className="font-display text-lg font-bold">{opponent} wants to stop here</p>
          <p className="mt-1 text-sm">{after}</p>
          <div className="mt-3 flex gap-3">
            <Button className="flex-1" disabled={busy} onClick={() => run('yes')}>
              Agree to stop
            </Button>
            <Button variant="ghost" className="flex-1" disabled={busy} onClick={() => run('no')}>
              Keep playing
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}
