/**
 * The mark: a capital D drawn as a tournament bracket — seeds on the spine,
 * rounds converging rightward — with a white golf ball sitting in the
 * champion's slot, completing the letter. Chosen by Jack from designed
 * candidates; two colors only (championship blue + white ball).
 */
export function Mark({
  className = 'h-6 w-6',
  onBlue = false,
}: {
  className?: string;
  /** White lines for the blue header; the ball stays white with a blue center. */
  onBlue?: boolean;
}) {
  const line = onBlue ? '#FFFFFF' : '#0A46C2';
  const dimple = '#0A46C2';
  return (
    <svg viewBox="0 0 100 100" className={className} fill="none" aria-hidden="true">
      <g stroke={line} strokeWidth="8" strokeLinecap="square">
        <path d="M24 14 V86" />
        <path d="M24 14 H50 Q74 14 76 38" />
        <path d="M24 86 H50 Q74 86 76 62" />
        <path d="M24 36 H44" />
        <path d="M24 64 H44" />
        <path d="M44 36 V50 H58" />
        <path d="M44 64 V50" />
      </g>
      <circle cx="76" cy="50" r="11" fill="#FFFFFF" stroke={line} strokeWidth="4.5" />
      <circle cx="72.5" cy="46.5" r="1.5" fill={dimple} />
      <circle cx="78.5" cy="48" r="1.5" fill={dimple} />
      <circle cx="73.5" cy="52.5" r="1.5" fill={dimple} />
      <circle cx="79" cy="54" r="1.5" fill={dimple} />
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
    <header className="sticky top-0 z-20 bg-tournament text-white">
      <div className="mx-auto flex max-w-sheet items-center justify-between px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Mark className="h-7 w-7" onBlue />
          <span className="font-display text-xl font-semibold">
            The Draw
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-display text-sm text-white/85">
            {marketName}
          </span>
          {right}
        </div>
      </div>
    </header>
  );
}
