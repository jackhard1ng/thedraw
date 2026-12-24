/** The leagues running now, on the Compete page: the night, the length, and the next week to join. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';

export interface LeagueSchedule {
  firstStartAt?: number;
  weeks: number;
  countBest: number;
  holes?: 9 | 18;
  entryFeeCents?: number;
}

/** "Tuesdays, 5:30 PM, 9 holes". */
export function leagueNight(s: LeagueSchedule): string {
  const at = s.firstStartAt ? new Date(s.firstStartAt) : null;
  const fmt = (o: Intl.DateTimeFormatOptions) => at!.toLocaleString('en-US', { ...o, timeZone: 'America/Chicago' });
  return [
    at && `${fmt({ weekday: 'long' })}s`,
    at && fmt({ hour: 'numeric', minute: '2-digit' }),
    `${s.holes ?? 18} holes`,
  ]
    .filter(Boolean)
    .join(', ');
}

export function LeagueRows({ marketId }: { marketId: string }) {
  const [rows, setRows] = useState<{ id: string; name: string; schedule?: LeagueSchedule | null }[]>([]);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'tourSeries'), where('marketId', '==', marketId), where('status', '==', 'active')),
        (s) => setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as { name: string; schedule?: LeagueSchedule }) }))),
        () => setRows([]),
      ),
    [marketId],
  );
  if (rows.length === 0) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-2 text-xl">Leagues</h2>
      <div className="border-b-[3px] border-ink">
        {rows.map((r) => (
          <Link
            key={r.id}
            to="/tour"
            className="flex items-center justify-between gap-4 border-t-[3px] border-ink py-4 hover:bg-paper-raised"
          >
            <span className="min-w-0">
              <span className="block break-words font-display text-lg font-bold leading-tight">{r.name}</span>
              {r.schedule && <span className="mt-1 block text-sm">{leagueNight(r.schedule)}</span>}
            </span>
            <span className="shrink-0 text-sm font-bold underline underline-offset-4">See the weeks</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
