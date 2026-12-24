/** Splitting a free event by handicap, so each group plays for its own prizes. */
import { useState } from 'react';
import { Choice, Field } from '@/components/ui';
import { formatIndex, parseIndex, rangeLabel } from '@/lib/handicap';

const START: Record<number, string[]> = { 2: ['15'], 3: ['10', '19'] };

export function useHandicapGroups(first: 1 | 2 | 3) {
  const [count, setCount] = useState<number>(first);
  const [starts, setStarts] = useState<string[]>(START[first] ?? []);
  const cuts = count > 1 ? starts.map(parseIndex) : [];
  const valid = cuts.every((c, i) => Number.isFinite(c) && c > (i ? cuts[i - 1] : 0) + 0.1 && c < 54);
  const groups: [number, number][] | null =
    count > 1 && valid
      ? [-10, ...cuts].map((lo, i) => [lo, i < cuts.length ? Math.round((cuts[i] - 0.1) * 10) / 10 : 54])
      : null;
  return {
    count,
    pick: (n: number) => {
      setCount(n);
      setStarts(START[n] ?? []);
    },
    starts,
    setStart: (i: number, v: string) => setStarts((all) => all.map((x, j) => (j === i ? v : x))),
    groups,
    valid,
  };
}

export function HandicapGroups({ value: v, pairs, bracket = false }: { value: ReturnType<typeof useHandicapGroups>; pairs: boolean; bracket?: boolean }) {
  return (
    <div>
      <Field label="Handicap groups" hint={v.count === 1 ? 'Everyone plays for the same prizes, so the lowest handicaps will usually win.' : undefined} group>
        <Choice
          options={[
            { value: 1, label: 'No groups' },
            { value: 2, label: '2 groups' },
            { value: 3, label: '3 groups' },
          ]}
          value={v.count}
          onPick={v.pick}
        />
      </Field>
      {v.count > 1 && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-4">
            {v.starts.map((s, i) => (
              <Field key={i} label={v.starts.length > 1 ? `${['Second', 'Third'][i]} group starts at` : 'Higher group starts at'}>
                <input className="field-input tnum" inputMode="decimal" value={s} onChange={(e) => v.setStart(i, e.target.value)} />
              </Field>
            ))}
          </div>
          {v.groups ? (
            <>
              <ul className="mt-3 grid gap-2 sm:grid-cols-3">
                {v.groups.map((g) => (
                  <li key={g[0]} className="bg-ink px-3 py-2 text-sm font-bold text-white">
                    {rangeLabel(g)}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-ink-soft">
                {bracket
                  ? 'This makes one bracket for each group, each with its own spots and winner.'
                  : 'Everyone plays the same day, and each group has its own winners. A group with fewer than four plays with the next one.'}
                {pairs && (bracket ? ' Both partners have to fit the group.' : ' Partners go by the average of their two handicaps.')}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-error">Each group has to start higher than the one before it, up to {formatIndex(53)}.</p>
          )}
        </>
      )}
    </div>
  );
}
