/** The stake and strokes choices, the same on every form that starts a game. */
import { useAuth } from '@/context/AuthContext';
import { Choice, Field } from '@/components/ui';
import { formatCents, STAKES_CENTS, VERIFIED_STAKE_CENTS } from '@/lib/money';
import type { StrokesSetting } from '@/types/models';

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
  const verified = profile?.handicap?.source === 'ghin' && !!profile.handicap.verifiedAt;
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
}: {
  value: StrokesSetting;
  onPick: (v: StrokesSetting) => void;
  /** Only a match between two sides can leave it open. */
  allowEither?: boolean;
}) {
  return (
    <Field label="Handicap strokes" hint={STROKES_HINT[value]} group>
      <Choice<StrokesSetting>
        options={[
          { value: 'full', label: 'Strokes' },
          { value: 'none', label: 'No strokes' },
          ...(allowEither ? [{ value: 'either' as const, label: 'Open to either' }] : []),
        ]}
        value={value}
        onPick={onPick}
      />
    </Field>
  );
}

/** How a game's strokes read on a listing. */
export const STROKES_LABEL: Record<StrokesSetting, string> = {
  full: 'Strokes',
  none: 'No strokes',
  either: 'Open to strokes or not',
};
