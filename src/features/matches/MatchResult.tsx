/**
 * Reporting and confirming a result. Who reports decides how long it takes:
 * the loser settles it on the spot, a win typed in needs a photo of the card
 * and gives the other side 24 hours, and silence makes it final.
 */
import { useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Choice, Field } from '@/components/ui';
import { confirmResult, disputeResult, submitResult } from '@/lib/callable';
import { formatTeeTime } from '@/lib/format';
import { shrinkPhoto } from '@/lib/photo';
import type { Ts } from '@/types/models';

/** Every score a match can finish on, smallest win first. */
function marginOptions(holes: number): { value: string; label: string }[] {
  const out = [
    { value: '1 up', label: '1 up' },
    { value: '2 up', label: '2 up' },
  ];
  for (let left = 1; left < holes; left++) {
    for (const lead of [left + 1, left + 2]) {
      if (lead <= holes - left) out.push({ value: `${lead}&${left}`, label: `${lead}&${left}` });
    }
  }
  for (let h = holes + 1; h <= holes + 9; h++) out.push({ value: `1 up (${h})`, label: `Extra holes, won on hole ${h}` });
  return out;
}

export function ResultForm({
  matchId,
  myEntryId,
  oppEntryId,
  oppName,
  team,
  holes,
  paid,
  onError,
}: {
  matchId: string;
  myEntryId: string;
  oppEntryId: string;
  oppName: string;
  team: boolean;
  holes: number;
  paid: boolean;
  onError: (m: string | null) => void;
}) {
  const [who, setWho] = useState<'me' | 'opp' | null>(null);
  const [margin, setMargin] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    onError(null);
    try {
      setPhoto(await shrinkPhoto(file));
    } catch {
      onError('That photo didn’t work. Try taking it again.');
    }
  }

  async function submit() {
    if (!who || !margin) return;
    setBusy(true);
    onError(null);
    try {
      await submitResult({ matchId, winnerEntryId: who === 'me' ? myEntryId : oppEntryId, margin, photo });
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Field label="Who won?" group>
        <Choice
          options={[
            { value: 'me', label: team ? 'We won' : 'I won' },
            { value: 'opp', label: <span className="truncate">{oppName} won</span> },
          ]}
          value={who}
          onPick={setWho}
        />
      </Field>
      {who && (
        <Field label="Final score">
          <select className="field-input" value={margin} onChange={(e) => setMargin(e.target.value)}>
            <option value="">Pick the score</option>
            {marginOptions(holes).map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {who === 'me' && (
        <Field label="Photo of the scorecard" hint={`${oppName} and the organizer can see it. Nobody else can.`}>
          <input
            type="file"
            accept="image/*"
            className="font-semibold block w-full text-sm text-ink-soft file:mr-3 file:rounded-md file:border file:border-solid file:border-rule-strong file:bg-paper file:px-3 file:py-2 file:file:text-ink"
            onChange={(e) => void pickPhoto(e.target.files?.[0])}
          />
          {photo && <img src={photo} alt="Your scorecard" className="mt-2 max-h-48 rounded-sm border border-rule" />}
        </Field>
      )}
      {who && (
        <p className="text-sm text-ink-soft">
          {who === 'me'
            ? `${oppName} ${team ? 'get' : 'gets'} 24 hours to confirm or dispute it. If they do nothing, it's final.`
            : `This makes the result final right away${paid ? ` and pays ${oppName}` : ''}. You can't undo it.`}
        </p>
      )}
      <Button
        variant="primary"
        className="w-full"
        disabled={busy || !who || !margin || (who === 'me' && !photo)}
        onClick={submit}
      >
        {busy ? 'Sending…' : who === 'opp' ? (team ? 'Report our loss' : 'Report my loss') : 'Report the result'}
      </Button>
    </div>
  );
}

export function ScorecardPhoto({ matchId }: { matchId: string }) {
  const [photo, setPhoto] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (photo) return <img src={photo} alt="Scorecard from this match" className="mt-3 w-full rounded-sm border border-rule" />;
  return (
    <>
      <button
        type="button"
        className="mt-2 text-sm text-tournament underline underline-offset-2"
        onClick={() => {
          setFailed(false);
          getDoc(doc(db, 'scorecardPhotos', matchId))
            .then((s) => setPhoto((s.data()?.photo as string | undefined) ?? null))
            .catch(() => setFailed(true));
        }}
      >
        See the scorecard photo
      </button>
      {failed && <p className="mt-1 text-sm text-error">The photo didn't load. Try again.</p>}
    </>
  );
}

export function ConfirmDispute({
  matchId,
  deadline,
  onError,
}: {
  matchId: string;
  deadline: Ts | null | undefined;
  onError: (m: string | null) => void;
}) {
  const [note, setNote] = useState('');
  const [showDispute, setShowDispute] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    onError(null);
    try {
      await job();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-soft">
        Is that right? {deadline ? `If you do nothing, it's final on ${formatTeeTime(deadline)}.` : ''}
      </p>
      <div className="flex gap-2">
        <Button variant="primary" className="flex-1" disabled={busy} onClick={() => run(() => confirmResult({ matchId }))}>
          Yes, confirm it
        </Button>
        <Button variant="ghost" className="flex-1" aria-expanded={showDispute} onClick={() => setShowDispute(!showDispute)}>
          No, dispute it
        </Button>
      </div>
      {showDispute && (
        <div className="space-y-2">
          <Field label="What's wrong with it?" hint="An organizer reads this, looks at the scorecard and decides. Nobody is paid until then.">
            <textarea className="field-input min-h-20" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button
            variant="ghost"
            className="w-full"
            disabled={busy || !note.trim()}
            onClick={() => run(() => disputeResult({ matchId, note: note.trim() }))}
          >
            Send dispute
          </Button>
        </div>
      )}
    </div>
  );
}
