import { Link } from 'react-router-dom';

/** Your chats, and the golfers you know. */
export function ChatTabs({ on }: { on: 'chats' | 'golfers' }) {
  return (
    <nav className="mb-6 grid grid-cols-2 border-[3px] border-ink" aria-label="Chats and golfers">
      {(
        [
          ['chats', '/messages', 'Chats'],
          ['golfers', '/golfers', 'Golfers you know'],
        ] as const
      ).map(([id, to, label]) => (
        <Link key={id} to={to} aria-current={on === id ? 'page' : undefined} className={`flex min-h-12 items-center justify-center px-2 text-center font-bold ${on === id ? 'bg-ink text-white' : 'bg-white text-ink'}`}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
