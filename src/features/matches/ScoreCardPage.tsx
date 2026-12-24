/**
 * Route host for a competitor's stroke-play scorecard
 * (/tournaments/:id/scorecard).
 */
import { useFormat, useTournament } from '@/features/tournaments/useTournaments';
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
  const isSkins = format?.scoring === 'skins';
  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav(`/tournaments/${id}/leaderboard`)} className="btn-quiet mb-4 px-0">
        ← Leaderboard
      </button>
      <SectionHeader>Scoring</SectionHeader>
      <div className="mb-6">
        <GroupScorecard tournamentId={id} isSkins={isSkins} />
      </div>
      <StrokePlayScoreCard tournamentId={id} rounds={format?.rounds ?? 1} isSkins={isSkins} />
    </div>
  );
}
