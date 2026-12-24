/**
 * App shell + routing. Three gates, in order:
 *   1. not signed in            -> browse everything; joining asks for an account
 *   2. signed in, no profile    -> Onboarding (creates users doc)
 *   3. signed in, has profile   -> the app (board is home)
 */
import { useEffect } from 'react';
import { BrowserRouter, Link, Route, Routes, Navigate, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { Spinner } from '@/components/ui';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { BottomNav } from '@/components/BottomNav';
import { Masthead } from '@/components/Mark';
import { Landing } from '@/features/landing/Landing';
import { SignIn } from '@/features/auth/SignIn';
import { cityFor } from '@/lib/markets';
import { rememberPage, takeRememberedPage } from '@/lib/returnTo';
import { TournamentListPage } from '@/features/tournaments/TournamentListPage';
import { TourPage } from '@/features/tour/TourPage';
import { Onboarding } from '@/features/onboarding/Onboarding';
import { BoardPage } from '@/features/board/BoardPage';
import { CreatePostPage } from '@/features/board/CreatePostPage';
import { PostDetailPage } from '@/features/board/PostDetailPage';
import { LogRoundPage } from '@/features/rounds/LogRoundPage';
import { ProfilePage } from '@/features/profile/ProfilePage';
import { PlayerProfilePage } from '@/features/profile/PlayerProfilePage';
import { InboxPage } from '@/features/notifications/InboxPage';
import { Bell } from '@/features/notifications/Bell';
import { featureRoutes } from '@/features/routes';
import { HowItWorksPage } from '@/features/help/HowItWorksPage';
import { RoughHandicapPage } from '@/features/handicap/RoughHandicapPage';
import { TournamentDetailPage } from '@/features/tournaments/TournamentDetailPage';
import { TournamentBracketPage } from '@/features/tournaments/TournamentBracketPage';
import { TournamentLeaderboardPage } from '@/features/tournaments/TournamentLeaderboardPage';
import { PublicMatchPage } from '@/features/spectating/PublicMatchPage';
import { ResultsFeed } from '@/features/spectating/ResultsFeed';
import { NotFound } from '@/components/NotFound';
import { legalRoutes, TermsPage, PrivacyPage, RefundsPage, SupportPage } from '@/features/legal';

/** Same chrome as the app, with sign-up where a member's own things would be. */
function PublicShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh pb-16">
      <Masthead
        marketName={cityFor(null).name}
        right={
          <Link
            to="/join"
            onClick={() => rememberPage()}
            className="bg-ink px-4 py-2 text-sm font-bold text-white"
          >
            Sign up
          </Link>
        }
      />
      {children}
      <BottomNav />
    </div>
  );
}

/** A page that needs an account. Signing in reveals the page at the same URL. */
function JoinGate() {
  useEffect(() => rememberPage(), []);
  return <SignIn />;
}

/** Pages about the member, or that create something. Visitors get sign-up. */
const MEMBER_PATHS = [
  '/post/new',
  '/rounds/new',
  '/me',
  '/profile',
  '/inbox',
  '/messages/*',
  '/players/:uid',
  '/tournaments/new-game',
  '/tournaments/:id/scorecard',
  '/matches/:id',
  '/organizer/*',
  '/request-event',
  '/winnings',
  '/payouts',
  '/wallet',
];

/** After auth, bounce once to the page the visitor started on. */
function ReturnToRedirect() {
  const nav = useNavigate();
  useEffect(() => {
    const here = window.location.pathname + window.location.search;
    const dest = takeRememberedPage() ?? (here === '/join' ? '/' : here);
    if (dest !== here) nav(dest, { replace: true });
  }, [nav]);
  return null;
}

/** A new page opens at its top. Going back keeps your place. */
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  const how = useNavigationType();
  useEffect(() => {
    const part = hash && document.getElementById(hash.slice(1));
    if (part) part.scrollIntoView();
    else if (how !== 'POP') window.scrollTo(0, 0);
  }, [pathname, hash, how]);
  return null;
}

function Shell() {
  const { fbUser, profile, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (!fbUser) {
    // Browsing is PUBLIC (§5 + firestore.rules): a visitor can look at the
    // board, tournaments, brackets and results, and is asked for an account
    // only when they join, post, or open a member's profile.
    return (
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/join" element={<SignIn />} />
        {MEMBER_PATHS.map((p) => (
          <Route key={p} path={p} element={<JoinGate />} />
        ))}
        <Route path="/tournaments" element={<PublicShell><TournamentListPage /></PublicShell>} />
        <Route path="/how" element={<PublicShell><HowItWorksPage /></PublicShell>} />
        <Route path="/handicap" element={<PublicShell><RoughHandicapPage /></PublicShell>} />
        <Route path="/tour" element={<PublicShell><TourPage /></PublicShell>} />
        <Route path="/post/:postId" element={<PublicShell><PostDetailPage /></PublicShell>} />
        <Route path="/tournaments/:id" element={<PublicShell><TournamentDetailPage /></PublicShell>} />
        <Route path="/tournaments/:id/bracket" element={<PublicShell><TournamentBracketPage /></PublicShell>} />
        <Route path="/tournaments/:id/leaderboard" element={<PublicShell><TournamentLeaderboardPage /></PublicShell>} />
        <Route path="/m/:id" element={<PublicShell><PublicMatchPage /></PublicShell>} />
        <Route path="/results" element={<PublicShell><ResultsFeed /></PublicShell>} />
        <Route path="/standings" element={<Navigate to="/results?view=standings" replace />} />
        {/* Legal + support must resolve signed-out — Stripe/app-store crawlers
            and shared links reach them without an account. */}
        <Route path="/terms" element={<PublicShell><TermsPage /></PublicShell>} />
        <Route path="/privacy" element={<PublicShell><PrivacyPage /></PublicShell>} />
        <Route path="/refunds" element={<PublicShell><RefundsPage /></PublicShell>} />
        <Route path="/support" element={<PublicShell><SupportPage /></PublicShell>} />
        <Route path="*" element={<PublicShell><NotFound /></PublicShell>} />
      </Routes>
    );
  }
  if (!profile) return <Onboarding />;

  return (
    <div className="min-h-dvh pb-16">
      <ReturnToRedirect />
      <Masthead
        marketName={cityFor(profile.marketId).name}
        right={<Bell />}
      />
      <Routes>
        <Route path="/" element={<BoardPage />} />
        {/* ReturnToRedirect moves them on from here. */}
        <Route path="/join" element={<Spinner />} />
        <Route path="/post/new" element={<CreatePostPage />} />
        <Route path="/post/:postId" element={<PostDetailPage />} />
        <Route path="/rounds/new" element={<LogRoundPage />} />
        <Route path="/me" element={<ProfilePage />} />
        <Route path="/profile" element={<Navigate to="/me" replace />} />
        <Route path="/players/:uid" element={<PlayerProfilePage />} />
        <Route path="/inbox" element={<InboxPage />} />
        {/* Phase 2–5 feature routes (tournaments, matches, spectating,
            organizer, payments) — mounted from the feature manifest. */}
        {featureRoutes}
        {legalRoutes}
        <Route path="*" element={<NotFound />} />
      </Routes>
      <BottomNav />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <ScrollToTop />
          <Shell />
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}
