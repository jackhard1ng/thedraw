import { TopNav } from './BottomNav';

/**
 * The mark: a capital D drawn as a tournament bracket, with a solid golf ball
 * in the champion's slot completing the letter. Simplified version chosen by
 * Jack. One color, taken from the text color, so it works on any background.
 */
export const MARK_LETTER = 'M77.3 34Q72 15 46 15H20V85H46Q72 85 77.3 66';
export const MARK_BRACKET = 'M22 37H42V63H22M42 50H61';

export function Mark({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} fill="none" aria-hidden="true">
      <path d={MARK_LETTER} stroke="currentColor" strokeWidth="10" />
      <path d={MARK_BRACKET} stroke="currentColor" strokeWidth="8" />
      <circle cx="78" cy="50" r="12.5" fill="currentColor" />
    </svg>
  );
}

/** The slim draw-sheet masthead shown at the top of every signed-in page. */
export function Masthead({
  marketName,
  right,
}: {
  marketName: string;
  right?: React.ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 border-b-[3px] border-ink bg-sky text-ink">
      <div className="mx-auto flex max-w-wide items-center justify-between px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Mark className="h-7 w-7" />
          <span className="font-display text-xl font-extrabold">
            The Draw
          </span>
        </div>
        <TopNav />
        <div className="flex items-center gap-3">
          <span className="hidden text-sm font-semibold min-[360px]:inline">
            {marketName}
          </span>
          {right}
        </div>
      </div>
    </header>
  );
}
