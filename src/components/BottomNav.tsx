/**
 * Thumb-reachable primary navigation (spec §8 mobile-first). Words only, on a
 * navy bar; the page you're on is a light blue block.
 */
import { NavLink } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { rememberPage } from '@/lib/returnTo';

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
}

const BASE: NavItem[] = [
  { to: '/', label: 'Board', end: true },
  { to: '/tournaments', label: 'Compete' },
  { to: '/results', label: 'Results' },
  { to: '/me', label: 'Me' },
];

function useNavItems() {
  const { profile, fbUser } = useAuth();
  const items = [...BASE];
  // A visitor has no profile yet, so that tab is where they make an account.
  if (!fbUser) items[3] = { to: '/join', label: 'Sign up' };
  // Organizers and admins get a console entry (§5 Roles).
  if (profile && profile.role !== 'member') {
    items.splice(3, 0, { to: '/organizer', label: 'Organize' });
  }
  return items;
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
          {it.label}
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
              `flex min-h-[3.375rem] flex-1 items-center justify-center text-[0.9375rem] font-bold ${
                isActive ? 'bg-sky text-ink' : 'text-white'
              }`
            }
          >
            {it.label}
          </NavLink>
        ))}
      </div>
      <div className="h-[env(safe-area-inset-bottom)]" />
    </nav>
  );
}
