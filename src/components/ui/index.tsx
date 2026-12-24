/**
 * UI primitives — the printed-sheet vocabulary from spec §8.
 * Typographic rather than decorative: rules, aligned columns, tabular figures.
 */
import { useId, useState, type ReactNode, type ButtonHTMLAttributes } from 'react';

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'quiet';
}) {
  const cls =
    variant === 'primary'
      ? 'btn-primary'
      : variant === 'ghost'
        ? 'btn-ghost'
        : 'btn-quiet';
  return <button className={`${cls} ${className}`} {...props} />;
}

/** A number rendered the one correct way: monospace, tabular, right-alignable. */
export function Num({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <span className={`tnum ${className}`}>{children}</span>;
}

/** A ruled divider — the draw-sheet rail. */
export function Rule({ className = '' }: { className?: string }) {
  return <hr className={`sheet-rule ${className}`} />;
}

export type BadgeTone = 'fresh' | 'stale' | 'expired' | 'tournament' | 'live' | 'neutral';

/** Verification and status badges. Shown as a fact, never a star rating (§4). */
export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: BadgeTone;
}) {
  const map: Record<BadgeTone, string> = {
    fresh: 'bg-fresh/10 text-fresh border-fresh/30',
    stale: 'bg-stale/10 text-stale border-stale/40',
    expired: 'bg-ink-faint/10 text-ink-faint border-ink-faint/30',
    tournament: 'bg-tournament/10 text-tournament border-tournament/30',
    live: 'bg-ink text-white border-ink',
    neutral: 'bg-paper-sunken text-ink-soft border-rule',
  };
  return (
    <span
      className={`inline-flex items-center border px-2 py-0.5 text-sm font-semibold ${map[tone]}`}
    >
      {children}
    </span>
  );
}

/** A bordered card that reads like a cell on the draw sheet. */
export function Card({
  children,
  className = '',
  onClick,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`border-2 border-rule bg-paper-raised transition-colors duration-150 ${
        onClick
          ? 'cursor-pointer hover:border-ink'
          : ''
      } ${className}`}
    >
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  group = false,
  children,
}: {
  label: string;
  hint?: string;
  /** Set when the field holds buttons: a label would press the first one when tapped. */
  group?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  if (group) {
    return (
      <div role="group" aria-labelledby={id}>
        <span id={id} className="field-label">
          {label}
        </span>
        {children}
        {hint && <span className="mt-1 block text-xs text-ink-faint">{hint}</span>}
      </div>
    );
  }
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-faint">{hint}</span>}
    </label>
  );
}

/** Pick one of a few, side by side. */
export function Choice<T extends string | number>({
  options,
  value,
  onPick,
  className = '',
}: {
  options: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  value: T | null;
  onPick: (v: T) => void;
  className?: string;
}) {
  return (
    <div className={`flex gap-2 ${className}`}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={o.disabled}
          onClick={() => onPick(o.value)}
          className={`btn min-w-0 flex-1 px-2 ${
            value === o.value ? 'border-2 border-ink bg-ink text-white' : 'border-2 border-ink bg-white text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Buttons where any number can be on. */
export function Several({ options, value, onChange }: { options: { id: string; label: string; hint?: string }[]; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = value.includes(o.id);
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== o.id) : [...value, o.id])}
            className={`min-h-12 border-2 border-ink px-3 text-left font-bold leading-tight ${on ? 'bg-ink text-white' : 'bg-white text-ink'}`}
          >
            {o.label}
            {o.hint && <span className="block text-xs font-medium">{o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function SectionHeader({
  children,
  right,
}: {
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between border-b-[3px] border-ink pb-1.5 mb-3">
      <h2 className="text-xl">{children}</h2>
      {right}
    </div>
  );
}

/** Shimmering placeholder block — size it with height and width classes. */
export function Skeleton({ className = 'h-20' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

/** Full-area loading state: a stack of shimmering rows, not a "Loading…" label. */
export function Spinner() {
  return (
    <div className="mx-auto max-w-sheet space-y-3 px-4 py-8" aria-label="Loading">
      <Skeleton className="h-7 w-44" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
    </div>
  );
}

/** A pulsing live indicator — pair with a label, e.g. <Live /> LIVE. */
export function Live() {
  return <span className="live-dot mr-1.5 align-middle" aria-hidden="true" />;
}

/** Contextual glossary term: tap for a one-sentence definition, no manual (§5). */
export function Term({ word, def }: { word: string; def: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="underline decoration-dotted decoration-tournament underline-offset-2"
      >
        {word}
      </button>
      {open && <span className="text-ink-soft"> ({def})</span>}
    </>
  );
}
