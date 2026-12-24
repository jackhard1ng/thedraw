/** Skins: who won each hole, and how many skins each player has. Updates live. */
import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Num, Spinner } from '@/components/ui';
import { formatCents } from '@/lib/money';
import { countSkins, skinsByHole, skinsStrokes } from '@/lib/skins';
import {
  entryDisplay,
  useTournamentEntries,
  useTournamentScorecards,
  useUsers,
  type TournamentWithId,
} from '@/features/tournaments/useTournaments';
import type { Course } from '@/types/models';

export function SkinsBoard({ tournament, holes: totalHoles }: { tournament: TournamentWithId; holes: number }) {
  const entries = useTournamentEntries(tournament.id);
  const cards = useTournamentScorecards(tournament.id);
  const users = useUsers((entries ?? []).flatMap((e) => e.userIds));
  const [course, setCourse] = useState<Course | null>(null);
  useEffect(() => {
    if (!tournament.placeId) return;
    getDoc(doc(db, 'courses', tournament.placeId))
      .then((s) => setCourse((s.data() as Course | undefined) ?? null))
      .catch(() => setCourse(null));
  }, [tournament.placeId]);

  if (entries === null || cards === null) return <Spinner />;

  const inGame = cards
    .filter((c) => c.status !== 'dnf')
    .map((c) => ({ entryId: c.entryId, holes: c.holes ?? [], courseHandicap: c.courseHandicap }));
  const order = course?.holeHandicapOrder ?? null;
  // A hole is settled only once everyone still in has a score, or the round is over.
  const over = cards.every((c) => c.status !== 'awaitingResult');
  const settled = (i: number) => over || inGame.every((c) => (c.holes[i] ?? 0) > 0);
  const winners = inGame.length ? skinsByHole(inGame, order, totalHoles) : [];
  const strokes = inGame.length ? skinsStrokes(inGame, order, totalHoles) : new Map<string, number[]>();
  const counted = countSkins(winners.map((w, i) => (settled(i) ? w : null)));
  const won = [...counted.values()].reduce((a, b) => a + b, 0);

  const name = (entryId: string) => {
    const e = entries.find((x) => x.id === entryId);
    return e ? entryDisplay(e, users).name : 'Player';
  };
  const pot = tournament.entryFeeCents * inGame.length;
  const ranked = [...inGame].sort((a, b) => (counted.get(b.entryId) ?? 0) - (counted.get(a.entryId) ?? 0));

  return (
    <div className="space-y-8">
      <div>
        <h2 className="mb-2 border-b border-ink pb-1 text-lg">Skins won</h2>
        <div className="divide-y divide-rule">
          {ranked.map((c) => {
            const n = counted.get(c.entryId) ?? 0;
            const total = (strokes.get(c.entryId) ?? []).reduce((a, b) => a + b, 0);
            return (
              <div key={c.entryId} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-ink">{name(c.entryId)}</span>
                  {total > 0 && (
                    <span className="text-sm text-ink-soft">
                      Gets <Num>{total}</Num> {total === 1 ? 'stroke' : 'strokes'}
                    </span>
                  )}
                </span>
                <Num className="shrink-0 text-lg font-semibold text-ink">{n}</Num>
              </div>
            );
          })}
        </div>
        {pot > 0 && won > 0 && (
          <p className="mt-2 text-sm text-ink-soft">
            <Num>{won}</Num> {won === 1 ? 'skin' : 'skins'} won so far, so each is worth about{' '}
            <Num>{formatCents(Math.floor(pot / won / 100) * 100)}</Num>
            {over ? '.' : ' right now. That drops as more are won.'}
          </p>
        )}
      </div>

      <div>
        <h2 className="mb-2 border-b border-ink pb-1 text-lg">Hole by hole</h2>
        <div className="divide-y divide-rule text-sm">
          {Array.from({ length: totalHoles }, (_, i) => {
            const anyone = inGame.some((c) => (c.holes[i] ?? 0) > 0);
            const getting = inGame.filter((c) => (strokes.get(c.entryId)?.[i] ?? 0) > 0);
            return (
              <div key={i} className="flex justify-between gap-3 py-1.5">
                <span className="text-ink-soft">
                  Hole <Num>{i + 1}</Num>
                  {getting.length > 0 && (
                    <span className="block text-ink-faint">Stroke: {getting.map((c) => name(c.entryId)).join(', ')}</span>
                  )}
                </span>
                <span className="text-right text-ink">
                  {!anyone ? '–' : !settled(i) ? 'In play' : winners[i] ? name(winners[i]!) : 'Tied, no skin'}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
