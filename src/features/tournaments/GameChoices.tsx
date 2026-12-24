/** The stake and strokes choices, the same on every form that starts a game. */
import { useAuth } from '@/context/AuthContext';
import { Choice, Field } from '@/components/ui';
import { formatIndex, isGhinVerified } from '@/lib/handicap';
import { formatCents, STAKES_CENTS, VERIFIED_STAKE_CENTS } from '@/lib/money';
import { isHoleGame } from '@/lib/holegames';
import type { Format, StrokesSetting, Tournament } from '@/types/models';

/** `value` is per player. The server refuses any other amount. */
export function StakePicker({
  label = 'Stake per player',
  value,
  onPick,
  minCents = 0,
  maxCents = Infinity,
  allowFree = false,
  forOthers = false,
}: {
  label?: string;
  value: number | null;
  onPick: (cents: number) => void;
  minCents?: number;
  maxCents?: number;
  /** Free promotions, admin only. */
  allowFree?: boolean;
  /** An organizer setting a stake for the field doesn't need a verified handicap. */
  forOthers?: boolean;
}) {
  const { profile } = useAuth();
  const verified = isGhinVerified(profile?.handicap);
  const stakes = STAKES_CENTS.filter((c) => c >= minCents && c <= maxCents);
  const locked = (c: number) => c >= VERIFIED_STAKE_CENTS && !verified && !forOthers;
  return (
    <Field
      label={label}
      group
      hint={
        stakes.some((c) => c >= VERIFIED_STAKE_CENTS)
          ? `${formatCents(VERIFIED_STAKE_CENTS)} is for players with a verified GHIN handicap.`
          : undefined
      }
    >
      <Choice
        options={[
          ...(allowFree ? [{ value: 0, label: 'Free' }] : []),
          ...stakes.map((c) => ({ value: c, label: formatCents(c), disabled: locked(c) })),
        ]}
        value={value}
        onPick={onPick}
      />
    </Field>
  );
}

const STROKES_HINT: Record<StrokesSetting, string> = {
  full: 'The higher handicap gets strokes to make it even.',
  none: 'Everyone plays straight up, whatever their handicap.',
  either: 'You and your opponent settle it before you tee off.',
};

export function StrokesPicker({
  value,
  onPick,
  allowEither = false,
  locked = false,
}: {
  /** A money game needs a verified GHIN handicap to have strokes in it. */
  locked?: boolean;
  value: StrokesSetting;
  onPick: (v: StrokesSetting) => void;
  /** Only a match between two sides can leave it open. */
  allowEither?: boolean;
}) {
  return (
    <Field label="Handicap strokes"
      hint={
        locked
          ? 'Playing for money with strokes needs a verified GHIN handicap. You can ask for that on the Me page.'
          : STROKES_HINT[value]
      }
      group
    >
      <Choice<StrokesSetting>
        options={[
          { value: 'full', label: 'Strokes', disabled: locked },
          { value: 'none', label: 'No strokes' },
          ...(allowEither ? [{ value: 'either' as const, label: 'Open to either', disabled: locked }] : []),
        ]}
        value={value}
        onPick={onPick}
      />
    </Field>
  );
}

export type Within = 3 | 5 | 8 | 0;

/** Who can join, by how close they are to the player starting the game. 0 is anyone. */
export function WithinPicker({ mine, value, onPick }: { mine: number; value: Within; onPick: (v: Within) => void }) {
  return (
    <Field
      label="Who can join"
      hint={
        value
          ? `Handicaps ${formatIndex(mine - value)} to ${formatIndex(mine + value)}. Yours is ${formatIndex(mine)}.`
          : 'Any handicap can take this game.'
      }
      group
    >
      <Choice<Within>
        options={[
          { value: 3, label: 'Within 3' },
          { value: 5, label: 'Within 5' },
          { value: 8, label: 'Within 8' },
          { value: 0, label: 'Anyone' },
        ]}
        value={value}
        onPick={onPick}
      />
    </Field>
  );
}

/** How a game's strokes read on a listing. Older events don't say, so it's worked out from the format. */
export const STROKES_LABEL: Record<StrokesSetting, string> = {
  full: 'Strokes',
  none: 'No strokes',
  either: 'Open to strokes or not',
};

export function strokesOf(t: Pick<Tournament, 'strokes' | 'handicapAllowanceOverride'>, format: Pick<Format, 'scoring' | 'handicapAllowance'> | undefined): string {
  if (t.strokes) return STROKES_LABEL[t.strokes];
  if (t.handicapAllowanceOverride) return STROKES_LABEL.full;
  const a = format?.handicapAllowance as { type?: string } | null | undefined;
  if (!format || isHoleGame(format.scoring) || a?.type === 'none') return STROKES_LABEL.none;
  return a || format.scoring === 'matchPlay' ? STROKES_LABEL.full : STROKES_LABEL.none;
}
