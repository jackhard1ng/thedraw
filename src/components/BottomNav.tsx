/**
 * Thumb-reachable primary navigation (spec §8 mobile-first). Words only, on a
 * navy bar; the page you're on is a light blue block.
 */
import { NavLink } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { rememberPage } from '@/lib/returnTo';
import { useThreads } from '@/features/messages/useThreads';

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
  unread?: number;
}

const BASE: NavItem[] = [
  { to: '/', label: 'Board', end: true },
  { to: '/tournaments', label: 'Compete' },
  { to: '/results', label: 'Results' },
  { to: '/messages', label: 'Chat' },
  { to: '/me', label: 'Me' },
];

function useNavItems() {
  const { profile, fbUser } = useAuth();
  const items = [...BASE];
  const unread = (useThreads(fbUser?.uid) ?? []).filter((t) => t.unread).length;
  // A visitor has no profile or messages yet, so those become one sign-up tab.
  if (!fbUser) items.splice(3, 2, { to: '/join', label: 'Sign up' });
  else if (unread) items[3] = { ...items[3], unread };
  // Organizers and admins get a console entry (§5 Roles).
  if (profile && profile.role !== 'member') {
    items.splice(3, 0, { to: '/organizer', label: 'Organize' });
  }
  return items;
}

function Label({ item }: { item: NavItem }) {
  if (!item.unread) return <>{item.label}</>;
  return (
    <span className="flex items-center gap-1.5">
      {item.label}
      <span className="tnum min-w-5 bg-white px-1 text-center text-sm font-bold text-ink">
        {item.unread}
        <span className="sr-only"> unread</span>
      </span>
    </span>
  );
}

/** The same links across the top of a wide screen, where the bottom bar is hidden. */
export function TopNav() {
  return (
    <nav className="hidden items-center gap-6 md:flex" aria-label="Main">
      {useNavItems().map((it) => (
        <NavLink
          key={it.to}
          to={it.to}
          end={it.end}
          onClick={it.to === '/join' ? () => rememberPage() : undefined}
          className={({ isActive }) =>
            `border-b-[3px] py-1 text-base font-semibold ${
              isActive ? 'border-ink' : 'border-transparent hover:border-ink/40'
            }`
          }
        >
          <Label item={it} />
        </NavLink>
      ))}
    </nav>
  );
}

export function BottomNav() {
  const items = useNavItems();

  return (
    <nav className="fixed inset-x-0 bottom-0 z-30 bg-ink md:hidden" aria-label="Main">
      <div className="mx-auto flex max-w-sheet p-[3px]">
        {items.map((it) => (
          <NavLink
            key={it.to}
            to={it.to}
            end={it.end}
            onClick={it.to === '/join' ? () => rememberPage() : undefined}
            className={({ isActive }) =>
              `flex min-h-[3.375rem] flex-1 items-center justify-center font-bold ${items.length > 5 ? 'text-[0.8125rem]' : 'text-[0.9375rem]'} ${
                isActive ? 'bg-sky text-ink' : 'text-white'
              }`
            }
          >
            <Label item={it} />
          </NavLink>
        ))}
      </div>
      <div className="h-[env(safe-area-inset-bottom)]" />
    </nav>
  );
}
