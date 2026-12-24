/**
 * "I booked it": the tee time the course actually gave, and a screenshot of the
 * confirmation if they want to add one. Used by rounds and tournament matches.
 */
import { useEffect, useRef, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Button, Field } from '@/components/ui';
import { shrinkPhoto } from '@/lib/photo';

const MIN = 60_000;
const CLOCK = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
const PARTS = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Chicago' });
const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export function BookIt({ agreed, give, onBook }: { agreed: number; give: number; onBook: (teeTime: number, photo: string | null) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  if (!open) {
    return (
      <Button className="mt-3 w-full" onClick={() => setOpen(true)}>
        I booked it
      </Button>
    );
  }
  // Same day as the agreed time, in Kansas City, wherever the phone is.
  const at = time ? agreed + (minutesOf(time) - minutesOf(PARTS.format(agreed))) * MIN : null;
  const off = at !== null && Math.abs(at - agreed) > give * MIN;
  return (
    <div className="mt-3 space-y-4 border-[3px] border-ink bg-white p-4">
      <Field label="Exact tee time" hint={`Between ${CLOCK.format(agreed - give * MIN)} and ${CLOCK.format(agreed + give * MIN)}`}>
        <input type="time" className="field-input tnum" value={time} onChange={(e) => setTime(e.target.value)} />
      </Field>
      {off && <p className="text-sm text-error">That's outside what you agreed. Check with the others first.</p>}
      <div>
        <input
          ref={file}
          type="file"
          accept="image/*"
          className="hidden"
          aria-label="Confirmation screenshot"
          onChange={async (e) => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            if (!picked) return;
            setError(null);
            try {
              setPhoto(await shrinkPhoto(picked));
            } catch {
              setError("That picture didn't open. Try another one.");
            }
          }}
        />
        {photo ? (
          <div className="flex items-center gap-3">
            <img src={photo} alt="Your screenshot" className="h-20 w-16 border-2 border-ink object-cover object-top" />
            <button type="button" className="min-h-11 text-sm underline underline-offset-4" onClick={() => setPhoto(null)}>
              Remove
            </button>
          </div>
        ) : (
          <button type="button" className="min-h-11 font-semibold underline underline-offset-4" onClick={() => file.current?.click()}>
            Add a screenshot (optional)
          </button>
        )}
      </div>
      {error && <p className="text-sm text-error">{error}</p>}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={busy || at === null || off}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onBook(at!, photo);
              setOpen(false);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The screenshot the booker added, if there is one. */
export function Confirmation({ id, className = '' }: { id: string; className?: string }) {
  const [photo, setPhoto] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    getDoc(doc(db, 'bookingPhotos', id)).then(
      (s) => live && setPhoto((s.data()?.photo as string | undefined) ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (!photo) return null;
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} className="min-h-11 font-bold underline underline-offset-4" onClick={() => setOpen(!open)}>
        {open ? 'Hide the confirmation' : 'See the confirmation'}
      </button>
      {open && <img src={photo} alt="Tee time confirmation" className="mt-2 w-full max-w-sm border-2 border-ink" />}
    </div>
  );
}
