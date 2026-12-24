/** Filters for the list of open games: what decides whether you'd take one. */
import type { ReactNode } from 'react';
import { dayOf } from '@/features/board/useRoundPosts';
import { isGhinVerified } from '@/lib/handicap';
import { formatCents, STAKES_CENTS } from '@/lib/money';
import type { User } from '@/types/models';
import type { TournamentWithId } from './useTournaments';

export interface GameFilters {
  who: 'any' | 'open' | 'near3' | 'near5';
  stake: string; // cents per player, or 'any' / 'free'
  strokes: 'any' | 'full' | 'none';
  day: string;
}
export const DEFAULT_GAME_FILTERS: GameFilters = { who: 'any', stake: 'any', strokes: 'any', day: 'any' };

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function canTake(t: TournamentWithId, teamSize: number, f: GameFilters, me: User | null | undefined): boolean {
  const mine = me?.handicap?.index;
  if (f.who === 'open' && mine != null) {
    const range = t.eligibility?.indexRange;
    if (range && (mine < range[0] || mine > range[1])) return false;
    if (t.eligibility?.requiresGhinVerified && !isGhinVerified(me?.handicap)) return false;
    if ((t.entryIds?.length ?? 0) >= t.maxEntries) return false;
  }
  if ((f.who === 'near3' || f.who === 'near5') && mine != null) {
    if (t.creatorIndex == null || Math.abs(t.creatorIndex - mine) > (f.who === 'near3' ? 3 : 5)) return false;
  }
  if (f.stake !== 'any' && t.entryFeeCents / teamSize !== (f.stake === 'free' ? 0 : Number(f.stake))) return false;
  if (f.strokes !== 'any' && t.strokes !== f.strokes && t.strokes !== 'either') return false;
  return f.day === 'any' || (!!t.startsAt && dayOf(t.startsAt) === f.day);
}

function Pick({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-sm text-ink-soft">{label}</span>
      <select className="field-input" value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

export function GameFilterBar({
  filters,
  setFilters,
  hasIndex,
}: {
  filters: GameFilters;
  setFilters: (f: GameFilters) => void;
  hasIndex: boolean;
}) {
  const set = (part: Partial<GameFilters>) => setFilters({ ...filters, ...part });
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
      {hasIndex && (
        <Pick label="Players" value={filters.who} onChange={(v) => set({ who: v as GameFilters['who'] })}>
          <option value="any">All games</option>
          <option value="open">Games I can join</option>
          <option value="near3">Host within 3 of me</option>
          <option value="near5">Host within 5 of me</option>
        </Pick>
      )}
      <Pick label="Stake" value={filters.stake} onChange={(stake) => set({ stake })}>
        <option value="any">Any stake</option>
        <option value="free">Free</option>
        {STAKES_CENTS.map((c) => (
          <option key={c} value={c}>
            {formatCents(c)}
          </option>
        ))}
      </Pick>
      <Pick label="Strokes" value={filters.strokes} onChange={(v) => set({ strokes: v as GameFilters['strokes'] })}>
        <option value="any">Strokes or not</option>
        <option value="full">Strokes</option>
        <option value="none">No strokes</option>
      </Pick>
      <Pick label="Day" value={filters.day} onChange={(day) => set({ day })}>
        <option value="any">Any day</option>
        {DAYS.map((d) => (
          <option key={d} value={d}>
            {d[0].toUpperCase() + d.slice(1)}
          </option>
        ))}
      </Pick>
    </div>
  );
}
