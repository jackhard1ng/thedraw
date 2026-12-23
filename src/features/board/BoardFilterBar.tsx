/**
 * Board filters. Handicap and day are always in view because they decide most
 * joins; the rest open under "More filters".
 */
import { useState, type ReactNode } from 'react';
import { TIER_RANGES } from '@/lib/handicap';
import { areasFor } from '@/lib/areas';
import { FORMAT_LABEL } from './RoundPostCard';
import { DEFAULT_FILTERS, type BoardFilters } from './useRoundPosts';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`shrink-0 rounded-md border px-3 py-1.5 text-sm font-display transition-colors ${
        active ? 'border-ink bg-ink text-paper' : 'border-rule-strong text-ink-soft hover:border-ink'
      }`}
    >
      {children}
    </button>
  );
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

export function BoardFilterBar({
  filters,
  setFilters,
  marketId,
  hasIndex,
  onMap,
}: {
  filters: BoardFilters;
  setFilters: (next: BoardFilters) => void;
  marketId: string;
  hasIndex: boolean;
  onMap: boolean;
}) {
  const [more, setMore] = useState(false);
  const set = (part: Partial<BoardFilters>) => setFilters({ ...filters, ...part });
  const changed = (Object.keys(DEFAULT_FILTERS) as (keyof BoardFilters)[]).filter(
    (k) => filters[k] !== DEFAULT_FILTERS[k],
  );
  const hidden = changed.filter((k) => k !== 'handicap' && k !== 'day').length;

  return (
    <div className="mb-4">
      <div className="grid grid-cols-2 gap-3">
        <Pick
          label="Handicap"
          value={filters.handicap}
          onChange={(v) => set({ handicap: v as BoardFilters['handicap'] })}
        >
          <option value="any">Any handicap</option>
          {hasIndex && <option value="near3">Within 3 of mine</option>}
          {hasIndex && <option value="near5">Within 5 of mine</option>}
          {TIER_RANGES.map((t) => (
            <option key={t.key} value={t.key}>
              {t.range.replace('–', ' to ').replace('&', 'and').replace('+', ' and up')}
            </option>
          ))}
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

      {more && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Pick
              label="Game"
              value={filters.format}
              onChange={(v) => set({ format: v as BoardFilters['format'] })}
            >
              <option value="any">Any game</option>
              {Object.entries(FORMAT_LABEL)
                .filter(([k]) => k !== 'open')
                .map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
            </Pick>
            {/* On the map, where you're looking already is the area. */}
            {!onMap && (
              <Pick label="Area" value={filters.area} onChange={(area) => set({ area })}>
                <option value="any">Anywhere</option>
                {areasFor(marketId).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </Pick>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Chip active={filters.openSlotsOnly} onClick={() => set({ openSlotsOnly: !filters.openSlotsOnly })}>
              Has open spots
            </Chip>
            <Chip active={filters.bookedOnly} onClick={() => set({ bookedOnly: !filters.bookedOnly })}>
              Tee time booked
            </Chip>
            {(['competitive', 'casual'] as const).map((v) => (
              <Chip key={v} active={filters.vibe === v} onClick={() => set({ vibe: filters.vibe === v ? 'all' : v })}>
                {v === 'casual' ? 'Casual' : 'Competitive'}
              </Chip>
            ))}
            <Chip
              active={filters.stakes === 'money'}
              onClick={() => set({ stakes: filters.stakes === 'money' ? 'all' : 'money' })}
            >
              Stakes
            </Chip>
          </div>
        </div>
      )}

      <div className="mt-2 flex items-center justify-between">
        <button type="button" className="btn-quiet px-0" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Fewer filters' : hidden > 0 ? `More filters (${hidden} on)` : 'More filters'}
        </button>
        {changed.length > 0 && (
          <button type="button" className="btn-quiet px-0" onClick={() => setFilters(DEFAULT_FILTERS)}>
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}
