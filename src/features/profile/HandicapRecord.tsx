/** Add or change where your handicap comes from, so an organizer can verify it. */
import { useState } from 'react';
import { Button, Choice, Field } from '@/components/ui';
import { setHandicapSource } from '@/lib/callable';
import type { Handicap, HandicapSource } from '@/types/models';

export function HandicapRecord({ handicap }: { handicap: Handicap }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<HandicapSource>(handicap.source === 'self' ? 'ghin' : handicap.source);
  const [ghin, setGhin] = useState(handicap.ghinNumber ?? '');
  const [url, setUrl] = useState(handicap.sourceUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const now =
    handicap.source === 'ghin' && handicap.ghinNumber
      ? `GHIN number ${handicap.ghinNumber}`
      : handicap.source === 'thirdParty' && handicap.sourceUrl
        ? 'Linked to your handicap app'
        : null;

  if (!open) {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-rule pt-3 text-sm">
        <span className="text-ink-soft">{now ?? 'Have a GHIN number? Add it to get verified.'}</span>
        <button className="shrink-0 text-tournament underline underline-offset-2" onClick={() => setOpen(true)}>
          {now ? 'Change' : 'Add GHIN number'}
        </button>
      </div>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await setHandicapSource({
        source,
        ...(source === 'ghin' ? { ghinNumber: ghin } : {}),
        ...(source === 'thirdParty' ? { sourceUrl: url.trim() } : {}),
      });
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-3 border-t border-rule pt-3">
      <Field label="Where's your handicap from?" group>
        <Choice<HandicapSource>
          options={[
            { value: 'ghin', label: 'GHIN' },
            { value: 'thirdParty', label: 'Another app' },
            { value: 'self', label: 'My own estimate' },
          ]}
          value={source}
          onPick={setSource}
        />
      </Field>
      {source === 'ghin' && (
        <Field label="GHIN number" hint="It's on your GHIN app or card.">
          <input className="field-input tnum" inputMode="numeric" value={ghin} onChange={(e) => setGhin(e.target.value)} />
        </Field>
      )}
      {source === 'thirdParty' && (
        <Field label="Link to your record">
          <input className="field-input" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
      )}
      {handicap.verifiedAt && <p className="text-sm text-ink-soft">Changing this means an organizer has to verify you again.</p>}
      {error && <p className="text-sm text-error">{error}</p>}
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || (source === 'ghin' && !ghin.trim()) || (source === 'thirdParty' && !url.trim())} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" className="flex-1" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
