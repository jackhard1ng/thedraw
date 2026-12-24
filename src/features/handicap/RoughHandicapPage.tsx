/** /handicap: a rough handicap for someone without a GHIN. Open to visitors. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { Button, Spinner } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { saveRoughHandicap } from '@/lib/callable';
import { db } from '@/lib/firebase';
import { formatIndex } from '@/lib/handicap';
import type { RoughRound } from '@/lib/roughHandicap';
import { forgetLines, linesFrom, RoughHandicap, type Line } from './RoughHandicap';

export function RoughHandicapPage() {
  const { fbUser, profile } = useAuth();
  const uid = fbUser?.uid;
  const [start, setStart] = useState<Line[] | null>(uid ? null : []);
  const [index, setIndex] = useState<number | null>(null);
  const [rounds, setRounds] = useState<RoughRound[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!uid) return;
    getDoc(doc(db, 'users', uid, 'private', 'rough')).then(
      (s) => setStart(linesFrom((s.data()?.rounds as RoughRound[] | undefined) ?? [])),
      () => setStart([]),
    );
  }, [uid]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await saveRoughHandicap({ rounds });
      forgetLines();
      setSaved(r.data.index);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const verified = !!profile?.handicap.verifiedAt;
  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <h1 className="mb-2 text-3xl">Estimate your handicap</h1>
      <p className="text-sm text-ink-soft">
        Put in what you shot in your last five 18-hole rounds. Adding the course makes it closer.
      </p>
      <div className="mt-4">
        {start === null ? (
          <Spinner />
        ) : (
          <RoughHandicap
            start={start}
            onChange={(i, r) => {
              setIndex(i);
              setRounds(r);
              setSaved(null);
            }}
          />
        )}
      </div>

      <div className="mt-4 space-y-3">
        {!profile ? (
          <Link to="/join" className="btn-primary block w-full text-center">Sign up to use it</Link>
        ) : verified ? (
          <p className="text-sm text-ink-soft">You have a verified handicap, so we'll keep using that one.</p>
        ) : saved !== null ? (
          <p className="text-sm text-ink">
            Saved. Your handicap here is now {formatIndex(saved)}.{' '}
            <Link to="/tournaments" className="text-tournament underline underline-offset-2">Find a game</Link>
          </p>
        ) : (
          <>
            {profile.handicap.source !== 'self' && (
              <p className="text-sm text-ink-soft">This replaces the handicap record you added, which nobody has checked yet.</p>
            )}
            <Button className="w-full" disabled={busy || index === null} onClick={save}>
              {busy ? 'Saving…' : 'Use this as my handicap'}
            </Button>
          </>
        )}
        {error && <p className="text-sm text-error">{error}</p>}
      </div>

      <div className="mt-6 space-y-2 text-sm text-ink-soft">
        <p><strong className="font-medium text-ink">What it counts for:</strong> finding players near your level and joining games with a handicap range.</p>
        <p><strong className="font-medium text-ink">What it doesn't:</strong> strokes, in any game. It isn't verified, and other players see it marked as an estimate. Games with strokes need a verified GHIN.</p>
        <p>
          Tee ratings are from the{' '}
          <a href="https://ncrdb.usga.org" target="_blank" rel="noreferrer" className="underline underline-offset-2">USGA</a>, copied December
          2026. Some course data is from{' '}
          <a href="https://opengolfapi.org" target="_blank" rel="noreferrer" className="underline underline-offset-2">OpenGolfAPI</a>, used
          under the Open Database License.
        </p>
      </div>
    </div>
  );
}
