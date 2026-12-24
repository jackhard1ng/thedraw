/** Pars, hole handicaps and tee ratings for one course, as printed on its card. */
import { Num } from '@/components/ui';
import type { RatedTee, Scorecard } from '@/lib/courseDirectory';

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

function Nine({ card, from }: { card: Required<Pick<Scorecard, 'pars' | 'hcp'>>; from: 0 | 9 }) {
  const holes = Array.from({ length: 9 }, (_, i) => from + i);
  const cell = 'px-0.5 py-1 text-center';
  return (
    <table className="mt-3 w-full table-fixed text-xs">
      <tbody>
        <tr className="bg-paper-sunken font-medium text-ink">
          <th className="w-16 px-1 text-left font-medium">Hole</th>
          {holes.map((h) => <td key={h} className={cell}><Num>{h + 1}</Num></td>)}
          <td className={cell}>{from ? 'In' : 'Out'}</td>
        </tr>
        <tr className="text-ink">
          <th className="px-1 text-left font-normal">Par</th>
          {holes.map((h) => <td key={h} className={cell}><Num>{card.pars[h]}</Num></td>)}
          <td className={cell}><Num>{sum(card.pars.slice(from, from + 9))}</Num></td>
        </tr>
        <tr className="text-ink-soft">
          <th className="px-1 text-left font-normal">Handicap</th>
          {holes.map((h) => <td key={h} className={cell}><Num>{card.hcp[h]}</Num></td>)}
          <td />
        </tr>
      </tbody>
    </table>
  );
}

function Tees({ title, tees }: { title: string; tees: RatedTee[] }) {
  return (
    <table className="mt-3 w-full text-sm">
      <thead>
        <tr className="text-xs text-ink-soft">
          <th className="py-1 text-left font-normal">{title}</th>
          <th className="w-20 text-right font-normal">Yards</th>
          <th className="w-20 text-right font-normal">Rating</th>
          <th className="w-20 text-right font-normal">Slope</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-rule">
        {tees.map(([name, yards, rating, slope]) => (
          <tr key={`${name}${yards}`} className="text-ink">
            <td className="py-1">{name}</td>
            <td className="text-right"><Num>{yards.toLocaleString()}</Num></td>
            <td className="text-right"><Num>{rating.toFixed(1)}</Num></td>
            <td className="text-right"><Num>{slope}</Num></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ScorecardTable({ card }: { card: Scorecard }) {
  const { pars, hcp } = card;
  return (
    <div className="pt-1">
      {pars && hcp && (
        <>
          <Nine card={{ pars, hcp }} from={0} />
          <Nine card={{ pars, hcp }} from={9} />
        </>
      )}
      {card.tees && <Tees title="Tees" tees={card.tees} />}
      {card.women && <Tees title="Women's tees" tees={card.women} />}
    </div>
  );
}
