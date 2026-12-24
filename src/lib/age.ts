import type { Ts } from '@/types/models';

const YEAR = 365.25 * 86_400_000;

/** The age someone chose to show, moved up by the full years since they gave it. */
export function ageNow(shown: { years: number; at: Ts } | null | undefined): number | null {
  if (!shown) return null;
  const at = shown.at as Ts | null; // null for a moment while the save is on its way
  return shown.years + (at ? Math.floor((Date.now() - at.toMillis()) / YEAR) : 0);
}
