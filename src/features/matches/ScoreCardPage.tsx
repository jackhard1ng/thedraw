/**
 * Route host for a competitor's stroke-play scorecard
 * (/tournaments/:id/scorecard).
 */
import { useFormat, useTournament } from '@/features/tournaments/useTournaments';
import { isHoleGame } from '@/lib/holegames';
import { useNavigate, useParams } from 'react-router-dom';
import { SectionHeader } from '@/components/ui';
import { StrokePlayScoreCard } from './StrokePlayScoreCard';
import { GroupScorecard } from './GroupScorecard';

export function ScoreCardPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { tournament } = useTournament(id);
  const format = useFormat(tournament?.formatId);
  if (!id) return null;
  const byHole = isHoleGame(format?.scoring);
  const closestHole = tournament?.sidePots?.closestHole;
  const closest = closestHole ? { hole: closestHole, entryId: tournament?.closestEntryId ?? null } : null;
  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav(`/tournaments/${id}/leaderboard`)} className="btn-quiet mb-4 px-0">
        ← Leaderboard
      </button>
      <SectionHeader>Scoring</SectionHeader>
      <div className="mb-6">
        <GroupScorecard tournamentId={id} byHole={byHole} closest={closest} />
      </div>
      <StrokePlayScoreCard tournamentId={id} rounds={format?.rounds ?? 1} byHole={byHole} />
    </div>
  );
}
