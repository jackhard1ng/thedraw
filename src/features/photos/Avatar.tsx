/** A player's photo, or a navy block with their first initial. */
import { usePhoto } from './photos';

export function Avatar({ uid, name, fallback, className = 'h-12 w-12 text-lg' }: { uid: string | undefined; name: string | undefined; fallback?: string | null; className?: string }) {
  const own = usePhoto(uid);
  const src = own ?? fallback;
  return src ? (
    <img src={src} alt="" className={`shrink-0 border-2 border-ink object-cover ${className}`} />
  ) : (
    <span aria-hidden className={`flex shrink-0 items-center justify-center bg-ink font-display font-bold text-white ${className}`}>
      {(name ?? '').slice(0, 1)}
    </span>
  );
}
