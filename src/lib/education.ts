/**
 * Contextual education (spec §5). Assume nobody has played competitively before.
 * Never a rules page — solve it contextually. The pre-match card is auto-
 * generated for every match and is the single highest-leverage retention
 * feature in Phase 2.
 */
import { isHoleGame } from '@/lib/holegames';
import { formatIndex, matchStrokeHoles } from '@/lib/handicap';

export interface PreMatchCard {
  heading: string; // "Round of 16 · You vs. Kevin Doyle"
  indexes: string; // "You: 12.4   Kevin: 7.1"
  strokes: string; // "You get 5 strokes."
  strokeHoles: string | null; // where they fall, if the course card is known
  teeAlternative: string | null; // level the match by tees instead of strokes
  primer: string; // the match-play, quickly paragraph
}

// Keyed by the number of competitors STILL ALIVE entering the round. Two left
// is the Final; four is the Semifinal; sixteen is the Round of 16.
const ROUND_NAMES: Record<number, string> = {
  2: 'Final round',
  4: 'Semifinal',
  8: 'Quarterfinal',
  16: 'Round of 16',
  32: 'Round of 32',
  64: 'Round of 64',
};

export function roundLabel(entriesRemaining: number): string {
  return ROUND_NAMES[entriesRemaining] ?? `Round of ${entriesRemaining}`;
}

/**
 * Build the pre-match card for a singles match. `holeHandicapOrder` is the
 * course stroke index (18 entries); pass null for a course whose card we haven't
 * entered yet and the stroke-hole line is omitted.
 */
export function preMatchCard(args: {
  entriesRemaining: number;
  /** Two sides, one match: there's no bracket to name a round of. */
  oneMatch?: boolean;
  /** Two partners a side, so "get" and "play". */
  teams?: boolean;
  /** How to print each side's handicap, when it's more than one number. */
  youIndexText?: string;
  oppIndexText?: string;
  youName: string;
  oppName: string;
  youIndex: number;
  oppIndex: number;
  courseName: string | null;
  holeHandicapOrder: number[] | null;
  /** Rated tee sets at the course, when known — enables the tee alternative. */
  teeSets?: { name: string; rating: number }[] | null;
  /** True for a format that is EXPLICITLY scratch (handicapAllowance type 'none'). */
  scratch?: boolean;
  /** What each side plays off in this match (matchHandicaps). Defaults to the indexes. */
  youHcp?: number;
  oppHcp?: number;
  /** Set when the two sides agreed to something other than full strokes. */
  agreedStrokes?: 'half' | 'none' | null;
  /** 9 or 18 — strokes scale with the round (half the difference over 9). */
  holes?: number;
}): PreMatchCard {
  const {
    entriesRemaining,
    youName,
    oppName,
    youIndex,
    oppIndex,
    courseName,
    holeHandicapOrder,
    teeSets,
    scratch,
  } = args;
  const roundHoles = args.holes === 9 ? 9 : 18;

  const youHcp = args.youHcp ?? youIndex;
  const oppHcp = args.oppHcp ?? oppIndex;
  const youGets = youHcp >= oppHcp;
  const high = Math.max(youHcp, oppHcp);
  const low = Math.min(youHcp, oppHcp);
  // Same rule the live card and the server use: the full difference over 18,
  // half of it over 9, on the hardest holes being PLAYED.
  const { strokes, holes, perHoleBase } = scratch
    ? { strokes: 0, holes: [] as number[], perHoleBase: 0 }
    : roundHoles === 9
      ? nineHoleStrokes(high, low, holeHandicapOrder)
      : matchStrokeHoles(high, low, holeHandicapOrder);

  const strokesLine =
    scratch
      ? 'No strokes in this event. Everyone plays straight up.'
      : args.agreedStrokes === 'none'
      ? 'No strokes in this match. You play straight up.'
      : strokes === 0
      ? 'It comes out even, so nobody gets strokes.'
      : youGets
        ? `You get ${strokes} stroke${strokes === 1 ? '' : 's'}.`
        : `${oppName} ${args.teams ? 'get' : 'gets'} ${strokes} stroke${strokes === 1 ? '' : 's'}.`;

  // Where the strokes fall: named holes when we have the course card; the
  // printed scorecard's handicap row otherwise — never left unstated.
  let strokeHoles: string | null = null;
  if (strokes > 0) {
    if (perHoleBase > 0 && holes.length && courseName) {
      strokeHoles = `A stroke on every hole, plus another on holes ${holes.join(', ')}, the ${holes.length} hardest at ${courseName}.`;
    } else if (holes.length && courseName) {
      strokeHoles = `At ${courseName} those fall on holes ${holes.join(', ')}, the ${holes.length} hardest on the card.`;
    } else {
      strokeHoles =
        'Take them on the lowest-numbered holes in the HANDICAP row of the course scorecard. 1 is the hardest.';
    }
  }

  // The different-tees alternative (WHS mechanism): the rating gap between two
  // tee sets IS an equalizer. If a pair of tees at this course absorbs most of
  // the stroke difference, offer it — the weaker player moves up instead.
  let teeAlternative: string | null = null;
  if (strokes >= 2 && teeSets && teeSets.length >= 2) {
    const sorted = [...teeSets].sort((a, b) => b.rating - a.rating);
    let best: { back: string; fwd: string; covered: number } | null = null;
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const covered = Math.round(sorted[i].rating - sorted[j].rating);
        if (covered < 1 || covered > strokes) continue;
        if (!best || covered > best.covered) {
          best = { back: sorted[i].name, fwd: sorted[j].name, covered };
        }
      }
    }
    if (best) {
      const leftover = strokes - best.covered;
      const receiver = youGets ? 'you' : oppName;
      teeAlternative =
        `Or level it by tees: ${receiver} play${youGets || args.teams ? '' : 's'} the ${best.fwd} tees while the other plays the ${best.back}` +
        `. That covers ${best.covered} of the ${strokes} strokes` +
        (leftover > 0 ? `, with ${leftover} still taken on the hardest hole${leftover === 1 ? '' : 's'}.` : ', dead even, no strokes.');
    }
  }

  return {
    heading: `${args.oneMatch ? '' : `${roundLabel(entriesRemaining)} · `}${youName} vs. ${oppName}`,
    indexes: `You: ${args.youIndexText ?? formatIndex(youIndex)}, ${oppName}: ${args.oppIndexText ?? formatIndex(oppIndex)}`,
    strokes: strokesLine,
    strokeHoles,
    teeAlternative,
    primer:
      'Match play, quickly: hole by hole, not total score. Low score wins the ' +
      'hole, ties are halved. Pick up when you can’t win a hole. "3&2" means ' +
      `3 up with 2 to play, so it ends there. Tied after ${roundHoles}, you play on until someone wins a hole. ` +
      'Agree on the match rules below before you tee off.',
  };
}

/** Strokes over a 9-hole match: half the index difference, on the hardest of holes 1–9. */
function nineHoleStrokes(
  higherIndex: number,
  lowerIndex: number,
  holeHandicapOrder: number[] | null,
): { strokes: number; holes: number[]; perHoleBase: number } {
  const strokes = Math.max(0, Math.round((higherIndex - lowerIndex) / 2));
  const perHoleBase = Math.floor(strokes / 9);
  const remainder = strokes % 9;
  if (!holeHandicapOrder || holeHandicapOrder.length < 9) return { strokes, holes: [], perHoleBase };
  const holes = holeHandicapOrder
    .slice(0, 9)
    .map((si, i) => ({ hole: i + 1, si }))
    .sort((a, b) => a.si - b.si)
    .slice(0, remainder)
    .map((h) => h.hole)
    .sort((a, b) => a - b);
  return { strokes, holes, perHoleBase };
}

/**
 * The stroke rule, stated in plain language for the registration page (§5 —
 * format explained BEFORE payment). One sentence, no jargon left undefined.
 */
export function strokesRule(format: {
  scoring: string;
  handicapAllowance: Record<string, number> | { type?: string; percent?: number; low?: number; high?: number } | null;
}): string {
  const a = format.handicapAllowance as
    | { type?: string; percent?: number; low?: number; high?: number }
    | null;
  if (isHoleGame(format.scoring)) {
    return 'No strokes. Everyone plays straight up.';
  }
  if (a && a.type === 'none') {
    return 'No strokes. Everyone plays straight up.';
  }
  if (format.scoring === 'matchPlay' && a?.type === 'scramble2') {
    return `Each team plays off ${Math.round((a.low ?? 0.35) * 100)}% of its lower index plus ${Math.round((a.high ?? 0.15) * 100)}% of its higher one. The team with the bigger number gets the difference, on the hardest holes on the card.`;
  }
  if (format.scoring === 'matchPlay') {
    return 'The difference between your two indexes (half of it over 9 holes), taken on the hardest holes on the card. If your indexes are equal, nobody gets strokes.';
  }
  if (!a) {
    return 'No strokes. Everyone plays straight up. Your gross score is your score.';
  }
  if (typeof a.percent === 'number') {
    return `Net event: you play off ${Math.round(a.percent * 100)}% of your course handicap at the designated course, frozen when the draw is made.`;
  }
  if (typeof a.low === 'number' && typeof a.high === 'number') {
    return `Team allowance: ${Math.round(a.low * 100)}% of the lower index plus ${Math.round(a.high * 100)}% of the higher. Your team plays off the combined number.`;
  }
  return 'Stroke allocation is shown on your scorecard before the round.';
}

/** One-sentence glossary — tapping any term returns this inline. No manual (§5). */
export const GLOSSARY: Record<string, string> = {
  '3&2': 'You were 3 holes up with only 2 left to play, so the match ended early.',
  halved: 'The hole was tied. Neither player wins it, and the match score is unchanged.',
  conceded: 'Your opponent gave you the hole or the putt; you pick up without finishing.',
  gross: 'Your raw score, before any handicap strokes are applied.',
  net: 'Your score after subtracting your handicap strokes.',
  'match play': 'A format scored hole by hole. Win more holes than your opponent, not fewer total strokes.',
  'stroke play': 'A format scored by total strokes over the round. Lowest total wins.',
  skins: 'Each hole is worth a skin. The lowest score on the hole wins it, and a tie means nobody does.',
  bracket: 'Win and you move on to the next round. Lose and you are out.',
  flight: 'A group of players with similar handicaps competing only against each other.',
  scramble: 'A team format where everyone hits, you pick the best shot, and all play from there.',
  index: 'Your handicap index, a portable measure of your ability. Lower is better.',
};
