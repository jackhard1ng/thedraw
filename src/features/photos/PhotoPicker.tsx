/** Choose a photo of yourself. The caller decides when it's saved. */
import { useRef, useState } from 'react';
import { squarePhoto } from './photos';

export function PhotoPicker({ label, onPick }: { label: string; onPick: (data: string) => void | Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label={label}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // so the same picture can be picked again
          if (!file) return;
          setBusy(true);
          setError(null);
          try {
            await onPick(await squarePhoto(file));
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />
      <button type="button" className="btn-ghost min-h-11 px-4 py-2 text-sm" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Saving…' : label}
      </button>
      {error && <p className="mt-1 text-sm text-error">{error}</p>}
    </div>
  );
}
