/** Who an event is for, by handicap: "10 and up", "9.9 and under", or anyone. */
import { useState } from 'react';
import { Field } from '@/components/ui';
import { parseIndex, rangeLabel } from '@/lib/handicap';

export function useHandicapRange() {
  const [lowest, setLowest] = useState('');
  const [highest, setHighest] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const range: [number, number] | null =
    lowest.trim() || highest.trim() ? [lowest.trim() ? parseIndex(lowest) : -10, highest.trim() ? parseIndex(highest) : 54] : null;
  const valid = !range || (range.every((n) => n >= -10 && n <= 54) && range[0] < range[1]);
  return { lowest, setLowest, highest, setHighest, verifiedOnly, setVerifiedOnly, range, valid };
}

export function HandicapRange({
  value: v,
  team,
  askVerified,
}: {
  value: ReturnType<typeof useHandicapRange>;
  team: boolean;
  /** A paid event with a range always needs a verified GHIN, so there's nothing to ask. */
  askVerified: boolean;
}) {
  return (
    <div>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Lowest handicap">
          <input className="field-input tnum" placeholder="Any" value={v.lowest} onChange={(e) => v.setLowest(e.target.value)} />
        </Field>
        <Field label="Highest handicap">
          <input className="field-input tnum" placeholder="Any" value={v.highest} onChange={(e) => v.setHighest(e.target.value)} />
        </Field>
      </div>
      <p className={`mt-1 text-sm ${v.valid ? 'text-ink-soft' : 'text-error'}`}>
        {!v.valid
          ? 'The lowest handicap has to be below the highest.'
          : v.range
            ? `Open to handicaps ${rangeLabel(v.range)}${team ? ', both partners' : ''}.`
            : 'Leave both blank to let everyone in. For a 10 and up event, put 10 in the first box.'}
      </p>
      {v.range && askVerified && (
        <label className="mt-2 flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-1" checked={v.verifiedOnly} onChange={(e) => v.setVerifiedOnly(e.target.checked)} />
          <span>
            Verified GHIN handicaps only. Without this, anyone can type in a number that fits, so check the winners before
            you hand out prizes.
          </span>
        </label>
      )}
    </div>
  );
}
