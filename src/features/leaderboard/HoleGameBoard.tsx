/**
 * The board for games decided hole by hole: skins and its side pots, Nassau,
 * Split Sixes and Throw Out Three. Updates live as scores go in.
 */
import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Num, Spinner } from '@/components/ui';
import { formatCents } from '@/lib/money';
import { potLines, potNote } from '@/lib/games';
import { payPots, settleHoleGame, type HoleGame, type Pot } from '@/lib/holegames';
import { skinsByHole, skinsStrokes } from '@/lib/skins';
import {
  entryDisplay,
  useTournamentEntries,
  useTournamentScorecards,
  useUsers,
  type TournamentWithId,
} from '@/features/tournaments/useTournaments';
import { EntryLinks } from '@/components/PlayerLink';
import type { Course } from '@/types/models';

const TITLE: Record<HoleGame, string> = {
  skins: 'Skins won',
  nassau: 'Nassau',
  sixes: 'Points',
  dropThree: 'Best 15 holes',
};

export function HoleGameBoard({ tournament, game, holes: totalHoles }: { tournament: TournamentWithId; game: HoleGame; holes: number }) {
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
  if (cards.length === 0) return <p className="text-sm text-ink-soft">Scores show up here once the game starts.</p>;

  const inGame = cards
    .filter((c) => c.status !== 'dnf')
    .map((c) => ({ entryId: c.entryId, holes: c.holes ?? [], courseHandicap: c.courseHandicap }));
  const order = course?.holeHandicapOrder ?? null;
  // A hole counts only once everyone still in has a score, or the round is over.
  const over = cards.every((c) => c.status !== 'awaitingResult');
  const settled = (i: number) => over || inGame.every((c) => (c.holes[i] ?? 0) > 0);
  const counted = inGame.map((c) => ({ ...c, holes: Array.from({ length: totalHoles }, (_, i) => (settled(i) ? (c.holes[i] ?? 0) : 0)) }));
  const { pots, score, ladder } = settleHoleGame(game, counted, order, totalHoles, tournament.sidePots, tournament.closestEntryId ?? null);
  const winners = inGame.length ? skinsByHole(counted, order, totalHoles) : [];
  const strokes = inGame.length ? skinsStrokes(inGame, order, totalHoles) : new Map<string, number[]>();
  const thru = (id: string) => inGame.find((c) => c.entryId === id)!.holes.filter((s) => s > 0).length;

  const name = (entryId: string) => {
    const e = entries.find((x) => x.id === entryId);
    return e ? entryDisplay(e, users).name : 'Player';
  };
  const who = (entryId: string) => {
    const e = entries.find((x) => x.id === entryId);
    return e ? <EntryLinks entry={e} users={users} /> : 'Player';
  };
  const pool = tournament.entryFeeCents * cards.length;
  const lines = potLines(game, pool, tournament.sidePots);
  const paid = over && pool > 0 ? payPots(pool, pots) : null;
  const skinsWon = [...score.values()].reduce((a, b) => a + b, 0);

  const place = new Map(ladder.flatMap((ids, i) => ids.map((id) => [id, i] as const)));
  const ranked = [...inGame].sort((a, b) => (place.get(a.entryId) ?? 99) - (place.get(b.entryId) ?? 99));
  const shown = (id: string) => (game === 'dropThree' && !over ? null : (score.get(id) ?? (game === 'dropThree' ? null : 0)));

  /** Where a pot stands: who has it, or what it's waiting on. */
  const holder = (p: Pot) => {
    if (p.key === 'skins') return skinsWon === 0 ? 'None won yet' : `${skinsWon} won`;
    if (p.key === 'lowRound' && !over) return 'Decided at the end';
    const ids = [...p.winners.keys()];
    if (ids.length === 0) return over ? 'Nobody' : 'Nobody yet';
    if (game === 'nassau' && ids.length === 2) return over ? 'Tied, money back' : 'All square';
    return ids.map(name).join(', ');
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="mb-2 border-b border-ink pb-1 text-lg">{TITLE[game]}</h2>
        <div className="divide-y divide-rule">
          {ranked.map((c) => {
            const total = (strokes.get(c.entryId) ?? []).reduce((a, b) => a + b, 0);
            const n = shown(c.entryId);
            const won = paid?.get(c.entryId) ?? 0;
            return (
              <div key={c.entryId} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-ink">{who(c.entryId)}</span>
                  <span className="text-sm text-ink-soft">
                    {over ? (
                      won > 0 && <>Gets <Num>{formatCents(won)}</Num></>
                    ) : (
                      <>
                        Thru <Num>{thru(c.entryId)}</Num>
                        {total > 0 && (
                          <>
                            , gets <Num>{total}</Num> {total === 1 ? 'stroke' : 'strokes'}
                          </>
                        )}
                      </>
                    )}
                  </span>
                </span>
                {game !== 'nassau' && <Num className="shrink-0 text-lg font-semibold text-ink">{n ?? '–'}</Num>}
              </div>
            );
          })}
        </div>
      </div>

      {(game === 'nassau' || pots.length > 1 || pool > 0) && (
        <div>
          <h2 className="mb-2 border-b border-ink pb-1 text-lg">{pots.length > 1 ? 'Pots' : 'The pot'}</h2>
          <div className="divide-y divide-rule text-sm">
            {pots.map((p, i) => (
              <div key={p.key} className="flex justify-between gap-3 py-2">
                <span className="text-ink-soft">
                  {lines?.[i]?.label}
                  {pool > 0 && (
                    <>
                      , <Num>{formatCents(lines?.[i]?.cents ?? 0)}</Num>
                    </>
                  )}
                </span>
                <span className="text-right text-ink">{game === 'sixes' || game === 'dropThree' ? (over ? holder(p) : 'In play') : holder(p)}</span>
              </div>
            ))}
          </div>
          {game === 'skins' && pool > 0 && skinsWon > 0 && (
            <p className="mt-2 text-sm text-ink-soft">
              Each skin is worth about <Num>{formatCents(Math.floor((lines?.[0]?.cents ?? 0) / skinsWon / 100) * 100)}</Num>
              {over ? '.' : ' right now. That drops as more are won.'}
            </p>
          )}
          {pool > 0 && <p className="mt-2 text-sm text-ink-soft">{potNote(game, tournament.sidePots)}</p>}
        </div>
      )}

      {(game === 'skins' || game === 'nassau') && (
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
                    {!anyone ? '–' : !settled(i) ? 'In play' : winners[i] ? name(winners[i]!) : game === 'skins' ? 'Tied, no skin' : 'Tied'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
