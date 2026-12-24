/** Slide two handicaps and see which holes get a stroke. */
import { useState } from 'react';

/** Hole handicaps from Swope Memorial's own 2026 scorecard. */
const SWOPE = [3, 13, 15, 7, 9, 1, 11, 17, 5, 6, 12, 10, 16, 2, 14, 18, 8, 4];

export function strokesLine(you: number, them: number): string {
  const n = Math.abs(you - them);
  if (n === 0) return 'No strokes. You play it straight up.';
  const who = you > them ? 'You get' : 'They get';
  if (n === 1) return `${who} 1 stroke, on the hardest hole.`;
  if (n < 18) return `${who} ${n} strokes, one on each of the ${n} hardest holes.`;
  if (n === 18) return `${who} 18 strokes, one on every hole.`;
  return `${who} ${n} strokes: one on every hole and a second on the ${n === 19 ? 'hardest' : `${n - 18} hardest`}.`;
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block flex-1">
      <span className="flex items-baseline justify-between text-lg font-bold">
        {label}
        <span className="tnum font-display text-5xl font-extrabold leading-none">{value}</span>
      </span>
      <input
        type="range"
        min={0}
        max={36}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 w-full accent-ink"
      />
    </label>
  );
}

export function StrokesDemo() {
  const [you, setYou] = useState(18);
  const [them, setThem] = useState(7);
  const n = Math.abs(you - them);
  return (
    <section className="bg-sky">
      <div className="mx-auto max-w-wide px-4 py-14 sm:py-20">
        <div className="flex flex-col gap-x-16 gap-y-7 md:flex-row md:items-end">
          <h2 className="max-w-[11em] text-4xl leading-[1.05] sm:text-5xl md:flex-1">
            An 18 can beat a 7. Strokes even it out.
          </h2>
          <div className="flex flex-1 flex-col gap-x-10 gap-y-3 sm:flex-row">
            <Slider label="Your handicap" value={you} onChange={setYou} />
            <Slider label="Their handicap" value={them} onChange={setThem} />
          </div>
        </div>
        <div
          role="img"
          aria-label="The 18 holes at Swope Memorial. Taller bars are harder holes. Filled bars get a stroke."
          className="mt-9 grid grid-cols-9 items-end gap-x-1.5 gap-y-4 sm:gap-x-2 md:[grid-template-columns:repeat(18,minmax(0,1fr))]"
        >
          {SWOPE.map((rank, i) => {
            const strokes = Math.floor(n / 18) + (n % 18 >= rank ? 1 : 0);
            return (
              <div key={i} className="text-center font-semibold">
                <div
                  className={`flex items-center justify-center border-[3px] border-ink font-display text-lg font-extrabold text-white transition-colors ${strokes ? 'bg-ink' : ''}`}
                  style={{ height: 36 + (18 - rank) * 7 }}
                >
                  {strokes === 2 && '2'}
                </div>
                <span className="tnum mt-1.5 block">{i + 1}</span>
              </div>
            );
          })}
        </div>
        <p aria-live="polite" className="mt-6 font-display text-2xl font-bold leading-snug">
          {strokesLine(you, them)}
        </p>
        <p className="mt-2 max-w-2xl">
          These are the holes at Swope Memorial, and taller ones are harder. The exact number depends on the tees you
          play. Playing for money with strokes takes a verified GHIN handicap.
        </p>
      </div>
    </section>
  );
}
